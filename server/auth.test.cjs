const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAuth } = require('./auth.cjs');

test('short passwords and Unicode usernames work, and incorrect logins are rate limited', () => {
  let time = 1000;
  const auth = createAuth('用户', 'p1', { now: () => time });
  const request = authorization => ({ headers: { authorization }, socket: { remoteAddress: '127.0.0.1' } });
  const correct = `Basic ${Buffer.from('用户:p1').toString('base64')}`;
  assert.equal(auth(request('')), false);
  assert.equal(auth(request(correct)), true);
  for (let i = 0; i < 8; i++) assert.equal(auth(request('Basic bad')), false);
  assert.throws(() => auth(request(correct)), error => error.status === 429);
  time += 300001;
  assert.equal(auth(request(correct)), true);
});

test('missing username or password fails closed', () => {
  assert.throws(() => createAuth('', 'password'), /HONGGUO_USER/);
  assert.throws(() => createAuth('user', ''), /HONGGUO_PASSWORD/);
});

test('session cookies persist login, expire cleanly, and revoke on logout', () => {
  let time = 1_000_000;
  const auth = createAuth('用户', 'p1', { now: () => time, sessionSecret: '0123456789abcdef0123456789abcdef' });
  const req = (headers = {}) => ({ headers, socket: { remoteAddress: '127.0.0.1' } });
  assert.equal(auth.login(req(), '用户', 'wrong'), null);
  const token = auth.login(req(), '用户', 'p1');
  assert.ok(token);
  assert.equal(auth(req({ cookie: `hongguo_session=${token}` })), true);
  assert.match(auth.cookieHeader(token, req()), /HttpOnly; SameSite=Strict; Path=\//);
  assert.match(auth.cookieHeader(token, req({ 'x-forwarded-proto': 'https' })), /; Secure/);
  auth.logout(req({ cookie: `hongguo_session=${token}` }));
  assert.equal(auth(req({ cookie: `hongguo_session=${token}` })), false);
  const token2 = auth.login(req(), '用户', 'p1');
  time += 7 * 24 * 60 * 60 * 1000 + 1;
  assert.equal(auth(req({ cookie: `hongguo_session=${token2}` })), false);
});
