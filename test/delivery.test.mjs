import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.mjs';
import { deliver, message } from '../lib/delivery.mjs';
import { createApp } from '../server.mjs';
import { seed } from '../lib/demo.mjs';

const hook = { kind:'Webhook', url:'https://example.invalid/path?secret=private', bearer:'secret-bearer',
  name:'Feed', events:['downloading','ready'], enabled:true };
const telegram = { kind:'Telegram', token:'123456:secret-token', chat:'-123',
  events:['downloading','ready'], enabled:true };
const item = { id:1,media:{title:'Ein Film <&>',type:'movie'} };

test('only confirmed availability is green in Telegram',()=>{
  for (const [type,marker] of [['imported','🟡'],['approved','🟡'],['failed','🔴'],['declined','🔴'],['ready','🟢']]) {
    assert.ok(message({...item,type,label:type}).startsWith(marker+' '));
  }
});

test('only subscribed events, JSON, ETA in plain Telegram text, secret redaction', async () => {
  const store = new Store();
  store.save(hook);
  store.save(telegram);
  store.emit(item,'requested','Seerr');
  const event = store.emit(item,'downloading','Radarr',{download:{percent:42,etaSeconds:126}});
  const sent = [];
  await deliver(store,{ transport:async (url,req)=>{
    sent.push({url,req,body:JSON.parse(req.body)});
    return Response.json({ok:true});
  } });
  assert.equal(sent.length,2);
  assert.deepEqual(sent[0].body,event);
  assert.equal(sent[0].req.headers.Authorization,'Bearer secret-bearer');
  assert.equal(sent[0].req.headers['X-Notifierr-Event-Id'],event.id);
  assert.equal(sent[0].req.redirect,'error');
  assert.equal(sent[1].body.text,'🟡 Ein Film <&>\nDownload gestartet\n42 %\nNoch ca. 3 Min.');
  assert.equal(sent[1].body.chat_id,'-123');
  assert.equal(sent[1].url,'https://api.telegram.org/bot123456:secret-token/sendMessage');
  assert.doesNotMatch(JSON.stringify(store.state(false)),/secret|private/);
});

test('retry respects order and Retry-After per destination without blocking others', async () => {
  const store = new Store();
  store.save(hook); store.save(telegram);
  store.emit(item,'downloading','Radarr');
  store.emit(item,'ready','Seerr');
  const seen = [];
  const transport = async (url,r) => {
    if (url !== hook.url) return Response.json({ok:true});
    seen.push(JSON.parse(r.body));
    return seen.length === 1 ? new Response(null,{status:429,headers:{'retry-after':'10'}}) : new Response(null,{status:204});
  };
  for (const now of [1,1000,9500]) await deliver(store,{transport,now});
  assert.equal(seen.length,1);
  assert.equal(store.state(false).events[0].deliveries[1].status,'sent');
  await deliver(store,{transport,now:10002});
  await deliver(store,{transport,now:11002});
  assert.deepEqual(seen.map(e=>e.type),['downloading','downloading','ready']);
  assert.equal(seen[0].id,seen[1].id);
});

test('editing a target never redirects pending deliveries or reuses credentials at a new URL', () => {
  const store = new Store();
  const id = store.save(hook);
  store.emit(item,'ready','Seerr');
  store.save({...hook,id,bearer:'',url:'https://new.invalid'});
  assert.equal(store.pending(Date.now()).length,0);
  assert.equal(store.config(id).bearer,'');
  store.save({kind:'Seerr',url:'http://one.invalid',key:'123',enabled:true});
  assert.throws(()=>store.save({kind:'Seerr',url:'http://two.invalid',key:'',enabled:true}));
  assert.throws(()=>store.save({...hook,url:'file:///etc/hosts'}));
  assert.throws(()=>store.save({...hook,events:[]}));
});

test('failed Telegram responses are not counted as sent', async () => {
  const store = new Store();
  store.save(telegram);
  store.emit(item,'ready','Seerr');
  await deliver(store,{transport: async ()=>Response.json({ok:false,description:'secret'})});
  assert.equal(store.state(false).events[0].deliveries[0].status,'error');
  assert.doesNotMatch(JSON.stringify(store.state(false)),/secret/);
});

async function start(t,options) {
  const store = new Store();
  const {server} = createApp(store,options);
  t.after(()=>{server.close();store.db.close();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {store,url:'http://127.0.0.1:'+server.address().port};
}
const post = (url,body,more={})=>fetch(url,{method:'POST',headers:{'content-type':'application/json','x-notifierr':'ui',...more},body:JSON.stringify(body)});

test('demo sandbox never sends to configured recipients or checks live services', async t=>{
  let calls = 0;
  const {store,url} = await start(t,{demo:true,transport:async()=>{calls++;throw Error('forbidden');}});
  await seed(store);
  const added = await post(url+'/ui/save',hook);
  const {id} = await added.json();
  for (const target of [id,'Telegram','Seerr','SABnzbd']) {
    assert.deepEqual(await (await post(url+'/ui/test',{id:target})).json(),{simulated:true});
  }
  assert.equal((await post(url+'/ui/sync',{})).status,404);
  assert.equal((await post(url+'/ui/simulate',{})).status,200);
  assert.equal(calls,0);
  assert.equal((await (await fetch(url+'/ui/state')).json()).events[0].type,'downloaded');
  assert.equal((await post(url+'/ui/remove',{id},{Origin:'https://else.invalid'})).status,403);
  assert.equal((await fetch(url+'/data/notifierr.sqlite')).status,404);
  assert.equal((await fetch(url+'/')).status,200);
});

test('password protects app and API, no simulation in live mode',async t=>{
  const {url} = await start(t,{password:'password'});
  const page = await fetch(url+'/');
  assert.equal(page.status,200);
  assert.equal(page.headers.has('www-authenticate'),false);
  assert.match(await page.text(),/autocomplete="current-password"/);
  assert.equal((await fetch(url+'/ui/state')).status,401);
  const credentials = {username:'admin',password:'password'};
  const login = url+'/ui/login';
  assert.equal((await post(login,credentials,{origin:'https://other.invalid'})).status,403);
  const bad = await post(login,{...credentials,password:'wrong'});
  assert.equal(bad.status,401);
  assert.equal(bad.headers.has('set-cookie'),false);
  assert.equal(bad.headers.has('www-authenticate'),false);
  const result = await post(login,credentials,{'x-forwarded-proto':'https'});
  assert.equal(result.status,200);
  const cookie = result.headers.get('set-cookie');
  assert.match(cookie,/Path=\/ui\/; HttpOnly; SameSite=Strict; Max-Age=43200; Secure/);
  const headers={cookie:cookie.split(';')[0]};
  assert.equal((await fetch(url+'/ui/state',{headers})).status,200);
  assert.equal((await post(url+'/ui/simulate',{},headers)).status,404);
  assert.equal((await post(url+'/ui/logout',{},headers)).status,200);
  assert.equal((await fetch(url+'/ui/state',{headers})).status,401);
});
