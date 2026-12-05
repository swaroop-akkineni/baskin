import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { normalizeUsername, passwordRecord, readUsers, usersPath, uuid } from './users.js';

const args = process.argv.slice(2);
const localDemo = args[0] === '--local-demo';
if (localDemo) args.shift();
const [role, candidate, displayName, businessId, userId] = args;
const username = normalizeUsername(candidate);
const companyId = process.env.BASKIN_COMPANY_ID;
if ((companyId !== undefined && !/^[a-z0-9_-]+$/i.test(companyId)) ||
    !['submitter', 'reviewer'].includes(role) || !/^[a-z0-9][a-z0-9_.-]{2,63}$/.test(username) ||
    !displayName?.trim() || displayName.length > 100 ||
    ((businessId || userId) && (role !== 'submitter' || !uuid(businessId) || !uuid(userId)))) {
  console.error('Usage: node user-add.js [--local-demo] <submitter|reviewer> <username> <display-name> [ramp-business-id ramp-user-id]');
  process.exitCode = 1;
} else if (localDemo && (username !== role || businessId || companyId || process.env.BASKIN_COMPANIES_FILE ||
    process.env.ARCHIL_DISK_ID || process.env.PUBLIC_ORIGIN || process.env.SESSION_SECURE === 'true')) {
  console.error('Local demo mode is only for the reviewer and submitter accounts in the local preview.');
  process.exitCode = 1;
} else if (process.env.BASKIN_USERS_BASE64 !== undefined) {
  console.error('This server loads accounts from BASKIN_USERS_BASE64. Remove it before using a local users file.');
  process.exitCode = 1;
} else if (process.stdin.isTTY) {
  console.error('Pipe a password to stdin. See the README for a hidden-input command.');
  process.exitCode = 1;
} else {
  const path = usersPath();
  try {
    let input = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) {
      input += chunk;
      if (input.length > 130) throw new Error('Password input is too long.');
    }
    const password = input.replace(/\r?\n$/, '');
    const hashed = await passwordRecord(password, { localDemo });
    await mkdir(dirname(path), { recursive: true });
    const lock = path + '.lock';
    await writeFile(lock, '', { flag: 'wx', mode: 0o600 });
    try {
      const accounts = await readUsers(path);
      if (accounts.some((item) => item.username === username ||
          (businessId && item.ramp?.businessId.toLowerCase() === businessId.toLowerCase() &&
           item.ramp?.userId.toLowerCase() === userId.toLowerCase()))) throw new Error('Username or Ramp identity already exists.');
      accounts.push({
        id: randomUUID(), username, name: displayName.trim(), role, ...hashed,
        ...(companyId && { companyId }),
        ...(businessId && { ramp: { businessId, userId } }),
      });
      const pending = path + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(pending, JSON.stringify(accounts, null, 2) + '\n', { mode: 0o600 });
        await rename(pending, path);
      } finally {
        await rm(pending, { force: true });
      }
    } finally {
      await rm(lock, { force: true });
    }
    console.log('Created ' + role + ' ' + username + '. Restart Baskin to load the account.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
