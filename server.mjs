import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { Store } from './lib/store.mjs';
import { Invalid, sources } from './lib/config.mjs';
import { snapshot } from './lib/sources.mjs';
import { sync } from './lib/tracker.mjs';
import { send, deliver, message } from './lib/delivery.mjs';
import { seed, simulate } from './lib/demo.mjs';

const assets = new Map([
  ['/', 'text/html'], ['/app.js', 'text/javascript'], ['/style.css', 'text/css'], ['/mark.svg', 'image/svg+xml']
]);

function authorized(req, password) {
  if (!password) return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
  const expected = Buffer.from('Basic ' + Buffer.from('admin:' + password).toString('base64'));
  const actual = Buffer.from(req.headers.authorization || '');
  return actual.length === expected.length && timingSafeEqual(expected, actual);
}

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
  let polling;
  const poll = () => {
    if (demo) throw new Invalid('In der Demo sind externe Aufrufe gesperrt.');
    return polling ??= sync(store, transport).finally(() => { polling = null; });
  };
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
      if (!authorized(req, password)) {
        if (password) res.setHeader('WWW-Authenticate', 'Basic realm="Notifierr", charset="UTF-8"');
        return reply(password ? 401 : 403, {});
      }
      const path = req.url;
      if (req.method === 'GET' && assets.has(path)) {
        const file = path === '/' ? '/index.html' : path;
        const data = readFileSync(new URL('./web' + file, import.meta.url));
        res.writeHead(200, { 'Content-Type': assets.get(path) + '; charset=utf-8' });
        return res.end(data);
      }
      if (req.method === 'GET' && path === '/ui/state') {
        const state = store.state(demo);
        state.events = state.events.map(event => ({ ...event, preview: message(event) }));
        return reply(200, state);
      }
      if (req.method !== 'POST') return reply(404, {});
      const origin = req.headers.origin;
      if (origin && !['http://', 'https://'].some(s => origin === s + req.headers.host)) return reply(403, {});
      const data = await body(req);
      if (path === '/ui/save') {
        const id = store.save(data);
        if (demo && sources.includes(id)) store.mark(id, { at: Date.now() });
        return reply(200, { id });
      }
      if (path === '/ui/remove') {
        if (!store.config(data.id)) throw new Invalid('Eintrag nicht gefunden.');
        store.remove(data.id);
        return reply(200, {});
      }
      if (path === '/ui/simulate' && demo) return reply(200, { id: await simulate(store, data.id) });
      if (path === '/ui/sync' && !demo) {
        await poll();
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
  return { server, poll };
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
  const { server, poll } = createApp(store, { demo, password });
  server.listen(port, host, () => {
    console.log(`Notifierr${demo ? ' · Demo' : ''} auf http://${host}:${port}`);
    if (!demo) {
      const start = () => poll().catch(() => console.error('Synchronisierung fehlgeschlagen.'));
      start();
      setInterval(start, 15000);
      let sending = false;
      setInterval(async () => {
        if (sending) return;
        sending = true;
        try { await deliver(store); }
        catch { console.error('Versandwarteschlange prüfen.'); }
        finally { sending = false; }
      }, 1200);
    }
  });
}
