import { Invalid } from './config.mjs';
import { read } from './sources.mjs';
import { record } from './tracker.mjs';

const fields = 'ProviderIds,MediaSources,MediaStreams';
const guid = /^[0-9a-f]{32}$/i;
const localId = id => String(id || '').replaceAll('-', '').toLowerCase();
const validId = id => guid.test(localId(id));
const positive = value => Number.isSafeInteger(value) && value > 0;
const waiting = detail => ({ ready:false, detail });
const confirmed = { ready:true, detail:'In Jellyfin verfügbar' };

function matches(item, candidate) {
  const tv = item.media.type === 'tv';
  if (candidate.Type !== (tv ? 'Series' : 'Movie') || !validId(candidate.Id)) return false;
  const ids = candidate.ProviderIds || {};
  const pairs = [[item.media.tmdbId, ids.Tmdb ?? ids.tmdb]];
  if (tv) pairs.push([item.media.tvdbId, ids.Tvdb ?? ids.tvdb]);
  const comparable = pairs.filter(([a,b]) => a && b);
  if (comparable.length) return comparable.every(([a,b]) => String(a) === String(b));
  return validId(item.jellyfinId) && localId(candidate.Id) === localId(item.jellyfinId);
}

// A library entry can be a placeholder or a missing episode. Never fetch
// playback URLs, expose paths, or treat a matching title alone as a file.
function hasVideo(entry, require4k) {
  if (entry.IsPlaceHolder || entry.IsVirtualItem || entry.IsMissing || entry.IsFolder ||
      entry.LocationType === 'Virtual' || entry.PlayAccess === 'None') return false;
  const sources = entry.MediaSources?.length ? entry.MediaSources : [entry];
  return sources.some(source => {
    if (source.IsPlaceholder || source.IsPlaceHolder || source.IsVirtualItem) return false;
    const streams = source.MediaStreams?.length ? source.MediaStreams :
      sources.length === 1 ? entry.MediaStreams : [];
    const video = streams?.filter(stream => stream.Type === 'Video' && !stream.IsExternal) || [];
    if (require4k) return video.some(stream => stream.Width >= 3800 || stream.Height >= 2160);
    return video.length > 0 || (source.Protocol === 'File' && source.RunTimeTicks > 0 && !!source.Path);
  });
}

async function items(get, path, query) {
  const result = await get(path + '?' + new URLSearchParams({
    EnableImages:false, EnableUserData:false, Fields:fields, ...query
  }));
  if (!Array.isArray(result?.Items)) throw new Invalid('Jellyfin-Antwort unvollständig. Basis-URL prüfen.');
  return result.Items;
}

async function findCandidates(item, get, recent) {
  const filter = { Recursive:true, IncludeItemTypes:item.media.type === 'tv' ? 'Series' : 'Movie',
    ExcludeLocationTypes:'Virtual', Limit:30 };
  const lookup = async query => (await items(get, 'Items', { ...filter, ...query })).filter(x => matches(item,x));
  if (validId(item.jellyfinId)) {
    const direct = await lookup({ Ids:localId(item.jellyfinId) });
    if (direct.length) return direct;
  }
  const byName = await lookup({ SearchTerm:item.media.title });
  if (byName.length) return byName;
  // A localized name may differ. Share one bounded recent-items lookup per pass.
  const newer = (await recent()).filter(x => matches(item,x));
  if (!newer.length || item.media.type === 'tv') return newer;
  return lookup({ Ids:newer.map(x=>localId(x.Id)).join(',') });
}

async function checkSeason(item, series, season, get, sonarrEpisodes) {
  const episodes = await items(get, 'Shows/' + localId(series.Id) + '/Episodes', { Season:season, IsMissing:false });
  const present = new Set();
  for (const episode of episodes) {
    if (episode.Type !== 'Episode' || episode.ParentIndexNumber !== season ||
        (episode.SeriesId && localId(episode.SeriesId) !== localId(series.Id)) ||
        !positive(episode.IndexNumber) || !hasVideo(episode,item.media.is4k)) continue;
    const start = episode.IndexNumber;
    const end = episode.IndexNumberEnd ?? start;
    if (!positive(end) || end < start || end - start > 1000) continue;
    for (let n=start; n<=end; n++) present.add(n);
  }
  const count = item.episodeCounts?.[season];
  let expected = positive(count) && count <= 10000 ? Array.from({length:count}, (_,i)=>i+1) : [];
  if (!expected.length || !expected.every(n=>present.has(n))) {
    const fromSonarr = (await sonarrEpisodes()).filter(e =>
      e.seriesId === item.external && e.seasonNumber === season && positive(e.episodeNumber));
    const numbers = [...new Set(fromSonarr.map(e=>e.episodeNumber))];
    if (numbers.length && (!count || numbers.length === count)) expected = numbers;
  }
  if (!expected.length) return waiting(`Staffel ${season} · Folgenzahl noch unbekannt`);
  const found = expected.filter(n=>present.has(n)).length;
  return found === expected.length ? confirmed :
    waiting(`Staffel ${season} · ${found} von ${expected.length} Folgen${item.media.is4k ? ' in 4K' : ''} in Jellyfin`);
}

async function checkItem(item, get, recent, sonarr, transport) {
  const candidates = await findCandidates(item, get, recent);
  if (!candidates.length) return waiting('Kein eindeutiger Treffer über die Medien-IDs');
  if (item.media.type === 'movie') {
    const movie = candidates.find(c => hasVideo(c,item.media.is4k));
    return movie ? { ...confirmed, jellyfinId:movie.Id } :
      waiting(item.media.is4k ? 'Keine 4K-Videodatei erkannt' : 'Noch keine Videodatei erkannt');
  }
  const seasons = item.media.seasons;
  if (!seasons.length || !seasons.every(s=>Number.isSafeInteger(s) && s >= 0)) return waiting('Staffelangabe fehlt');
  let list;
  const sonarrEpisodes = async () => {
    if (!sonarr?.enabled || !positive(item.external)) return [];
    list ??= await read(sonarr, 'episode?seriesId=' + item.external, transport).catch(()=>[]);
    return Array.isArray(list) ? list : [];
  };
  let result;
  for (const series of candidates) {
    for (const season of seasons) {
      result = await checkSeason(item, series, season, get, sonarrEpisodes);
      if (!result.ready) break;
    }
    if (result.ready) return { ...result, jellyfinId:series.Id };
  }
  return result;
}

// This pass runs independently of the Seerr poll. Re-read state after awaits
// so a simultaneous Seerr confirmation cannot produce a second notification.
export async function checkJellyfin(store, transport) {
  const config = store.config('Jellyfin');
  if (!config?.enabled || !store.config('Seerr')?.enabled) return;
  const pending = store.requests().filter(item => !item.closed &&
    Object.values(item.jobs).some(job => job.stage === 'imported'));
  if (!pending.length) return;
  const since = store.sync().libraryStart || 0;
  const sonarr = store.config('Sonarr');
  const get = path => read(config, path, transport);
  let latest;
  const recent = () => latest ??= items(get, 'Items', {
    Recursive:true, IncludeItemTypes:'Movie,Series', Fields:'ProviderIds',
    SortBy:'DateCreated', SortOrder:'Descending', Limit:100
  });
  const checks = new Map();
  let error, unavailable = false;
  for (let i=0; i<pending.length && !unavailable; i+=3) {
    await Promise.all(pending.slice(i,i+3).map(async item => {
      try {
        const result = await checkItem(item, get, recent, sonarr, transport);
        checks.set(item.id,{ result, before:item });
      } catch (e) {
        error = e instanceof Invalid ? e.message : 'Jellyfin-Abgleich fehlgeschlagen';
        if (e.status !== 404) unavailable = true;
      }
    }));
  }
  if (JSON.stringify(config) !== JSON.stringify(store.config('Jellyfin')) ||
      !store.config('Seerr')?.enabled || since !== store.sync().libraryStart) return;
  const at = Date.now();
  store.transact(()=>{
    for (const item of store.requests()) {
      if (item.closed || !checks.has(item.id)) continue;
      const { result, before } = checks.get(item.id);
      if (before.created !== item.created || before.updated !== item.updated) continue;
      const alreadyImported = Object.values(item.jobs).some(j=>j.stage === 'imported' && j.updated <= since);
      const firstCheck = !item.libraryCheck || item.libraryCheck.at < since;
      const silent = firstCheck && (alreadyImported || item.initialImport);
      if (result.jellyfinId) item.jellyfinId = result.jellyfinId;
      item.libraryCheck = { at, ready:result.ready, detail:result.detail };
      if (result.ready) record(store,item,{ at, silent })('ready','Jellyfin');
      store.put(item);
    }
    store.mark('Jellyfin', { at, error });
  });
}
