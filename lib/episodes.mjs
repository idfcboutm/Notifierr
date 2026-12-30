import { read } from './sources.mjs';

const positive = n => Number.isSafeInteger(n) && n > 0;
const validSeason = n => Number.isSafeInteger(n) && n >= 0;

function airTime(episode) {
  const value = episode.airDateUtc || episode.airDate;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(T|$)/.test(value)) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}

// Keep only the requested seasons, episode numbers, release times and file flags.
// A Sonarr download can contain one episode, a range, or an entire season.
export async function readSchedule(item, sonarr, seerr, transport) {
  const { media, external } = item;
  const seasons = [...new Set(media.seasons.filter(validSeason))];
  if (!seasons.length) return;
  const bySeason = new Map(seasons.map(s => [s,new Map()]));
  if (sonarr?.enabled && positive(external)) {
    const list = await read(sonarr, 'episode?seriesId=' + external, transport).catch(() => null);
    // A transient Sonarr outage must not replace a known TVDB season with
    // incompatible TMDB numbering. Keep dates, but don't claim current files.
    if (!Array.isArray(list) && item.schedule?.external === external && item.schedule.sonarrSeasons?.length) {
      return { ...item.schedule, rows:item.schedule.rows.map(ep=>({ ...ep, file:null })) };
    }
    if (Array.isArray(list)) for (const ep of list) {
      const entries = bySeason.get(ep?.seasonNumber);
      if (!entries || ep.seriesId !== external || !positive(ep.episodeNumber)) continue;
      entries.set(ep.episodeNumber, { at:airTime(ep), file:typeof ep.hasFile === 'boolean' ? ep.hasFile : null });
    }
  }
  const rows = [];
  const sonarrSeasons = [];
  for (const [season, entries] of bySeason) {
    const count = item.episodeCounts?.[season];
    const fromSonarr = entries.size > 0;
    if (fromSonarr) sonarrSeasons.push(season);
    // Keep Sonarr's season boundaries. TMDB sometimes combines several TVDB
    // seasons under one number. Only add an explicitly future continuation.
    if (seerr?.enabled && positive(media.tmdbId) && (entries.size < (count || 1) ||
        [...entries.values()].some(e => e.at == null))) {
      const payload = await read(seerr, `tv/${media.tmdbId}/season/${season}`, transport).catch(() => null);
      if (payload?.seasonNumber === season && Array.isArray(payload.episodes)) {
        const dates = new Map(payload.episodes.filter(ep =>
          ep?.seasonNumber === season && positive(ep.episodeNumber)).map(ep=>[ep.episodeNumber,airTime(ep)]));
        const extras = [...dates].filter(([number])=>!entries.has(number));
        const now = Date.now();
        const previouslyScheduled = new Set((item.schedule?.rows || [])
          .filter(ep=>ep.season === season && ep.continuation).map(ep=>ep.number));
        const continuation = fromSonarr && count === dates.size && entries.size + extras.length === count &&
          [...entries.keys()].every(n=>n <= entries.size) &&
          extras.every(([number,at])=>number > entries.size && (at > now || previouslyScheduled.has(number)));
        for (const [number,at] of dates) {
          const previous = entries.get(number);
          if (previous) previous.at ??= at;
          else if (!fromSonarr || continuation) entries.set(number, { at, file:null, continuation });
        }
      }
    }
    for (const [number, entry] of entries) rows.push({ season, number, ...entry });
  }
  if (rows.length) return { rows, sonarrSeasons, at:Date.now(), external };
}

// Unknown dates are never inferred to be in the future. A missing entry cannot
// silently reduce a known season length. Re-evaluate the release boundary on read.
export function episodeScope(item, now = Date.now()) {
  if (item.media.type !== 'tv' || !item.media.seasons.length) return;
  const schedule = item.schedule?.external === item.external ? item.schedule : null;
  const seasons = [];
  const differences = [];
  let aired = 0, future = 0, undated = 0, files = 0, checked = 0, next = null;
  for (const season of new Set(item.media.seasons)) {
    if (!validSeason(season)) return;
    const entries = new Map((schedule?.rows || []).filter(ep => ep.season === season).map(ep => [ep.number,ep]));
    const count = item.episodeCounts?.[season];
    const fromSonarr = schedule?.sonarrSeasons?.includes(season);
    if (fromSonarr && positive(count) && count !== entries.size) {
      differences.push({ number:season, sonarr:entries.size, seerr:count });
    }
    if (!fromSonarr && positive(count) && count > entries.size) {
      if (count > 10000) return;
      for (let n=1; n<=count; n++) if (!entries.has(n)) entries.set(n,{ number:n });
    }
    if (!entries.size) return;
    const due = [];
    for (const ep of entries.values()) {
      if (ep.at > now) {
        future++;
        next = Math.min(next ?? Infinity, ep.at);
        continue;
      }
      due.push(ep.number);
      if (ep.at == null) undated++;
      else {
        aired++;
        if (ep.file != null) checked++;
        if (ep.file) files++;
      }
    }
    seasons.push({ season, due:due.sort((a,b)=>a-b) });
  }
  const summary = { aired, future, undated, total:aired+future+undated, next,
    files:aired && checked === aired ? files : null };
  return { seasons, summary, differences, key:JSON.stringify(seasons) };
}
