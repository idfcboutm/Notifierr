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
    if (Array.isArray(list)) for (const ep of list) {
      const entries = bySeason.get(ep?.seasonNumber);
      if (!entries || ep.seriesId !== external || !positive(ep.episodeNumber)) continue;
      entries.set(ep.episodeNumber, { at:airTime(ep), file:typeof ep.hasFile === 'boolean' ? ep.hasFile : null });
    }
  }
  const rows = [];
  for (const [season, entries] of bySeason) {
    const count = item.episodeCounts?.[season];
    // Seerr can supply dates even when the Sonarr connection or dates are missing.
    if (seerr?.enabled && positive(media.tmdbId) && (entries.size < (count || 1) ||
        [...entries.values()].some(e => e.at == null))) {
      const payload = await read(seerr, `tv/${media.tmdbId}/season/${season}`, transport).catch(() => null);
      if (payload?.seasonNumber === season && Array.isArray(payload.episodes)) {
        for (const ep of payload.episodes) {
          if (ep?.seasonNumber !== season || !positive(ep.episodeNumber)) continue;
          const previous = entries.get(ep.episodeNumber);
          entries.set(ep.episodeNumber, { at:previous?.at ?? airTime(ep), file:previous?.file ?? null });
        }
      }
    }
    for (const [number, entry] of entries) rows.push({ season, number, ...entry });
  }
  if (rows.length) return { rows, at:Date.now(), external };
}

// Unknown dates are never inferred to be in the future. A missing entry cannot
// silently reduce a known season length. Re-evaluate the release boundary on read.
export function episodeScope(item, now = Date.now()) {
  if (item.media.type !== 'tv' || !item.media.seasons.length) return;
  const schedule = item.schedule?.external === item.external ? item.schedule?.rows : null;
  const seasons = [];
  let aired = 0, future = 0, undated = 0, files = 0, checked = 0, next = null;
  for (const season of new Set(item.media.seasons)) {
    if (!validSeason(season)) return;
    const entries = new Map((schedule || []).filter(ep => ep.season === season).map(ep => [ep.number,ep]));
    const count = item.episodeCounts?.[season];
    if (positive(count) && count > entries.size) {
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
  return { seasons, summary, key:JSON.stringify(seasons) };
}
