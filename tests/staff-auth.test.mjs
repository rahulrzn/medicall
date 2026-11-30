import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import { test } from 'node:test';
import { createStaffAuth } from '../server/auth/staff.mjs';

const password = 'synthetic staff fixture password';
const managerPassword = 'different synthetic manager password';
const passwordHash = hashFixture(password, 17);
const managerHash = hashFixture(managerPassword, 29);
const desk = { username: 'desk', role: 'staff', workspaceKey: 'north-clinic' };
const manager = { username: 'manager', role: 'admin', workspaceKey: 'south-clinic' };
const address = '192.0.2.1';
const minute = 60_000;
const sessionTtlMs = 8 * 60 * minute;

function hashFixture(secret, filler) {
  const salt = Buffer.alloc(16, filler);
  const digest = scryptSync(secret, salt, 32, { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
  return `scrypt-v1$${salt.toString('base64url')}$${digest.toString('base64url')}`;
}

function fixture(identities = [desk, manager]) {
  let time = 0;
  const accounts = identities.map((identity) => ({
    ...identity, passwordHash: identity.username === manager.username ? managerHash : passwordHash,
  }));
  const auth = createStaffAuth({ accounts, now: () => new Date(time) });
  return {
    auth,
    accounts,
    advance(ms) { time += ms; },
    login(identity = desk, source = address, secret = identity.username === manager.username ? managerPassword : password) {
      return auth.login({ username: identity.username, password: secret }, source);
    },
  };
}

test('returns opaque tokens tied to the configured role and one workspace', async () => {
  const { auth, accounts, login } = fixture();
  accounts[0].role = 'admin';
  accounts[0].workspaceKey = 'changed-clinic';
  accounts[0].passwordHash = 'changed-secret';
  assert.equal(await login(manager, address, password), null);
  const deskSession = await auth.login({ ...manager, username: desk.username, password }, address);
  const managerSession = await login(manager);
  assert.deepEqual(Object.keys(deskSession).sort(), ['staff', 'token']);
  assert.match(deskSession.token, /^[A-Za-z0-9_-]{43}$/u);
  assert.match(managerSession.token, /^[A-Za-z0-9_-]{43}$/u);
  assert.notEqual(deskSession.token, managerSession.token);
  assert.deepEqual(deskSession.staff, desk);
  assert.deepEqual(managerSession.staff, manager);
  deskSession.staff.role = 'admin';
  auth.get(deskSession.token).workspaceKey = manager.workspaceKey;
  assert.deepEqual(auth.get(deskSession.token), desk);
  assert.deepEqual(auth.get(managerSession.token), manager);
  assert.equal(fixture().auth.get(deskSession.token), null);
});

test('denies wrong, unknown, and malformed credentials without rejecting the promise', async () => {
  const { auth, login } = fixture();
  assert.equal(await login(desk, address, 'wrong password'), null);
  assert.equal(await login({ username: 'nobody' }), null);
  for (const credentials of [null, {}, [], { username: 'DESK', password }, { username: 'desk', password: 42 },
    { username: 'desk', password: '' }, { username: 'desk', password: '🦷'.repeat(65) }]) {
    assert.equal(await auth.login(credentials, address), null);
  }
  for (const source of [undefined, '', 'x'.repeat(129), '192.0.2.1, 192.0.2.2']) {
    assert.equal(await auth.login({ username: 'desk', password }, source), null);
  }
  assert.ok(await login());
});

test('defaults to no accounts and rejects invalid operator configuration without echoing it', async () => {
  const disabled = createStaffAuth();
  assert.equal(await disabled.login({ username: desk.username, password }, address), null);
  assert.equal(disabled.get('a'.repeat(43)), null);
  const valid = { ...desk, passwordHash };
  for (const accounts of [null, '[]', [null], [valid, { ...valid, workspaceKey: manager.workspaceKey }],
    [{ ...valid, username: 'Desk' }], [{ ...valid, role: 'owner' }], [{ ...valid, role: undefined }],
    [{ ...valid, workspaceKey: '' }], [{ ...valid, workspaceKey: '../north' }], [{ ...valid, workspaceKey: ['north', 'south'] }],
    [{ ...valid, passwordHash: password }], [{ ...valid, passwordHash: 'scrypt-v1$short$short' }],
    [{ ...valid, passwordHash: `scrypt-v1$${'b'.repeat(22)}$${'b'.repeat(43)}` }],
    Array.from({ length: 65 }, (_, index) => ({ ...valid, username: `desk-${index}` }))]) {
    assert.throws(() => createStaffAuth({ accounts }), { message: 'Invalid staff account configuration.' });
  }
});

test('expires sessions at eight hours without sliding the deadline', async () => {
  const { auth, advance, login } = fixture();
  const { token } = await login();
  advance(sessionTtlMs - 1);
  assert.deepEqual(auth.get(token), desk);
  advance(1);
  assert.equal(auth.get(token), null);
  assert.equal(auth.logout(token), false);
  advance(-1);
  assert.equal(auth.get(token), null);
  assert.ok(await login());
});

test('replaces the prior session for that account and logout revokes only the matching token', async () => {
  const { auth, login } = fixture();
  const first = await login();
  const other = await login(manager);
  const replacement = await login();
  assert.notEqual(first.token, replacement.token);
  assert.equal(auth.get(first.token), null);
  assert.equal(auth.logout(first.token), false);
  assert.equal(auth.logout(replacement.token), true);
  assert.equal(auth.get(replacement.token), null);
  for (const token of [undefined, replacement.token + 'x', 'a'.repeat(43), replacement.token]) {
    assert.equal(auth.get(token), null);
    assert.equal(auth.logout(token), false);
  }
  assert.deepEqual(auth.get(other.token), manager);
});

test('throttles a username across addresses and reopens at the window boundary', async () => {
  const { advance, login } = fixture();
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    assert.equal(await login(desk, `198.51.100.${attempt}`, 'wrong password'), null);
  }
  advance(minute - 1);
  assert.equal(await login(desk, '198.51.100.6'), null);
  assert.ok(await login(manager, '198.51.100.6'));
  advance(1);
  assert.ok(await login(desk, '198.51.100.6'));
});

test('throttles an address even while it rotates usernames', async () => {
  const { advance, login } = fixture();
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    assert.equal(await login({ username: `unknown-${attempt}` }), null);
  }
  assert.equal(await login(), null);
  assert.ok(await login(desk, '192.0.2.2'));
  advance(minute);
  assert.ok(await login());
});

test('bounds process-wide attempt tracking and rejects new keys until reset', async () => {
  const identities = Array.from({ length: 6 }, (_, index) => ({ ...desk, username: `demo-${index}` }));
  const { advance, login } = fixture([...identities, manager]);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    assert.ok(await login(identities[attempt % identities.length], `203.0.113.${attempt + 1}`));
  }
  assert.equal(await login(manager, '203.0.113.31'), null);
  advance(minute);
  assert.ok(await login(manager, '203.0.113.31'));
});

test('does not queue another scrypt check when two are already in flight', async () => {
  const spare = { ...desk, username: 'spare' };
  const { login } = fixture([desk, manager, spare]);
  const checks = [login(desk), login(manager)];
  const [first, second, third] = await Promise.all([...checks, login(spare)]);
  assert.ok(first);
  assert.ok(second);
  assert.equal(third, null);
  assert.ok(await login(spare));
});
