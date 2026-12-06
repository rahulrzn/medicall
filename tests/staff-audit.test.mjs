import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, linkSync, mkdirSync, mkdtempDisposableSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createStaffAudit } from '../server/auth/audit.mjs';

test('unauthenticated audit noise is bounded without suppressing verified staff activity', () => {
  const events = [];
  let time = Date.parse('2026-11-30T03:00:00Z');
  const audit = createStaffAudit((event) => events.push(event), () => time);
  const staff = { username: 'desk', role: 'staff', workspaceKey: 'sample' };
  for (let attempt = 0; attempt < 150; attempt += 1) audit('auth.sign_in', 401);
  assert.equal(events.filter(({ event }) => event === 'medicall.staff_activity').length, 100);
  assert.deepEqual(events.at(-1), {
    event: 'medicall.staff_activity_limited', timestamp: '2026-11-30T03:00:00.000Z', category: 'unverified',
  });
  assert.equal(events.length, 101);
  audit('auth.sign_in', 200, staff);
  const firstTag = events.at(-1).actorTag;
  assert.match(firstTag, /^[a-f0-9]{24}$/u);
  time += 60_000;
  audit('auth.sign_in', 401);
  assert.equal(events.at(-1).status, 401);
  const restarted = createStaffAudit((event) => events.push(event), () => time);
  restarted('auth.sign_in', 200, staff);
  assert.notEqual(events.at(-1).actorTag, firstTag);
});

test('private staff audit records survive closing and reopening the file without raw identities', { skip: process.platform === 'win32' }, async () => {
  const { openStaffAuditFile } = await import('../server/auth/audit-file.mjs');
  using temp = mkdtempDisposableSync(join(tmpdir(), 'medicall-audit-'));
  const path = join(temp.path, 'activity.ndjson');
  const identity = { username: 'synthetic-audit-user', workspaceKey: 'synthetic-audit-workspace', role: 'staff' };
  for (const action of ['auth.sign_in', 'appointment.cancel']) {
    const sink = openStaffAuditFile(path);
    try {
      assert.equal(sink.ready(), true);
      createStaffAudit(sink.write)(action, 200, identity);
    } finally {
      sink.close();
    }
  }
  const raw = readFileSync(path, 'utf8');
  const [header, ...events] = raw.trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(header, { event: 'medicall.staff_audit_file', version: 1 });
  assert.deepEqual(events.map(({ action, outcome }) => [action, outcome]), [['auth.sign_in', 'success'], ['appointment.cancel', 'success']]);
  assert.notEqual(events[0].actorTag, events[1].actorTag);
  assert.ok(!raw.includes(identity.username) && !raw.includes(identity.workspaceKey));
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test('audit startup refuses unrelated, linked, incomplete, or nonprivate files without changing them', { skip: process.platform === 'win32' }, async () => {
  const { openStaffAuditFile } = await import('../server/auth/audit-file.mjs');
  using temp = mkdtempDisposableSync(join(tmpdir(), 'medicall-audit-'));
  const unrelated = join(temp.path, 'existing.sqlite');
  const damaged = join(temp.path, 'damaged.ndjson');
  const audit = join(temp.path, 'activity.ndjson');
  const alternate = join(temp.path, 'linked.ndjson');
  const original = 'SQLite format 3\0existing data';
  const incomplete = '{"event":"medicall.staff_audit_file","version":1}\n{"event":';
  writeFileSync(unrelated, original, { mode: 0o600 });
  writeFileSync(damaged, incomplete, { mode: 0o600 });
  openStaffAuditFile(audit).close();
  linkSync(audit, alternate);
  for (const path of [unrelated, damaged, alternate, temp.path, 'relative.ndjson']) {
    assert.throws(() => openStaffAuditFile(path), /Staff audit file/u);
  }
  assert.equal(readFileSync(unrelated, 'utf8'), original);
  assert.equal(readFileSync(damaged, 'utf8'), incomplete);
  const wide = join(temp.path, 'wide.ndjson');
  openStaffAuditFile(wide).close();
  chmodSync(wide, 0o644);
  assert.throws(() => openStaffAuditFile(wide), /Staff audit file/u);
});

test('a configured audit file is not created unless the staff preview is enabled', () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'medicall-audit-'));
  const path = join(temp.path, 'activity.ndjson');
  const child = spawnSync(process.execPath, ['server/index.mjs'], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 2500,
    env: { ...process.env, HOST: '127.0.0.1', PORT: '65535', DB_PATH: ':memory:', PUBLIC_ORIGIN: '', RENDER: '',
      MEDICALL_AI_MODE: 'off', MEDICALL_LOCAL_SPEECH_URL: '', MEDICALL_STAFF_ACCOUNTS_FILE: '', MEDICALL_STAFF_CLINICS_FILE: '', MEDICALL_STAFF_AUDIT_FILE: path },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 1);
  assert.match(child.stderr, /MEDICALL_STAFF_AUDIT_FILE requires the staff preview/u);
  assert.ok(!child.stderr.includes(path));
  assert.equal(existsSync(path), false);
});

test('a live audit writer stops if the active file is changed outside Medicall', { skip: process.platform === 'win32' }, async () => {
  const { openStaffAuditFile } = await import('../server/auth/audit-file.mjs');
  using temp = mkdtempDisposableSync(join(tmpdir(), 'medicall-audit-'));
  const path = join(temp.path, 'activity.ndjson');
  const sink = openStaffAuditFile(path);
  try {
    assert.equal(sink.ready(), true);
    appendFileSync(path, 'External change\n');
    const afterChange = readFileSync(path, 'utf8');
    assert.equal(sink.ready(), false);
    assert.throws(() => sink.write({ event: 'fixture' }), /Staff audit file is unavailable/u);
    assert.equal(readFileSync(path, 'utf8'), afterChange);
  } finally {
    sink.close();
  }
});

test('audit startup rejects served destinations including an alias for the public directory', { skip: process.platform === 'win32' }, async () => {
  const { openStaffAuditFile } = await import('../server/auth/audit-file.mjs');
  using temp = mkdtempDisposableSync(join(tmpdir(), 'medicall-audit-'));
  const publicRoot = join(temp.path, 'dist');
  const alias = join(temp.path, 'alias');
  mkdirSync(publicRoot);
  symlinkSync(publicRoot, alias, 'dir');
  const nested = join(publicRoot, 'nested');
  mkdirSync(nested);
  const nestedAlias = join(temp.path, 'nested-alias');
  symlinkSync(nested, nestedAlias, 'dir');
  for (const path of [join(publicRoot, 'activity.ndjson'), join(alias, 'activity.ndjson'), `${nestedAlias}/../activity.ndjson`]) {
    assert.throws(() => openStaffAuditFile(path, { publicRoot }), /Staff audit file cannot be stored in the public assets directory/u);
    assert.equal(existsSync(path), false);
  }
});

test('native Windows refuses file mode without creating an audit file', { skip: process.platform !== 'win32' }, async () => {
  const { openStaffAuditFile } = await import('../server/auth/audit-file.mjs');
  using temp = mkdtempDisposableSync(join(tmpdir(), 'medicall-audit-'));
  const path = join(temp.path, 'activity.ndjson');
  assert.throws(() => openStaffAuditFile(path), /Staff audit files require a POSIX filesystem/u);
  assert.equal(existsSync(path), false);
});
