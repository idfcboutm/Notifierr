import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { configure, Invalid, labels, publicConfig, sources } from './config.mjs';
import { episodeScope } from './episodes.mjs';
import { hasFiles } from './sources.mjs';
import { diagnosis } from './diagnosis.mjs';

// Derive the visible state on read so requests saved by older versions also benefit.
function visibleRequest({ seen, posterPath, schedule, currentReady, ...item }) {
  const scope = episodeScope({ ...item, schedule });
  if (scope) {
    item.episodes = scope.summary;
    const differences = scope.differences;
    if (differences.length) item.seasonDifferences = differences;
    if (!item.closed && scope.summary.future && currentReady?.key === scope.key) {
      return { ...item, stage:'ready', throughToday:true, updated:currentReady.at, confirmedBy:currentReady.source };
    }
  }
  const jobs = Object.values(item.jobs);
  if (!item.closed && ['approved','searching','found'].includes(item.stage) && !jobs.some(j=>j.inQueue)) {
    if (item.priorImport) return { ...item, stage:'imported', reconciled:true };
    if (hasFiles({ ...item, schedule })) return { ...item, stage:'file', reconciled:true };
  }
  if (item.closed || !jobs.length) return item;
  const movie = item.media.type === 'movie';
  const pending = jobs.filter(j => j.stage !== 'imported' && j.stage !== 'failed');
  // Movie releases are alternative attempts. Episodes can still be downloading
  // when another part of the same season has already been imported.
  const imported = jobs.findLast(j => j.stage === 'imported');
  const active = pending.filter(j => j.inQueue);
  const candidates = active.length ? active : pending;
  const downloading = candidates.findLast(j => j.stage === 'downloading' && !j.paused);
  const latest = jobs.at(-1);
  const job = (movie && imported) || (!active.length && movie && latest.stage === 'failed' && latest) ||
    downloading || candidates.at(-1) || latest;
  return { ...item, stage: job.stage, currentJobId: job.id };
}

export class Store {
  constructor(file = ':memory:') {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS settings(id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS requests(id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, id TEXT UNIQUE, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS deliveries(
        seq INTEGER PRIMARY KEY, event TEXT REFERENCES events(id) ON DELETE CASCADE,
        target TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER DEFAULT 0,
        due INTEGER DEFAULT 0, error TEXT, UNIQUE(event,target)
      );
      CREATE INDEX IF NOT EXISTS pending ON deliveries(status,due);
      CREATE TABLE IF NOT EXISTS sync(id TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    // Existing failure subscribers receive disk alerts. A later opt-out survives restarts.
    if (this.db.prepare('PRAGMA user_version').get().user_version === 0) this.transact(() => {
      const update = this.db.prepare('UPDATE settings SET value=? WHERE id=?');
      for (const target of this.settings()) {
        if (target.events?.includes('failed') && !target.events.includes('storage')) {
          target.events.push('storage');
          update.run(JSON.stringify(target),target.id);
        }
      }
      this.db.exec('PRAGMA user_version = 1');
    });
  }
  transact(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  settings() {
    return this.db.prepare('SELECT value FROM settings').all().map(row => JSON.parse(row.value));
  }
  config(id) {
    const row = this.db.prepare('SELECT value FROM settings WHERE id=?').get(id);
    return row && JSON.parse(row.value);
  }
  cancel(id) {
    this.db.prepare("UPDATE deliveries SET status='cancelled' WHERE target=? AND status='pending'").run(id);
  }
  save(input) {
    const existing = this.config(input.id || input.kind);
    if (input.id && !existing) throw new Invalid('Der Eintrag existiert nicht mehr.');
    const config = configure(input, existing);
    if (existing?.kind === 'Seerr' && existing.url !== config.url) {
      throw new Invalid('Zum Serverwechsel zuerst Seerr entfernen. Der bisherige Verlauf wird gelöscht.');
    }
    this.transact(() => {
      if (existing && JSON.stringify(config) !== JSON.stringify(existing)) this.cancel(config.id);
      this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(config.id, JSON.stringify(config));
      if (config.kind === 'Jellyfin' && config.enabled && (!existing?.enabled || config.url !== existing.url)) {
        this.mark('libraryStart', Date.now());
      }
      this.db.prepare('DELETE FROM sync WHERE id=?').run(config.id);
    });
    return config.id;
  }
  remove(id) {
    this.transact(() => {
      this.cancel(id);
      this.db.prepare('DELETE FROM settings WHERE id=?').run(id);
      this.db.prepare('DELETE FROM sync WHERE id=?').run(id);
      if (id === 'Seerr') this.db.exec('DELETE FROM requests; DELETE FROM events; DELETE FROM sync;');
    });
  }
  request(id) {
    const row = this.db.prepare('SELECT value FROM requests WHERE id=?').get(id);
    return row && JSON.parse(row.value);
  }
  requests() {
    return this.db.prepare('SELECT value FROM requests ORDER BY id DESC').all().map(r => JSON.parse(r.value));
  }
  put(item) {
    this.db.prepare('INSERT OR REPLACE INTO requests VALUES(?,?)').run(item.id, JSON.stringify(item));
  }
  mark(id, value) {
    this.db.prepare('INSERT OR REPLACE INTO sync VALUES(?,?)').run(id, JSON.stringify(value));
  }
  sync() {
    return Object.fromEntries(this.db.prepare('SELECT * FROM sync').all().map(r => [r.id, JSON.parse(r.value)]));
  }
  emit(item, type, source, { at = Date.now(), download, detail, storage, silent = false, occurredAt } = {}) {
    const event = {
      id: randomUUID(), at: new Date(at).toISOString(), type, label: labels[type], source,
      requestId: item.id, media: item.media,
      ...(silent ? { initialSync: true } : {}),
      ...(Number.isFinite(occurredAt) ? { occurredAt: new Date(occurredAt).toISOString() } : {}),
      ...(storage ? { storage } : {}),
      ...(download ? { download } : {}), ...(detail ? { detail } : {})
    };
    this.db.prepare('INSERT INTO events(id,body) VALUES(?,?)').run(event.id, JSON.stringify(event));
    if (!silent) {
      const add = this.db.prepare("INSERT INTO deliveries(event,target,name,status) VALUES(?,?,?,'pending')");
      for (const target of this.settings()) {
        const storageFailure = type === 'failed' && storage && target.events?.includes('storage');
        if (target.enabled && (target.events?.includes(type) || storageFailure)) add.run(event.id, target.id, target.name);
      }
    }
    return event;
  }
  pending(now) {
    return this.db.prepare(`SELECT d.*, e.body FROM deliveries d JOIN events e ON d.event=e.id
      WHERE status='pending' AND due<=? AND NOT EXISTS
        (SELECT 1 FROM deliveries p WHERE p.target=d.target AND p.seq<d.seq AND p.status='pending')
      ORDER BY d.seq LIMIT 12`).all(now);
  }
  finish(row, status, due, error) {
    this.db.prepare(`UPDATE deliveries SET status=?, attempts=attempts+1, due=?, error=?
      WHERE seq=? AND event=? AND status='pending'`).run(status, due, error, row.seq, row.event);
  }
  state(demo) {
    const events = this.db.prepare('SELECT body FROM events ORDER BY seq DESC LIMIT 300').all()
      .map(row => ({ ...JSON.parse(row.body), deliveries: [] }));
    const byId = new Map(events.map(e => [e.id, e]));
    const deliveries = this.db.prepare(`SELECT event,target,name,status,attempts,error FROM deliveries
      WHERE event IN (SELECT id FROM events ORDER BY seq DESC LIMIT 300) ORDER BY seq`).all();
    for (const { event, ...delivery } of deliveries) byId.get(event)?.deliveries.push(delivery);
    const all = this.requests();
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const recent = all.filter(item => item.closed && item.updated >= cutoff &&
      ['ready','failed','declined'].includes(item.stage) && !item.initialClose);
    const sync = this.sync(), configs = this.settings().map(publicConfig);
    const requests = all.filter(item => !item.closed).map(visibleRequest);
    if (!demo) for (const item of requests) item.diagnosis = diagnosis(item,configs,sync);
    return {
      demo, labels, sources, sync, configs, requests,
      recent: recent.map(visibleRequest),
      events
    };
  }
  prune() {
    this.db.exec(`DELETE FROM events WHERE seq NOT IN (SELECT seq FROM events ORDER BY seq DESC LIMIT 5000)
      AND id NOT IN (SELECT event FROM deliveries WHERE status='pending');
      DELETE FROM requests WHERE json_extract(value,'$.closed')=1
      AND id NOT IN (SELECT id FROM requests ORDER BY id DESC LIMIT 500);`);
  }
}
