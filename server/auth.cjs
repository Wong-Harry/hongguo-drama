const crypto = require('node:crypto');
const { fail } = require('./storage.cjs');

const COOKIE_NAME = 'hongguo_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function parseCookie(header, name) {
  if (!header) return '';
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return '';
}

function isHttpsRequest(request) {
  if (request?.socket?.encrypted) return true;
  const forwarded = String(request?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return forwarded === 'https';
}

function createAuth(username, password, { now = Date.now, sessionSecret } = {}) {
  if (typeof username !== 'string' || !username || username.length > 128 || /[:\x00-\x1f\x7f]/.test(username) || username.trim() !== username) throw fail('请设置有效的 HONGGUO_USER，账号不能含冒号、控制字符或首尾空白');
  if (typeof password !== 'string' || !password || password.length > 256 || /[\x00-\x1f\x7f]/.test(password) || password.trim() !== password) throw fail('请设置有效的 HONGGUO_PASSWORD，密码不能为空、含控制字符或首尾空白');
  const expected = `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
  const digest = crypto.createHash('sha256').update(expected).digest();
  const secretBytes = Buffer.isBuffer(sessionSecret) && sessionSecret.length >= 16
    ? sessionSecret
    : typeof sessionSecret === 'string' && sessionSecret.length >= 16
      ? Buffer.from(sessionSecret, 'utf8')
      : crypto.randomBytes(32);
  const signingKey = crypto.createHash('sha256').update(secretBytes).update('\0').update(username).update('\0').update(password).digest();
  const failures = new Map(), revoked = new Map(), windowMs = 5 * 60 * 1000, maxFailures = 8;

  function checkBasicCredential(request, header) {
    const peer = request.socket?.remoteAddress || 'unknown', time = now();
    let entry = failures.get(peer);
    if (entry && time >= entry.until) { failures.delete(peer); entry = null; }
    if (entry && entry.count >= maxFailures) throw fail('登录尝试过多，请 5 分钟后再试', 429);
    const actual = crypto.createHash('sha256').update(header).digest();
    if (crypto.timingSafeEqual(digest, actual)) { failures.delete(peer); return true; }
    if (!entry) {
      if (failures.size >= 1024) failures.delete(failures.keys().next().value);
      entry = { count: 0, until: time + windowMs }; failures.set(peer, entry);
    }
    entry.count++;
    return false;
  }

  function pruneRevoked(time) {
    for (const [jti, exp] of revoked) if (exp <= time) revoked.delete(jti);
  }

  function verifySessionToken(token) {
    if (!token || typeof token !== 'string' || token.length > 256) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [jti, expRaw, sig] = parts;
    if (!/^[a-f0-9]{32}$/.test(jti) || !/^\d{1,16}$/.test(expRaw) || !/^[A-Za-z0-9_-]{32,64}$/.test(sig)) return null;
    const exp = Number(expRaw), time = now();
    if (!Number.isFinite(exp) || exp <= time) return null;
    if (revoked.has(jti)) return null;
    const expectedSig = crypto.createHmac('sha256', signingKey).update(`${jti}.${expRaw}`).digest('base64url');
    const a = Buffer.from(sig), b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return { jti, exp };
  }

  function authorize(request) {
    const header = String(request.headers?.authorization || '');
    if (header) return checkBasicCredential(request, header);
    const cookieToken = parseCookie(request.headers?.cookie, COOKIE_NAME);
    return Boolean(verifySessionToken(cookieToken));
  }

  authorize.login = (request, inputUser, inputPass) => {
    const userStr = typeof inputUser === 'string' ? inputUser : '';
    const passStr = typeof inputPass === 'string' ? inputPass : '';
    const candidate = `Basic ${Buffer.from(`${userStr}:${passStr}`, 'utf8').toString('base64')}`;
    if (!checkBasicCredential(request, candidate)) return null;
    const jti = crypto.randomBytes(16).toString('hex');
    const exp = now() + SESSION_TTL_MS;
    const payload = `${jti}.${exp}`;
    const sig = crypto.createHmac('sha256', signingKey).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  };

  authorize.logout = request => {
    const cookieToken = parseCookie(request.headers?.cookie, COOKIE_NAME);
    const parsed = verifySessionToken(cookieToken);
    if (parsed) {
      pruneRevoked(now());
      if (revoked.size >= 4096) revoked.delete(revoked.keys().next().value);
      revoked.set(parsed.jti, parsed.exp);
    }
  };

  authorize.cookieHeader = (token, request, maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000)) => {
    const attrs = [`${COOKIE_NAME}=${token}`, 'HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${maxAgeSeconds}`];
    if (isHttpsRequest(request)) attrs.push('Secure');
    return attrs.join('; ');
  };

  return authorize;
}
module.exports = { createAuth, COOKIE_NAME };
