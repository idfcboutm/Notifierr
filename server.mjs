import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { createSessions } from './lib/sessions.mjs';
import { Store } from './lib/store.mjs';
import { Invalid, sources } from './lib/config.mjs';
import { snapshot } from './lib/sources.mjs';
import { recheckSeerr, sync } from './lib/tracker.mjs';
import { checkJellyfin } from './lib/jellyfin.mjs';
import { createPosters } from './lib/posters.mjs';
import { send, deliver, message } from './lib/delivery.mjs';
import { seed, simulate } from './lib/demo.mjs';

const assets = new Map([
  ['/', 'text/html'], ['/app.js', 'text/javascript'], ['/style.css', 'text/css'], ['/mark.svg', 'image/svg+xml']
]);
const POLL_MS = 15_000;
const LIBRARY_MS = 10_000;
const DELIVERY_MS = 1_200;

async function body(req) {
  if (req.headers['content-type'] !== 'application/json' || req.headers['x-notifierr'] !== 'ui') {
    throw new Invalid('Ungültige Anfrage.');
  }
  let raw = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 12000) throw new Invalid('Eingabe zu lang.');
  }
  try {
    const data = JSON.parse(raw);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  throw new Invalid('JSON-Daten prüfen.');
}

export function createApp(store, { demo = false, password, transport } = {}) {
  const sessions = password ? createSessions(password, store.db) : null;
  const posters = createPosters(store, { demo, transport });
  const seerrChecks = new Map();
  let polling, syncTimer, deliveryTimer, rerun = false, pollError = false;
  let libraryTimer, checking;
  const library = () => {
    if (demo) throw new Invalid('In der Demo sind externe Aufrufe gesperrt.');
    return checking ??= checkJellyfin(store, transport).finally(() => { checking = null; });
  };
  const backgroundLibrary = () => library().catch(() => console.error('Jellyfin-Abgleich fehlgeschlagen.'));
  const poll = () => {
    if (demo) throw new Invalid('In der Demo sind externe Aufrufe gesperrt.');
    return polling ??= sync(store, transport).then(() => { pollError = false; }, error => {
      pollError = true;
      throw error;
    }).finally(() => {
      polling = null;
      if (rerun && syncTimer) {
        rerun = false;
        backgroundPoll();
      }
    });
  };
  const backgroundPoll = () => poll().catch(() => console.error('Synchronisierung fehlgeschlagen.'));
  function sourceChanged(id) {
    if (id === 'Seerr' || id === 'Jellyfin') posters.clear();
    if (!syncTimer || !sources.includes(id)) return;
    if (id === 'Jellyfin') {
      backgroundLibrary();
      return;
    }
    // A changed source invalidates an in-flight snapshot. Always follow up
    // with a fresh one, even if several settings were saved in quick succession.
    if (polling) rerun = true;
    else backgroundPoll();
  }
  function startBackground({ pollMs = POLL_MS, deliveryMs = DELIVERY_MS, libraryMs = LIBRARY_MS } = {}) {
    if (demo || syncTimer) return;
    syncTimer = setInterval(backgroundPoll, pollMs);
    libraryTimer = setInterval(backgroundLibrary, libraryMs);
    backgroundPoll();
    let sending = false;
    deliveryTimer = setInterval(async () => {
      if (sending) return;
      sending = true;
      try { await deliver(store, { transport }); }
      catch { console.error('Versandwarteschlange prüfen.'); }
      finally { sending = false; }
    }, deliveryMs);
  }
  const server = createServer(async (req, res) => {
    const reply = (code, data) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const path = req.url;
      const get = req.method === 'GET';
      const origin = req.headers.origin;
      if (req.method === 'POST' && origin && !['http://', 'https://'].some(s => origin === s + req.headers.host)) {
        return reply(403, {});
      }
      if (!sessions && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '')) {
        return reply(403, {});
      }
      if (sessions && get && path === '/') {
        res.writeHead(302, { Location: '/ui/' });
        return res.end();
      }
      if (sessions && req.method === 'POST' && path === '/ui/login') {
        return reply(sessions.login(req, res, await body(req)), {});
      }
      const signedIn = !sessions || sessions.valid(req);
      if (get && (assets.has(path) || path === '/ui/' || path === '/login.js')) {
        const home = path === '/' || path === '/ui/';
        const file = home ? (signedIn ? '/index.html' : '/login.html') : path;
        const type = home ? 'text/html' : assets.get(path) || 'text/javascript';
        const data = readFileSync(new URL('./web' + file, import.meta.url));
        res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
        return res.end(data);
      }
      if (!signedIn) return reply(401, {});
      const poster = req.method === 'GET' && /^\/ui\/posters\/(\d+)$/.exec(path);
      if (poster) {
        const result = await posters.get(Number(poster[1]));
        if (!result) {
          res.writeHead(204);
          return res.end();
        }
        res.writeHead(200, {
          'Content-Type': result.type, 'Content-Length': result.body.length,
          'Cache-Control':'private, max-age=900', 'Vary':'Cookie'
        });
        return res.end(result.body);
      }
      if (req.method === 'GET' && path === '/ui/state') {
        const state = store.state(demo);
        state.canLogout = !!sessions;
        state.poll = { seconds: POLL_MS / 1000, running: !!polling, failed: pollError };
        state.events = state.events.map(event => ({ ...event, preview: message(event) }));
        return reply(200, state);
      }
      if (req.method !== 'POST') return reply(404, {});
      const data = await body(req);
      if (sessions && path === '/ui/logout') {
        sessions.logout(req, res);
        return reply(200, {});
      }
      if (path === '/ui/save') {
        const id = store.save(data);
        if (demo && sources.includes(id)) store.mark(id, { at: Date.now() });
        sourceChanged(id);
        return reply(200, { id });
      }
      if (path === '/ui/remove') {
        if (!store.config(data.id)) throw new Invalid('Eintrag nicht gefunden.');
        store.remove(data.id);
        sourceChanged(data.id);
        return reply(200, {});
      }
      if (path === '/ui/simulate' && demo) return reply(200, { id: await simulate(store, data.id) });
      if (path === '/ui/recheck-seerr' && !demo) {
        const { id } = data;
        if (!seerrChecks.has(id)) {
          seerrChecks.set(id, recheckSeerr(store, id, transport).finally(() => seerrChecks.delete(id)));
        }
        return reply(200, await seerrChecks.get(id));
      }
      if (path === '/ui/sync' && !demo) {
        await poll();
        await library();
        return reply(200, {});
      }
      if (path === '/ui/test') {
        const config = store.config(data.id);
        if (!config) throw new Invalid('Eintrag zuerst speichern.');
        if (demo) return reply(200, { simulated: true });
        if (sources.includes(config.kind)) await snapshot(config, transport);
        else {
          const result = await send(config, {
            id: crypto.randomUUID(), type: 'test', label: 'Testnachricht',
            at: new Date().toISOString(), source: 'Notifierr', media: { title: 'Notifierr' }
          }, transport);
          if (result.error) throw new Invalid(result.error);
        }
        return reply(200, {});
      }
      reply(404, {});
    } catch (e) {
      if (e instanceof Invalid) return reply(400, { error: e.message });
      reply(500, { error: 'Interner Fehler. Konfiguration und Datenspeicher prüfen.' });
    }
  });
  server.once('close', () => {
    clearInterval(syncTimer);
    clearInterval(libraryTimer);
    clearInterval(deliveryTimer);
    syncTimer = null;
  });
  return { server, poll, startBackground };
}

if (import.meta.main) {
  const demo = process.argv.includes('--demo');
  const port = Number(process.env.PORT || (demo ? 4863 : 4862));
  const host = demo ? '127.0.0.1' : process.env.HOST || '127.0.0.1';
  const password = demo ? null : process.env.ADMIN_PASSWORD;
  if (host !== '127.0.0.1' && !password) throw new Error('ADMIN_PASSWORD für Netzwerkzugriff erforderlich.');
  if (!demo) mkdirSync('data', { recursive: true, mode: 0o700 });
  const store = new Store(demo ? ':memory:' : 'data/notifierr.sqlite');
  if (demo) await seed(store);
  const { server, startBackground } = createApp(store, { demo, password });
  server.listen(port, host, () => {
    console.log(`Notifierr${demo ? ' · Demo' : ''} auf http://${host}:${port}`);
    startBackground();
  });
}
