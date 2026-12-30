import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.mjs';
import { sync } from '../lib/tracker.mjs';

function fixture(t, tv = false) {
  const store = new Store();
  t.after(() => store.db.close());
  const arr = tv ? 'Sonarr' : 'Radarr';
  for (const kind of ['Seerr',arr,'SABnzbd']) {
    store.save({ kind, url:'http://' + kind.toLowerCase() + '.invalid', key:'test', enabled:true });
  }
  const row = { id:73, type:tv ? 'tv' : 'movie', status:2, createdAt:'2026-01-01T10:00:00Z',
    media:{ title:'Test', tmdbId:45, externalServiceId:7, status:3 }, seasons:tv ? [{seasonNumber:2}] : [] };
  const state = { commands:[], queue:[], sab:[], movie:{ id:7, tmdbId:45, hasFile:false, monitored:true } };
  const transport = async (url, opts) => {
    assert.equal(opts.method || 'GET','GET');
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/api/v1/request') return Response.json({results:[row]});
    if (pathname === '/api/v3/command') return state.commands ? Response.json(state.commands) : new Response(null,{status:503});
    if (pathname === '/api/v3/queue') return Response.json({records:state.queue});
    if (pathname === '/api/v3/history') return Response.json({records:[]});
    if (pathname === '/api/v3/movie/7') return state.movie ? Response.json(state.movie) : new Response(null,{status:404});
    if (pathname === '/api') return Response.json({[searchParams.get('mode')]:{slots:state.sab}});
    return Response.json([]);
  };
  const read = () => store.state(false).requests[0];
  const poll = async () => { await sync(store,transport); return read(); };
  return { store, row, state, read, poll };
}

test('approved with no observed search distinguishes missing mapping, monitoring and source outages', async t => {
  const {store,row,state,read,poll} = fixture(t);
  delete row.media.externalServiceId;
  assert.match((await poll()).diagnosis.title,/Zuordnung zu Radarr fehlt/);
  row.media.externalServiceId = 7;
  await poll();
  state.movie.monitored = false;
  state.movie.path = 'private-path';
  const item = await poll();
  assert.equal(item.stage,'approved');
  assert.equal(item.diagnosis.title,'Überwachung ausgeschaltet');
  assert.doesNotMatch(JSON.stringify(item),/private-path/);
  store.mark('Radarr',{at:Date.now(),error:'private-response'});
  assert.equal(read().diagnosis.title,'Abruf fehlgeschlagen');
  assert.doesNotMatch(read().diagnosis.detail,/private-response/);
  store.mark('Radarr',{at:Date.now()-50000});
  assert.equal(read().diagnosis.title,'Stand veraltet');
  store.remove('Radarr');
  assert.equal(read().diagnosis.title,'Quelle fehlt');
});

test('no search evidence is not a failed search, and status hints do not change events', async t => {
  const {store,state,poll} = fixture(t);
  const first = await poll();
  const events = store.state(false).events;
  const command = { name:'MoviesSearch', body:{movieIds:[7]}, status:'failed', exception:'sensitive' };
  state.commands = [{...command,queued:'2025-12-30T12:00:00Z'}, {...command,body:{movieIds:[12]}}];
  const unknown = await poll();
  assert.equal(unknown.diagnosis.title,'Keine Suche erfasst');
  assert.equal(unknown.diagnosis.problem,false);
  assert.match(unknown.diagnosis.detail,/überwacht/);
  state.commands = null;
  assert.equal((await poll()).diagnosis.title,'Suchstatus unbekannt');
  state.commands = [{...command,queued:'2026-01-02T10:00:00Z'}];
  assert.equal((await poll()).diagnosis.title,'Letzte Suche fehlgeschlagen');
  state.commands = [];
  assert.equal((await poll()).diagnosis.problem,true);
  state.commands = [{...command,status:'completed',queued:'2026-01-02T12:00:00Z'}];
  const next = await poll();
  assert.equal(next.diagnosis.title,'Letzte Suche beendet');
  assert.equal(next.updated,first.updated);
  assert.deepEqual(store.state(false).events,events);
  assert.doesNotMatch(JSON.stringify(store.request(73)),/sensitive|movieIds|diagnosis/);
  state.commands = [{...command,status:'started'}];
  assert.equal((await poll()).diagnosis.title,'Suche läuft');
  state.commands = [];
  assert.equal((await poll()).diagnosis.title,'Keine aktive Suche');
});

test('Radarr return codes and mismatched movie IDs cannot prove a missing release', async t => {
  for (const [movie,title] of [[null,'Film nicht gefunden'],[{id:7,tmdbId:56},'Film-IDs stimmen nicht überein']]) {
    const {state,poll} = fixture(t);
    state.movie = movie;
    await poll();
    assert.equal((await poll()).diagnosis.title,title);
  }
});

test('Sonarr diagnostics respect the requested season and detect a pending release without a download ID', async t => {
  const {state,poll} = fixture(t,true);
  const body = {seriesId:7,seasonNumber:1};
  state.commands = [{name:'SeasonSearch',status:'queued',body}];
  assert.equal((await poll()).diagnosis.title,'Keine Suche erfasst');
  body.seasonNumber = 2;
  assert.equal((await poll()).diagnosis.title,'Suche vorgemerkt');
  state.commands = [];
  state.queue = [{seriesId:7,episode:{seasonNumber:2}}];
  const item = await poll();
  assert.equal(item.diagnosis.source,'Sonarr');
  assert.match(item.diagnosis.detail,/Download-ID/);
  assert.deepEqual(item.jobs,{});
});

test('waiting and paused downloads give way to live progress and import evidence', async t => {
  const {state,poll} = fixture(t);
  const job = {movieId:7,downloadId:'q1',status:'queued'};
  state.queue = [job];
  assert.equal((await poll()).diagnosis.title,'Download vorgemerkt');
  state.sab = [{nzo_id:'q1',status:'Paused'}];
  const paused = await poll();
  assert.equal(paused.diagnosis.title,'Download pausiert');
  assert.equal(paused.diagnosis.source,'SABnzbd');
  state.sab[0].status = 'Downloading';
  assert.equal((await poll()).diagnosis,undefined);
  state.sab = [];
  job.status = 'completed';
  assert.equal((await poll()).diagnosis.title,'Import steht aus');
  job.trackedDownloadState = 'importFailed';
  assert.equal((await poll()).diagnosis.title,'Import fehlgeschlagen');
  job.trackedDownloadState = 'imported';
  assert.equal((await poll()).diagnosis,undefined);
});
