import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const seconds = 12 * 60 * 60;
const rememberSeconds = 30 * 24 * 60 * 60;
const digest = value => createHash('sha256').update(value).digest();

export function createSessions(password, db, now = Date.now) {
  const expected = digest(password);
  const sessions = new Map();
  // Only keep a keyed digest in SQLite. A new admin password invalidates old cookies.
  const key = id => createHmac('sha256', expected).update(id).digest('hex');
  db.exec('CREATE TABLE IF NOT EXISTS remembered_sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL)');
  const find = db.prepare('SELECT expires FROM remembered_sessions WHERE id=?');
  const remove = db.prepare('DELETE FROM remembered_sessions WHERE id=?');
  const expire = db.prepare('DELETE FROM remembered_sessions WHERE expires<=?');
  expire.run(now());
  let failures = 0, reset = 0;

  function token(req) {
    return req.headers.cookie?.match(/(?:^|;\s*)notifierr_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  }
  function cookie(req, res, value, lifetime = 0) {
    const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', 'notifierr_session=' + value +
      '; Path=/ui/; HttpOnly; SameSite=Strict; Max-Age=' + lifetime +
      (secure ? '; Secure' : ''));
  }
  function valid(req) {
    const id = token(req);
    if (!id) return false;
    const until = sessions.get(id) ?? find.get(key(id))?.expires;
    if (until == null) return false;
    if (until > now()) return true;
    revoke(id);
    return false;
  }
  function revoke(id) {
    if (!id) return;
    sessions.delete(id);
    remove.run(key(id));
  }
  function login(req, res, data) {
    const time = now();
    if (time >= reset) {
      reset = time + 60_000;
      failures = 0;
    }
    if (failures >= 10) return 429;
    if (typeof data.password !== 'string' || !timingSafeEqual(expected, digest(data.password)) ||
        data.username !== 'admin') {
      failures++;
      return 401;
    }
    failures = 0;
    revoke(token(req));
    for (const [id, expires] of sessions) if (expires <= time) sessions.delete(id);
    expire.run(time);
    const id = randomBytes(32).toString('hex');
    const remember = data.remember === true;
    const lifetime = remember ? rememberSeconds : seconds;
    const expires = time + lifetime * 1000;
    if (remember) {
      db.prepare('INSERT INTO remembered_sessions (id,expires) VALUES (?,?)').run(key(id), expires);
      db.exec(`DELETE FROM remembered_sessions WHERE rowid IN
        (SELECT rowid FROM remembered_sessions ORDER BY expires DESC, rowid DESC LIMIT -1 OFFSET 100)`);
    } else {
      if (sessions.size >= 100) sessions.delete(sessions.keys().next().value);
      sessions.set(id, expires);
    }
    cookie(req, res, id, lifetime);
    return 200;
  }
  function logout(req, res) {
    revoke(token(req));
    cookie(req, res, '');
  }
  return { valid, login, logout };
}
