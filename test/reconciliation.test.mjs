import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.mjs';
import { ingest, sync, recheckSeerr } from '../lib/tracker.mjs';
import { checkJellyfin } from '../lib/jellyfin.mjs';
import { canCheckLibrary } from '../lib/sources.mjs';

const importedAt = '2025-01-03T02:00:00Z';
const guid = 'a'.repeat(32);
const video = { MediaStreams:[{ Type:'Video', Width:1920 }] };

function fixture(t, tv = true) {
  const store = new Store();
  t.after(()=>store.db.close());
  for (const kind of ['Seerr',tv?'Sonarr':'Radarr','Jellyfin']) {
    store.save({kind,enabled:true,url:'http://'+kind.toLowerCase()+'.invalid',key:'test'});
  }
  store.save({kind:'Telegram',token:'1:test',chat:'-1',enabled:true,events:['imported','ready']});
  const row = { id:1, status:2, type:tv?'tv':'movie', createdAt:'2025-01-02T00:00:00Z',
    media:{title:'Example',tmdbId:123,externalServiceId:7,status:tv?4:3,tvdbId:tv?456:undefined},
    seasons:tv?[{seasonNumber:2}]:[] };
  ingest(store,[row],{},new Map());
  store.mark('cursor',{high:1,at:1});
  const state = { calls:[], history:[], localCount:21, seerrCount:50, files:true, jfCount:21, movieFile:true };
  const get = async (value,opts)=>{
    assert.equal(opts.method || 'GET','GET');
    const url = new URL(value);
    const path = url.pathname;
    state.calls.push(url);
    if (path === '/api/v1/request') return Response.json({results:[row]});
    if (path === '/api/v1/request/1') return Response.json(row);
    if (path === '/api/v1/tv/123') return Response.json({seasons:[{seasonNumber:2,episodeCount:state.seerrCount}]});
    if (path === '/api/v1/tv/123/season/2') return Response.json({seasonNumber:2,
      episodes:Array.from({length:state.seerrCount},(_,i)=>({episodeNumber:i+1,seasonNumber:2,airDate:'2020-01-01'}))});
    if (path === '/api/v1/movie/123') return Response.json({mediaInfo:{status:3}});
    if (path === '/api/v3/history') return Response.json({records:Array.from({length:250},()=>({movieId:99,seriesId:99}))});
    if (path === '/api/v3/command') return Response.json([]);
    if (path === '/api/v3/queue') return Response.json({records:[]});
    if (path === '/api/v3/movie/7') return Response.json({id:7,tmdbId:123,hasFile:state.movieFile});
    if (path === '/api/v3/history/series' || path === '/api/v3/history/movie') return Response.json(state.history);
    if (path === '/api/v3/episode' && state.offline) return new Response(null,{status:503});
    if (path === '/api/v3/episode') return Response.json(Array.from({length:state.localCount},(_,i)=>({
      episodeNumber:i+1, seriesId:7, seasonNumber:2, airDateUtc:'2020-01-01T12:00:00Z', hasFile:state.files
    })));
    if (path === '/Items') return Response.json({Items:[{Id:guid,Type:'Series',ProviderIds:{Tvdb:'456'}}]});
    if (path === '/Shows/'+guid+'/Episodes') return Response.json({Items:Array.from({length:state.jfCount},(_,i)=>({
      Type:'Episode',ParentIndexNumber:2,IndexNumber:i+1,...video
    }))});
    throw new Error('Unmocked request');
  };
  return {store,state,get,poll:()=>sync(store,get)};
}

const prior = {eventType:'downloadFolderImported',seriesId:7,series:{tvdbId:456},
  episode:{seasonNumber:2,episodeNumber:1},date:importedAt,downloadId:'batch'};

test('older Sonarr imports recover a 21-episode season without appending 29 unrelated TMDB episodes', async t=>{
  const {store,state,poll,get} = fixture(t);
  state.history = [prior];
  // Simulate an existing database saved with the previous mixed numbering.
  const item = store.request(1);
  item.evidenceAt = Date.now();
  item.schedule = {external:7,rows:Array.from({length:50},(_,i)=>({number:i+1,season:2,at:1}))};
  store.put(item);
  const oldEvents = store.state(false).events;
  await poll();
  await poll();
  const recovered=store.state(false).requests[0];
  assert.equal(recovered.stage,'imported');
  assert.equal(recovered.priorImport.at,Date.parse(importedAt));
  assert.equal(recovered.episodes.total,21);
  assert.equal(recovered.episodes.files,21);
  assert.deepEqual(recovered.seasonDifferences,[{number:2,sonarr:21,seerr:50}]);
  assert.deepEqual(store.state(false).events,oldEvents);
  assert.equal(state.calls.filter(u=>u.pathname.endsWith('/history/series')).length,1);
  assert.equal((await recheckSeerr(store,1,get)).ready,false);
  await checkJellyfin(store,get);
  assert.equal(store.request(1).stage,'ready');
  assert.equal(store.pending(Date.now()).length,0);
});

test('a temporary Sonarr failure preserves known season numbering without stale file claims', async t=>{
  const {store,state,poll} = fixture(t);
  await poll();
  store.put({...store.request(1),evidenceAt:0});
  state.offline=true;
  await poll();
  const item=store.state(false).requests[0];
  assert.equal(item.episodes.total,21);
  assert.equal(item.episodes.files,null);
  assert.equal(item.stage,'approved');
});

test('Sonarr files alone allow a check but cannot prove playback or a historical import', async t=>{
  const {store,state,poll,get} = fixture(t);
  state.localCount=20;
  state.seerrCount=366;
  state.jfCount=19;
  state.history = [
    {...prior,seriesId:11},{...prior,episode:{seasonNumber:1}},
    {...prior,series:{tvdbId:789}},{...prior,date:'2024-12-01T00:00:00Z'},
    {...prior,eventType:'downloadFailed'}, {...prior,date:'invalid'}
  ];
  await poll();
  await checkJellyfin(store,get);
  const item = store.state(false).requests[0];
  assert.equal(item.stage,'file');
  assert.equal(item.priorImport,undefined);
  assert.equal(item.episodes.total,20);
  assert.match(item.libraryCheck.detail,/19 von 20/);
  assert.equal(store.pending(Date.now()).length,0);
});

test('no historical proof is attached to the wrong season or a request without files', async t=>{
  const {store,state,poll} = fixture(t);
  state.files=false;
  state.history=[{...prior,episode:{seasonNumber:1}}];
  await poll();
  assert.equal(canCheckLibrary(store.request(1)),false);
  assert.equal(store.state(false).requests[0].stage,'approved');
});

test('Radarr history outside the first page is recovered silently with identity and date checks', async t=>{
  const {store,state,poll} = fixture(t,false);
  state.history=[{...prior,downloadId:null,movieId:7,movie:{tmdbId:123}},{...prior,movieId:7,movie:{tmdbId:999},date:'2025-01-04'}];
  await poll();
  const item = store.state(false).requests[0];
  assert.deepEqual(item.priorImport,{at:Date.parse(importedAt),source:'Radarr'});
  assert.equal(item.movieFile.state,'present');
  assert.equal(item.stage,'imported');
  assert.ok(state.calls.some(u=>u.pathname.endsWith('history/movie') && u.searchParams.get('movieId')==='7'));
  assert.equal(store.pending(Date.now()).length,0);
});

test('Jellyfin finds old localized movies by provider ID across pages, then validates video', async t=>{
  const {store,poll} = fixture(t,false);
  await poll();
  let requests=0;
  const get = async value=>{
    const params=new URL(value).searchParams;
    if (params.get('Ids') === guid) return Response.json({Items:[
      {Id:guid,Type:'Movie',ProviderIds:{Tmdb:'123'},...video}
    ]});
    if (params.get('SortOrder') !== 'Ascending') return Response.json({Items:[]});
    requests++;
    const first=params.get('StartIndex')==='0';
    return Response.json({TotalRecordCount:2,Items:[
      {Id:guid,Type:'Movie',ProviderIds:{Tmdb:first?'987':'123'}}
    ]});
  };
  await checkJellyfin(store,get);
  assert.equal(store.request(1).closed,false);
  await checkJellyfin(store,get);
  assert.equal(requests,2);
  assert.equal(store.request(1).stage,'ready');
  assert.equal(store.request(1).jellyfinId,guid);
  assert.equal(store.state(false).events[0].source,'Jellyfin');
});
