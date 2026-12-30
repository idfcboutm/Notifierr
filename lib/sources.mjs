import { Invalid } from './config.mjs';
import { diskError, estimate, readSpace, spaceText } from './storage.mjs';

export const endpoints = {
  Seerr: ['request?take=50&skip=0&sort=added&sortDirection=desc'],
  Radarr: ['queue?pageSize=200&includeMovie=true', 'history?pageSize=250&sortKey=date&sortDirection=descending&includeMovie=true', 'command'],
  Sonarr: ['queue?pageSize=200&includeSeries=true&includeEpisode=true', 'history?pageSize=250&sortKey=date&sortDirection=descending&includeSeries=true&includeEpisode=true', 'command'],
  SABnzbd: ['queue', 'history']
};

export function sourceHeaders({ kind, key }) {
  return kind === 'Jellyfin' ? {
    Authorization: `MediaBrowser Client="Notifierr", Device="Server", DeviceId="notifierr", Version="0.1.0", Token="${key}"`
  } : kind === 'SABnzbd' ? {} : { 'X-Api-Key': key };
}

export async function read(config, path, transport = fetch, params) {
  const { kind, url, key } = config;
  const sab = kind === 'SABnzbd';
  const base = kind === 'Jellyfin' ? '/' : kind === 'Seerr' ? '/api/v1/' : '/api/v3/';
  const address = sab ? url + '/api?' + new URLSearchParams({ ...params, mode: path, output: 'json', apikey: key, limit: 200 })
    : url + base + path;
  try {
    const response = await transport(address, {
      headers: sourceHeaders(config), signal: AbortSignal.timeout(8000), redirect: 'error'
    });
    if (!response.ok) {
      await response.body?.cancel();
      const error = new Invalid(`HTTP ${response.status} · Adresse und API-Schlüssel prüfen`);
      error.status = response.status;
      throw error;
    }
    const data = await response.json();
    if (data?.error || !data) throw new Invalid('Antwort ungültig. API-Schlüssel prüfen.');
    return data;
  } catch (e) {
    if (e instanceof Invalid) throw e;
    throw new Invalid('Keine gültige Antwort. Adresse und Verbindung prüfen.');
  }
}

function list(data) {
  if (!Array.isArray(data)) throw new Invalid('Unerwartete API-Antwort. Dienst und URL prüfen.');
  return data;
}

export async function snapshot(config, transport, previousSpace) {
  const { kind } = config;
  const get = (path, params) => read(config, path, transport, params);
  if (kind === 'Jellyfin') return list((await get('Items?Recursive=true&IncludeItemTypes=Movie,Series&Limit=1&EnableImages=false')).Items);
  const [queuePath, historyPath, commandPath] = endpoints[kind];
  if (kind === 'Seerr') return list((await get(queuePath)).results);
  if (kind === 'SABnzbd') {
    const [active, complete] = await Promise.all([get('queue'), get('history')]);
    return { queue:list(active.queue?.slots), history:list(complete.history?.slots),
      space:await readSpace(active.queue,get,previousSpace) };
  }
  const [queue, history, commands] = await Promise.all([
    get(queuePath), get(historyPath), get(commandPath).catch(() => null)
  ]);
  return { queue: list(queue.records), history: list(history.records), commands: commands ? list(commands) : null };
}

export function seconds(value) {
  const match = /^(?:(\d+)\.)?(\d+):(\d\d):(\d\d)$/.exec(value);
  if (!match) return null;
  const [, days, h, m, s] = match;
  const total = (Number(days || 0) * 24 + Number(h)) * 3600 + Number(m) * 60 + Number(s);
  return total > 0 ? total : null;
}

function matches(item, record, requireDownload = true) {
  const { media, external } = item;
  const tv = media.type === 'tv';
  const local = tv ? record.seriesId : record.movieId;
  const entity = tv ? record.series : record.movie;
  if (external && Number(local) !== external) return false;
  const identity = tv && media.tvdbId ? [media.tvdbId, entity?.tvdbId] : [media.tmdbId, entity?.tmdbId];
  if (identity[0] && identity[1] && identity[0] !== identity[1]) return false;
  if (!external && (!identity[0] || identity[0] !== identity[1] || media.is4k)) return false;
  const date = record.date || record.added;
  if (date && Date.parse(date) < item.created - 5000) return false;
  if (tv && media.seasons.length) {
    const season = record.episode?.seasonNumber ?? record.seasonNumber;
    if (season == null) return requireDownload && !!item.jobs[record.downloadId];
    if (!media.seasons.includes(season)) return false;
  }
  return !requireDownload || (typeof record.downloadId === 'string' && record.downloadId.length > 0 &&
    !Object.hasOwn(Object.prototype, record.downloadId));
}

export function requestSpace(item, snapshots) {
  const sab = snapshots.SABnzbd;
  if (sab?.unavailable) return { verdict:'unknown' };
  if (!sab?.space) return;
  const movie = item.media.type === 'movie';
  const row = (movie ? snapshots.Radarr : snapshots.Sonarr)?.queue.find(r => matches(item,r));
  const slot = row && sab.queue.find(s => s.nzo_id === row.downloadId);
  return estimate(sab.space,slot,row,movie ? item.media : undefined);
}

export function observedImport(item) {
  return Object.values(item.jobs).some(job => job.stage === 'imported');
}

export function hasFiles(item) {
  if (item.media.type === 'movie') return item.movieFile?.state === 'present';
  return item.schedule?.external === item.external &&
    !!item.schedule?.rows.some(ep => ep.file === true && item.media.seasons.includes(ep.season));
}

export function canCheckLibrary(item) {
  return !item.closed && (observedImport(item) || !!item.priorImport || hasFiles(item));
}

// The global history is a rolling window. Recover evidence per title without
// replaying historical events, creating synthetic jobs or retaining raw history.
export async function priorImport(item, config, transport) {
  const tv = item.media.type === 'tv';
  const id = item.external;
  if (!config?.enabled || !Number.isSafeInteger(id) || id < 1) return;
  const path = tv ? `history/series?seriesId=${id}&includeSeries=true&includeEpisode=true` :
    `history/movie?movieId=${id}&includeMovie=true`;
  const history = await read(config, path + '&eventType=3', transport).catch(()=>null);
  if (!Array.isArray(history)) return;
  let latest = 0;
  for (const row of history) {
    if (row?.eventType !== 'downloadFolderImported' || !matches(item,row,false)) continue;
    if (tv && !item.media.seasons.length) continue;
    const time = Date.parse(row.date);
    if (time > latest && time <= Date.now()) latest = time;
  }
  if (latest) return { at:latest, source:config.kind };
}

function matchesSearch(item, command) {
  if (!item.external || !command) return false;
  const data = command.body || {};
  if (item.media.type === 'movie') {
    return ['MoviesSearch', 'MovieSearch'].includes(command.name) &&
      Array.isArray(data.movieIds) && data.movieIds.includes(item.external);
  }
  return ['SeriesSearch', 'SeasonSearch', 'EpisodeSearch'].includes(command.name) &&
    data.seriesId === item.external &&
    (data.seasonNumber == null || item.media.seasons.includes(data.seasonNumber));
}

// Command history is short-lived. A missing command says nothing about whether
// a search ran between polls. Never retain command bodies or exception text.
function searchStatus(item, commands) {
  let latest = item.lastSearch;
  for (const command of commands || []) {
    if (!matchesSearch(item, command)) continue;
    const at = Date.parse(command.queued || command.started || command.ended);
    if (at < item.created - 5000) continue;
    if (['queued','started'].includes(command.status)) {
      delete item.lastSearch;
      return command.status;
    }
    if (at > (latest?.at || 0) && ['completed','failed','aborted','cancelled'].includes(command.status)) {
      latest = { at, state:command.status };
    }
  }
  // Keep the last dated result when the command drops out of the rolling list.
  item.lastSearch = latest;
  return commands ? latest?.state : 'unknown';
}

function progress(row, sab) {
  const ratio = row.size > 0 && row.sizeleft != null ? (row.size - row.sizeleft) / row.size * 100 : null;
  const raw = sab?.percentage != null ? Number(sab.percentage) : ratio;
  return {
    percent: Number.isFinite(raw) ? Math.min(100, Math.max(0, Math.floor(raw))) : null,
    etaSeconds: seconds(sab?.timeleft ?? row.timeleft)
  };
}

function episodeLabels(...records) {
  const episodes = new Map();
  for (const { downloadId, episode } of records) {
    if (!Number.isInteger(episode?.seasonNumber) || !Number.isInteger(episode?.episodeNumber)) continue;
    const label = `S${String(episode.seasonNumber).padStart(2,'0')}E${String(episode.episodeNumber).padStart(2,'0')}`;
    if (!episodes.has(downloadId)) episodes.set(downloadId, new Set());
    episodes.get(downloadId).add(label);
  }
  return id => episodes.has(id) ? [...episodes.get(id)].sort() : undefined;
}

function reportsDiskError(row, slot) {
  return diskError(slot?.fail_message) || diskError(slot?.pause_reason) || diskError(row?.errorMessage) ||
    (Array.isArray(row?.statusMessages) && row.statusMessages.some(m =>
      diskError(m?.title) || (Array.isArray(m?.messages) && m.messages.some(diskError))));
}

function checkSpace(job, signal, source, check, paused, confirmed, first) {
  if (!check && !confirmed) {
    if (!paused) delete job.spaceAlert;
    return;
  }
  if (check?.verdict === 'unknown' && paused && !confirmed && job.spaceAlert) return;
  const previous = job.spaceAlert;
  job.storage = check;
  job.spaceCheckedAt = Date.now();
  const low = check?.verdict === 'low';
  if (paused && (confirmed || previous === 'stopped')) job.spaceAlert = 'stopped';
  else if (paused && low) job.spaceAlert = 'suspected';
  else if (low) job.spaceAlert = 'risk';
  else if (check?.verdict === 'enough' || !paused) delete job.spaceAlert;
  if (!job.spaceAlert || previous === job.spaceAlert) return;
  // The download-start message already contains its initial estimate.
  if (job.spaceAlert === 'risk' && (first || previous)) return;
  const reason = { stopped:'Download wegen Speichermangel angehalten.',
    suspected:'Download pausiert. Speichermangel ist möglich, die Ursache ist unbestätigt.',
    risk:'Speicher wird während des Downloads knapp.' }[job.spaceAlert];
  signal('storage',source,job.id,{storage:check},[reason,spaceText(check,true)].filter(Boolean).join('\n'));
}

export function observe(item, arr, sab, signal) {
  if (!arr) {
    if (!sab?.queue || !Object.keys(item.jobs).length) return;
    arr = { queue:[], history:[] };
  }
  const source = item.media.type === 'tv' ? 'Sonarr' : 'Radarr';
  if (!Object.keys(item.jobs).length) {
    item.searchState = searchStatus(item, arr.commands);
    item.pendingRelease = arr.queue.some(row => !row.downloadId && matches(item,row,false));
    if (['queued','started'].includes(item.searchState)) signal('searching', source);
  }
  const queue = arr.queue.filter(row => matches(item, row));
  const rows = new Map(queue.map(r => [r.downloadId, r]));
  const history = arr.history.filter(row => matches(item, row)).sort((a,b) => Date.parse(a.date) - Date.parse(b.date));
  const episodes = episodeLabels(...queue, ...history);
  for (const row of history) {
    const id = row.downloadId;
    if (row.eventType === 'grabbed') signal('found', source, id, { episodes: episodes(id) }, undefined, Date.parse(row.date));
  }
  for (const id of new Set([...Object.keys(item.jobs), ...rows.keys()])) {
    const row = rows.get(id);
    const active = sab?.queue?.find(r => r.nzo_id === id);
    const slot = active || sab?.history?.find(r => r.nzo_id === id);
    if (!row && !slot) continue;
    if (row) signal('found', source, id, { episodes: episodes(id) });
    const from = slot ? 'SABnzbd' : source;
    let state = String(slot?.status || row?.status || '').toLowerCase();
    const tracked = String(row?.trackedDownloadState || '').toLowerCase();
    const job = item.jobs[id];
    if (active && sab.space.paused && (state === 'downloading' ||
        (state === 'queued' && (job.stage === 'downloading' || Number(active.percentage) > 0)))) state = 'paused';
    const storage = sab?.unavailable ? { verdict:'unknown' } : estimate(sab?.space,active,row);
    const diskFailure = reportsDiskError(row,slot);
    job.queueSource = from;
    job.queued = state === 'queued';
    job.importFailed = tracked === 'importfailed';
    if (['failed','warning'].includes(state) || ['importfailed','failed'].includes(tracked)) {
      if (diskFailure && job.stage !== 'imported') {
        job.spaceAlert = 'failed';
        if (job.stage !== 'failed') job.spaceCheckedAt = Date.now();
        signal('failed', from, id, {storage:storage || {verdict:'unknown'}}, 'Download oder Import wegen Speichermangel fehlgeschlagen.');
      } else signal('failed', from, id, {}, 'Download oder Import prüfen');
      continue;
    }
    if (['completed','verifying','extracting','repairing','moving'].includes(state) ||
        ['importpending','importing','imported'].includes(tracked)) {
      signal('downloaded', from, id);
      if (tracked === 'importing') signal('importing', source, id);
      if (tracked === 'imported') signal('imported', source, id);
    } else if (state === 'downloading') {
      const first = job.stage !== 'downloading';
      signal('downloading', from, id, { ...progress(row || {}, slot), storage });
      if (job.stage === 'downloading') checkSpace(job,signal,from,storage,false,false,first);
    } else if (['paused','queued'].includes(state)) {
      job.etaSeconds = null;
      job.paused = state === 'paused';
      if (job.queued && job.stage !== 'failed') delete job.spaceAlert;
      if (job.paused && ['found','downloading'].includes(job.stage)) {
        job.percent = progress(row || {},slot).percent ?? job.percent;
        const confirmed = diskFailure || (active && (sab.space.stopped || sab.space.newWarning));
        checkSpace(job,signal,from,storage,true,confirmed);
      }
    }
  }
  for (const row of history) {
    if (row.eventType === 'downloadFolderImported') signal('imported', source, row.downloadId,
      { episodes: episodes(row.downloadId) || item.jobs[row.downloadId]?.episodes }, undefined, Date.parse(row.date));
    if (row.eventType === 'downloadFailed') signal('failed', source, row.downloadId, {}, 'Download fehlgeschlagen', Date.parse(row.date));
  }
  for (const job of Object.values(item.jobs)) {
    job.inQueue = rows.has(job.id) || !!sab?.queue?.some(s => s.nzo_id === job.id);
    if (['downloaded','importing','imported'].includes(job.stage) || (job.stage === 'failed' && job.spaceAlert !== 'failed')) {
      delete job.spaceAlert;
      delete job.spaceCheckedAt;
      delete job.storage;
    }
  }
}
