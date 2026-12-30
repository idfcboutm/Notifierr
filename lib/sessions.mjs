import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const seconds = 12 * 60 * 60;
const digest = value => createHash('sha256').update(value).digest();

export function createSessions(password, now = Date.now) {
  const expected = digest(password);
  const sessions = new Map();
  let failures = 0, reset = 0;

  function token(req) {
    return req.headers.cookie?.match(/(?:^|;\s*)notifierr_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  }
  function cookie(req, res, value) {
    const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', 'notifierr_session=' + value +
      '; Path=/ui/; HttpOnly; SameSite=Strict; Max-Age=' + (value ? seconds : 0) +
      (secure ? '; Secure' : ''));
  }
  function valid(req) {
    return sessions.get(token(req)) > now();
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
    sessions.delete(token(req));
    for (const [id, expires] of sessions) if (expires <= time) sessions.delete(id);
    if (sessions.size >= 100) sessions.delete(sessions.keys().next().value);
    const id = randomBytes(32).toString('hex');
    sessions.set(id, time + seconds * 1000);
    cookie(req, res, id);
    return 200;
  }
  function logout(req, res) {
    sessions.delete(token(req));
    cookie(req, res, '');
  }
  return { valid, login, logout };
}
