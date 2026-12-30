import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.mjs';
import { ingest, sync } from '../lib/tracker.mjs';
import { checkJellyfin } from '../lib/jellyfin.mjs';
import { snapshot } from '../lib/sources.mjs';
import { createApp } from '../server.mjs';

const guid = 'ab0123456789abcdef0123456789abcd';
const video = { Type:'Video', Width:1920, Height:1080 };
const movie = { Id:guid, Type:'Movie', Name:'Beispiel', ProviderIds:{Tmdb:'123'},
  MediaSources:[{Protocol:'File', Path:'/private/example.mkv', MediaStreams:[video]}] };
const series = { Id:guid, Type:'Series', ProviderIds:{Tvdb:'456'} };
const episode = (season,index,end)=>({ Type:'Episode', SeriesId:guid, ParentIndexNumber:season,
  IndexNumber:index, IndexNumberEnd:end, MediaStreams:[video] });
const jellyfin = { kind:'Jellyfin',url:'http://jelly.invalid/base',key:'test-secret',enabled:true };

function setup(t, { tv=false, seasons=[1], counts, four=false, old=false, baseline=false }={}) {
  const store = new Store();
  t.after(()=>store.db.close());
  for (const kind of ['Seerr','Sonarr']) store.save({kind,url:'http://'+kind.toLowerCase()+'.invalid',key:'key',enabled:true});
  if (!old) {
    store.save(jellyfin);
    store.mark('libraryStart', Date.now()-1000);
  }
  store.save({kind:'Telegram',token:'1:test',chat:'-1',enabled:true,events:['ready']});
  const media = { title:'Beispiel',tmdbId:123,externalServiceId:4,externalServiceId4k:4,status:3,status4k:3 };
  if (tv) media.tvdbId = 456;
  const row = { id:81,status:2,type:tv?'tv':'movie',media,is4k:four,seasons:tv?seasons.map(seasonNumber=>({seasonNumber})):[] };
  const entry = {movieId:4,seriesId:4,episode:{seasonNumber:seasons[0]},eventType:'downloadFolderImported',downloadId:'fake'};
  const arr = {history:[entry],queue:[],commands:[]};
  const details = counts ? new Map([[81,{seasons:counts.map((episodeCount,i)=>({seasonNumber:seasons[i],episodeCount}))}]]) : new Map();
  ingest(store,[row],{Sonarr:arr,Radarr:arr},details,baseline,Date.now()-50);
  if (old) store.save(jellyfin);
  const state = { titles:[tv?series:movie], episodes:[], sonarr:[], recent:[], calls:[] };
  const transport = async (value,opts)=>{
    const u = new URL(value);
    state.calls.push({u,opts});
    if (u.hostname === 'sonarr.invalid') return Response.json(state.sonarr);
    const query = u.searchParams;
    if (u.pathname === '/base/Items') return Response.json({Items:query.has('SortBy')?state.recent:state.titles});
    if (u.pathname === '/base/Shows/'+guid+'/Episodes') return Response.json({Items:state.episodes});
    throw new Error('Unmocked API');
  };
  return {store,state,row,transport,check:()=>checkJellyfin(store,transport)};
}

test('direct movie check requires matching identifiers and an actual source, sends once', async t=>{
  const {store,state,check,transport}=setup(t);
  await snapshot(jellyfin,transport);
  for (const candidate of [
    {...movie,ProviderIds:{Tmdb:'321'}}, {...movie,ProviderIds:{}}, {...movie,Type:'Series'},
    {...movie,IsPlaceHolder:true}, {...movie,LocationType:'Virtual'}, {...movie,MediaSources:[]}
  ]) {
    state.titles=[candidate];
    await check();
    assert.equal(store.requests()[0].closed,false);
  }
  state.titles=[movie];
  await check();
  const calls = state.calls.length;
  await check();
  assert.equal(state.calls.length,calls);
  for (const {u,opts} of state.calls) {
    assert.equal(u.pathname,'/base/Items');
    assert.doesNotMatch(u.href,/test-secret/);
    assert.match(opts.headers.Authorization,/^MediaBrowser .*Token="test-secret"/);
    assert.equal(opts.redirect,'error');
    assert.equal(opts.method || 'GET','GET');
  }
  const view=store.state(false);
  assert.equal(view.recent[0].stage,'ready');
  assert.equal(view.events[0].source,'Jellyfin');
  assert.equal(view.events[0].deliveries.length,1);
  assert.doesNotMatch(JSON.stringify(view),/private\/example|test-secret/);
});

test('already imported items are reconciled silently on initial setup', async t=>{
  for (const conditions of [{old:true},{baseline:true}]) {
    const {store,check}=setup(t,conditions);
    await check();
    const view=store.state(false);
    assert.equal(view.recent[0].stage,'ready');
    assert.equal(view.events[0].initialSync,true);
    assert.equal(view.events[0].deliveries.length,0);
  }
});

test('4K requires UHD video even if another version exists',async t=>{
  const {store,state,check}=setup(t,{four:true});
  await check();
  assert.equal(store.requests()[0].closed,false);
  state.titles=[{...movie,MediaStreams:[{...video,Width:3840}],MediaSources:[]}];
  await check();
  assert.equal(store.requests()[0].closed,true);
});

test('localized title found in recent items still requires the correct provider ID',async t=>{
  const {store,state,transport}=setup(t);
  state.recent=[{...movie,Name:'Different language'}];
  await checkJellyfin(store, (url, opts)=>url.includes('SearchTerm')?Response.json({Items:[]}):transport(url, opts));
  assert.equal(store.state(false).events[0].source,'Jellyfin');
  assert.ok(state.calls.some(c=>c.u.searchParams.get('Ids')===guid));
});

test('TV checks all seasons including multi-episode files, rejects virtual and duplicate episodes',async t=>{
  const {store,state,check}=setup(t,{tv:true,seasons:[1,2],counts:[2,2]});
  state.episodes=[episode(1,1,2),episode(2,1),episode(2,1),{...episode(2,2),IsMissing:true},episode(3,2)];
  await check();
  assert.match(store.requests()[0].libraryCheck.detail,/Staffel 2 · 1 von 2/);
  state.episodes.push(episode(2,2));
  await check();
  assert.equal(store.state(false).events[0].source,'Jellyfin');
  assert.equal(store.state(false).events[0].deliveries.length,1);
});

test('TV never assumes a full season based on the number of download jobs',async t=>{
  const {store,state,check}=setup(t,{tv:true});
  state.episodes=[episode(1,8)];
  await check();
  assert.match(store.requests()[0].libraryCheck.detail,/unbekannt/);
  state.sonarr=[8,9].map(episodeNumber=>({seriesId:4,seasonNumber:1,episodeNumber}));
  await check();
  assert.equal(store.requests()[0].closed,false);
  state.episodes.push(episode(1,9));
  await check();
  assert.equal(store.requests()[0].closed,true);
});

test('ongoing series confirms only aired episodes, continues on release and finishes the request once', async t=>{
  const {store,state,check}=setup(t,{tv:true,counts:[4]});
  const past = new Date(Date.now()-86400000).toISOString();
  const future = new Date(Date.now()+86400000).toISOString();
  state.sonarr=[1,2,3,4].map(episodeNumber=>({seriesId:4,seasonNumber:1,episodeNumber,
    airDateUtc:episodeNumber <= 2 ? past : future,hasFile:episodeNumber <= 2}));
  state.sonarr.push({...state.sonarr[0],seasonNumber:2},{...state.sonarr[0],seriesId:999,episodeNumber:3});
  state.episodes=[episode(1,1),episode(1,3)];
  await check();
  assert.match(store.request(81).libraryCheck.detail,/1 von 2/);
  state.episodes=[episode(1,1,2)];
  await check();
  await check();
  const first=store.state(false).requests[0];
  assert.equal(first.throughToday,true);
  assert.equal(first.stage,'ready');
  assert.equal(first.closed,false);
  assert.deepEqual(first.episodes,{aired:2,future:2,total:4,undated:0,files:2,next:Date.parse(future)});
  assert.match(store.state(false).events[0].detail,/2 bisher erschienenen/);
  const release = number => {
    const item=store.request(81);
    item.schedule.rows.find(r=>r.number===number).at=Date.parse(past);
    store.put(item);
  };
  release(3);
  assert.equal(store.state(false).requests[0].stage,'imported');
  await check();
  assert.match(store.request(81).libraryCheck.detail,/2 von 3/);
  state.episodes.push(episode(1,3));
  await check();
  await check();
  assert.equal(store.state(false).requests[0].throughToday,true);
  release(4);
  state.episodes.push(episode(1,4));
  await check();
  await check();
  assert.equal(store.state(false).requests.length,0);
  assert.equal(store.state(false).recent[0].stage,'ready');
  const ready=store.state(false).events.filter(e=>e.type==='ready');
  assert.equal(ready.length,3);
  assert.ok(ready.every(e=>e.deliveries.length===1));
});

test('future seasons do not block aired seasons, but zero aired episodes, unknown dates and HD cannot satisfy 4K', async t=>{
  const {store,state,check}=setup(t,{tv:true,seasons:[1,2],counts:[2,1],four:true});
  const future = new Date(Date.now()+86400000).toISOString();
  state.sonarr = [[1,1],[1,2],[2,1]].map(([seasonNumber,episodeNumber])=>({
    seriesId:4,seasonNumber,episodeNumber,airDateUtc:future
  }));
  state.episodes=[episode(1,1,2)];
  await check();
  assert.equal(store.state(false).requests[0].stage,'imported');
  const item=store.request(81);
  item.schedule.rows[0].at=Date.now()-1;
  item.schedule.rows[1].at=null;
  store.put(item);
  await check();
  assert.match(store.request(81).libraryCheck.detail,/0 von 2 Folgen in 4K/);
  const uhd = {...episode(1,1),MediaStreams:[{...video,Width:3840}]};
  state.episodes=[uhd];
  await check();
  assert.match(store.request(81).libraryCheck.detail,/1 von 2/);
  state.episodes=[{...uhd,IndexNumberEnd:2}];
  await check();
  assert.equal(store.state(false).requests[0].throughToday,true);
  assert.equal(store.state(false).requests[0].episodes.undated,1);
});

test('Seerr can confirm while Jellyfin is checking without double delivery',async t=>{
  const {store,row}=setup(t);
  const response=Promise.withResolvers();
  const pending=checkJellyfin(store,()=>response.promise);
  row.media.status=5;
  ingest(store,[row],{},new Map());
  response.resolve(Response.json({Items:[movie]}));
  await pending;
  const ready=store.state(false).events.filter(e=>e.type==='ready');
  assert.equal(ready.length,1);
  assert.equal(ready[0].source,'Seerr');
  assert.equal(ready[0].deliveries.length,1);
});

test('errors and disabled configuration leave the request open without exposing secrets',async t=>{
  const {store}=setup(t);
  await checkJellyfin(store,async()=>new Response('private',{status:401}));
  assert.match(store.sync().Jellyfin.error,/401/);
  assert.equal(store.requests()[0].closed,false);
  const response=Promise.withResolvers();
  const pending=checkJellyfin(store,()=>response.promise);
  store.save({...jellyfin,enabled:false});
  response.resolve(Response.json({Items:[movie]}));
  await pending;
  let calls=0;
  await checkJellyfin(store,async()=>{ calls++; });
  assert.equal(calls,0);
  assert.equal(store.requests()[0].closed,false);
});

test('refreshes stale movie details after import even when Jellyfin is not configured', async t=>{
  const {store,row}=setup(t);
  store.remove('Jellyfin');
  store.remove('Sonarr');
  store.mark('cursor',{high:81,at:1});
  await sync(store,async url=>{
    if(url.includes('request?'))return Response.json({results:[row]});
    if(url.endsWith('/movie/123'))return Response.json({mediaInfo:{tmdbId:123,status:5}});
    throw Error('unexpected');
  });
  assert.equal(store.state(false).events[0].type,'ready');
  assert.equal(store.state(false).events[0].source,'Seerr');
});

test('demo cannot contact Jellyfin',async t=>{
  const {store}=setup(t);
  let calls=0;
  const app=createApp(store,{demo:true,transport:async()=>{calls++}});
  app.startBackground({libraryMs:1});
  assert.equal(calls,0);
});
