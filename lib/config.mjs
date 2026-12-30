import { randomUUID } from 'node:crypto';

export const sources = ['Seerr', 'Radarr', 'Sonarr', 'SABnzbd', 'Jellyfin'];
export const labels = {
  requested: 'Anfrage gesendet', approved: 'Anfrage angenommen',
  searching: 'Suche gestartet', found: 'Release gefunden',
  downloading: 'Download gestartet', progress: 'Download läuft',
  downloaded: 'Heruntergeladen', importing: 'Import läuft',
  imported: 'Importiert', ready: 'Abspielbereit',
  declined: 'Anfrage abgelehnt', failed: 'Fehler', storage: 'Speicherwarnung'
};
export const eventNames = Object.keys(labels);

export class Invalid extends Error {}

function field(value, name, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw new Invalid(`Bitte „${name}“ prüfen.`);
  }
  return value.trim();
}

function endpoint(value, source) {
  let url;
  try { url = new URL(field(value, 'URL', 2048)); } catch {}
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.hash || (source && url.search)) {
    throw new Invalid('Eine vollständige HTTP- oder HTTPS-Adresse ohne Zugangsdaten eingeben.');
  }
  return source ? url.href.replace(/\/+$/, '') : url.href;
}

export function configure(input, old) {
  const { kind } = input;
  const enabled = input.enabled === true;
  if (old && old.kind !== kind) throw new Invalid('Typ kann nicht geändert werden.');
  if (sources.includes(kind)) {
    const url = endpoint(input.url, true);
    // Never carry an API key to a changed host or base path.
    const key = field(input.key || (url === old?.url && old.key), 'API-Schlüssel');
    if (kind === 'Jellyfin' && !/^[a-zA-Z0-9_-]+$/.test(key)) throw new Invalid('Jellyfin-API-Schlüssel prüfen.');
    return { id: kind, kind, url, key, enabled };
  }
  const events = eventNames.filter(e => Array.isArray(input.events) && input.events.includes(e));
  if (!events.length) throw new Invalid('Mindestens ein Ereignis auswählen.');
  if (kind === 'Telegram') {
    const token = field(input.token || old?.token, 'Bot-Token');
    const chat = field(input.chat, 'Chat-ID', 100);
    if (!/^\d+:[\w-]+$/.test(token) || !/^(-?\d+|@[\w]+)$/.test(chat)) {
      throw new Invalid('Bot-Token und Chat-ID oder Kanalnamen prüfen.');
    }
    return { id: kind, kind, name: kind, token, chat, enabled, events };
  }
  if (kind === 'Webhook') {
    const name = field(input.name, 'Name', 48);
    const url = endpoint(input.url || old?.url);
    const bearer = input.clearBearer ? '' : input.bearer || (url === old?.url ? old.bearer : '');
    if (bearer && !/^[\x21-\x7e]{1,2048}$/.test(bearer)) throw new Invalid('Bearer-Token prüfen.');
    return { id: old?.id ?? randomUUID(), kind, name, url, bearer, enabled, events };
  }
  throw new Invalid('Unbekannter Dienst.');
}

export function publicConfig({ key, token, bearer, url, ...config }) {
  if (config.kind === 'Webhook') return { ...config, host: new URL(url).host, hasBearer: !!bearer };
  return { ...config, url };
}
