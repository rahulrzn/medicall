import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as sqlite from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openStore } from '../server/data.mjs';
import { fictionalDirectory } from './fixtures/staff-directory.mjs';

const Database = sqlite.Database ?? sqlite.DatabaseSync;
const script = fileURLToPath(new URL('../scripts/db-recovery.mjs', import.meta.url));
const now = () => new Date('2026-11-30T04:30:00Z');
const session = 'a'.repeat(64);

function fixture(context) {
  const root = realpathSync(tmpdir());
  const directory = mkdtempSync(join(root, 'medicall-backup-'));
  context.after(() => {
    assert.equal(dirname(realpathSync(directory)), root);
    rmSync(directory, { recursive: true });
  });
  return {
    directory,
    source: join(directory, 'source.sqlite'),
    snapshot: join(directory, 'snapshot.sqlite'),
    restored: join(directory, 'restored.sqlite'),
  };
}

function run(...args) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 10_000 });
  assert.ifError(result.error);
  return result;
}

function succeeds(operation, ...paths) {
  const result = run(operation, ...paths);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function refuses(message, ...args) {
  const result = run(...args);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, message);
}

function legacyFixture(file, version) {
  const db = new Database(file);
  try {
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, expiresAt INTEGER NOT NULL) STRICT;
      CREATE TABLE doctor_slots (doctorId TEXT PRIMARY KEY) STRICT;
      CREATE TABLE appointments (session TEXT NOT NULL REFERENCES sessions (id), id TEXT NOT NULL, PRIMARY KEY (session, id)) STRICT;
      CREATE TABLE callbacks (session TEXT NOT NULL REFERENCES sessions (id), id TEXT NOT NULL, PRIMARY KEY (session, id)) STRICT;
      CREATE TABLE calls (session TEXT NOT NULL REFERENCES sessions (id), id TEXT NOT NULL, PRIMARY KEY (session, id)) STRICT;
      PRAGMA user_version = 1;
    `);
    if (version === 2) db.exec(`
      CREATE TABLE request_receipts (
        session TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
        operation TEXT NOT NULL CHECK (operation IN ('booking', 'callback')),
        requestId TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        receipt TEXT NOT NULL CHECK (json_valid(receipt)),
        PRIMARY KEY (session, operation, requestId)
      ) STRICT;
      PRAGMA user_version = 2;
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function copyContents(db) {
  return Object.fromEntries(['sessions', 'appointments', 'callbacks', 'calls', 'request_receipts'].map((table) => [
    table, db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
  ]));
}

test('backs up committed WAL data with a writer open, and a restored copy replays both receipts', (context) => {
  const { source, snapshot, restored } = fixture(context);
  const writer = new Database(source);
  try {
    writer.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
    const store = openStore(source, { now });
    const date = '2026-12-03';
    let bookingDetails, callbackDetails, booking, callback, overview, version;
    try {
      store.createSession(session);
      const [{ id: doctorId }] = store.directory().doctors;
      const [time] = store.availability(session, { doctorId, date }).slots;
      bookingDetails = { doctorId, date, time, patientName: 'Backup Demo', phone: '0000000042',
        source: 'voice', requestId: 'backup-booking' };
      callbackDetails = { callerName: 'Backup Demo', phone: '0000000042', reason: 'staff',
        source: 'voice', requestId: 'backup-callback' };
      booking = store.book(session, bookingDetails);
      callback = store.createCallback(session, callbackDetails);
      overview = store.overview(session);
      version = writer.prepare('PRAGMA user_version').get().user_version;
      assert.ok(statSync(`${source}-wal`).size > 32);
      const original = readFileSync(source);
      writer.exec('BEGIN IMMEDIATE; DELETE FROM request_receipts;');
      assert.deepEqual(succeeds('backup', source, snapshot, '--version', String(version)), { operation: 'backup', version, integrity: 'ok' });
      assert.deepEqual(readFileSync(source), original);
      writer.exec('ROLLBACK; DELETE FROM request_receipts;');
    } finally {
      store.close();
    }

    assert.deepEqual(succeeds('check', snapshot, '--version', String(version)), { operation: 'check', version, integrity: 'ok' });
    const archive = readFileSync(snapshot);
    assert.deepEqual(succeeds('restore', snapshot, restored, '--version', String(version)), { operation: 'restore', version, integrity: 'ok' });
    assert.deepEqual(readFileSync(snapshot), archive);

    const recovery = openStore(restored, { now });
    try {
      assert.deepEqual(recovery.overview(session), overview);
      assert.deepEqual(recovery.book(session, bookingDetails), booking);
      assert.deepEqual(recovery.createCallback(session, callbackDetails), callback);
      assert.deepEqual(recovery.overview(session), overview);
    } finally {
      recovery.close();
    }
  } finally {
    writer.close();
  }
});

test('refuses to replace the source, existing files, or paths with SQLite sidecars', (context) => {
  const { directory, source, snapshot, restored } = fixture(context);
  openStore(source).close();
  const original = readFileSync(source);
  writeFileSync(snapshot, 'keep this snapshot');
  writeFileSync(`${restored}-wal`, 'keep this sidecar');
  refuses(/destination already exists/i, 'backup', source, source);
  refuses(/destination already exists/i, 'backup', source, snapshot);
  refuses(/destination already exists/i, 'restore', source, snapshot);
  refuses(/sidecar/i, 'restore', source, restored);
  refuses(/sidecar/i, 'restore', source, `${source}-wal`);
  assert.deepEqual(readFileSync(source), original);
  assert.equal(readFileSync(snapshot, 'utf8'), 'keep this snapshot');
  assert.equal(readFileSync(`${restored}-wal`, 'utf8'), 'keep this sidecar');
  assert.deepEqual(readdirSync(directory).sort(), ['restored.sqlite-wal', 'snapshot.sqlite', 'source.sqlite']);
});

test('rejects missing or invalid input without creating a database', (context) => {
  const { directory, source, snapshot, restored } = fixture(context);
  refuses(/existing file/i, 'check', source);
  refuses(/existing file/i, 'backup', source, snapshot);
  assert.deepEqual(readdirSync(directory), []);

  writeFileSync(source, 'not a SQLite file');
  refuses(/SQLite/i, 'check', source);
  refuses(/SQLite/i, 'restore', source, restored);
  assert.deepEqual(readdirSync(directory), ['source.sqlite']);
});

test('checks the expected version and never upgrades a v1 rollback copy', (context) => {
  const { source, snapshot, restored } = fixture(context);
  legacyFixture(source, 1).close();
  refuses(/expected schema version 2; found 1/i, 'backup', source, snapshot);
  assert.equal(existsSync(snapshot), false);
  assert.equal(succeeds('backup', source, snapshot, '--version', '1').version, 1);
  assert.equal(succeeds('restore', snapshot, restored, '--version', '1').version, 1);
  assert.equal(succeeds('check', restored, '--version', '1').version, 1);
  refuses(/expected schema version 2; found 1/i, 'check', source);
});

test('rejects a v2 label without the receipt table and a database with broken references', (context) => {
  const { source, snapshot, restored } = fixture(context);
  const db = legacyFixture(source, 2);
  try {
    db.prepare('INSERT INTO sessions VALUES (?, ?)').run(session, 1000);
    db.prepare('INSERT INTO appointments VALUES (?, ?)').run(session, 'demo-booking');
    db.exec('PRAGMA foreign_keys = OFF; DELETE FROM sessions;');
    refuses(/foreign key check failed/i, 'backup', source, snapshot);
    db.exec('DROP TABLE request_receipts;');
  } finally {
    db.close();
  }
  refuses(/request_receipts/i, 'restore', source, restored);
  assert.equal(existsSync(snapshot), false);
  assert.equal(existsSync(restored), false);
});

test('backs up and restores v3 demo and clinic rows and their scoped receipts without changing versions', (context) => {
  const { source, snapshot, restored } = fixture(context);
  const clinic = 'b'.repeat(64);
  const db = legacyFixture(source, 2);
  let expected;
  try {
    db.prepare('INSERT INTO sessions (id, expiresAt) VALUES (?, ?)').run(session, now().getTime() + 3600_000);
    assert.deepEqual(succeeds('check', source), { operation: 'check', version: 2, integrity: 'ok' });
    db.exec(`
      ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'demo' CHECK (kind IN ('demo', 'clinic'));
      PRAGMA user_version = 3;
    `);
    db.prepare(`INSERT INTO sessions (id, expiresAt, kind) VALUES (?, ?, 'clinic')`).run(clinic, 0);
    for (const [workspace, kind] of [[session, 'demo'], [clinic, 'clinic']]) {
      for (const table of ['appointments', 'callbacks', 'calls']) {
        db.prepare(`INSERT INTO ${table} (session, id) VALUES (?, ?)`).run(workspace, `${kind}-${table}`);
      }
      for (const operation of ['booking', 'callback']) {
        db.prepare('INSERT INTO request_receipts VALUES (?, ?, ?, ?, ?)').run(workspace, operation, 'shared-request',
          `${kind}-${operation}`, JSON.stringify({ id: `${kind}-${operation}`, status: 'saved' }));
      }
    }
    expected = copyContents(db);
    assert.deepEqual(expected.sessions.map(({ kind }) => kind), ['demo', 'clinic']);
    assert.equal(expected.request_receipts.length, 4);
  } finally {
    db.close();
  }

  assert.deepEqual(succeeds('backup', source, snapshot, '--version', '3'), { operation: 'backup', version: 3, integrity: 'ok' });
  refuses(/expected schema version 2; found 3/i, 'restore', snapshot, restored, '--version', '2');
  assert.equal(existsSync(restored), false);
  assert.deepEqual(succeeds('restore', snapshot, restored, '--version', '3'), { operation: 'restore', version: 3, integrity: 'ok' });

  for (const file of [snapshot, restored]) {
    assert.deepEqual(succeeds('check', file, '--version', '3'), { operation: 'check', version: 3, integrity: 'ok' });
    const copy = new Database(file, { readOnly: true });
    try {
      assert.deepEqual(copyContents(copy), expected);
    } finally {
      copy.close();
    }
  }
});

test('recovers operator-configured clinic workspaces and their isolated receipts', (context) => {
  const { source, snapshot, restored } = fixture(context);
  const profiles = [
    ['harbor-recovery', fictionalDirectory('Fictional Harbor Dental', '09:15', '11:15')],
    ['orchard-recovery', fictionalDirectory('Fictional Orchard Dental', '09:45', '11:45')],
  ];
  const options = { now, clinicWorkspaces: true };
  const date = '2026-12-03';
  const store = openStore(source, options);
  try {
    const [harbor, orchard] = store.provisionClinics(profiles).values();
    store.createSession(session);
    const [{ id: harborDoctor }] = harbor.overview().doctors;
    const [{ id: orchardDoctor }] = orchard.overview().doctors;
    const [{ id: demoDoctor }] = store.directory().doctors;
    assert.equal(new Set([harborDoctor, orchardDoctor, demoDoctor]).size, 3);

    const harborQuery = { doctorId: harborDoctor, date };
    const orchardQuery = { doctorId: orchardDoctor, date };
    const demoQuery = { doctorId: demoDoctor, date };
    const [demoTime] = store.availability(session, demoQuery).slots;
    const bookingDetails = { ...harborQuery, time: '09:45', patientName: 'Harbor Demo', phone: '0000000042', requestId: 'recovery-book' };
    const callbackDetails = { callerName: 'Harbor Demo', phone: '0000000042', reason: 'staff', requestId: 'recovery-callback' };
    const orchardBooking = { ...bookingDetails, ...orchardQuery, time: '10:15', patientName: 'Orchard Demo' };
    const orchardCallback = { ...callbackDetails, callerName: 'Orchard Demo' };
    const demoBooking = { ...bookingDetails, ...demoQuery, time: demoTime, patientName: 'Public Demo' };
    const demoCallback = { ...callbackDetails, callerName: 'Public Demo' };

    const harborVisit = harbor.book(bookingDetails);
    const harborTask = harbor.createCallback(callbackDetails);
    const orchardVisit = orchard.book(orchardBooking);
    const orchardTask = orchard.createCallback(orchardCallback);
    const demoVisit = store.book(session, demoBooking);
    const demoTask = store.createCallback(session, demoCallback);
    assert.equal(harborTask.status, 'pending');
    harbor.completeCallback(harborTask.id, { status: 'completed' });
    const harborBefore = harbor.overview();
    const orchardBefore = orchard.overview();
    const demoBefore = store.overview(session);
    store.close();

    for (const [operation, ...paths] of [
      ['backup', source, snapshot], ['check', snapshot], ['restore', snapshot, restored], ['check', restored],
    ]) {
      assert.deepEqual(succeeds(operation, ...paths, '--version', '3'), { operation, version: 3, integrity: 'ok' });
    }

    const recovery = openStore(restored, options);
    try {
      const [restoredHarbor, restoredOrchard] = recovery.provisionClinics(profiles).values();
      assert.deepEqual(restoredHarbor.overview(), harborBefore);
      assert.deepEqual(restoredOrchard.overview(), orchardBefore);
      assert.deepEqual(recovery.overview(session), demoBefore);
      assert.equal(harborBefore.clinic.name, 'Fictional Harbor Dental');
      assert.deepEqual(harborBefore.appointments, [harborVisit]);
      assert.deepEqual(harborBefore.callbacks, [{ ...harborTask, status: 'completed' }]);
      assert.deepEqual(orchardBefore.appointments, [orchardVisit]);
      assert.deepEqual(orchardBefore.callbacks, [orchardTask]);
      assert.deepEqual(restoredHarbor.availability(harborQuery), { ...harborQuery, slots: ['09:15', '10:15', '10:45'] });
      assert.deepEqual(restoredOrchard.availability(orchardQuery), { ...orchardQuery, slots: ['09:45', '10:45', '11:15'] });
      assert.deepEqual(restoredHarbor.availability({ ...harborQuery, date: '2026-12-04' }).slots, []);
      assert.throws(() => restoredOrchard.availability(harborQuery), { status: 404, code: 'doctor_not_found' });
      assert.throws(() => recovery.availability(session, harborQuery), { status: 404, code: 'doctor_not_found' });
      assert.throws(() => restoredOrchard.completeCallback(harborTask.id, { status: 'completed' }),
        { status: 404, code: 'callback_not_found' });
      assert.throws(() => recovery.changeAppointment(session, harborVisit.id, { status: 'cancelled' }),
        { status: 404, code: 'appointment_not_found' });

      assert.deepEqual(restoredHarbor.book(bookingDetails), harborVisit);
      assert.deepEqual(restoredHarbor.createCallback(callbackDetails), harborTask);
      assert.deepEqual(restoredOrchard.book(orchardBooking), orchardVisit);
      assert.deepEqual(restoredOrchard.createCallback(orchardCallback), orchardTask);
      assert.deepEqual(recovery.book(session, demoBooking), demoVisit);
      assert.deepEqual(recovery.createCallback(session, demoCallback), demoTask);
      assert.deepEqual(restoredHarbor.overview(), harborBefore);
      assert.deepEqual(restoredOrchard.overview(), orchardBefore);
      assert.deepEqual(recovery.overview(session), demoBefore);
    } finally {
      recovery.close();
    }
  } finally {
    store.close();
  }
});

test('rejects missing or invalid v3 workspace metadata and v3 files relabeled as v2', (context) => {
  const { source, snapshot, restored } = fixture(context);
  const db = legacyFixture(source, 2);
  try {
    db.exec('PRAGMA user_version = 3;');
    refuses(/sessions\.kind/i, 'backup', source, snapshot, '--version', '3');
    db.exec(`ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'clinic';`);
    refuses(/sessions\.kind/i, 'check', source, '--version', '3');
    db.exec(`ALTER TABLE sessions DROP COLUMN kind; ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'demo';`);
    db.prepare(`INSERT INTO sessions VALUES (?, ?, 'unsupported')`).run(session, 1000);
    refuses(/sessions\.kind/i, 'restore', source, restored, '--version', '3');
    db.exec(`UPDATE sessions SET kind = 'demo'; PRAGMA user_version = 2;`);
    refuses(/sessions\.kind/i, 'check', source, '--version', '2');
  } finally {
    db.close();
  }
  assert.equal(existsSync(snapshot), false);
  assert.equal(existsSync(restored), false);
});
