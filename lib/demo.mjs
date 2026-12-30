import { eventNames, sources } from './config.mjs';
import { createItem, record, stages } from './tracker.mjs';
import { deliver } from './delivery.mjs';

const titles = [
  ['Hinter dem Horizont', 'movie', 'sun'],
  ['Nordlicht', 'tv', 'night'],
  ['Orbit 7', 'movie', 'space'],
  ['Die letzte Welle', 'tv', null],
  ['Nachtschicht', 'movie', null]
];

function make(id, at) {
  const [title, type, art] = titles[(id - 1) % titles.length];
  const item = createItem({
    id, type, media: { title }, createdAt: new Date(at).toISOString(),
    seasons: type === 'tv' ? [{ seasonNumber: 2 }] : []
  });
  item.art = art;
  return item;
}

function advance(store, item, at, percent, etaSeconds) {
  const arr = item.media.type === 'movie' ? 'Radarr' : 'Sonarr';
  const step = stages[stages.indexOf(item.stage) + 1];
  const source = ['requested', 'approved', 'ready'].includes(step) ? 'Seerr'
    : ['downloading', 'downloaded'].includes(step) ? 'SABnzbd' : arr;
  const job = ['found', 'downloading', 'downloaded', 'importing', 'imported'].includes(step);
  record(store, item, { at })(step, source, job ? 'demo-' + item.id : null,
    step === 'downloading' ? { percent, etaSeconds } : {});
  store.put(item);
}

async function flush(store) {
  while (await deliver(store, { demo: true })) { /* simulated, no transport */ }
}

export async function seed(store) {
  const now = Date.now();
  for (const kind of sources) {
    store.save({ kind, url: 'http://' + kind.toLowerCase() + '.invalid', key: 'demo', enabled: true });
    store.mark(kind, { at: now });
  }
  store.save({ kind: 'Telegram', token: '0:demo', chat: '-10001234', enabled: true, events: eventNames });
  store.save({ kind: 'Webhook', name: 'Homelab-Feed', url: 'http://feed.invalid/events', enabled: true, events: eventNames });
  const stepsByTime = [];
  for (const [id, stage, minutes, percent, eta] of [
    [4, 'ready', 19], [1, 'importing', 6], [2, 'downloading', 3, 32, 1320], [3, 'downloading', 1, 68, 420]
  ]) {
    const end = now - minutes * 60000;
    const steps = stages.indexOf(stage);
    const item = make(id, end - steps * 75000);
    for (let j = 0; j <= steps; j++) stepsByTime.push({ item, at: item.created + j * 75000, percent, eta });
  }
  const failed = make(5, now - 36 * 60000);
  advance(store, failed, failed.created);
  record(store, failed, { at: now - 32 * 60000 })('failed', 'Seerr', null, {}, 'Anfrage fehlgeschlagen');
  store.put(failed);
  for (const { item, at, percent, eta } of stepsByTime.sort((a,b) => a.at-b.at)) {
    advance(store, item, at, percent, eta);
  }
  await flush(store);
}

export async function simulate(store, id) {
  const items = store.requests();
  const active = items.filter(i => !i.closed);
  const item = active.find(i => i.id === id) || active[0] || make((items[0]?.id || 0) + 1, Date.now());
  advance(store, item, Date.now(), 12, 1440);
  await flush(store);
  return item.id;
}
