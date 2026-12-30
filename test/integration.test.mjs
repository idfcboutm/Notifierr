import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { createApp } from '../server.mjs';
import { deliver } from '../lib/delivery.mjs';

async function listen(t, server) {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  return 'http://127.0.0.1:' + server.address().port;
}

test('loopback HTTP: configure, sync through import, restart with queued webhook, deliver and de-duplicate', async t=>{
  const dir = mkdtempDisposableSync(join(tmpdir(),'notifierr-'));
  const file = join(dir.path,'local.sqlite');
  let store = new Store(file);
  t.after(()=>{ store.db.close(); dir.remove(); });
  const rows = [], queue = [], history = [], received = [];
  const mock = await listen(t,createServer(async(req,res)=>{
    const path = req.url.split('?')[0];
    res.setHeader('content-type','application/json');
    if (path === '/feed') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      received.push({body:JSON.parse(raw), headers:req.headers, method:req.method});
      res.writeHead(204); return res.end();
    }
    if (req.headers['x-api-key'] !== 'local-key' || req.method !== 'GET') {
      res.writeHead(403); return res.end();
    }
    const replies = {
      '/api/v1/request':{results:rows},'/api/v1/movie/20':{title:'Lokaler Test'},
      '/api/v3/queue':{records:queue},'/api/v3/command':[], '/api/v3/history':{records:history}
    };
    res.end(JSON.stringify(replies[path]));
  }));
  const base = await listen(t,createApp(store).server);
  const post = async (path, body = {})=>{
    const response = await fetch(base+'/ui/'+path,{method:'POST',
      headers:{'content-type':'application/json','x-notifierr':'ui'},body:JSON.stringify(body)});
    assert.equal(response.status,200);
  };
  for (const kind of ['Seerr','Radarr']) await post('save',{kind,url:mock,key:'local-key',enabled:true});
  await post('save',{kind:'Webhook',url:mock+'/feed',name:'Beispiel',enabled:true,
    events:['requested','downloading','imported','ready'],bearer:'local-feed'});
  await post('sync');
  rows.push({id:42,type:'movie',status:2,media:{tmdbId:20,status:3,externalServiceId:7}});
  queue.push({movieId:7,downloadId:'local',size:500,sizeleft:300,status:'downloading',timeleft:'0:07:00'});
  await post('sync');
  queue.length = 0;
  history.push({movieId:7,downloadId:'local',eventType:'downloadFolderImported'});
  await post('sync');
  const state = await (await fetch(base+'/ui/state')).json();
  assert.equal(state.requests[0].stage,'imported');
  assert.equal(state.events[0].deliveries[0].status,'pending');
  assert.doesNotMatch(JSON.stringify(state), /local-key|local-feed/);
  store.db.close();
  store = new Store(file);
  rows[0].media.status = 5;
  const restarted = createApp(store);
  await restarted.poll();
  await restarted.poll();
  for(let i=0;i<6;i++) await deliver(store);
  assert.deepEqual(received.map(r=>r.body.type),['requested','downloading','imported','ready']);
  assert.ok(received.every(r=>r.method==='POST' && r.headers.authorization==='Bearer local-feed' &&
    r.headers['x-notifierr-event-id'] === r.body.id && r.body.media.title==='Lokaler Test'));
  assert.equal(received[1].body.download.etaSeconds,420);
  assert.equal(store.state(false).requests.length,0);
});
