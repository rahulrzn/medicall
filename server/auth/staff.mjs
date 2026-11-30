import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const deriveKey = promisify(scrypt);
const scryptOptions = { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const saltBytes = 16;
const digestBytes = 32;
const maxPasswordBytes = 256;
const maxAccounts = 64;
const sessionTtlMs = 8 * 60 * 60 * 1000;
const attemptWindowMs = 60_000;
const maxTotalAttempts = 30;
const maxAddressAttempts = 8;
const maxUsernameAttempts = 5;
const maxConcurrentChecks = 2;

const identifierPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const addressPattern = /^[a-zA-Z0-9._:%-]{1,128}$/u;
const hashPattern = /^scrypt-v1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/u;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;

function validIdentifier(value) {
  return typeof value === 'string' && identifierPattern.test(value);
}

function parseHash(passwordHash) {
  const parts = typeof passwordHash === 'string' ? hashPattern.exec(passwordHash) : null;
  if (!parts) return null;
  const [, encodedSalt, encodedDigest] = parts;
  const salt = Buffer.from(encodedSalt, 'base64url');
  const digest = Buffer.from(encodedDigest, 'base64url');
  if (salt.toString('base64url') !== encodedSalt || digest.toString('base64url') !== encodedDigest) return null;
  return { salt, digest };
}

function accountRegistry(accounts) {
  if (!Array.isArray(accounts) || accounts.length > maxAccounts) {
    throw new TypeError('Invalid staff account configuration.');
  }
  const registry = new Map();
  for (const entry of accounts) {
    const { username, role, workspaceKey, passwordHash } = entry ?? {};
    const verifier = parseHash(passwordHash);
    if (!validIdentifier(username) || registry.has(username) || !validIdentifier(workspaceKey)
      || (role !== 'admin' && role !== 'staff') || !verifier) {
      throw new TypeError('Invalid staff account configuration.');
    }
    registry.set(username, { staff: { username, role, workspaceKey }, ...verifier, sessionKey: null });
  }
  return registry;
}

function hashToken(token) {
  return createHash('sha256').update(token, 'ascii').digest('hex');
}

export function createStaffAuth({ accounts = [], now = Date.now } = {}) {
  if (typeof now !== 'function') throw new TypeError('Invalid staff authentication clock.');
  const registry = accountRegistry(accounts);
  const dummyVerifier = registry.size ? { salt: randomBytes(saltBytes), digest: randomBytes(digestBytes) } : null;
  const sessions = new Map();
  const usernameAttempts = new Map();
  const addressAttempts = new Map();
  let latestTimestamp = 0;
  let windowEndsAt = 0;
  let totalAttempts = 0;
  let concurrentChecks = 0;

  function currentTime() {
    const reading = now();
    const timestamp = reading instanceof Date ? reading.getTime() : reading;
    if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > Number.MAX_SAFE_INTEGER - sessionTtlMs) return null;
    latestTimestamp = Math.max(latestTimestamp, timestamp);
    return latestTimestamp;
  }

  function admitAttempt(username, address, timestamp) {
    if (timestamp >= windowEndsAt) {
      windowEndsAt = timestamp + attemptWindowMs;
      totalAttempts = 0;
      usernameAttempts.clear();
      addressAttempts.clear();
    }
    const usernameCount = usernameAttempts.get(username) ?? 0;
    const addressCount = addressAttempts.get(address) ?? 0;
    if (totalAttempts >= maxTotalAttempts || usernameCount >= maxUsernameAttempts || addressCount >= maxAddressAttempts) return false;
    totalAttempts += 1;
    usernameAttempts.set(username, usernameCount + 1);
    addressAttempts.set(address, addressCount + 1);
    return true;
  }

  function revoke(account) {
    if (account.sessionKey !== null) sessions.delete(account.sessionKey);
    account.sessionKey = null;
  }

  function findActiveAccount(token) {
    if (typeof token !== 'string' || !tokenPattern.test(token)) return null;
    const session = sessions.get(hashToken(token));
    if (!session) return null;
    const timestamp = currentTime();
    if (timestamp === null || timestamp >= session.expiresAt) {
      revoke(session.account);
      return null;
    }
    return session.account;
  }

  return {
    async login(credentials, address) {
      if (!registry.size || !credentials || typeof credentials !== 'object' || Array.isArray(credentials)) return null;
      const { username, password } = credentials;
      if (!validIdentifier(username) || typeof password !== 'string' || !password.length || password.length > maxPasswordBytes
        || Buffer.byteLength(password, 'utf8') > maxPasswordBytes || typeof address !== 'string' || !addressPattern.test(address)) return null;

      const timestamp = currentTime();
      if (timestamp === null || concurrentChecks >= maxConcurrentChecks
        || !admitAttempt(username, address.toLowerCase(), timestamp)) return null;

      concurrentChecks += 1;
      try {
        const account = registry.get(username);
        const verifier = account ?? dummyVerifier;
        const actualDigest = await deriveKey(password, verifier.salt, digestBytes, scryptOptions);
        if (!timingSafeEqual(actualDigest, verifier.digest) || !account) return null;
        const issuedAt = currentTime();
        if (issuedAt === null) return null;

        const token = randomBytes(32).toString('base64url');
        const sessionKey = hashToken(token);
        revoke(account);
        account.sessionKey = sessionKey;
        sessions.set(sessionKey, { account, expiresAt: issuedAt + sessionTtlMs });
        return { token, staff: { ...account.staff } };
      } catch {
        return null;
      } finally {
        concurrentChecks -= 1;
      }
    },

    get(token) {
      const account = findActiveAccount(token);
      return account ? { ...account.staff } : null;
    },

    logout(token) {
      const account = findActiveAccount(token);
      if (!account) return false;
      revoke(account);
      return true;
    },
  };
}
