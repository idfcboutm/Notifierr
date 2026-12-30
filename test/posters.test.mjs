import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.mjs';
import { ingest } from '../lib/tracker.mjs';
import { createApp } from '../server.mjs';
import { createPosters } from '../lib/posters.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvRTAAAAABJRU5ErkJggg==','base64');
const image = () => new Response(png,{headers:{'Content-Type':'image/png'}});
const id = 'a'.repeat(32);
function fixture(t) {
  const store = new Store();
  t.after(()=>store.db.close());
  store.save({kind:'Seerr',url:'http://seerr.invalid/sub',key:'seerr-key',enabled:true});
  store.save({kind:'Jellyfin',url:'http://jelly.invalid/base',key:'jelly-key',enabled:true});
  const movie = {id:1,type:'movie',status:2,media:{tmdbId:123,status:3}};
  const tv = {id:2,type:'tv',status:2,media:{tmdbId:321,status:5}};
  ingest(store,[movie,tv],{},new Map([[1,{title:'Test',posterPath:'/first.jpg'}],[2,{name:'Serie'}]]));
  return store;
}

test('poster uses the protected UI route, private caching and no webhook field',async t=>{
  const store = fixture(t);
  const calls = [];
  const {server}=createApp(store,{password:'local',transport:async (url,opts)=>{
    calls.push({url,opts});
    return image();
  }});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port+'/ui/posters/';
  const login=await fetch(new URL('/ui/login',base),{
    method:'POST',headers:{'Content-Type':'application/json','X-Notifierr':'ui'},
    body:JSON.stringify({username:'admin',password:'local'})
  });
  const headers={cookie:login.headers.get('set-cookie').split(';')[0]};
  assert.equal((await fetch(base+'1')).status,401);
  assert.equal((await fetch(base+'1?url=example',{headers})).status,404);
  assert.equal((await fetch(base+'999',{headers})).status,204);
  assert.equal(calls.length,0);
  const res=await fetch(base+'1',{headers});
  assert.equal(res.headers.get('content-type'),'image/png');
  assert.match(res.headers.get('cache-control'),/private/);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()),png);
  assert.equal(calls[0].url,'http://seerr.invalid/sub/imageproxy/tmdb/t/p/w185/first.jpg');
  assert.deepEqual(calls[0].opts.headers,{});
  assert.equal(calls[0].opts.redirect,'error');
  assert.doesNotMatch(JSON.stringify(store.state(false)),/first.jpg/);
});

test('older closed TV requests lazily resolve their series poster and coalesce concurrent reads',async t=>{
  const store=fixture(t);
  const calls=[];
  const posters=createPosters(store,{transport:async (url,opts)=>{
    calls.push({url,opts});
    if (url.endsWith('/api/v1/tv/321')) return Response.json({id:321,posterPath:'/series.png'});
    if (url.includes('/imageproxy/')) return new Response(null,{status:404});
    return image();
  }});
  const results=await Promise.all([posters.get(2),posters.get(2),posters.get(2)]);
  assert.equal(results[0].type,'image/png');
  await posters.get(2);
  assert.equal(calls.length,3);
  assert.equal(calls[0].opts.headers['X-Api-Key'],'seerr-key');
  assert.equal(calls[2].url,'https://image.tmdb.org/t/p/w185/series.png');
  assert.deepEqual(calls[2].opts.headers,{});
  assert.equal(calls[2].opts.redirect,'error');
  assert.equal(store.request(2).stage,'ready');
  assert.equal(store.pending(Date.now()).length,0);
});

test('prefers a matching Jellyfin primary image, falls back without forwarding credentials',async t=>{
  const store=fixture(t);
  store.put({...store.request(1),jellyfinId:id});
  const calls=[];
  const posters=createPosters(store,{transport:async(url,opts)=>{
    calls.push({url,opts});
    if (calls.length===1) return image();
    if (url.includes('jelly.invalid')) return new Response('unavailable',{status:404});
    return image();
  }});
  assert.equal((await posters.get(1)).type,'image/png');
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'http://jelly.invalid/base/Items/'+id+'/Images/Primary?maxWidth=185&quality=85');
  assert.match(calls[0].opts.headers.Authorization,/jelly-key/);
  posters.clear();
  assert.ok(await posters.get(1));
  assert.equal(calls.length,3);
  assert.deepEqual(calls[2].opts.headers,{});
});

test('URL-like values, redirects, HTML and large results cannot become poster responses',async t=>{
  const store=fixture(t);
  let calls=0;
  const posters=createPosters(store,{transport:async()=>{
    calls++;
    return new Response('html',{headers:{'Content-Type':'text/html'}});
  }});
  for (const posterPath of ['https://else.invalid/image.jpg','//other.jpg','/../cover.png','/file.svg','/a.jpg?key=secret']) {
    store.put({...store.request(1),posterPath});
    assert.equal(await posters.get(1),null);
  }
  assert.equal(calls,0);
  store.put({...store.request(1),posterPath:'/safe.jpg'});
  assert.equal(await posters.get(1),null);
  assert.equal(await posters.get(1),null);
  assert.equal(calls,2);
  for (const response of [
    ()=>new Response(Buffer.alloc(512*1024+1),{headers:{'Content-Type':'image/png'}}),
    ()=>Response.redirect('https://else.invalid'),
    ()=>{throw Error('offline');}
  ]) {
    assert.equal(await createPosters(store,{transport:async()=>response()}).get(1),null);
  }
});

test('demo and disabled sources cannot make poster requests',async t=>{
  const store=fixture(t);
  let calls=0;
  const transport=async()=>{calls++;return image();};
  assert.equal(await createPosters(store,{demo:true,transport}).get(1),null);
  store.save({...store.config('Seerr'),enabled:false});
  assert.equal(await createPosters(store,{transport}).get(1),null);
  assert.equal(calls,0);
});
