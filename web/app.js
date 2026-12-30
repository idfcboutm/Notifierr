const $ = selector => document.querySelector(selector);
const dialog = $('dialog');
let data, version, filter = '', term = '', selected, busy = false, toastTimer, returnTo;
let group = 'all';
const groups = { all:'Alle', working:'In Arbeit', ready:'Bereit', problem:'Fehler' };
const tone = stage => stage === 'ready' ? 'ready' : ['failed','declined','storage'].includes(stage) ? 'problem' : 'working';
const requestTone = item => item.jobs[item.currentJobId]?.spaceAlert === 'stopped' ? 'problem' : tone(item.stage);
const pages = { overview: 'Übersicht', history: 'Verlauf', sources: 'Quellen', hooks: 'Webhooks', telegram: 'Telegram' };
const descriptions = {
  Seerr: 'Anfragen, Freigaben und gemeldete Verfügbarkeit',
  Jellyfin: 'Prüft importierte Filme und Staffeln alle 10 Sekunden direkt in der Bibliothek.',
  Radarr: 'Suche, Download und Import von Filmen',
  Sonarr: 'Suche, Download und Import von Serien',
  SABnzbd: 'Genauer Fortschritt und Restzeit für Usenet-Downloads',
};
const states = { sent: 'Zugestellt', simulated: 'Simuliert', pending: 'Ausstehend', error: 'Fehler', cancelled: 'Abgebrochen' };
const paths = {
  ready: '<circle cx="12" cy="12" r="9.5"/><path d="M10 8v8l6-4Z" fill="currentColor" stroke-width="1"/>',
  problem: '<path d="M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3ZM12 9v4m0 4h.01" stroke-width="2.1"/>',
  working: '<path d="M5 3h14M5 21h14M7 3v4l5 5-5 5v4M17 3v4l-5 5 5 5v4M9 19h6"/>',
  pause: '<circle cx="12" cy="12" r="9"/><path d="M10 9v6m4-6v6" stroke-width="2.6"/>',
  approved: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M9 3h6v4H9zM8 14l3 3 5-6"/>',
  found: '<circle cx="12" cy="12" r="7"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/><circle cx="12" cy="12" r="2" fill="currentColor"/>',
  downloaded: '<path d="M4 13v6q0 2 2 2h12q2 0 2-2v-6M6 8l4 4 8-9"/>',
  waiting: '<path d="M7 18H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2"/><circle cx="16" cy="16" r="6"/><path d="M16 13v3l2 1"/>',
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  history: '<path d="M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l4 2"/>',
  sources: '<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.2M7 17.5h.2"/>',
  hooks: '<path d="m8 16 4-7a4 4 0 1 1 5-2M9 10a5 5 0 1 0 4 7h5m-4-8 2 3a5 5 0 1 1 1 9"/>',
  telegram: '<path d="M21 3 3 10q-2 1 0 2l6 2 3 6q.7 2 2 0L22 4q.6-1.6-1-1ZM9 14l6-5"/>',
  next: '<path d="m9 6 6 6-6 6"/>',
  step: '<path d="m5 5 10 7-10 7ZM19 5v14"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v3q0 1 2 1h12q2 0 2-1v-3"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  import: '<path d="M3 7l9-4 9 4v10l-9 4-9-4ZM3 7l9 4 9-4m-9 4v10M8 5l9 4"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 16-6l2 3m0-6v6h-6m6 3a9 9 0 0 1-16 6l-2-3m0 6v-6h6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  demo: '<path d="M9 3h6m-5 0v7l-6 9q-1 2 2 2h12q3 0 2-2l-6-9V3M8 14h8"/>',
  warn: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4v-.5"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 10h4m10 0h4M3 15h4m10 0h4"/>',
  tv: '<rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 21h8"/>',
  play: '<path d="M7 4v16l13-8Z"/>',
  more: '<path d="M4 12h.2m7.8 0h.2m7.8 0h.2" stroke-width="4"/>'
};
const ico = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[c]);
const esc = escapeHTML;
const current = () => Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : 'overview';
const time = at => new Date(at).toLocaleTimeString('de-DE', { hour:'2-digit', minute:'2-digit' });
const clock = at => new Date(at).toLocaleTimeString('de-DE', { hour:'2-digit', minute:'2-digit', second:'2-digit' });
const date = at => new Date(at).toLocaleDateString('de-DE', { day:'2-digit', month:'2-digit' });
const get = id => data.configs.find(c => c.id === id);
const action = (cmd, value, text, cls = 'button', attrs = '') =>
  `<button type="button" class="${cls}" data-action="${cmd}" data-id="${esc(value)}" ${attrs}>${text}</button>`;
const title = (name, count) => `<h2>${esc(name)}${count == null ? '' : ` <span class="count">${count}</span>`}</h2>`;
const mediaType = m => (m.type === 'movie' ? 'Film' : 'Serie') +
  (m.seasons?.length ? ' · Staffel ' + m.seasons.join(', ') : '') + (m.is4k ? ' · 4K' : '');
const eventIcons = {
  requested: 'working', approved: 'approved', searching: 'search', found: 'found', downloading: 'download',
  progress: 'download', downloaded: 'downloaded', importing: 'import', imported: 'waiting',
  ready: 'ready', failed: 'problem', declined: 'problem', storage: 'problem'
};
const statusIcon = stage => `<span class="symbol tone-${tone(stage)}">${ico(eventIcons[stage])}</span>`;

// Keep the media icon underneath the poster until decoding succeeds.
document.addEventListener('load', event => {
  if (event.target.matches?.('img.poster')) event.target.classList.add('loaded');
}, true);
document.addEventListener('error', event => {
  if (event.target.matches?.('img.poster')) event.target.remove();
}, true);

function cover(item) {
  if (!item.art) {
    const img = !data.demo && Number.isSafeInteger(item.id)
      ? `<img class="poster" src="/ui/posters/${item.id}" alt="" loading="lazy" decoding="async">` : '';
    return `<span class="cover fallback">${ico(item.media.type === 'movie' ? 'film' : 'tv')}${img}</span>`;
  }
  const night = item.art === 'night', orbit = item.art === 'space';
  const colors = orbit ? ['#151023','#a13737','#ff9c4a'] : night ? ['#031438','#168c9c','#96ffe1'] : ['#a23923','#ff9e4c','#ffe097'];
  const id = 'art' + item.id;
  return `<svg class="cover" viewBox="0 0 64 88" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" x2="0.25" y2="1">${colors.map((c,i) => `<stop offset="${i * 0.45}" stop-color="${c}"/>`).join('')}</linearGradient></defs>
    <path fill="url(#${id})" d="M0 0h64v88H0z"/>
    ${orbit ? '<circle cx="34" cy="32" r="21" fill="#ffb267"/><circle cx="30" cy="31" r="21.4" fill="#281528"/><ellipse cx="32" cy="34" rx="36" ry="5" transform="rotate(-32 32 34)" stroke="#ffb582" fill="none"/>'
      : night ? '<path d="M0 4 34 31 64 17 26 46Z" fill="#5ff4c3" opacity=".5"/><path d="M0 6 26 41 64 18 27 35Z" fill="#99ffe3"/>'
      : '<circle cx="41" cy="36" r="16" fill="#fff1b1"/><path d="m0 39 15-6 19 10 11-2 19-9v56H0" fill="#c05936"/>'}
    <path d="M0 55 18 43 27 51 46 36 64 49V88H0Z" fill="${night ? '#125070' : '#672c35'}"/>
    <path d="M0 49 14 53 24 59 34 56 48 59 64 45V88H0Z" fill="#101726"/>
    <path d="M0 64 14 60 35 65 64 56V88H0Z" fill="#080e18"/>
    <text x="32" y="74" text-anchor="middle" fill="#fff" font-size="7" font-weight="800" letter-spacing="1">${orbit ? 'ORBIT 7' : night ? 'NORDLICHT' : 'HORIZONT'}</text>
  </svg>`;
}

const awaitingLibrary = stage => stage === 'imported' || stage === 'file';
const canRecheck = item => !data.demo && get('Seerr')?.enabled && !item.closed && awaitingLibrary(item.stage);
function checkButton(item, compact = false) {
  const label = compact ? 'Seerr prüfen' : 'Seerr erneut prüfen';
  return action('recheck', item.id, ico('refresh') + `<span>${label}</span>`,
    compact ? 'recheck compact' : 'recheck button',
    `aria-label="${label} für ${esc(item.media.title)} · ${esc(mediaType(item.media))}"`);
}
function observedSince(at) {
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60000));
  if (!minutes) return 'Gerade erfasst';
  if (minutes < 60) return `Seit ${minutes} Min.`;
  if (minutes < 1440) return `Seit ${Math.floor(minutes / 60)} Std.${minutes % 60 ? ' ' + minutes % 60 + ' Min.' : ''}`;
  return `Seit ${date(at)} ${time(at)} Uhr`;
}
function status(item, inTable = false) {
  const jobs = Object.values(item.jobs);
  const job = item.closed || item.throughToday || item.reconciled ? null :
    item.jobs[item.currentJobId] ?? (jobs.length === 1 ? jobs[0] : undefined);
  const stage = job?.stage || item.stage;
  const stale = job && !data.demo && Date.now() - job.updated > 90000 && stage === 'downloading';
  const percent = job?.percent;
  const eta = !stale && !job?.paused && job?.etaSeconds > 0 ? Math.ceil(job.etaSeconds / 60) : null;
  let label = job?.paused ? 'Pausiert' : stage === 'downloading' ? 'Download' : data.labels[stage];
  if (stale && !job.paused) label = 'Letzter Stand';
  if (job?.spaceAlert === 'stopped') label = 'Angehalten';
  if (job?.spaceAlert === 'failed') label = 'Speicherfehler';
  if (stage === 'file') label = 'Datei vorhanden';
  const ep = item.episodes;
  const dated = ep && ep.undated < ep.total;
  let subtitle = '';
  if (item.throughToday) label = 'Aktuell abspielbereit';
  if (dated && (ep.future || !item.closed)) {
    subtitle = `${ep.aired} von ${ep.total} Folgen erschienen`;
    if (awaitingLibrary(stage) && get('Sonarr')?.enabled && ep.files != null) label = `${ep.files}/${ep.aired} Folgen mit Datei`;
  } else if (item.media.type === 'tv' && jobs.length > 1 && job) {
    const count = jobs.filter(j => j.stage === 'imported').length;
    if (count) subtitle = `${count}/${jobs.length} Downloads importiert`;
  }
  const waiting = !get('Seerr')?.enabled && !data.demo ? 'Seerr deaktiviert' : get('Jellyfin')?.enabled ?
    (data.sync.Jellyfin?.error ? 'Jellyfin prüfen' : 'Warte auf Jellyfin') :
    data.sync.Seerr?.error ? 'Seerr-Abruf fehlgeschlagen' : 'Warte auf Seerr';
  const note = job?.spaceAlert === 'stopped' ? 'Zu wenig Speicher' : job?.spaceAlert ? 'Speicher prüfen' :
    item.throughToday ? 'Nächste Folge am ' + date(ep.next) :
    item.closed || tone(stage) === 'problem' ? time(item.updated) + ' Uhr' :
    awaitingLibrary(stage) ? waiting :
    item.diagnosis && ['requested','approved','searching'].includes(stage) ? observedSince(item.updated) : 'Restzeit offen';
  return `<span class="status ${stage} tone-${requestTone(item)}" ${inTable ? `id="status-${item.id}"` : ''}>
    <span class="symbol">${ico(job?.paused ? 'pause' : stale ? 'clock' : stage === 'file' ? 'waiting' : eventIcons[stage])}</span>
    <span class="status-copy"><span class="line">${esc(label)}${percent != null && (stage === 'downloading' || job.paused) ? `<b>${percent} %</b>` : ''}</span>
    ${subtitle ? `<small>${esc(subtitle)}</small>` : ''}
    ${percent != null && stage === 'downloading' ? `<progress max="100" value="${percent}" aria-label="Download"></progress>` : ''}
    </span></span><span class="eta tone-${requestTone(item)}">${eta ? ico('clock') + 'ca. ' + eta + ' Min.' : note}
    ${inTable && canRecheck(item) ? checkButton(item, true) : ''}</span>`;
}

function activeRow(item) {
  const title = `${cover(item)}<span><strong>${esc(item.media.title)}</strong>
    <small>${esc(mediaType(item.media))}</small></span>`;
  return `<div class="active-row tone-${requestTone(item)}" data-id="${item.id}">
    ${action('request', item.id, title, 'media open-request', `aria-describedby="status-${item.id}"`)}
    ${status(item, true)}${ico('next')}</div>`;
}
function entry(e, compact, attempts) {
  const error = e.deliveries.some(d => d.status === 'error');
  const attempt = attempts?.get(e.download?.id);
  const picture = !compact && !attempts && !data.demo ? cover({ id:e.requestId, media:e.media }) : '';
  return action('event', e.id, `${picture}${statusIcon(e.type)}
    <span class="entry-copy"><strong>${esc(e.label)}${e.type === 'progress' ? ' · '+e.download.percent+' %' : ''}</strong>
    <small>${attempt ? 'Versuch '+attempt : esc(e.media.title)}${e.download?.episodes?.length ? ' · '+esc(e.download.episodes.join(', ')) : ''} · ${esc(e.source)}</small></span>
    ${error ? '<span class="error">Versandfehler</span>' : ''}
    <time>${compact && date(e.at) === date(Date.now()) ? '' : date(e.at)+' '}${time(e.at)}</time>${ico('next')}`, 'entry tone-' + tone(e.type));
}
function heading(button = '') {
  return `<header><h1>${pages[current()]}</h1>${button}</header>`;
}
function targetIcon(c) {
  return `<span class="symbol ${c.kind.toLowerCase()}">${ico(c.kind === 'Telegram' ? 'telegram' : 'hooks')}</span>`;
}
function pollInfo() {
  if (data.demo || !get('Seerr')?.enabled) return '';
  const interval = data.poll?.seconds ?? 15;
  const last = data.sync.cursor?.at;
  const late = last && Date.now() - last > 3 * interval * 1000;
  const issue = data.poll?.failed || data.sync.Seerr?.error;
  const label = issue ? 'Abruf fehlgeschlagen' : late ? 'Abruf verzögert' :
    data.poll?.running ? 'Abruf läuft' : `Automatisch alle ${interval} s`;
  const stamp = last ? clock(last) : '';
  return `<small class="sync-time ${issue || late ? 'error' : ''}">${label}${stamp ? ' · Stand '+stamp : ''}</small>`;
}
function requestTable(connected) {
  const rows = [...data.requests, ...(data.recent || [])].sort((a,b) => b.updated - a.updated || b.id - a.id);
  const filtered = group === 'all' ? rows : rows.filter(i => requestTone(i) === group);
  const filters = Object.entries(groups).map(([key,label]) => {
    const count = key === 'all' ? rows.length : rows.filter(i => requestTone(i) === key).length;
    return action('group', key, `${key === 'all' ? '' : ico(key)}${label} <b>${count}</b>`,
      'group tone-' + key, `aria-pressed="${group === key}"`);
  }).join('');
  return `<section>
    <div class="section-head request-heading">${title('Anfragen')}${pollInfo()}</div>
    ${rows.length ? `<div class="groups" role="group" aria-label="Anfragen nach Status filtern">${filters}</div>` : ''}
    ${filtered.length ? `<div class="panel active">
      <div class="labels"><span>Titel</span><span>Status</span><span>Zeit</span></div>
      ${filtered.map(activeRow).join('')}</div>` :
      rows.length ? `<p class="panel empty">Keine Anfragen mit diesem Status.</p>` :
      `<div class="panel empty"><strong>${connected ? 'Keine laufenden Anfragen' : 'Seerr verbinden'}</strong>
      <p>${connected ? 'Neue Anfragen erscheinen hier automatisch.' : 'Verbinde zuerst Seerr, um deine Filme und Serien zu verfolgen.'}</p>
      ${!connected ? '<a href="#sources" class="primary">Quellen einrichten</a>' : ''}</div>`}
    ${data.recent?.length ? '<small class="retention">Abgeschlossene Anfragen bleiben 24 Stunden sichtbar.</small>' : ''}
  </section>`;
}
function overview() {
  const targets = data.configs.filter(c => c.events);
  const errors = data.sources.filter(s => data.sync[s]?.error || data.sync[s]?.warning);
  const connected = get('Seerr')?.enabled;
  return heading(data.demo ? action('simulate', '', ico('step') + 'Schritt simulieren', 'primary')
    : connected ? action('sync', '', ico('refresh')+'Aktualisieren') : '') +
    (errors.length ? `<a class="alert" href="#sources">${ico('warn')}${errors.join(', ')} prüfen ${ico('arrow')}</a>` : '') +
    requestTable(connected) +
    `<div class="columns"><section>
      <div class="section-head">${title('Letzte Ereignisse')}<a href="#history">Verlauf ${ico('arrow')}</a></div>
      <div class="panel">${data.events.slice(0,5).map(e => entry(e,true)).join('') || '<p class="empty">Noch keine Ereignisse.</p>'}</div>
    </section>
    <section><div class="section-head">${title('Benachrichtigungen')}</div>
      <div class="panel">${targets.length ? targets.map(c => {
        const last = data.events.flatMap(e => e.deliveries).find(d => d.target === c.id);
        const info = !c.enabled ? 'Deaktiviert' : last ? states[last.status] : 'Noch kein Versand';
        return action('edit', c.id, `${targetIcon(c)}<span class="entry-copy"><strong>${esc(c.name)}</strong>
        <small>${c.kind === 'Telegram' ? 'Telegram-Bot' : 'Webhook'}</small></span>
        <span class="delivery ${last?.status || ''}">${info}</span>${ico('next')}`, 'entry');
      }).join('') : `<div class="empty">Wähle ein Ziel für deine Meldungen.<p><a href="#telegram">Telegram</a> · <a href="#hooks">Webhooks</a></p></div>`}</div>
      ${data.demo ? `<div class="note">${ico('demo')}<div><strong>Demomodus</strong><small>Alle Anfragen und Zustellungen sind simuliert. Es werden keine Nachrichten verschickt.</small></div></div>` : ''}
    </section></div>`;
}

function historyRows() {
  const events = data.events.filter(e => (!filter || filter === e.type) &&
    e.media.title.toLocaleLowerCase().includes(term.trim().toLocaleLowerCase()));
  return events.map(e => entry(e, false)).join('') || '<p class="empty">Keine passenden Ereignisse.</p>';
}
function historyPage() {
  return heading() + `<div class="filters"><input aria-label="Titel suchen" id="search" type="search" placeholder="Titel suchen" value="${esc(term)}">
    <select aria-label="Ereignis" id="filter"><option value="">Alle Ereignisse</option>${Object.entries(data.labels).map(([v,l]) =>
      `<option value="${v}" ${filter === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
    <div class="panel" id="entries">${historyRows()}</div>`;
}

function configRow(id) {
  const c = get(id);
  const source = data.sources.includes(id);
  const kind = c?.kind || id;
  const sync = data.sync[id];
  const text = source ? descriptions[id] : kind === 'Webhook' ? c.host : 'Nachrichten an einen Chat oder Kanal';
  const state = !c ? 'Nicht eingerichtet' : !c.enabled ? 'Deaktiviert' :
    source && sync?.error ? 'Fehler' : data.demo ? 'Simuliert' : !source ? 'Aktiv' : sync ? 'Verbunden' : 'Gespeichert';
  return `<article class="panel config">
    ${source ? `<span class="symbol">${ico('sources')}</span>` : targetIcon({ kind })}
    <div class="copy"><strong>${esc(c?.name || id)}</strong><small>${esc(text)}</small>
    ${c?.enabled && (sync?.error || sync?.warning) ? `<small class="error">${esc(sync.error || sync.warning)}</small>` : ''}
    <small>${state}${c?.enabled && sync?.at && !data.demo ? ' · '+time(sync.at) : ''}${c?.events ? ' · '+c.events.length+' Ereignisse' : ''}</small></div>
    <div class="buttons">${c ? action('test', id, data.demo ? 'Test simulieren' : source ? 'Verbindung testen' : 'Test senden') : ''}
      ${action('edit', id, c ? 'Bearbeiten' : 'Einrichten', c ? 'button' : 'primary')}</div>
  </article>`;
}
function configuration(page) {
  const sources = page === 'sources', hooks = page === 'hooks';
  const lead = sources ? 'Seerr liefert die Anfragen, Radarr und Sonarr melden den Import. Mit Jellyfin kann Notifierr anschließend die Verfügbarkeit direkt prüfen.'
    : hooks ? 'Sende für jedes ausgewählte Ereignis ein JSON-Objekt per HTTP POST an eine eigene URL.'
    : 'Erstelle in Telegram über @BotFather einen Bot und starte den Chat mit ihm. Hinterlege hier das Bot-Token und die Chat-ID.';
  const configs = sources ? data.sources : hooks ? data.configs.filter(c => c.kind === 'Webhook').map(c => c.id) : ['Telegram'];
  return heading(hooks ? action('edit','Webhook',ico('plus')+'Webhook hinzufügen','primary') : '') +
    `<p class="lead">${lead}</p>${data.demo ? '<p class="alert">Demo mit Beispieldaten. Bitte keine echten Zugangsdaten eintragen.</p>' : ''}
    ${configs.map(configRow).join('') || '<div class="panel empty">Du hast noch keinen Webhook eingerichtet.</div>'}
    ${sources && !data.demo && get('Seerr')?.enabled ? action('sync', '', ico('refresh')+'Jetzt abrufen') : ''}`;
}

function render() {
  if (!data) return;
  const page = current();
  document.title = pages[page] + ' · Notifierr';
  const focused = document.activeElement;
  const actionId = focused?.dataset?.id;
  const command = focused?.dataset?.action;
  const nav = Object.entries(pages).map(([key,label]) =>
    `${key === 'sources' ? '<span class="category">Einrichtung</span>' : ''}<a href="#${key}" ${key === page ? 'aria-current="page"' : ''}>
    ${ico(key)}<span>${label}</span></a>`).join('');
  if ($('#nav').dataset.page !== page) {
    $('#nav').innerHTML = nav;
    $('#nav').dataset.page = page;
    if (focused?.closest('nav')) $('#nav [aria-current]').focus({ preventScroll:true });
  }
  $('#mode').innerHTML = data.canLogout ? '<button id="logout" type="button">Abmelden</button>' : data.demo ? ico('demo') + 'Demomodus' : ico('sources') + 'Lokal';
  $('#page').innerHTML = page === 'overview' ? overview() : page === 'history' ? historyPage() : configuration(page);
  if (focused && !focused.isConnected && command) {
    [...document.querySelectorAll('#page [data-action]')].find(b => b.dataset.id === actionId && b.dataset.action === command)?.focus({ preventScroll: true });
  }
}
function modal(heading, html, stage) {
  selected = null;
  if (!dialog.open) returnTo = document.activeElement;
  dialog.innerHTML = `<div class="modal-head"><h2 id="modal-heading" class="${stage ? 'tone-'+tone(stage) : ''}">${stage ? statusIcon(stage) : ''}${esc(heading)}</h2>
    ${action('close','',ico('close'),'close','aria-label="Schließen"')}</div>
    <div class="modal-body">${html}</div>`;
  if (!dialog.open) dialog.showModal();
  else dialog.querySelector('.close').focus();
  dialog.scrollTop = 0;
}
function availabilityTiming(events, manual) {
  const ready = events.find(e => e.type === 'ready');
  const imported = events.find(e => e.type === 'imported');
  if (!ready || !imported || ready.initialSync || imported.initialSync) return '';
  const start = Date.parse(imported.at);
  const end = Date.parse(ready.at);
  if (!(end > start)) return '';
  const seconds = Math.round((end - start) / 1000);
  const elapsed = seconds < 60 ? `${seconds} Sek.` : `${Math.floor(seconds / 60)} Min. ${seconds % 60} Sek.`;
  return `<small class="timing">Letzte Importmeldung um ${clock(start)} Uhr · ${esc(ready.source)} bestätigte die Verfügbarkeit${manual ? ' bei der manuellen Prüfung' : ''} um ${clock(end)} Uhr (${elapsed} später).</small>`;
}
function diagnosisNote(item) {
  const check = item?.diagnosis;
  if (!check) return '';
  const { source, title, detail, problem, at } = check;
  const symbol = problem ? 'problem' : item.jobs[item.currentJobId]?.paused ? 'pause' :
    ['approved','searching'].includes(item.stage) ? 'search' : 'clock';
  return `<section class="diagnosis" aria-label="Aktueller Stand">
    <div class="diagnosis-heading">
      <h3 class="line tone-${problem ? 'problem' : 'working'}">${ico(symbol)}${esc(source)} · ${esc(title)}</h3>
      ${at ? `<small>Stand ${date(at)} ${time(at)} Uhr</small>` : ''}
    </div>
    <p>${esc(detail)}</p>
  </section>`;
}
function availabilityNotes(item) {
  if (!item || data.demo || item.closed || (!item.throughToday && !awaitingLibrary(item.stage))) return '';
  const lines = [];
  if (item.priorImport) {
    const { source, at } = item.priorImport;
    lines.push(`${source} · Import vom ${date(at)} um ${time(at)} Uhr im Verlauf gefunden.`);
  }
  const ep = item.episodes;
  if (item.media.type === 'tv') {
    for (const season of item.seasonDifferences || []) {
      lines.push(`Staffel ${season.number} umfasst bei Sonarr ${season.sonarr} Folgen und bei Seerr ${season.seerr}. Für den Abgleich gilt die Zählung von Sonarr.`);
    }
    if (ep && ep.undated < ep.total) {
      if (get('Sonarr')?.enabled && ep.files != null) lines.push(`Sonarr meldet für ${ep.files} von ${ep.aired} erschienenen Folgen eine Datei.`);
      if (ep.undated) lines.push(`Für ${ep.undated === 1 ? 'eine Folge' : ep.undated + ' Folgen'} fehlt der Sendetermin.`);
      if (ep.future && !item.throughToday) lines.push(`Nächste Folge am ${date(ep.next)}`);
      if (item.throughToday) lines.push(`${item.confirmedBy} bestätigt alle bisher erschienenen Folgen. Die Anfrage bleibt für neue Folgen aktiv.`);
    } else lines.push('Die Sendetermine sind noch unbekannt. Ein Download kann mehrere Folgen enthalten.');
  } else {
    const file = item.movieFile;
    const states = {
      present:'Datei vorhanden', missing:'Keine Datei mehr hinterlegt', mismatch:'Film-IDs stimmen nicht überein',
      unknown:'Dateistatus unbekannt', unreachable:'Dateistatus nicht abrufbar', notFound:'Film nicht gefunden'
    };
    if (file && get('Radarr')?.enabled) lines.push(`Radarr · ${time(file.at)} Uhr · ${states[file.state]}`);
    if (item.seerrLinked != null) lines.push(item.seerrLinked ?
      'Seerr hat eine Jellyfin-ID für den Film.' : 'Seerr liefert keine Jellyfin-ID für diese Filmversion.');
    if (item.media.tmdbId) lines.push(`TMDB-ID ${item.media.tmdbId}${item.external ? ' · Radarr-ID '+item.external : ''}`);
  }
  const setup = !get('Jellyfin')?.enabled && !item.throughToday ?
    action('edit','Jellyfin',ico('sources')+'Jellyfin für die direkte Prüfung einrichten','setup-library') : '';
  return `<div class="availability-notes">${lines.map(line=>`<small>${esc(line)}</small>`).join('')}${setup}</div>`;
}
function seerrNote(item, error) {
  if (!item || data.demo) return '';
  const check = item.seerrCheck;
  if (!canRecheck(item) && !check?.ready) return '';
  const hint = item.media.type === 'tv' ?
    'Seerr hat die angefragten Staffeln noch nicht vollständig bestätigt.' :
    item.seerrStatus || 'Seerr hat den Film noch nicht als verfügbar bestätigt.';
  const message = check ? `Manuell geprüft am ${date(check.at)} um ${clock(check.at)} Uhr · ${check.detail}` : hint;
  return `<div class="seerr-note"><small role="status" class="${error ? 'error' : ''}">${esc(error || message)}</small>
    ${canRecheck(item) ? checkButton(item) : ''}</div>`;
}
function showRequest(id, checkError) {
  const events = data.events.filter(e => e.requestId === id);
  const item = data.requests.find(i => i.id === id) || data.recent?.find(i => i.id === id);
  const media = item?.media || events[0]?.media;
  if (!media) return dialog.close();
  if (item?.closed) checkError = null;
  const timing = item && !item.closed ? '' : availabilityTiming(events, item?.seerrCheck?.ready);
  const check = get('Jellyfin')?.enabled && item?.libraryCheck;
  const libraryNote = check && item.closed === check.ready ?
    `<small>Jellyfin · ${time(check.at)} Uhr · ${esc(check.detail)}</small>` : '';
  const attempts = new Map();
  if (media.type === 'movie') {
    const ids = item ? Object.keys(item.jobs) :
      [...new Set(events.toReversed().map(e => e.download?.id).filter(Boolean))];
    if (ids.length > 1) ids.forEach((key, index) => attempts.set(key, index + 1));
  }
  modal(media.title, `<div class="section-head"><div class="media">${data.demo ? '' : cover({ id,media })}<small>${esc(mediaType(media))} · Anfrage #${id}</small></div>
    ${item && !item.closed && data.demo ? action('simulate', id, ico('step')+'Schritt simulieren') : ''}</div>
    ${item ? `<div class="detail-state">${status(item)}</div>` : ''}
    ${diagnosisNote(item)}
    ${availabilityNotes(item)}
    ${timing ? '' : seerrNote(item, checkError)}
    ${item?.throughToday ? '' : libraryNote}
    ${timing}
    ${events.some(e => e.initialSync) ? '<small>Beim ersten Abruf übernommen. Die Uhrzeit des Ereignisses steht, falls bekannt, in den Details.</small>' : ''}
    ${events.map(e => entry(e,false,attempts)).join('') || '<p>Keine Ereignisse im aktuellen Verlauf.</p>'}`);
  selected = { kind:'request', id, checkError };
}
function showEvent(id) {
  const event = data.events.find(e => e.id === id);
  if (!event) return dialog.close();
  const { deliveries, preview, ...payload } = event;
  modal(event.label, `<div class="media">${data.demo ? '' : cover({id:event.requestId,media:event.media})}<div><strong>${esc(event.media.title)}</strong>
    <small>${esc(event.source)} · ${event.type === 'requested' ? 'Angefragt' : 'Erfasst'} am ${new Date(event.at).toLocaleString('de-DE')}</small></div></div>
    ${event.occurredAt ? `<small>Zeitpunkt laut ${esc(event.source)} · ${new Date(event.occurredAt).toLocaleString('de-DE')}</small>` : ''}
    ${event.initialSync ? '<small>Beim ersten Abruf übernommen. Dafür wurde keine Nachricht gesendet.</small>' : ''}
    ${event.detail ? `<p>${esc(event.detail)}</p>` : ''}
    <h3>Zustellung</h3>${deliveries.map(d => `<div class="delivery-row">
    <span>${esc(d.name)}</span><span class="${d.status}">${states[d.status]}${d.error ? ' · '+esc(d.error) : ''}</span></div>`).join('') || '<small>Kein Versand für dieses Ereignis.</small>'}
    <h3>Telegram-Vorschau</h3><pre>${esc(preview)}</pre>
    <details><summary>Webhook-JSON ansehen</summary><pre>${esc(JSON.stringify(payload, null, 2))}</pre></details>
    ${action('request',event.requestId,'Zum Anfrageverlauf', 'button')}`, event.type);
  selected = { kind:'event', id };
}

function refreshDetails() {
  const top = dialog.scrollTop;
  const focused = document.activeElement;
  const expanded = !!dialog.querySelector('details[open]');
  const { kind, id } = selected;
  if (kind === 'request') showRequest(id, selected.checkError);
  else showEvent(id);
  if (!dialog.open) return;
  if (expanded) dialog.querySelector('details').open = true;
  const next = focused.tagName === 'SUMMARY' ? dialog.querySelector('summary') :
    [...dialog.querySelectorAll('button')].find(btn =>
      btn.dataset.action === focused.dataset.action && btn.dataset.id === focused.dataset.id);
  next?.focus({ preventScroll:true });
  dialog.scrollTop = top;
  if (next && (next.getBoundingClientRect().top < dialog.querySelector('.modal-head').getBoundingClientRect().bottom ||
      next.getBoundingClientRect().bottom > dialog.getBoundingClientRect().bottom)) next.scrollIntoView({ block:'nearest' });
}
dialog.addEventListener('close', () => {
  selected = null;
  if (returnTo?.dataset?.action && !returnTo.isConnected) {
    const replacement = [...document.querySelectorAll('#page [data-action]')].find(b =>
      b.dataset.action === returnTo.dataset.action && b.dataset.id === returnTo.dataset.id);
    (replacement || $('#nav [aria-current]')).focus({ preventScroll:true });
  }
});
function edit(id) {
  const c = get(id);
  const kind = c?.kind || id;
  const source = data.sources.includes(kind);
  const optional = c ? 'Unverändert' : '';
  const input = (name, label, value='', placeholder='', type='text', required=true) =>
    `<label>${label}<input type="${type}" name="${name}" placeholder="${esc(placeholder)}" value="${esc(value)}"
      ${required ? 'required' : ''} ${!required && c ? 'aria-describedby="saved-help"' : ''} autocomplete="off" spellcheck="false"></label>`;
  const check = (name, label, checked, value = 'on') =>
    `<label class="choice"><input type="checkbox" name="${name}" value="${value}" ${checked ? 'checked' : ''}>${esc(label)}</label>`;
  const fields = source ? input('url','Basis-URL',c?.url,'http://'+kind.toLowerCase()+':'+({ Seerr:5055,Radarr:7878,Sonarr:8989,SABnzbd:8080,Jellyfin:8096 })[kind],'url') +
    input('key','API-Schlüssel','',optional,'password',!c) :
    kind === 'Telegram' ? input('token','Bot-Token','',optional,'password',!c) + input('chat','Chat-ID oder @Kanal',c?.chat) :
    input('name','Name',c?.name,'Mein Feed') + input('url','Ziel-URL', '', c ? 'Gespeichert · '+c.host : 'https://…','url',!c) +
    input('bearer','Bearer-Token (optional)','','Bei URL-Wechsel neu eingeben','password',false) +
    (c?.hasBearer ? check('clearBearer', 'Gespeichertes Token entfernen', false) : '');
  modal(kind + (c ? ' bearbeiten' : ' einrichten'), `<form id="settings">
    <input type="hidden" name="kind" value="${esc(kind)}">${c ? `<input type="hidden" name="id" value="${esc(id)}">` : ''}
    ${data.demo ? '<p class="alert">Demo · Keine echten Zugangsdaten eintragen.</p>' : ''}
    ${kind === 'Jellyfin' ? '<p class="source-hint">Verwende die vom Container erreichbare Serveradresse und einen eigenen Jellyfin-API-Schlüssel. Bereits importierte Titel werden beim ersten Treffer ohne nachträgliche Nachrichten übernommen.</p>' : ''}
    ${fields}${c ? `<small id="saved-help">${source ? 'Bei gleicher URL bleibt ein leeres Schlüsselfeld unverändert. Bei einem Wechsel den Schlüssel erneut eingeben.' :
      kind === 'Telegram' ? 'Lass das Token-Feld leer, um das gespeicherte Token zu behalten.' :
      'Leere Felder behalten die gespeicherte URL und das Token. Bei einer neuen URL das Token erneut eingeben.'}</small>` : ''}
    ${check('enabled','Aktiv', c?.enabled ?? true)}
    ${source ? '' : `<fieldset><legend>Ereignisse</legend><div class="choices">${Object.entries(data.labels).map(([v,l]) =>
      check('events', l, c ? c.events.includes(v) : true, v)).join('')}</div>
      <small>„Download läuft“ meldet die Schwellen 25, 50 und 75 %.</small></fieldset>`}
    <p class="error" role="alert"></p>
    <footer>${c && !source ? '<small>Änderungen brechen ausstehende Zustellungen an dieses Ziel ab.</small>' : ''}
    <div class="buttons">${c ? action('remove',id,'Entfernen','danger') : ''}<button class="primary" type="submit">Speichern</button></div>
    </footer>
  </form>`);
}

function toast(text, error = false) {
  const box = $('#toast');
  clearTimeout(toastTimer);
  box.textContent = text;
  box.className = error ? 'error show' : 'show';
  toastTimer = setTimeout(() => { box.className = ''; }, 4000);
}
async function api(path, body) {
  const response = await fetch('/ui/' + path, body === undefined ? { signal: AbortSignal.timeout(12000) } : {
    method:'POST', headers:{ 'Content-Type':'application/json', 'X-Notifierr':'ui' }, body: JSON.stringify(body)
  });
  if (response.status === 401) location.reload();
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Anfrage konnte nicht verarbeitet werden.');
  return result;
}
let generation = 0;
let loading = false;
async function load(force = false) {
  if (loading && !force) return;
  loading = true;
  const seq = ++generation;
  try {
    const next = await api('state');
    if (seq !== generation) return;
    $('#offline').hidden = true;
    const hash = JSON.stringify(next);
    if (!force && ((dialog.open && !selected) || ['INPUT','SELECT'].includes(document.activeElement.tagName))) return;
    if (!force && hash === version) {
      const stamp = $('.sync-time');
      if (stamp) stamp.outerHTML = pollInfo();
      return;
    }
    version = hash;
    data = next;
    render();
    if (dialog.open && selected) refreshDetails();
  } catch {
    if (seq === generation) $('#offline').hidden = false;
  } finally {
    if (seq === generation) loading = false;
  }
}
async function run(button, task) {
  if (busy) return;
  busy = true;
  button.setAttribute('aria-busy','true');
  try { await task(); }
  catch(e) {
    const field = dialog.querySelector('form .error');
    if (field && dialog.open) { field.textContent = e.message; field.scrollIntoView({ block: 'nearest' }); }
    else toast(e.message, true);
  } finally { button.removeAttribute('aria-busy'); busy = false; }
}
document.addEventListener('click', event => {
  if (event.target.id === 'logout') {
    return run(event.target, async () => {
      await api('logout', {});
      location.replace('/ui/');
    });
  }
  const btn = event.target.closest('[data-action]');
  if (!btn) return;
  const { action: cmd, id } = btn.dataset;
  if (cmd === 'group') {
    group = id;
    render();
    return;
  }
  if (cmd === 'close') return dialog.close();
  if (cmd === 'edit') return edit(id);
  if (cmd === 'request') return showRequest(Number(id));
  if (cmd === 'event') return showEvent(id);
  if (cmd === 'remove') {
    return modal('Eintrag entfernen?', `<p>${id === 'Seerr' ? 'Damit werden alle Anfragen, der Verlauf und ausstehende Zustellungen gelöscht.' : 'Die Konfiguration und noch ausstehende Zustellungen für diesen Eintrag werden entfernt.'}</p>
      <div class="buttons">${action('edit',id,'Abbrechen')}${action('delete',id,'Jetzt entfernen','danger')}</div>`);
  }
  run(btn, async () => {
    if (cmd === 'recheck') {
      const requestId = Number(id);
      const item = data.requests.find(i => i.id === requestId);
      const here = () => dialog.open && selected?.kind === 'request' && selected.id === requestId;
      try {
        const result = await api('recheck-seerr', { id:requestId });
        if (here()) selected.checkError = null;
        await load(true);
        if (!here()) toast(`${item.media.title} · ${result.detail}`);
      } catch (error) {
        const note = here() && dialog.querySelector('.seerr-note small');
        if (!note) throw error;
        note.classList.add('error');
        selected.checkError = 'Prüfung fehlgeschlagen. ' + error.message;
        note.textContent = selected.checkError;
      }
      return;
    }
    if (cmd === 'test') {
      const result = await api('test',{ id });
      return toast(result.simulated ? 'Test simuliert · Kein Netzwerkzugriff' :
        data.sources.includes(id) ? 'Verbindung erfolgreich' : 'Testnachricht gesendet');
    }
    if (cmd === 'delete') {
      await api('remove', { id });
      dialog.close();
      toast('Eintrag entfernt');
    }
    if (cmd === 'simulate') {
      await api('simulate', { id:Number(id) });
      await load(true);
      if (!dialog.open) toast(data.events[0].media.title + ' · ' + data.events[0].label);
      return;
    }
    if (cmd === 'sync') await api('sync',{});
    await load(true);
    if (cmd === 'sync') {
      const error = data.sync.Seerr?.error || data.sync.Jellyfin?.error;
      toast(error || 'Abruf abgeschlossen', !!error);
    }
  });
});
document.addEventListener('submit', event => {
  event.preventDefault();
  const form = new FormData(event.target);
  const body = { ...Object.fromEntries(form), events:form.getAll('events'), enabled:form.has('enabled'), clearBearer:form.has('clearBearer') };
  run(event.submitter || event.target, async () => {
    await api('save', body);
    dialog.close();
    toast('Gespeichert');
    await load(true);
  });
});
document.addEventListener('input', event => {
  if (!['search','filter'].includes(event.target.id)) return;
  term = $('#search').value;
  filter = $('#filter').value;
  $('#entries').innerHTML = historyRows();
});
window.addEventListener('hashchange', () => {
  dialog.close();
  render();
  window.scrollTo(0,0);
});
await load();
document.addEventListener('visibilitychange', () => { if (!document.hidden && !busy) load(); });
setInterval(() => { if (!document.hidden && !busy) load(); }, 5000);
