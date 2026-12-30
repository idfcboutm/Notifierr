export function message(event) {
  const { media, label, download, detail } = event;
  const season = media.seasons?.length ? ' · Staffel ' + media.seasons.join(', ') : '';
  const marker = event.type === 'ready' ? '🟢 ' : ['failed','declined','storage'].includes(event.type) ? '🔴 ' :
    event.type === 'test' ? '' : '🟡 ';
  const lines = [marker + media.title + season + (media.is4k ? ' · 4K' : ''), label];
  if (download?.episodes?.length) lines.push(download.episodes.join(', '));
  if (detail) lines.push(detail);
  if (Number.isFinite(download?.percent)) lines.push(`${download.percent} %`);
  if (download?.etaSeconds > 0) lines.push(`Noch ca. ${Math.ceil(download.etaSeconds / 60)} Min.`);
  return lines.join('\n').slice(0, 4000);
}

export async function send(target, event, transport = fetch) {
  const telegram = target.kind === 'Telegram';
  const url = telegram ? `https://api.telegram.org/bot${target.token}/sendMessage` : target.url;
  const headers = { 'Content-Type': 'application/json' };
  if (target.bearer) headers.Authorization = 'Bearer ' + target.bearer;
  if (!telegram) headers['X-Notifierr-Event-Id'] = event.id;
  const body = telegram ? { chat_id: target.chat, text: message(event), link_preview_options: { is_disabled: true } } : event;
  try {
    const response = await transport(url, {
      method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(8000)
    });
    const data = telegram ? await response.json().catch(() => null) : null;
    if (!telegram) await response.body?.cancel();
    if (response.ok && (!telegram || data?.ok === true)) return {};
    return {
      error: response.ok ? 'Ungültige Bot-Antwort' : `HTTP ${response.status}`,
      retry: response.status === 429 || response.status === 408 || response.status >= 500,
      delay: Number(data?.parameters?.retry_after || response.headers.get('retry-after')) || 0
    };
  } catch {
    return { error: 'Ziel nicht erreichbar', retry: true };
  }
}

// A FIFO queue per target prevents retries overtaking previous notifications.
export async function deliver(store, { demo = false, transport, now = Date.now() } = {}) {
  const rows = store.pending(now);
  await Promise.all(rows.map(async row => {
    const target = store.config(row.target);
    if (!target?.enabled) return store.finish(row, 'cancelled', 0, null);
    if (demo) return store.finish(row, 'simulated', 0, null);
    const result = await send(target, JSON.parse(row.body), transport);
    if (!result.error) return store.finish(row, 'sent', 0, null);
    const retry = result.retry && row.attempts < 4;
    const wait = Math.max([5, 30, 120, 600][row.attempts] || 0, result.delay || 0);
    store.finish(row, retry ? 'pending' : 'error', now + wait * 1000, result.error);
  }));
  return rows.length;
}
