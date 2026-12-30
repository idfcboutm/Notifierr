import { read, snapshot, observe, observedImport, priorImport, canCheckLibrary, requestSpace } from './sources.mjs';
import { spaceText } from './storage.mjs';
import { Invalid, sources } from './config.mjs';
import { episodeScope, readSchedule } from './episodes.mjs';

export const stages = ['requested', 'approved', 'searching', 'found', 'downloading', 'downloaded', 'importing', 'imported', 'ready'];

export function createItem(row, title) {
  const media = row.media;
  return {
    id: row.id, created: Date.parse(row.createdAt) || Date.now(),
    media: {
      title: title || media.title || media.name || `${row.type === 'tv' ? 'Serie' : 'Film'} #${media.tmdbId || row.id}`,
      tmdbId: media.tmdbId, tvdbId: media.tvdbId, is4k: !!row.is4k, type: row.type || media.mediaType,
      seasons: (row.seasons || []).map(s => s.seasonNumber).filter(Number.isInteger)
    },
    jobs: {}, seen: [], closed: false
  };
}

export function record(store, item, { silent = false, at = Date.now() } = {}) {
  return (type, source, id, metrics = {}, detail, occurredAt) => {
    // A disk warning is independent of the download lifecycle and progress buckets.
    if (type === 'storage') {
      const job = item.jobs[id];
      store.emit(item, type, source, { at, silent, detail, storage:metrics.storage,
        download:{ id, percent:job.percent, episodes:job.episodes } });
      return;
    }
    if (type === 'ready' && item.media.type === 'tv') {
      const scope = episodeScope(item, at);
      if (scope?.summary.future) {
        const { aired, total } = scope.summary;
        if (!aired) return;
        // Keep tracking an ongoing request. Send once for each distinct set
        // of episodes, even if Jellyfin and Seerr confirm it concurrently.
        const key = 'aired:' + scope.key;
        if (item.currentReady?.key === scope.key) return;
        item.currentReady = { key:scope.key, at, source };
        if (item.seen.includes(key)) return;
        item.seen.push(key);
        item.updated = at;
        store.emit(item, type, source, { at, silent,
          detail:`Alle ${aired} bisher erschienenen Folgen sind abspielbereit. ${total} Folgen geplant.` });
        return;
      }
    }
    const key = JSON.stringify([type, id]);
    let job;
    if (id) {
      if (typeof id !== 'string' || Object.hasOwn(Object.prototype, id)) return;
      job = item.jobs[id] ??= { id };
      if (type !== 'failed' && stages.indexOf(job.stage) > stages.indexOf(type)) return;
      if (type === 'failed' && job.stage === 'imported') return;
      if (item.seen.includes(key) && type !== 'downloading') return;
      if (job.stage === 'failed' && type === 'downloading' && item.seen.includes(key)) return;
      Object.assign(job, metrics, { stage: type, paused: false, updated: at });
      if (type !== 'downloading') {
        job.etaSeconds = null;
        job.percent = type === 'failed' || type === 'found' ? null : 100;
      }
    }
    const repeated = item.seen.includes(key);
    if (repeated && type !== 'downloading') return;
    if (repeated) {
      const bucket = Math.min(3, Math.floor((job.percent || 0) / 25));
      if (bucket <= job.bucket) return;
      job.bucket = bucket;
      type = 'progress';
    } else {
      item.seen.push(key);
      if (type === 'downloading') job.bucket = Math.min(3, Math.floor((job.percent || 0) / 25));
    }
    const download = job && { id, percent: job.percent, etaSeconds: job.etaSeconds, episodes: job.episodes };
    item.updated = at;
    item.stage = type === 'progress' ? 'downloading' : type;
    item.closed = ['ready', 'declined'].includes(type) || (type === 'failed' && !id);
    if (item.closed && silent && source === 'Seerr') item.initialClose = true;
    if (silent && type === 'imported') item.initialImport = true;
    const storage = ['requested','downloading','failed'].includes(type) ? metrics.storage : undefined;
    store.emit(item, type, source, { at, download, detail:detail || spaceText(storage), storage, silent, occurredAt });
  };
}

function availability(row, info, item, at = Date.now()) {
  const { media } = item;
  const scope = episodeScope(item,at);
  const key = media.is4k ? 'status4k' : 'status';
  const quality = media.is4k ? ' in 4K' : '';
  if (scope?.summary.future && !scope.summary.aired) {
    return { ready:false, detail:'Für diese Anfrage ist noch keine Folge als erschienen bestätigt.' };
  }
  const confirmed = { ready:true, detail:scope?.summary.future ?
    `Seerr bestätigt die bisher erschienenen Folgen${quality}.` : `Seerr bestätigt die Verfügbarkeit${quality}.` };
  if (row.media[key] === 5 || info?.[key] === 5) return confirmed;
  if (media.type === 'tv' && media.seasons.length) {
    const seasons = [info?.seasons, row.media.seasons].filter(Array.isArray).flat();
    const requested = scope ? scope.seasons.filter(s=>s.due.length).map(s=>s.season) : media.seasons;
    const missing = requested.filter(n => !seasons.some(s => s?.seasonNumber === n && s[key] === 5));
    if (!missing.length) return confirmed;
    const label = missing.length === 1 ? 'Staffel' : 'Staffeln';
    return { ready:false, detail:`Seerr hat ${label} ${missing.join(', ')}${quality} noch nicht vollständig bestätigt.` };
  }
  const status = info?.[key] ?? row.media[key];
  const text = { 2:'ausstehend', 3:'in Bearbeitung', 4:'teilweise verfügbar' }[status];
  return { ready:false, detail:text ? `Seerr meldet den Titel${quality} als „${text}“.` :
    `Seerr hat die Verfügbarkeit${quality} noch nicht bestätigt.` };
}

const titlePath = row => (row.type === 'tv' ? 'tv/' : 'movie/') + row.media.tmdbId;

function updateCounts(item, info) {
  if (item.media.type !== 'tv' || !Array.isArray(info?.seasons)) return;
  for (const season of info.seasons) {
    if (!item.media.seasons.includes(season?.seasonNumber) || !Number.isInteger(season.episodeCount) ||
        season.episodeCount <= 0) continue;
    item.episodeCounts ??= {};
    item.episodeCounts[season.seasonNumber] = season.episodeCount;
  }
}

// An import in Radarr history can outlive the file. Only compare matching IDs.
async function movieFile(item, radarr, transport) {
  if (!radarr?.enabled || !Number.isSafeInteger(item.external) || item.external <= 0 ||
      !Number.isSafeInteger(item.media.tmdbId)) return;
  let movie;
  try { movie = await read(radarr, 'movie/' + item.external, transport); }
  catch (error) { return { state:error.status === 404 ? 'notFound' : 'unreachable' }; }
  if (movie.id !== item.external || movie.tmdbId !== item.media.tmdbId) return { state:'mismatch' };
  return {
    state:movie.hasFile === true ? 'present' : movie.hasFile === false ? 'missing' : 'unknown',
    monitored:typeof movie.monitored === 'boolean' ? movie.monitored : undefined
  };
}

function captureEvidence(item, evidence) {
  if (!evidence || evidence.external !== item.external || evidence.tmdbId !== item.media.tmdbId) return;
  if (evidence.schedule) item.schedule = evidence.schedule;
  if (evidence.file) item.movieFile = { ...evidence.file, at:evidence.at };
  if (evidence.priorImport && !observedImport(item)) item.priorImport = evidence.priorImport;
  item.evidenceAt = evidence.at;
}

// A manual check only reads the selected request. It bypasses the scheduled
// metadata interval and never starts a scan, modifies Seerr or advances the cursor.
export async function recheckSeerr(store, id, transport) {
  const seerr = store.config('Seerr');
  if (!seerr?.enabled) throw new Invalid('Seerr ist nicht aktiviert.');
  const item = Number.isSafeInteger(id) && id > 0 && store.request(id);
  if (!item || !canCheckLibrary(item)) {
    throw new Invalid('Keine offene Anfrage mit Import gefunden.');
  }
  const { media } = item;
  const get = path => read(seerr, path, transport).catch(error => {
    if (error.status === 404) throw new Invalid(path.startsWith('request/') ?
      'Seerr findet diese Anfrage nicht mehr.' : 'Seerr findet die Titeldaten nicht.');
    if (error.status === 429 || error.status >= 500) {
      throw new Invalid(`Seerr ist derzeit nicht verfügbar (HTTP ${error.status}). Bitte später erneut prüfen.`);
    }
    throw error;
  });
  const row = await get('request/' + id);
  if (row.id !== id || !row.media || row.type !== media.type || !!row.is4k !== media.is4k ||
      (media.tmdbId != null && row.media.tmdbId !== media.tmdbId)) {
    throw new Invalid('Die Seerr-Antwort passt nicht zu dieser Anfrage.');
  }
  const key = media.is4k ? 'status4k' : 'status';
  if (![2,5].includes(row.status) || [6,7].includes(row.media[key])) {
    throw new Invalid('Anfragestatus in Seerr prüfen. Die Anfrage ist nicht mehr freigegeben.');
  }
  let info;
  const tmdb = row.media.tmdbId;
  if (!availability(row, null, item).ready && Number.isSafeInteger(tmdb) && tmdb > 0) {
    info = await get(titlePath(row));
    if ((info.id != null && info.id !== tmdb) || (info.mediaInfo?.tmdbId != null && info.mediaInfo.tmdbId !== tmdb)) {
      throw new Invalid('Die Seerr-Titeldaten passen nicht zur Anfrage.');
    }
  }
  // A background poll or Jellyfin may have confirmed this title during either read.
  return store.transact(() => {
    const current = store.request(id);
    if (!current || current.created !== item.created || JSON.stringify(seerr) !== JSON.stringify(store.config('Seerr'))) {
      throw new Invalid('Quelle oder Anfrage wurde geändert. Bitte erneut prüfen.');
    }
    if (current.closed) {
      if (current.stage === 'ready') return { ready:true, detail:'Inzwischen als abspielbereit bestätigt.' };
      throw new Invalid('Diese Anfrage ist nicht mehr offen.');
    }
    const at = Date.now();
    updateCounts(current,info);
    const result = availability(row, info?.mediaInfo, current, at);
    if (media.type === 'movie') {
      const idKey = media.is4k ? 'jellyfinMediaId4k' : 'jellyfinMediaId';
      current.seerrLinked = !!(row.media[idKey] || info?.mediaInfo?.[idKey]);
    }
    current.seerrCheck = { ...result, at };
    if (result.ready) record(store, current, { at })('ready', 'Seerr');
    store.put(current);
    return current.seerrCheck;
  });
}

export function ingest(store, rows, snapshots, details, baseline = false, now = Date.now()) {
  const known = new Map(store.requests().map(i => [i.id, i]));
  for (const row of rows.toReversed()) {
    const old = known.get(row.id);
    if (old?.closed) continue;
    const detail = details.get(row.id);
    const info = detail?.mediaInfo?.tmdbId && detail.mediaInfo.tmdbId !== row.media.tmdbId ? undefined : detail;
    const item = old || createItem(row, info?.title || info?.name);
    if (row.media[row.is4k ? 'status4k' : 'status'] === 7) {
      store.put({ ...item, closed:true });
      continue;
    }
    if (row.lookedUp) item.lastLookup = now;
    // Keep artwork out of the media object sent to webhook destinations.
    const posterPath = info?.posterPath || row.media.posterPath;
    if (typeof posterPath === 'string') item.posterPath = posterPath;
    const idKey = row.is4k ? 'jellyfinMediaId4k' : 'jellyfinMediaId';
    item.jellyfinId = row.media[idKey] || info?.mediaInfo?.[idKey] || item.jellyfinId;
    item.media.tvdbId ??= row.media.tvdbId || info?.mediaInfo?.tvdbId;
    updateCounts(item,info);
    if (info?.title || info?.name) item.media.title = info.title || info.name;
    if (info?.title || info?.name || row.media.title || row.media.name) item.named = true;
    const external = row.media[row.is4k ? 'externalServiceId4k' : 'externalServiceId'] ??
      info?.mediaInfo?.[row.is4k ? 'externalServiceId4k' : 'externalServiceId'] ?? item.external;
    if (item.external !== external) {
      item.external = external;
      delete item.schedule;
      delete item.movieFile;
      delete item.lastSearch;
      delete item.searchState;
      delete item.pendingRelease;
      delete item.priorImport;
      delete item.evidenceAt;
    }
    const signal = record(store, item, { silent: baseline, at: now });
    if (!old) record(store, item, { silent: baseline, at: item.created })('requested', 'Seerr', undefined,
      { storage:requestSpace(item,snapshots) });
    if (row.status === 3) signal('declined', 'Seerr');
    if (row.status === 4) signal('failed', 'Seerr', null, {}, 'Anfrage fehlgeschlagen');
    if (row.status === 2 || row.status === 5) {
      signal('approved', 'Seerr');
      const arr = item.media.type === 'tv' ? snapshots.Sonarr : snapshots.Radarr;
      observe(item, arr, snapshots.SABnzbd, signal);
      captureEvidence(item, snapshots.evidence?.get(item.id));
      if (observedImport(item)) delete item.priorImport;
      const result = availability(row, info?.mediaInfo, item, now);
      if (result.ready) signal('ready', 'Seerr');
      else if (item.media.type === 'movie') {
        item.seerrStatus = result.detail;
        if (row.media[idKey] || info?.mediaInfo || item.seerrLinked == null) {
          item.seerrLinked = !!(row.media[idKey] || info?.mediaInfo?.[idKey]);
        }
      }
    }
    store.put(item);
  }
}

// Seerr is the request authority. No changes to its existing webhook are needed.
export async function sync(store, transport) {
  const pollingSources = () => store.settings().filter(c => c.enabled && sources.includes(c.kind) && c.kind !== 'Jellyfin');
  const configs = pollingSources();
  const seerr = configs.find(c => c.kind === 'Seerr');
  if (!seerr) return;
  const stamp = JSON.stringify(configs);
  const known = store.requests();
  const active = known.filter(i => !i.closed);
  const previous = store.sync();
  const last = previous.cursor;
  const states = {}, snapshots = {};
  await Promise.all(configs.map(async c => {
    const at = Date.now();
    try {
      snapshots[c.kind] = await snapshot(c, transport, previous.SABnzbd?.space);
      const warning = snapshots[c.kind].commands === null ? 'Suchbefehle nicht abrufbar' : undefined;
      states[c.kind] = { at, warning };
      if (c.kind === 'SABnzbd') states[c.kind].space = snapshots.SABnzbd.space;
    } catch (e) {
      states[c.kind] = { at, error: e instanceof Invalid ? e.message : 'Abruf fehlgeschlagen' };
      if (c.kind === 'SABnzbd') snapshots.SABnzbd = { unavailable:true };
    }
  }));
  const rows = snapshots.Seerr;
  const details = new Map();
  const missing = [];
  if (rows) {
    const ids = new Set(rows.map(r => r.id));
    // Catch up after downtime without replaying older completed requests.
    if (last) {
      let page = rows.slice();
      try {
        while (page.length === 50 && page.every(r => r.id > last.high)) {
          const path = `request?take=50&skip=${rows.length}&sort=added&sortDirection=desc`;
          page = (await read(seerr, path, transport)).results;
          const unseen = page.filter(r => !ids.has(r.id));
          if (!unseen.length) break;
          for (const row of unseen) {
            rows.push(row);
            ids.add(row.id);
          }
        }
      } catch {
        states.Seerr.error = 'Weitere Anfragen nicht abrufbar. Neuer Versuch folgt.';
      }
    }
    const previous = new Map(known.map(i => [i.id, i]));
    const work = active.filter(i => !ids.has(i.id)).map(i => async () => {
      try { rows.push(await read(seerr, 'request/' + i.id, transport)); }
      catch (e) {
        if (e.status === 404) missing.push(i);
        else states.Seerr.warning = 'Ältere Anfragen teilweise nicht abrufbar';
      }
    });
    const batch = async tasks => {
      for (let i = 0; i < tasks.length; i += 5) await Promise.all(tasks.slice(i, i + 5).map(fn => fn()));
    };
    await batch(work);
    const valid = rows.every(r => Number.isSafeInteger(r?.id) && r.media && Number.isInteger(r.status));
    if (!valid) states.Seerr.error = 'Unvollständige Anfragedaten';
    else {
      const lookups = rows.filter(r => {
        const old = previous.get(r.id);
        const partial = r.type === 'tv' && r.media[r.is4k ? 'status4k' : 'status'] === 4;
        const imported = old && canCheckLibrary(old);
        return !old?.closed && (partial || imported || (!old?.named && !r.media.title && !r.media.name)) &&
          Number.isInteger(r.media.tmdbId) && (!old?.lastLookup || Date.now() - old.lastLookup >= 60000);
      });
      await batch(lookups.map(r => async () => {
        try {
          const info = await read(seerr, titlePath(r), transport);
          details.set(r.id, info);
        } catch { states.Seerr.warning = 'Titel oder Staffelstatus teilweise nicht abrufbar'; }
      }));
      for (const r of lookups) r.lookedUp = true;
      const radarr = configs.find(c => c.kind === 'Radarr');
      const sonarr = configs.find(c => c.kind === 'Sonarr');
      snapshots.evidence = new Map();
      const approved = new Set(rows.filter(r => [2,5].includes(r.status)).map(r => r.id));
      const due = active.filter(item => {
        if (!approved.has(item.id)) return false;
        const service = item.media.type === 'tv' ? sonarr : radarr;
        const canRecover = service && Number.isSafeInteger(item.external) && item.external > 0;
        const oldSchedule = item.schedule && !item.schedule.sonarrSeasons;
        return (canRecover || observedImport(item)) &&
          (oldSchedule || !item.evidenceAt || Date.now() - item.evidenceAt >= 60000);
      });
      await batch(due.map(item => async () => {
        const evidence = { tmdbId:item.media.tmdbId, external:item.external, at:Date.now() };
        if (item.media.type === 'tv') {
          const info = details.get(item.id);
          if (!info?.mediaInfo?.tmdbId || info.mediaInfo.tmdbId === item.media.tmdbId) updateCounts(item,info);
          evidence.schedule = await readSchedule(item,sonarr,seerr,transport);
        } else evidence.file = await movieFile(item,radarr,transport);
        if (!observedImport(item) && !item.priorImport && evidence.file?.state !== 'mismatch') {
          evidence.priorImport = await priorImport(item,item.media.type === 'tv' ? sonarr : radarr,transport);
        }
        snapshots.evidence.set(item.id,evidence);
      }));
    }
  }
  if (stamp !== JSON.stringify(pollingSources())) return;
  store.transact(() => {
    for (const [kind, state] of Object.entries(states)) store.mark(kind, state);
    if (rows && !states.Seerr.error) {
      const activeIds = new Set(active.map(i => i.id));
      const live = rows.filter(r => !last || r.id > last.high || activeIds.has(r.id));
      ingest(store, live, snapshots, details, !last);
      for (const { id } of missing) {
        const item = store.request(id);
        if (item && !item.closed) store.put({ ...item, closed:true });
      }
      store.mark('cursor', { high: Math.max(last?.high || 0, ...rows.map(r => r.id)), at: Date.now() });
      store.prune();
    }
  });
}
