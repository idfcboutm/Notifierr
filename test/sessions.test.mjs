import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessions } from '../lib/sessions.mjs';

test('failed login cooldown, absolute expiry and session rotation', () => {
  let now = 0, cookie;
  const sessions = createSessions('fixture', () => now);
  const req = {headers:{},socket:{}};
  const res = {setHeader(name,value) { cookie = value.split(';')[0]; }};
  const login = username => sessions.login(req, res, {username,password:'fixture'});
  for (let i=0; i<10; i++) assert.equal(login('other'),401);
  assert.equal(login('admin'),429);
  now += 60000;
  assert.equal(login('admin'),200);
  req.headers.cookie = cookie;
  assert.ok(sessions.valid(req));
  assert.equal(login('admin'),200);
  assert.ok(!sessions.valid(req));
  req.headers.cookie = cookie;
  assert.ok(sessions.valid(req));
  now += 12*60*60*1000;
  assert.ok(!sessions.valid(req));
});
