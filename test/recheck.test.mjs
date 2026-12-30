import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.mjs';
import { ingest, recheckSeerr, record } from '../lib/tracker.mjs';
import { createApp } from '../server.mjs';

function fixture(t, tv = false) {
  const store = new Store();
  t.after(() => store.db.close());
  store.save({ kind:'Seerr', url:'http://seerr.invalid/sub', key:'test-key', enabled:true });
  store.save({ kind:'Telegram', token:'1:fake', chat:'-1', enabled:true, events:['ready'] });
  const row = { id:81, type:tv ? 'tv' : 'movie', is4k:tv, status:2, lookedUp:true,
    media:{ title:'Test', tmdbId:123, status:tv ? 5 : 3, status4k:4 },
    seasons:tv ? [{ seasonNumber:2 },{ seasonNumber:3 }] : [] };
  ingest(store,[row],{},new Map());
  const item = store.request(row.id);
  record(store,item)('imported',tv ? 'Sonarr' : 'Radarr','job');
  store.put(item);
  store.mark('cursor',{ high:90, at:123 });
  return { store, row };
}

async function endpoint(t, store, options) {
  const { server } = createApp(store,options);
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => server.close());
  return id => fetch('http://127.0.0.1:' + server.address().port + '/ui/recheck-seerr', {
    method:'POST', headers:{ 'Content-Type':'application/json','X-Notifierr':'ui' }, body:JSON.stringify({id})
  });
}

test('refresh reads one Seerr request and its current title even inside the metadata interval', async t => {
  const { store, row } = fixture(t);
  const calls = [];
  let status = 3;
  const post = await endpoint(t,store,{transport:async (url,options) => {
    assert.equal(options.method ?? 'GET','GET');
    assert.equal(options.headers['X-Api-Key'],'test-key');
    calls.push(url);
    return Response.json(url.endsWith('/81') ? row : {id:123,mediaInfo:{status}});
  }});
  const before = store.state(false);
  const waiting = await (await post(81)).json();
  assert.equal(waiting.ready,false);
  assert.match(waiting.detail,/in Bearbeitung/);
  assert.equal(store.request(81).stage,'imported');
  assert.deepEqual(store.state(false).events,before.events);
  assert.deepEqual(store.request(81).seerrCheck,waiting);
  status = 5;
  assert.equal((await (await post(81)).json()).ready,true);
  assert.equal((await post(81)).status,400);
  const paths = ['http://seerr.invalid/sub/api/v1/request/81','http://seerr.invalid/sub/api/v1/movie/123'];
  assert.deepEqual(calls,[...paths,...paths]);
  assert.deepEqual(store.sync(),before.sync);
  assert.equal(store.state(false).recent[0].stage,'ready');
  assert.equal(store.state(false).events[0].source,'Seerr');
  assert.equal(store.pending(Date.now()).length,1);
});

test('only all requested seasons in the requested quality can confirm a partial series', async t => {
  const { store, row } = fixture(t,true);
  const seasons = [{seasonNumber:1,status4k:5},{seasonNumber:2,status4k:5},{seasonNumber:3,status:5,status4k:4}];
  const check = () => recheckSeerr(store,81,async url => {
    if (url.endsWith('request/81')) return Response.json(row);
    assert.ok(url.endsWith('/tv/123'));
    return Response.json({mediaInfo:{seasons}});
  });
  const result = await check();
  assert.equal(result.ready,false);
  assert.match(result.detail,/Staffel 3 in 4K/);
  assert.equal(store.pending(Date.now()).length,0);
  seasons[2].status4k = 5;
  assert.equal((await check()).ready,true);
  assert.equal(store.state(false).events[0].type,'ready');
});

test('a future-only requested season does not block the currently aired 4K episodes or close the request', async t => {
  const {store,row} = fixture(t,true);
  const at = Date.now();
  const item = store.request(81);
  item.schedule = { rows:[
    {season:2,number:1,at:at-10000}, {season:3,number:1,at:at+86400000}
  ] };
  store.put(item);
  row.media.seasons = [{seasonNumber:2,status4k:5}];
  const get = async url => {
    assert.ok(url.endsWith('/request/81'));
    return Response.json(row);
  };
  const result = await recheckSeerr(store,81,get);
  assert.equal(result.ready,true);
  assert.match(result.detail,/bisher erschienenen/);
  assert.equal(store.request(81).closed,false);
  assert.equal(store.state(false).requests[0].throughToday,true);
  await recheckSeerr(store,81,get);
  assert.equal(store.state(false).events.filter(e=>e.type === 'ready').length,1);
});

test('manual response cannot overwrite a concurrent Jellyfin confirmation or send twice', async t => {
  const { store, row } = fixture(t);
  const result = await recheckSeerr(store,81,async () => {
    const item = store.request(81);
    record(store,item)('ready','Jellyfin');
    store.put(item);
    return Response.json({...row,media:{...row.media,status:5}});
  });
  assert.equal(result.ready,true);
  const events = store.state(false).events.filter(e => e.type === 'ready');
  assert.deepEqual(events.map(e => e.source),['Jellyfin']);
});

test('failed or unrelated responses and a source change preserve the import', async t => {
  const { store, row } = fixture(t);
  const before = store.request(81);
  for (const transport of [
    () => new Response(null,{status:404}),
    () => new Response('test-key',{status:503}),
    () => Response.json({...row,id:82}),
    () => Response.json({...row,is4k:true}),
    () => Response.json({...row,status:3}),
    url => Response.json(url.endsWith('/81') ? row : {id:999,mediaInfo:{status:5}}),
    () => {
      store.save({...store.config('Seerr'),enabled:false});
      return Response.json({...row,media:{...row.media,status:5}});
    }
  ]) {
    await assert.rejects(recheckSeerr(store,81,async url => transport(url)), error => !error.message.includes('test-key'));
    assert.deepEqual(store.request(81),before);
    assert.equal(store.pending(Date.now()).length,0);
  }
});

test('demo, unauthenticated, disabled and invalid requests never reach Seerr', async t => {
  const { store } = fixture(t);
  let calls = 0;
  const transport = async () => { calls++; };
  const demo = await endpoint(t,store,{demo:true,transport});
  const protectedApp = await endpoint(t,store,{password:'test',transport});
  assert.equal((await demo(81)).status,404);
  assert.equal((await protectedApp(81)).status,401);
  const post = await endpoint(t,store,{transport});
  for (const id of ['81',0,1.5,999]) assert.equal((await post(id)).status,400);
  store.put({...store.request(81),id:82,jobs:{}});
  assert.equal((await post(82)).status,400);
  store.save({...store.config('Seerr'),enabled:false});
  assert.equal((await post(81)).status,400);
  assert.equal(calls,0);
});
