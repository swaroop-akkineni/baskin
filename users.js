import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const digest = (token) => createHash('sha256').update(token).digest('hex');
const cookieName = 'baskin_session';
const ttl = 8 * 60 * 60;
const passwordOptions = { N: 2 ** 17, r: 8, p: 1, maxmem: 160 * 1024 ** 2 };
const handlePattern = /^[a-z0-9][a-z0-9_.-]{2,63}$/;
export const uuid = (value) => typeof value === 'string' &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export const usersPath = () => process.env.BASKIN_USERS_FILE || join(process.env.DATA_DIR || '.data', 'users.json');

export function normalizeUsername(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export async function passwordRecord(password, { localDemo = false } = {}) {
  const minimum = localDemo ? 1 : 12;
  if (typeof password !== 'string' || password.length < minimum || password.length > 128) {
    throw new Error('Use a password between ' + minimum + ' and 128 characters.');
  }
  const salt = randomBytes(16);
  const key = await derive(password, salt, 32, passwordOptions);
  return { salt: salt.toString('hex'), passwordHash: key.toString('hex') };
}

const roles = new Set(['reviewer', 'submitter']);
const rampKey = (business, user) => uuid(business) && uuid(user) ? business.toLowerCase() + ':' + user.toLowerCase() : null;

export async function readUsers(path = usersPath(), { encoded } = {}) {
  let accounts;
  if (encoded !== undefined) {
    const json = Buffer.from(encoded, 'base64');
    if (!encoded || json.toString('base64') !== encoded) {
      throw new Error('BASKIN_USERS_BASE64 must be base64-encoded account JSON.');
    }
    try {
      accounts = JSON.parse(json.toString('utf8'));
    } catch {
      throw new Error('BASKIN_USERS_BASE64 must be base64-encoded account JSON.');
    }
  } else {
    try {
      accounts = JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  if (!Array.isArray(accounts)) throw new Error('The account configuration must contain an array.');
  const ids = new Set();
  const names = new Set();
  const bindings = new Set();
  for (const account of accounts) {
    if (!account || typeof account !== 'object') throw new Error('Invalid account configuration.');
    const binding = account.ramp && rampKey(account.ramp.businessId, account.ramp.userId);
    if (!uuid(account.id) || ids.has(account.id) || typeof account.username !== 'string' ||
        !handlePattern.test(account.username) || names.has(account.username) ||
        (account.companyId !== undefined && (typeof account.companyId !== 'string' || !/^[a-z0-9_-]+$/i.test(account.companyId))) ||
        !roles.has(account.role) || typeof account.name !== 'string' || !account.name.trim() || account.name.length > 100 ||
        !/^[0-9a-f]{32}$/.test(account.salt) || !/^[0-9a-f]{64}$/.test(account.passwordHash) ||
        (account.ramp && (account.role !== 'submitter' || !binding || bindings.has(binding)))) {
      throw new Error('Invalid or duplicate account in the account configuration.');
    }
    ids.add(account.id);
    names.add(account.username);
    if (binding) bindings.add(binding);
  }
  return accounts;
}

export const publicUser = ({ id, username, name, role, companyId }) => ({ id, username, name, role, companyId });
export const canReview = (user) => user.role === 'reviewer';

export function makeAuth(accounts, secure = process.env.SESSION_SECURE === 'true') {
  const byUsername = new Map(accounts.map((item) => [item.username, item]));
  const byId = new Map(accounts.map((item) => [item.id, publicUser(item)]));
  const byRamp = new Map(accounts.filter(({ ramp }) => ramp).map(({ id, ramp }) =>
    [rampKey(ramp.businessId, ramp.userId), id]));
  const employeeReferences = new Map(accounts.filter(({ ramp }) => ramp).map(({ id, ramp }) => [id, ramp.userId]));
  const sessions = new Map();
  const attempts = new Map();
  const dummySalt = randomBytes(16);
  const dummyHash = randomBytes(32);
  let activeLogins = 0;
  let nextSweep = 0;
  const cookie = (token, maxAge) => cookieName + '=' + token +
    '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + maxAge + (secure ? '; Secure' : '');
  function sessionKey(req) {
    const match = req.headers.cookie?.match(/(?:^|;\s*)baskin_session=([a-zA-Z0-9_-]{43})(?:;|$)/);
    return match ? digest(match[1]) : null;
  }

  return {
    getUser: (id) => byId.get(id),
    employeeReference: (id) => employeeReferences.get(id) || '',
    rampOwner: (business, user) => byRamp.get(rampKey(business, user)) ?? null,
    user(req) {
      const key = sessionKey(req);
      const session = sessions.get(key);
      if (!session) return null;
      if (session.expires <= Date.now()) {
        sessions.delete(key);
        return null;
      }
      return byId.get(session.userId) ?? null;
    },
    async login(req, res, input) {
      const { password } = input;
      const username = normalizeUsername(input.username);
      if (!handlePattern.test(username) || typeof password !== 'string' || !password || password.length > 128) return null;
      const now = Date.now();
      if (now >= nextSweep) {
        nextSweep = now + 60_000;
        for (const [key, session] of sessions) if (session.expires <= now) sessions.delete(key);
        for (const [key, attempt] of attempts) if (attempt.expires <= now) attempts.delete(key);
      }
      const ip = req.socket.remoteAddress;
      const attempt = attempts.get(ip);
      if (activeLogins >= 2 || (attempt?.expires > now && attempt.count >= 12)) {
        throw Object.assign(new Error('Too many sign-in attempts. Try again in a minute.'), { status: 429 });
      }
      attempts.set(ip, attempt?.expires > now ?
        { ...attempt, count: attempt.count + 1 } : { count: 1, expires: now + 60_000 });
      const account = byUsername.get(username);
      let hash;
      activeLogins++;
      try {
        hash = await derive(password, account ? Buffer.from(account.salt, 'hex') : dummySalt, 32, passwordOptions);
      } finally {
        activeLogins--;
      }
      const matched = timingSafeEqual(hash, account ? Buffer.from(account.passwordHash, 'hex') : dummyHash);
      if (!matched || !account) return null;
      attempts.delete(ip);
      sessions.delete(sessionKey(req));
      const token = randomBytes(32).toString('base64url');
      sessions.set(digest(token), { userId: account.id, expires: now + ttl * 1000 });
      res.setHeader('Set-Cookie', cookie(token, ttl));
      return byId.get(account.id);
    },
    logout(req, res) {
      sessions.delete(sessionKey(req));
      res.setHeader('Set-Cookie', cookie('', 0));
    },
  };
}
