import assert from 'node:assert/strict';
import { randomBytes, scryptSync } from 'node:crypto';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadStaffConfig } from '../server/auth/config.mjs';
import { fictionalDirectory } from './fixtures/staff-directory.mjs';

const publicOrigin = 'https://staff.example.test';
const host = '127.0.0.1';
const password = 'Synthetic config fixture only';
const salt = randomBytes(16);
const hash = scryptSync(password, salt, 32, { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
const passwordHash = `scrypt-v1$${salt.toString('base64url')}$${hash.toString('base64url')}`;
const account = { username: 'desk', role: 'staff', workspaceKey: 'clinic-a', passwordHash };

test('staff preview requires explicit operator configuration, an exact HTTPS origin and a loopback backend', () => {
  assert.equal(loadStaffConfig({ file: '', host: '0.0.0.0' }), undefined);
  const file = '/unused.json';
  for (const options of [{ host }, { host, publicOrigin: 'http://staff.example.test' }, { host, publicOrigin: `${publicOrigin}/` }, { host: '0.0.0.0', publicOrigin }]) {
    assert.throws(() => loadStaffConfig({ file, ...options }), /loopback and an exact HTTPS origin/u);
  }
});

test('account files provision a validated list of unique scope keys without returning credentials', async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'medicall-staff-config-'));
  const file = join(temp.path, 'accounts.json');
  writeFileSync(file, JSON.stringify([account, { ...account, username: 'admin', role: 'admin' }, { ...account, username: 'elsewhere', workspaceKey: 'clinic-b' }]));
  const config = loadStaffConfig({ file, host, publicOrigin });
  assert.deepEqual(Object.keys(config).sort(), ['auth', 'workspaceKeys']);
  assert.deepEqual(config.workspaceKeys, ['clinic-a', 'clinic-b']);
  assert.equal((await config.auth.login({ username: 'desk', password }, host)).staff.workspaceKey, 'clinic-a');
});

test('malformed account configuration is rejected without echoing paths or values', () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'medicall-staff-config-'));
  const file = join(temp.path, 'accounts.json');
  const check = (candidate) => assert.throws(() => loadStaffConfig({ file: candidate, host, publicOrigin }), {
    message: 'Invalid staff preview account file.',
  });
  check('relative-accounts.json');
  check(file);
  check(temp.path);
  for (const invalid of ['bad JSON containing fictional markers', '[]', JSON.stringify([{ ...account, password }]), JSON.stringify([account, account]), ' '.repeat(65_537)]) {
    writeFileSync(file, invalid);
    check(file);
  }
});

test('configured clinic directories require exactly the authenticated workspace keys', () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'medicall-staff-directory-'));
  const file = join(temp.path, 'accounts.json');
  const clinicsFile = join(temp.path, 'clinics.json');
  writeFileSync(file, JSON.stringify([account, { ...account, username: 'other', workspaceKey: 'clinic-b' }]));
  const north = fictionalDirectory('Fictional North');
  const south = fictionalDirectory('Fictional South', '11:00', '13:00');
  const entries = { 'clinic-a': north, 'clinic-b': south };
  const options = { file, clinicsFile, host, publicOrigin };
  writeFileSync(clinicsFile, JSON.stringify(entries));
  assert.deepEqual([...loadStaffConfig(options).clinicProfiles], Object.entries(entries));
  assert.throws(() => loadStaffConfig({ ...options, file: undefined }), /requires staff accounts/u);
  assert.throws(() => loadStaffConfig({ ...options, clinicsFile: 'relative.json' }), /Invalid staff clinic directory file/u);
  for (const invalid of [
    { 'clinic-a': north }, { ...entries, unwanted: north },
    { ...entries, 'clinic-b': fictionalDirectory('Outside clinic hours', '17:00', '19:00') },
    { ...entries, 'clinic-b': { ...south, clinic: { ...south.clinic, phone: '9999999999' } } },
    { ...entries, 'clinic-b': { ...south, doctors: [...south.doctors, ...south.doctors] } },
  ]) {
    writeFileSync(clinicsFile, JSON.stringify(invalid));
    assert.throws(() => loadStaffConfig(options), { message: 'Invalid staff clinic directory file.' });
  }
});
