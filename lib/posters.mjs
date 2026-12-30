import { read, sourceHeaders } from './sources.mjs';

const MAX_IMAGE = 512 * 1024;
const MAX_ENTRIES = 80;
const supported = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
const validPath = value => typeof value === 'string' && /^\/[a-zA-Z0-9_-]{1,128}\.(?:jpe?g|png|webp)$/i.test(value);

async function image(transport, url, headers = {}) {
  try {
    const response = await transport(url, { headers, redirect:'error', signal:AbortSignal.timeout(4500) });
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!response.ok || !supported.has(type) || Number(response.headers.get('content-length')) > MAX_IMAGE) {
      await response.body?.cancel();
      return null;
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > MAX_IMAGE) return null;
      chunks.push(chunk);
    }
    return bytes ? { type, body:Buffer.concat(chunks,bytes) } : null;
  } catch {
    // A missing image must never interfere with request or delivery processing.
    return null;
  }
}

async function resolvePoster(item, seerr, jellyfin, transport) {
  const { type, tmdbId } = item.media;
  let path = item.posterPath;
  const primary = async id => {
    const normalized = String(id || '').replaceAll('-', '');
    if (!jellyfin?.enabled || !/^[a-f0-9]{32}$/i.test(normalized)) return null;
    return image(transport,`${jellyfin.url}/Items/${normalized}/Images/Primary?maxWidth=185&quality=85`,sourceHeaders(jellyfin));
  };
  const local = await primary(item.jellyfinId);
  if (local) return local;
  // Older requests (including closed ones) may predate poster storage.
  if (!path && seerr?.enabled && Number.isSafeInteger(tmdbId) && tmdbId > 0) {
    const metadata = await read(seerr,(type === 'tv' ? 'tv/' : 'movie/') + tmdbId,transport).catch(()=>null);
    if (metadata && (!metadata.id || metadata.id === tmdbId)) {
      path = metadata.posterPath;
      const id = metadata.mediaInfo?.[item.media.is4k ? 'jellyfinMediaId4k' : 'jellyfinMediaId'];
      if (id && id !== item.jellyfinId) {
        const found = await primary(id);
        if (found) return found;
      }
    }
  }
  if (!seerr?.enabled || !validPath(path)) return null;
  // Only an opaque TMDB image filename can reach the external CDN. No service
  // credentials, browser headers, media titles or user-supplied URLs are forwarded.
  const suffix = '/t/p/w185' + path;
  return await image(transport,seerr.url + '/imageproxy/tmdb' + suffix) ||
    image(transport,'https://image.tmdb.org' + suffix);
}

export function createPosters(store, { demo, transport = fetch }) {
  // Share in-flight requests across rows, dialogs and browser refreshes.
  const cache = new Map();
  return {
    clear() { cache.clear(); },
    async get(id) {
      if (demo || !Number.isSafeInteger(id) || id < 1) return null;
      const item = store.request(id);
      if (!item) return null;
      const seerr = store.config('Seerr');
      const jellyfin = store.config('Jellyfin');
      const key = JSON.stringify([item.media.type,item.media.tmdbId ?? `request-${item.id}`,item.media.is4k,item.jellyfinId,item.posterPath]);
      const old = cache.get(key);
      cache.delete(key);
      if (old && old.expires > Date.now()) {
        cache.set(key,old);
        return old.promise;
      }
      if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
      const entry = { expires:Infinity };
      entry.promise = resolvePoster(item,seerr,jellyfin,transport).then(result=>{
        entry.expires = Date.now() + (result ? 3600000 : 120000);
        return result;
      });
      cache.set(key,entry);
      return entry.promise;
    }
  };
}
