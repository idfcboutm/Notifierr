import { createHash } from 'node:crypto';

const MiB = 1024 ** 2, GiB = 1024 ** 3;
const number = value => {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()))) return;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return n;
};
const bytes = (value, unit) => {
  const n = Math.round(number(value) * unit);
  if (Number.isSafeInteger(n)) return n;
};

function reserve(value) {
  if (value === '') return 0;
  const match = /^(\d+(?:\.\d+)?)\s*([KMGTP]?)(?:i?B)?$/i.exec(String(value).trim());
  if (match) return bytes(match[1], 1024 ** ['', 'K','M','G','T','P'].indexOf(match[2].toUpperCase()));
}

// Use only explicit disk errors. A pause, a warning count or zero speed alone
// is not evidence that SABnzbd ran out of space.
export const diskError = value => typeof value === 'string' &&
  /too little disk\s*space|disk (?:is )?full|no space left on device|not enough (?:free )?disk space|insufficient (?:disk )?space|errno 28\b|festplatte (?:ist )?voll|zu wenig (?:freiem |freier )?speicherplatz|kein (?:freier )?speicherplatz|nicht (?:genug|genügend) speicherplatz/i.test(value);

export async function readSpace(queue, get, previous) {
  const download = bytes(queue.diskspace1, GiB), complete = bytes(queue.diskspace2, GiB);
  const paused = queue.paused === true || queue.status === 'Paused';
  const space = { download, complete, paused };
  // SAB reports capacity, not device IDs. Treat identical volumes conservatively.
  const a = number(queue.diskspacetotal1), b = number(queue.diskspacetotal2);
  space.shared = download != null && complete != null && (a && b ? a === b : download === complete);
  const limit = async keyword => {
    const data = await get('get_config', { section:'misc', keyword }).catch(() => null);
    return reserve(data?.config?.misc?.[keyword]);
  };
  if (download != null || complete != null) {
    if (previous?.limits && Date.now() - previous.limits.at < 60000) space.limits = previous.limits;
    else {
      const [incomplete, finished] = await Promise.all([limit('download_free'),limit('complete_free')]);
      space.limits = { at:Date.now(), incomplete, finished };
    }
  }
  // Never store warning text (it may contain filenames or credentials). Compare
  // against the previous poll so old warnings cannot explain a later manual pause.
  if (number(queue.have_warnings) === 0) space.warnings = [];
  else if (number(queue.have_warnings) > 0 || paused) {
    const data = await get('warnings').catch(() => null);
    if (Array.isArray(data?.warnings)) {
      space.warnings = data.warnings.filter(diskError).map(line => createHash('sha256').update(line).digest('hex'));
      space.newWarning = !!previous?.warnings && space.warnings.some(key => !previous.warnings.includes(key));
    }
  }
  space.stopped = paused && (diskError(queue.pause_reason) || space.newWarning || previous?.stopped === true);
  return space;
}

export function estimate(space, slot, row, movie) {
  if (!space) return;
  let total = bytes(slot?.mb, MiB) || bytes(row?.size, 1);
  const estimated = !total && !!movie;
  if (estimated) total = (movie.is4k ? 40 : 10) * GiB;
  const left = bytes(slot?.mbleft, MiB) ?? bytes(row?.sizeleft, 1) ?? total;
  const { download, complete, shared, limits } = space;
  // Allow for the extracted copy while archives are still on disk.
  const unpack = shared && ['0','1'].includes(String(slot?.unpackopts)) ? 0 : total;
  const needs = [];
  if (shared) {
    needs.push({ folder:'Download und Entpacken', free:Math.min(download,complete),
      needed:left != null && unpack != null ? left + unpack : undefined,
      reserve:Math.max(limits?.incomplete ?? 0, limits?.finished ?? 0) });
  } else {
    needs.push({folder:'Download', free:download, needed:left, reserve:limits?.incomplete ?? 0},
      {folder:'Entpacken', free:complete, needed:unpack, reserve:limits?.finished ?? 0});
  }
  const balance = d => d.free - d.reserve - (d.needed ?? 0);
  const tightest = needs.filter(d => d.free != null).sort((a,b) => balance(a) - balance(b))[0];
  const low = tightest && (tightest.free <= tightest.reserve || balance(tightest) < 0);
  const known = needs.every(d => d.free != null && d.needed != null);
  return { verdict:low ? 'low' : known ? 'enough' : 'unknown', estimated, total, left,
    limitsKnown:limits?.incomplete != null && limits?.finished != null,
    shortfall:low && tightest.needed != null ? -balance(tightest) : undefined, ...tightest };
}

const format = n => n > 0 && n < 0.01 * GiB ? Math.ceil(n / MiB) + ' MiB' :
  (n / GiB).toLocaleString('de-DE',{maximumFractionDigits:2}) + ' GiB';
export function spaceText(check, measurementsOnly = false) {
  if (!check) return;
  const parts = [];
  if (!measurementsOnly) parts.push(check.verdict === 'low' ? 'Vermutlich zu wenig Speicher' :
    check.verdict === 'enough' ? 'Voraussichtlich genug Speicher' : 'Speicherbedarf noch offen');
  if (check.estimated) parts.push('Filmgröße geschätzt auf ' + format(check.total));
  if (check.free != null) {
    parts.push(check.folder + ' · ' + format(check.free) + ' frei' +
      (check.needed != null ? ', ca. ' + format(check.needed) + ' benötigt' : '') +
      (check.reserve ? ' + ' + format(check.reserve) + ' Reserve' : ''));
    if (check.shortfall > 0) parts.push('Es fehlen ca. ' + format(check.shortfall) + '.');
    if (!check.limitsKnown) parts.push('SABnzbd-Reserve nicht vollständig bekannt');
  } else parts.push('Freier Speicher unbekannt');
  return parts.join('\n');
}
