import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.mjs';
import { sync, ingest } from '../lib/tracker.mjs';
import { seconds } from '../lib/sources.mjs';
import { eventNames, sources } from '../lib/config.mjs';
import { deliver } from '../lib/delivery.mjs';

const movie = (id = 1, status = 1) => ({
  id, createdAt: '2026-04-04T20:00:00Z', type:'movie', status,
  media: { tmdbId:123, externalServiceId:17, status:3 }
});
const first = '2026-04-04T20:15:00Z';
const history = { movieId:17, eventType:'grabbed', downloadId:'job-5', date:first };
const types = store => store.state(false).events.map(e => e.type).reverse();

test('one imported movie supersedes stale attempts until Seerr confirms availability', () => {
  const store = new Store();
  store.save({ kind:'Telegram', token:'1:fake', chat:'-100', events:eventNames, enabled:true });
  const row = movie(81,2);
  const importedAt = '2026-04-04T20:45:00Z';
  const now = Date.parse('2026-04-05T11:49:00Z');
  const Radarr = { queue:[], history:[
    ...['failed','obsolete','success'].map(downloadId=>({...history,downloadId})),
    {...history,downloadId:'failed',eventType:'downloadFailed',date:'2026-04-04T20:16:00Z'},
    {...history,downloadId:'success',eventType:'downloadFolderImported',date:importedAt}
  ] };
  ingest(store,[row],{Radarr},new Map(),true,now);
  const { requests:[item], events } = store.state(false);
  assert.equal(item.stage,'imported');
  assert.equal(item.currentJobId,'success');
  assert.equal(Object.keys(item.jobs).length,3);
  assert.equal(Date.parse(events[0].occurredAt),Date.parse(importedAt));
  assert.equal(Date.parse(events[0].at),now);
  assert.ok(events.every(e=>e.initialSync && !e.deliveries.length));
  assert.equal(events.length,7);
  // Previously saved requests may have an obsolete top-level stage.
  const saved = store.requests()[0];
  for (const job of Object.values(saved.jobs)) delete job.inQueue;
  store.put({...saved,stage:'found'});
  assert.equal(store.state(false).requests[0].stage,'imported');
  ingest(store,[row],{Radarr},new Map());
  assert.equal(store.state(false).events.length,7);
  row.media.status = 5;
  ingest(store,[row],{Radarr},new Map());
  assert.equal(store.state(false).requests.length,0);
  assert.equal(store.state(false).events[0].type,'ready');
  assert.equal(store.state(false).events[0].deliveries.length,1);
});

test('a live retry takes priority over an old download, and a TV import does not hide another episode', () => {
  for (const type of ['movie','tv']) {
    const store = new Store();
    const row = { ...movie(1,2),type };
    const job = type === 'movie' ? {movieId:17} : {seriesId:17};
    const arr = {history:[],queue:[{...job,downloadId:'stale',status:'downloading'}]};
    const poll = () => ingest(store,[row],{Radarr:arr,Sonarr:arr},new Map());
    poll();
    arr.queue = [{...job,downloadId:'live',status:'downloading',size:100,sizeleft:70}];
    poll();
    assert.equal(store.state(false).requests[0].currentJobId,'live');
    arr.history = [{...job,downloadId:'stale',eventType:'downloadFolderImported'}];
    poll();
    assert.equal(store.state(false).requests[0].stage,type === 'movie' ? 'imported' : 'downloading');
  }
});

function fixture() {
  const store = new Store();
  for (const kind of sources) store.save({ kind, url:'http://' + kind.toLowerCase() + '.invalid', key:'key', enabled:true });
  store.save({ kind:'Telegram', token:'1:fake', chat:'-100', events:eventNames, enabled:true });
  const state = { rows:[], queue:[], history:[], commands:[], sab:[], done:[], older:{} };
  const request = async (path, opts) => {
    const url = new URL(path);
    assert.equal(opts.redirect,'error');
    if (url.hostname === 'sabnzbd.invalid') {
      assert.equal(url.searchParams.get('apikey'),'key');
      const mode = url.searchParams.get('mode');
      return Response.json({ [mode]:{ slots:mode === 'queue' ? state.sab : state.done } });
    }
    assert.equal(opts.headers['X-Api-Key'],'key');
    if (url.pathname === '/api/v1/request') {
      const skip = Number(url.searchParams.get('skip'));
      return Response.json({ results:state.rows.slice(skip,skip+50) });
    }
    if (url.pathname === '/api/v1/movie/123') return Response.json({ title:'Beispiel' });
    if (url.pathname.startsWith('/api/v1/request/')) {
      const row = state.older[url.pathname.split('/').at(-1)];
      return row ? Response.json(row) : new Response(null,{status:404});
    }
    if (url.pathname === '/api/v3/command') return Response.json(state.commands);
    if (url.pathname === '/api/v3/queue') return Response.json({ records:state.queue });
    if (url.pathname === '/api/v3/history') return Response.json({ records:state.history });
    throw new Error('unknown');
  };
  return { store, state, poll:()=>sync(store,request) };
}

test('complete request through SAB, import and separate availability, replays are idempotent', async () => {
  const {store,state,poll} = fixture();
  await poll();
  const row = movie();
  state.rows = [row];
  await poll();
  row.status = 2;
  state.commands = [{name:'MoviesSearch', status:'started',body:{movieIds:[17]}}];
  await poll();
  state.commands = [];
  state.history = [history];
  state.queue = [{ movieId:17, downloadId:'job-5', status:'downloading', size:1000, sizeleft:910, timeleft:'00:14:00' }];
  state.sab = [{nzo_id:'job-5', status:'Downloading', percentage:'17', timeleft:'0:08:00'}];
  await poll();
  assert.equal(store.requests()[0].jobs['job-5'].etaSeconds,480);
  assert.equal(store.requests()[0].jobs['job-5'].percent,17);
  state.sab[0].percentage = '31';
  await poll();
  state.sab[0].percentage = '34';
  await poll();
  assert.equal(store.requests()[0].jobs['job-5'].percent,34);
  state.sab = []; state.done = [{nzo_id:'job-5',status:'Completed'}];
  state.queue[0].trackedDownloadState = 'importing';
  await poll();
  state.queue = [];
  state.history.unshift({...history,eventType:'downloadFolderImported'});
  await poll();
  await poll();
  assert.equal(store.requests()[0].stage,'imported');
  assert.equal(store.state(false).requests.length,1);
  row.media.status = 5;
  await poll();
  await poll();
  assert.deepEqual(types(store),['requested','approved','searching','found','downloading','progress','downloaded','importing','imported','ready']);
  assert.equal(store.state(false).requests.length,0);
  assert.equal(store.state(false).events[0].media.title,'Beispiel');
  assert.ok(store.state(false).events.every(e => e.deliveries.length === 1));
  assert.equal(store.sync().Seerr.error,undefined);
});

test('first sync silent, older open requests still followed and missing requests archived', async () => {
  const {store,state,poll} = fixture();
  state.rows = [movie(2),movie(1)];
  await poll();
  assert.equal(await deliver(store, { demo:true }),0);
  state.older[1] = { ...movie(1,2),media:{...movie().media,status:5} };
  state.rows = [movie(3)];
  await poll();
  assert.deepEqual(store.state(false).requests.map(r=>r.id),[3]);
  assert.equal(store.state(false).events.filter(e => e.deliveries.length).length,3);
});

test('unrelated queue entries and historical downloads cannot attach', () => {
  const store = new Store();
  const arr = {
    history:[{...history,date:'2026-01-02T00:00:00Z'}, {...history,movieId:8}],
    queue:[{movieId:8,downloadId:'different',status:'downloading'}],commands:[]
  };
  ingest(store,[movie(1,2)],{Radarr:arr},new Map());
  assert.deepEqual(types(store),['requested','approved']);
});

test('TV waits for requested seasons and selected quality, rejects unrelated season', () => {
  const store = new Store();
  const row = { ...movie(1,2),type:'tv',is4k:true,seasons:[{seasonNumber:2}],
    media:{status:5,status4k:4,externalServiceId4k:4,tvdbId:12} };
  const series = {seriesId:4,episode:{seasonNumber:1},downloadId:'other',status:'downloading'};
  const Sonarr = {history:[],queue:[series],commands:[]};
  const details = new Map([[1,{name:'Serie',mediaInfo:{seasons:[{seasonNumber:2,status:5,status4k:4}]}}]]);
  ingest(store,[row],{Sonarr},details);
  assert.deepEqual(types(store),['requested','approved']);
  Sonarr.queue.push({...series,episode:{seasonNumber:2,episodeNumber:3},downloadId:'correct',size:500,sizeleft:100,timeleft:'00:04:36'});
  ingest(store,[row],{Sonarr},details);
  assert.equal(store.requests()[0].jobs.correct.percent,80);
  assert.equal(store.requests()[0].jobs.correct.etaSeconds,276);
  assert.deepEqual(store.state(false).events[0].download.episodes,['S02E03']);
  details.get(1).mediaInfo.seasons[0].status4k = 5;
  ingest(store,[row],{Sonarr},details);
  assert.equal(types(store).at(-1),'ready');
});

test('no estimated time without a valid signal', () => {
  assert.equal(seconds('1.01:02:09'),90129);
  for (const value of ['unknown',null,'00:00:00',undefined]) assert.equal(seconds(value),null);
});

test('without Jellyfin, distinguish release dates, Sonarr files and actual Seerr availability', async t=>{
  const store = new Store();
  t.after(()=>store.db.close());
  for (const kind of ['Sonarr','Seerr']) store.save({kind,url:'http://'+kind.toLowerCase()+'.invalid',key:'key',enabled:true});
  const row = {...movie(10,2),type:'tv',seasons:[{seasonNumber:2}]};
  const Sonarr = {queue:[],history:[{seriesId:17,downloadId:'batch',eventType:'downloadFolderImported',seasonNumber:2}]};
  ingest(store,[row],{Sonarr},new Map());
  store.mark('cursor',{high:10,at:1});
  const poll = () => sync(store,async url=>{
    if(url.includes('request?'))return Response.json({results:[row]});
    if(url.endsWith('/tv/123'))return Response.json({seasons:[{seasonNumber:2,episodeCount:8}]});
    if(url.endsWith('/episode?seriesId=17')) return Response.json([1,2].map(episodeNumber=>({
      seriesId:17,seasonNumber:2,episodeNumber,airDate:'2020-01-02',hasFile:true
    })));
    if(url.endsWith('/tv/123/season/2'))return Response.json({seasonNumber:2,
      episodes:Array.from({length:8},(_,i)=>({episodeNumber:i+1,seasonNumber:2,airDate:i<2?'2020-01-01':'2100-01-01'}))});
    return Response.json({records:[]});
  });
  await poll();
  const item=store.state(false).requests[0];
  assert.equal(item.stage,'imported');
  assert.deepEqual(item.episodes,{aired:2,future:6,undated:0,files:2,total:8,next:Date.parse('2100-01-01')});
  assert.equal(item.schedule,undefined);
  assert.equal(types(store).includes('ready'),false);
  row.media.seasons=[{seasonNumber:2,status:5}];
  await poll();
  await poll();
  assert.equal(store.state(false).requests[0].throughToday,true);
  assert.equal(types(store).filter(t=>t==='ready').length,1);
});

test('movie diagnostics compare Radarr and TMDB IDs without treating a file as playable', async t=>{
  for (const [tmdbId,hasFile,expected] of [[123,true,'present'],[123,false,'missing'],[999,true,'mismatch']]) {
    const store=new Store();
    t.after(()=>store.db.close());
    for (const kind of ['Radarr','Seerr']) store.save({kind,url:'http://'+kind.toLowerCase()+'.invalid',key:'key',enabled:true});
    const row=movie(8,2);
    ingest(store,[row],{Radarr:{queue:[],history:[{...history,eventType:'downloadFolderImported'}]}},new Map());
    store.mark('cursor',{high:8,at:1});
    await sync(store,async url=>{
      if(url.includes('request?'))return Response.json({results:[row]});
      if(url.endsWith('/movie/123'))return Response.json({mediaInfo:{status:3}});
      if(url.endsWith('/movie/17'))return Response.json({id:17,tmdbId,hasFile,path:'private-path'});
      return Response.json({records:[]});
    });
    const item=store.state(false).requests[0];
    assert.equal(item.movieFile.state,expected);
    assert.equal(item.seerrLinked,false);
    assert.match(item.seerrStatus,/in Bearbeitung/);
    assert.equal(item.stage,'imported');
    assert.doesNotMatch(JSON.stringify(item),/private-path/);
  }
});

test('overview keeps new results for 24 hours, excludes initial completions and retains the history', () => {
  const store = new Store();
  const completed = id => ({...movie(id,2),media:{status:5}});
  ingest(store,[completed(1)],{},new Map(),true);
  ingest(store,[completed(2)],{},new Map(),false,Date.now()-25*3600000);
  ingest(store,[completed(3),movie(4,4),movie(5,3)],{},new Map());
  const view = store.state(false);
  assert.deepEqual(view.recent.map(i => [i.id,i.stage]),[[5,'declined'],[4,'failed'],[3,'ready']]);
  assert.equal(view.events.filter(e=>e.type==='ready').length,3);
});

test('more than one page of new Seerr requests after downtime', async () => {
  const {store,state,poll} = fixture();
  await poll();
  state.rows = Array.from({length:53},(_,index) => movie(53-index));
  await poll();
  assert.equal(store.state(false).requests.length,53);
  assert.equal(store.sync().cursor.high,53);
  assert.equal(store.state(false).events.filter(e=>e.deliveries.length).length,53);
});

test('upstream failure never leaks a key or creates events', async () => {
  const {store} = fixture();
  await sync(store,async () => { throw Error('private-key'); });
  const ui = store.state(false);
  assert.ok(ui.sync.Seerr.error);
  assert.ok(!JSON.stringify(ui).includes('private-key'));
  assert.equal(ui.events.length,0);
});

test('declined, failed and unknown request states cannot announce availability', () => {
  const store = new Store();
  const rows = [3,4,0].map((s,i)=>({...movie(i+1,s),media:{status:5}}));
  ingest(store,rows,{},new Map());
  assert.deepEqual(types(store),['requested','requested','failed','requested','declined']);
});
