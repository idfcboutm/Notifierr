import { Invalid } from './config.mjs';
import { read, canCheckLibrary, observedImport } from './sources.mjs';
import { record } from './tracker.mjs';
import { episodeScope, readSchedule } from './episodes.mjs';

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

async function page(get, path, query) {
  const result = await get(path + '?' + new URLSearchParams({
    EnableImages:false, EnableUserData:false, Fields:fields, ...query
  }));
  if (!Array.isArray(result?.Items)) throw new Invalid('Jellyfin-Antwort unvollständig. Basis-URL prüfen.');
  return result;
}

async function items(get, path, query) {
  return (await page(get,path,query)).Items;
}

// A renamed title with a preserved old file timestamp may never appear among
// recent additions. Share one metadata-only page per pass, oldest first.
// Retain the cursor only. A matching ID is always re-read with its video data.
const cursors = new WeakMap();
async function olderItems(store, config, get) {
  const cursor = cursors.get(store);
  const current = cursor?.url === config.url ? cursor : null;
  if (current?.resume > Date.now()) return [];
  const start = current?.start || 0;
  const limit = 500;
  const result = await page(get,'Items',{
    Recursive:true, IncludeItemTypes:'Movie,Series', Fields:'ProviderIds',
    SortBy:'DateCreated', SortOrder:'Ascending', StartIndex:start, Limit:limit
  });
  const next = start + result.Items.length;
  const more = result.Items.length > 0 && (Number.isSafeInteger(result.TotalRecordCount) ?
    next < result.TotalRecordCount : result.Items.length === limit);
  cursors.set(store,{ url:config.url, start:more ? next : 0, resume:more ? 0 : Date.now()+300000 });
  return result.Items;
}

async function findCandidates(item, get, recent, older) {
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
  let candidates = (await recent()).filter(x => matches(item,x));
  if (!candidates.length && (item.media.tmdbId || item.media.tvdbId)) {
    candidates = (await older()).filter(x => matches(item,x));
  }
  if (!candidates.length || item.media.type === 'tv') return candidates;
  return lookup({ Ids:candidates.map(x=>localId(x.Id)).join(',') });
}

async function checkSeason(item, series, { season, due }, get) {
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
  const found = due.filter(n=>present.has(n)).length;
  return found === due.length ? confirmed :
    waiting(`Staffel ${season} · ${found} von ${due.length} Folgen${item.media.is4k ? ' in 4K' : ''} in Jellyfin`);
}

async function checkItem(item, get, recent, older, scope) {
  const candidates = await findCandidates(item, get, recent, older);
  if (!candidates.length) return waiting('Kein eindeutiger Treffer über die Medien-IDs');
  if (item.media.type === 'movie') {
    const movie = candidates.find(c => hasVideo(c,item.media.is4k));
    return movie ? { ...confirmed, jellyfinId:movie.Id } :
      waiting(item.media.is4k ? 'Keine 4K-Videodatei erkannt' : 'Noch keine Videodatei erkannt');
  }
  if (!scope) return waiting('Folgenzahl noch unbekannt');
  if (scope.summary.future && !scope.summary.aired) return waiting('Noch keine Folge als erschienen bestätigt');
  let result;
  for (const series of candidates) {
    for (const season of scope.seasons) {
      if (!season.due.length) continue;
      result = await checkSeason(item, series, season, get);
      if (!result.ready) break;
    }
    if (result?.ready) return { ...result, jellyfinId:series.Id };
  }
  return result;
}

// This pass runs independently of the Seerr poll. Re-read state after awaits
// so a simultaneous Seerr confirmation cannot produce a second notification.
export async function checkJellyfin(store, transport) {
  const config = store.config('Jellyfin');
  if (!config?.enabled || !store.config('Seerr')?.enabled) return;
  const pending = store.requests().filter(canCheckLibrary);
  if (!pending.length) return;
  const since = store.sync().libraryStart || 0;
  const sonarr = store.config('Sonarr');
  const seerr = store.config('Seerr');
  const get = path => read(config, path, transport);
  let latest, catalog;
  const older = () => catalog ??= olderItems(store,config,get);
  const recent = () => latest ??= items(get, 'Items', {
    Recursive:true, IncludeItemTypes:'Movie,Series', Fields:'ProviderIds',
    SortBy:'DateCreated', SortOrder:'Descending', Limit:100
  });
  const checks = new Map();
  let error, unavailable = false;
  for (let i=0; i<pending.length && !unavailable; i+=3) {
    await Promise.all(pending.slice(i,i+3).map(async item => {
      try {
        if (item.media.type === 'tv' && !item.schedule && !item.evidenceAt) {
          item.schedule = await readSchedule(item,sonarr,seerr,transport);
        }
        const scope = episodeScope(item);
        const result = await checkItem(item, get, recent, older, scope);
        checks.set(item.id,{ result, before:item, scope });
      } catch (e) {
        error = e instanceof Invalid ? e.message : 'Jellyfin-Abgleich fehlgeschlagen';
        if (e.status !== 404) unavailable = true;
      }
    }));
  }
  if (JSON.stringify(config) !== JSON.stringify(store.config('Jellyfin')) ||
      JSON.stringify(seerr) !== JSON.stringify(store.config('Seerr')) ||
      JSON.stringify(sonarr) !== JSON.stringify(store.config('Sonarr')) || since !== store.sync().libraryStart) return;
  const at = Date.now();
  store.transact(()=>{
    for (const item of store.requests()) {
      if (!canCheckLibrary(item) || !checks.has(item.id)) continue;
      const { result, before, scope } = checks.get(item.id);
      if (before.created !== item.created || before.updated !== item.updated || before.external !== item.external) continue;
      if (before.schedule && !item.schedule && before.external === item.external) item.schedule = before.schedule;
      // An episode may have premiered while the library query was in flight.
      if (scope?.key !== episodeScope(item,at)?.key) continue;
      const alreadyImported = Object.values(item.jobs).some(j=>j.stage === 'imported' && j.updated <= since);
      const firstCheck = !item.libraryCheck || item.libraryCheck.at < since;
      const silent = firstCheck && (alreadyImported || item.initialImport || !observedImport(item));
      if (result.jellyfinId) item.jellyfinId = result.jellyfinId;
      item.libraryCheck = { at, ready:result.ready, detail:result.detail };
      if (result.ready) record(store,item,{ at, silent })('ready','Jellyfin');
      else if (item.currentReady?.source === 'Jellyfin') delete item.currentReady;
      store.put(item);
    }
    store.mark('Jellyfin', { at, error });
  });
}
