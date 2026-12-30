import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../lib/store.mjs';
import { sync } from '../lib/tracker.mjs';
import { deliver, message } from '../lib/delivery.mjs';
import { estimate, readSpace } from '../lib/storage.mjs';

const GiB = 1024 ** 3;
const target = { kind:'Telegram', token:'1:fake', chat:'-1', enabled:true,
  events:['requested','downloading','storage','failed'] };
function fixture(t) {
  const store = new Store();
  t.after(()=>store.db.close());
  for (const kind of ['Seerr','Radarr','SABnzbd']) {
    store.save({ kind, url:'http://' + kind.toLowerCase() + '.invalid', key:'test', enabled:true });
  }
  store.save(target);
  store.save({kind:'Webhook',url:'http://hook.invalid/',name:'Test',events:['storage'],enabled:true});
  const row = { id:73, type:'movie', status:2, createdAt:'2026-01-01T10:00:00Z',
    media:{ title:'Test', tmdbId:45, externalServiceId:7, status:3 } };
  const queue = {diskspace1:'40.00',diskspace2:'40.00',diskspacetotal1:'500',diskspacetotal2:'500',
    paused:false,have_warnings:'0',slots:[]};
  const slot = {nzo_id:'nzo-1',mb:'8827',mbleft:'450',percentage:'94',status:'Downloading',password:'private'};
  const state = {rows:[],queue,slot,radarr:[],warnings:[],calls:[],history:[]};
  const transport = async (url, opts) => {
    const { pathname, searchParams, hostname } = new URL(url);
    state.calls.push([hostname,pathname,searchParams.get('mode'),searchParams.get('keyword'),opts.method || 'GET']);
    if (pathname === '/api/v1/request') return Response.json({results:state.rows});
    if (pathname === '/api/v3/command') return Response.json([]);
    if (pathname === '/api/v3/queue') return Response.json({records:state.radarr});
    if (pathname === '/api/v3/history') return Response.json({records:[]});
    if (pathname === '/api/v3/movie/7') return Response.json({id:7,tmdbId:45,hasFile:false});
    if (hostname === 'sabnzbd.invalid') {
      switch (searchParams.get('mode')) {
        case 'queue': return state.offline ? new Response(null,{status:503}) : Response.json({queue});
        case 'history': return Response.json({history:{slots:state.history}});
        case 'warnings': return Response.json({warnings:state.warnings});
        case 'get_config': {
          if (state.noLimits) return new Response(null,{status:403});
          const field = searchParams.get('keyword');
          return Response.json({config:{misc:{[field]:field==='download_free'?'2G':'10G'}}});
        }
      }
    }
    return Response.json([]);
  };
  const attach = () => {
    state.radarr = [{movieId:7,downloadId:'nzo-1',status:'downloading',size:9*GiB,sizeleft:GiB}];
    queue.slots = [slot];
  };
  const poll = () => sync(store,transport);
  const events = type => store.state(false).events.filter(e=>e.type===type);
  return {store,state,row,queue,slot,poll,events,attach};
}

test('new requests get a labeled estimate, download start uses actual size and configured reserves', async t=>{
  const {store,state,row,queue,poll,events,attach} = fixture(t);
  await poll();
  state.rows.push(row);
  await poll();
  const request = events('requested')[0];
  assert.equal(request.storage.estimated,true);
  assert.equal(request.storage.total,10*GiB);
  assert.match(message(request),/genug Speicher.*\nFilmgröße geschätzt/);
  attach();
  queue.diskspace1 = queue.diskspace2 = '17.6';
  await poll();
  await poll();
  const start = events('downloading')[0];
  assert.equal(start.storage.estimated,false);
  assert.equal(start.storage.needed,(8827+450)*1024**2);
  assert.equal(start.storage.reserve,10*GiB);
  assert.equal(start.storage.shortfall,start.storage.needed+10*GiB-Math.round(17.6*GiB));
  assert.equal(start.storage.verdict,'low');
  assert.match(message(start),/Download gestartet\nVermutlich zu wenig Speicher/);
  assert.match(message(start),/Es fehlen ca. 1,46 GiB/);
  assert.equal(events('storage').length,0);
  assert.deepEqual(state.calls.filter(c=>c[2]==='get_config').map(c=>c[3]).sort(),['complete_free','download_free']);
  assert.ok(state.calls.every(c=>c[4]==='GET'));
  assert.doesNotMatch(JSON.stringify(store.state(false)),/private/);
});

test('a SABnzbd outage leaves the Radarr lifecycle intact without a positive space claim',async t=>{
  const {state,row,poll,events,attach} = fixture(t);
  await poll();
  state.offline = true;
  state.rows.push(row);
  attach();
  await poll();
  for (const type of ['requested','downloading']) {
    const event = events(type)[0];
    assert.equal(event.storage.verdict,'unknown');
    assert.match(message(event),/Freier Speicher unbekannt/);
  }
  assert.equal(events('storage').length,0);
});

test('the first observation of a pause does not reuse older warnings or force outbox deliveries',async t=>{
  const {store,state,row,queue,slot,poll,events,attach} = fixture(t);
  state.rows.push(row);
  attach();
  queue.paused = true;
  queue.have_warnings = '1';
  state.warnings = ['Disk full! Forcing Pause'];
  slot.status = 'Paused';
  await poll();
  await poll();
  assert.equal(events('storage').length,0);
  assert.equal(store.pending(Date.now()).length,0);
});

test('global low-disk pause at 94 percent alerts once, survives polling, resumes and can alert again', async t=>{
  const {store,state,row,queue,poll,events,attach} = fixture(t);
  await poll();
  state.rows.push(row);
  attach();
  await poll();
  queue.paused = true;
  queue.have_warnings = '1';
  state.warnings = ['12:00 WARNING Angehalten wegen zu wenig freiem Speicherplatz /private/path'];
  await poll();
  await poll();
  let item = store.state(false).requests[0];
  assert.equal(item.stage,'downloading');
  assert.equal(item.diagnosis.problem,true);
  assert.equal(item.jobs['nzo-1'].paused,true);
  assert.equal(events('storage').length,1);
  const event = events('storage')[0];
  assert.equal(event.download.percent,94);
  assert.match(message(event),/🔴.*\nSpeicherwarnung\nDownload wegen Speichermangel angehalten/);
  assert.doesNotMatch(message(event),/genug Speicher/);
  assert.equal(event.deliveries.length,2);
  const sent = [];
  while (await deliver(store,{transport:async(url,opts)=>{
    sent.push(JSON.parse(opts.body)); return Response.json({ok:true});
  }})) { /* drain test outbox */ }
  assert.equal(sent.filter(m=>m.text?.includes('Speicherwarnung')).length,1);
  assert.equal(sent.filter(m=>m.type==='storage').length,1);
  assert.doesNotMatch(JSON.stringify([sent,store.state(false)]),/private/);
  queue.paused = false;
  await poll();
  item = store.state(false).requests[0];
  assert.equal(item.jobs['nzo-1'].paused,false);
  assert.equal(item.diagnosis,undefined);
  queue.paused = true;
  await poll();
  assert.equal(events('storage').length,1);
  state.warnings.push('12:10 Too little diskspace forcing PAUSE');
  await poll();
  assert.equal(events('storage').length,2);
  assert.equal(events('downloading').length,1);
});

test('manual pauses and unrelated warnings do not prove disk exhaustion', async t=>{
  const {store,state,row,slot,queue,poll,events,attach} = fixture(t);
  queue.have_warnings = '1';
  state.warnings = ['Old Disk full! Forcing Pause'];
  await poll();
  state.rows.push(row);
  attach();
  slot.status='Paused';
  state.warnings.push('Warning about a server');
  await poll();
  assert.equal(events('storage').length,0);
  queue.diskspace1 = '1';
  await poll();
  await poll();
  assert.equal(events('storage').length,1);
  assert.match(events('storage')[0].detail,/unbestätigt/);
  assert.equal(store.state(false).requests[0].diagnosis.problem,false);
});

test('falling free space warns once while running and real disk failures retain the failed lifecycle',async t=>{
  const {store,state,row,queue,poll,events,attach} = fixture(t);
  await poll();
  state.rows.push(row);
  attach();
  await poll();
  queue.diskspace1 = '0.5';
  await poll();
  await poll();
  assert.equal(events('storage').length,1);
  queue.slots = [];
  state.history = [{nzo_id:'nzo-1',status:'Failed',fail_message:'No space left on device /private/path'}];
  await poll();
  await poll();
  assert.equal(events('failed').length,1);
  assert.equal(events('failed')[0].deliveries.length,2);
  assert.match(events('failed')[0].detail,/Speichermangel/);
  assert.equal(store.state(false).requests[0].stage,'failed');
  assert.doesNotMatch(JSON.stringify(store.state(false)),/private/);
});

test('missing data never implies enough space, separate disks and 4K estimates use their own budgets', async ()=>{
  const get = async ()=>{throw Error('offline')};
  const unknown = await readSpace({diskspace1:'',diskspace2:'n/a'},get);
  assert.equal(estimate(unknown,null,null,{is4k:false}).verdict,'unknown');
  const space = await readSpace({diskspace1:'50',diskspace2:'30',diskspacetotal1:'80',diskspacetotal2:'90'},get);
  const film = estimate(space,null,null,{is4k:true});
  assert.equal(film.total,40*GiB);
  assert.equal(film.verdict,'low');
  assert.equal(film.folder,'Entpacken');
  assert.equal(film.limitsKnown,false);
  assert.equal(estimate(space).verdict,'unknown');
  assert.equal(estimate(space,null,{size:5*GiB,sizeleft:2*GiB}).verdict,'enough');
});

test('existing failure subscribers get the new filter once and can opt out', t=>{
  const dir = mkdtempDisposableSync(join(tmpdir(),'notifierr-space-'));
  const file = join(dir.path,'test.sqlite');
  let store = new Store(file);
  t.after(()=>{store.db.close();dir.remove()});
  store.save({...target,events:['failed']});
  store.db.exec('PRAGMA user_version=0');
  store.db.close();
  store = new Store(file);
  assert.deepEqual(store.config('Telegram').events,['failed','storage']);
  store.save({...target,events:['failed']});
  store.db.close();
  store = new Store(file);
  assert.deepEqual(store.config('Telegram').events,['failed']);
});
