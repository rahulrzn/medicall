import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sqlite from 'node:sqlite';
import test from 'node:test';
import { DataError, openStore } from '../server/data.mjs';
import { fictionalDirectory } from './fixtures/staff-directory.mjs';

const Database = sqlite.Database ?? sqlite.DatabaseSync;
const start = '2026-11-30T04:30:00.000Z';
const later = '2026-12-08T04:30:00.000Z';
const workspaceKey = 'north.clinic_1';
const availability = { doctorId: 'ananya-rajan', date: '2026-12-03' };
const booking = { ...availability, time: '10:00', patientName: 'Asha Demo', phone: '0000000021', requestId: 'desk-book' };
const callback = { callerName: 'Meera Demo', phone: '0000000033', reason: 'staff', requestId: 'desk-callback' };
const cancellation = { status: 'cancelled' };
const completion = { status: 'completed' };

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function fixture(context) {
  const directory = mkdtempSync(join(tmpdir(), 'medicall-clinic-'));
  const filename = join(directory, 'fixture.sqlite');
  let instant = start;
  const stores = [];
  context.after(() => {
    for (const store of stores) store.close();
    rmSync(filename, { force: true });
    rmdirSync(directory);
  });
  return {
    filename,
    setTime(next) { instant = next; },
    open(options) {
      const store = openStore(filename, { now: () => new Date(instant), ...options });
      stores.push(store);
      return store;
    },
  };
}

function withRaw(filename, work, readOnly = true) {
  const db = new Database(filename, { readOnly });
  try {
    return work(db);
  } finally {
    db.close();
  }
}

function clinicId(filename) {
  return withRaw(filename, (db) => db.prepare("SELECT id FROM sessions WHERE kind = 'clinic'").get().id);
}

function rejects(work, status, code) {
  assert.throws(work, (error) => error instanceof DataError && error.status === status && error.code === code);
}

function assertDemoBoundary(store, session, appointmentId, callbackId) {
  assert.equal(store.hasSession(session), false);
  store.createSession(session);
  assert.equal(store.hasSession(session), false);
  for (const [method, args] of [
    ['overview', []],
    ['availability', [availability]],
    ['book', [booking]],
    ['changeAppointment', [appointmentId, cancellation]],
    ['createCallback', [callback]],
    ['completeCallback', [callbackId, completion]],
    ['recordCall', [{ intent: 'other', durationSeconds: 3 }]],
  ]) {
    rejects(() => store[method](session, ...args, 'clinic'), 401, 'session_required');
  }
}

test('defaults to the existing V2 demo with no clinic provisioning', (context) => {
  const { filename, open } = fixture(context);
  const demoId = digest('demo browser');
  const store = open();
  store.createSession(demoId);
  const { appointments, callbacks, calls } = store.overview(demoId);
  assert.ok(appointments.length && callbacks.length && calls.length);
  assert.equal(store.hasSession(demoId), true);
  withRaw(filename, (db) => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
    assert.equal(db.prepare('PRAGMA table_info(sessions)').all().some(({ name }) => name === 'kind'), false);
  });
  rejects(() => store.provisionClinic(workspaceKey), 403, 'clinic_workspaces_disabled');
  store.close();
  rejects(() => open({ clinicWorkspaces: 'true' }).provisionClinic(workspaceKey), 403, 'clinic_workspaces_disabled');
  assert.equal(withRaw(filename, (db) => db.prepare('PRAGMA user_version').get().user_version), 2);
});

test('provisions an empty frozen scope only for canonical workspace keys and rejects voice attribution', (context) => {
  const { filename, open } = fixture(context);
  const store = open({ clinicWorkspaces: true });
  for (const key of [undefined, null, 1, ['north'], '', '-north', 'North', ' north', 'north\n', 'north/clinic', 'a'.repeat(65)]) {
    rejects(() => store.provisionClinic(key), 400, 'invalid_workspace_key');
  }
  const scope = store.provisionClinic(workspaceKey);
  const { overview } = scope;
  assert.ok(Object.isFrozen(scope));
  assert.deepEqual(Reflect.ownKeys(scope).sort(), ['availability', 'book', 'changeAppointment', 'completeCallback', 'createCallback', 'overview']);
  assert.deepEqual(overview(), { ...store.directory(), appointments: [], calls: [], callbacks: [] });
  const storedId = clinicId(filename);
  assert.match(storedId, /^[a-f0-9]{64}$/);
  assert.notEqual(storedId, digest(workspaceKey));
  store.createSession(digest(workspaceKey));
  assert.equal(store.hasSession(digest(workspaceKey)), true);
  for (const details of [{ source: 'voice' }, { durationSeconds: 12 }]) {
    rejects(() => scope.book({ ...booking, ...details }), 400, 'invalid_body');
    rejects(() => scope.createCallback({ ...callback, ...details }), 400, 'invalid_body');
  }
  rejects(() => scope.book(Object.defineProperty({ ...booking }, 'source', { value: 'voice' })), 400, 'invalid_body');
  rejects(() => scope.book({ ...booking, phone: '9876543210' }), 400, 'invalid_phone');
  assert.deepEqual(scope.overview(), { ...store.directory(), appointments: [], calls: [], callbacks: [] });
  assert.doesNotThrow(() => store.provisionClinic('0'));
  assert.doesNotThrow(() => store.provisionClinic('a'.repeat(64)));
});

test('isolates two clinic scopes and the demo, including their slots and receipts', (context) => {
  const { open } = fixture(context);
  const store = open({ clinicWorkspaces: true });
  const north = store.provisionClinic(workspaceKey);
  const south = store.provisionClinic('south-clinic');
  const demoId = digest('demo browser');
  store.createSession(demoId);
  const demoBefore = store.overview(demoId);
  const northVisit = north.book(booking);
  const northTask = north.createCallback(callback);
  assert.deepEqual(north.book(booking), northVisit);
  assert.deepEqual(north.createCallback(callback), northTask);
  assert.equal(north.availability(availability).slots.includes(booking.time), false);
  assert.equal(south.availability(availability).slots.includes(booking.time), true);
  assert.equal(store.availability(demoId, availability).slots.includes(booking.time), true);
  assert.deepEqual(south.overview(), { ...store.directory(), appointments: [], calls: [], callbacks: [] });
  const southVisit = south.book({ ...booking, patientName: 'Kiran Demo' });
  const southTask = south.createCallback({ ...callback, callerName: 'Ravi Demo' });
  assert.notEqual(southVisit.id, northVisit.id);
  assert.notEqual(southTask.id, northTask.id);
  rejects(() => north.book({ ...booking, requestId: 'another-book' }), 409, 'slot_taken');
  rejects(() => south.changeAppointment(northVisit.id, cancellation), 404, 'appointment_not_found');
  rejects(() => south.completeCallback(northTask.id, completion), 404, 'callback_not_found');
  rejects(() => store.changeAppointment(demoId, northVisit.id, cancellation), 404, 'appointment_not_found');
  rejects(() => store.completeCallback(demoId, northTask.id, completion), 404, 'callback_not_found');
  const move = { date: booking.date, time: '10:30' };
  const expected = { date: northVisit.date, time: northVisit.time, status: northVisit.status };
  assert.deepEqual(north.changeAppointment(northVisit.id, { ...move, expected }), { ...northVisit, ...move });
  assert.deepEqual(north.changeAppointment(northVisit.id, { ...cancellation, expected: { ...expected, ...move } }), { ...northVisit, ...move, ...cancellation });
  assert.deepEqual(north.completeCallback(northTask.id, completion), { ...northTask, ...completion });
  assert.deepEqual(south.overview().appointments, [southVisit]);
  assert.deepEqual(south.overview().callbacks, [southTask]);
  assert.deepEqual(store.overview(demoId), demoBefore);
});

test('raw demo methods cannot use a clinic ID, even with a previously opened V2 handle', (context) => {
  const { filename, open } = fixture(context);
  const demoId = digest('demo browser');
  const legacy = open();
  legacy.createSession(demoId);
  const enabled = open({ clinicWorkspaces: true });
  const scope = enabled.provisionClinic(workspaceKey);
  const visit = scope.book(booking);
  const task = scope.createCallback(callback);
  const session = clinicId(filename);
  for (const store of [legacy, enabled]) {
    assertDemoBoundary(store, session, visit.id, task.id);
    assert.equal(store.hasSession(demoId), true);
  }
  assert.deepEqual(scope.overview().appointments, [visit]);
  assert.deepEqual(scope.overview().callbacks, [task]);
  assert.deepEqual(scope.overview().calls, []);
});

test('configured clinic directory and slot IDs stay within their authenticated scope', (context) => {
  const { open } = fixture(context);
  const store = open({ clinicWorkspaces: true });
  const north = store.provisionClinic(workspaceKey, fictionalDirectory('Fictional North'));
  const south = store.provisionClinic('south', fictionalDirectory('Fictional South', '11:00', '13:00'));
  const demoId = digest('directory demo');
  store.createSession(demoId);
  const northView = north.overview();
  const southView = south.overview();
  assert.equal(northView.clinic.name, 'Fictional North');
  assert.equal(northView.clinic.hours, 'Thu 08:00 to 18:00; other days closed');
  assert.equal(northView.doctors[0].hours, 'Thu 09:00 to 12:00; other days closed');
  assert.match(northView.clinic.faqs[0].answer, /Fictional North/u);
  assert.equal(southView.clinic.name, 'Fictional South');
  assert.equal(store.overview(demoId).clinic.name, 'Marina Dental Studio');
  assert.equal(store.directory().clinic.name, 'Marina Dental Studio');
  const northDoctor = northView.doctors[0].id;
  const southDoctor = southView.doctors[0].id;
  assert.notEqual(northDoctor, southDoctor);
  const northSlots = { doctorId: northDoctor, date: booking.date };
  assert.deepEqual(north.availability(northSlots).slots, ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);
  assert.deepEqual(north.availability({ ...northSlots, date: '2026-12-04' }).slots, []);
  assert.deepEqual(south.availability({ ...northSlots, doctorId: southDoctor }).slots, ['11:00', '11:30', '12:00', '12:30']);
  rejects(() => south.availability(northSlots), 404, 'doctor_not_found');
  rejects(() => north.book({ ...booking, doctorId: southDoctor }), 404, 'doctor_not_found');
  rejects(() => store.availability(demoId, northSlots), 404, 'doctor_not_found');
  const visit = north.book({ ...booking, doctorId: northDoctor });
  assert.equal(visit.doctorId, northDoctor);
  assert.equal(north.availability(northSlots).slots.includes(visit.time), false);
  assert.equal(south.availability({ ...northSlots, doctorId: southDoctor }).slots.includes('11:00'), true);
  assert.deepEqual(south.overview().appointments, []);
});

test('a schedule change preserves existing visits and blocks newly overlapping starts', (context) => {
  const { open } = fixture(context);
  const original = open({ clinicWorkspaces: true });
  const clinic = original.provisionClinic(workspaceKey, fictionalDirectory('Fictional North'));
  const { id: doctorId } = clinic.overview().doctors[0];
  const visit = clinic.book({ ...booking, doctorId });
  original.close();

  const updated = open({ clinicWorkspaces: true });
  const closesDuringVisit = fictionalDirectory('Fictional North', '09:00', '10:15');
  const opensDuringVisit = fictionalDirectory('Fictional North', '10:15', '12:15');
  rejects(() => updated.provisionClinic(workspaceKey, closesDuringVisit), 409, 'clinic_appointments_outside_hours');
  rejects(() => updated.provisionClinic(workspaceKey, opensDuringVisit), 409, 'clinic_appointments_outside_hours');
  const directory = fictionalDirectory('Fictional North', '09:45', '12:15');
  const changedDuration = structuredClone(directory);
  changedDuration.doctors[0].durationMinutes = 40;
  rejects(() => updated.provisionClinic(workspaceKey, changedDuration), 409, 'clinic_directory_conflict');
  rejects(() => updated.provisionClinic(workspaceKey), 409, 'clinic_directory_conflict');
  const reopened = updated.provisionClinic(workspaceKey, directory);
  assert.deepEqual(reopened.overview().appointments, [visit]);
  assert.deepEqual(reopened.availability({ doctorId, date: booking.date }).slots, ['10:45', '11:15', '11:45']);
  rejects(() => reopened.book({ ...booking, doctorId, time: '10:15', requestId: 'overlap-attempt' }), 409, 'slot_taken');
  rejects(() => reopened.book({ ...booking, doctorId, time: '11:00', requestId: 'removed-slot' }), 400, 'invalid_slot');
  const moved = reopened.changeAppointment(visit.id, { date: visit.date, time: '10:15', expected: { date: visit.date, time: visit.time, status: visit.status } });
  assert.equal(moved.time, '10:15');
});

test('batch clinic registration leaves no workspaces or slots when a later clinic conflicts', (context) => {
  const { filename, open } = fixture(context);
  const store = open({ clinicWorkspaces: true });
  const occupied = store.provisionClinic(workspaceKey);
  const visit = occupied.book(booking);
  const directory = fictionalDirectory('Fictional North');
  rejects(() => store.provisionClinics([['fresh', directory], [workspaceKey, directory]]), 409, 'clinic_directory_conflict');
  assert.deepEqual(occupied.overview().appointments, [visit]);
  assert.equal(withRaw(filename, (db) => db.prepare("SELECT count(*) AS number FROM sessions WHERE kind = 'clinic'").get().number), 1);
  assert.equal(withRaw(filename, (db) => db.prepare("SELECT count(*) AS number FROM doctor_slots WHERE doctorId GLOB 'staff:*'").get().number), 0);
  directory.doctors[0].durationMinutes = 40;
  assert.equal(store.provisionClinics([['fresh', directory]]).get('fresh').overview().doctors[0].durationMinutes, 40);
});

test('clinic records and receipts survive demo expiry, purge and reopening V3 with the flag off', (context) => {
  const { filename, open, setTime } = fixture(context);
  const demoId = digest('expiring demo');
  const enabled = open({ clinicWorkspaces: true });
  enabled.createSession(demoId);
  const scope = enabled.provisionClinic(workspaceKey);
  const visit = scope.book(booking);
  const task = scope.createCallback(callback);
  const snapshot = scope.overview();
  const session = clinicId(filename);
  withRaw(filename, (db) => db.prepare('UPDATE sessions SET expiresAt = 0 WHERE id = ?').run(session), false);

  setTime(later);
  assert.deepEqual(scope.overview(), snapshot);
  enabled.provisionClinic('other-clinic');
  assert.ok(withRaw(filename, (db) => db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(demoId)));
  enabled.close();

  const disabled = open();
  rejects(() => disabled.provisionClinic(workspaceKey), 403, 'clinic_workspaces_disabled');
  assert.equal(disabled.hasSession(demoId), false);
  assert.equal(withRaw(filename, (db) => db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(demoId)), undefined);
  assertDemoBoundary(disabled, session, visit.id, task.id);
  disabled.createSession(demoId);
  assert.equal(disabled.hasSession(demoId), true);
  assert.ok(disabled.overview(demoId).appointments.length > 0);
  disabled.close();

  const reopened = open({ clinicWorkspaces: true }).provisionClinic(workspaceKey);
  assert.deepEqual(reopened.overview(), snapshot);
  assert.deepEqual(reopened.book(booking), visit);
  assert.deepEqual(reopened.createCallback(callback), task);
  assert.deepEqual(reopened.completeCallback(task.id, completion), { ...task, ...completion });
});

test('additively migrates a populated V2 database, preserving expiry, history and receipts', (context) => {
  const { filename, open } = fixture(context);
  const demoId = digest('existing demo');
  const original = open();
  original.createSession(demoId);
  const voiceBooking = { ...booking, source: 'voice', durationSeconds: 11 };
  const voiceCallback = { ...callback, source: 'voice', durationSeconds: 15 };
  const visit = original.book(demoId, voiceBooking);
  const task = original.createCallback(demoId, voiceCallback);
  original.changeAppointment(demoId, visit.id, cancellation);
  original.completeCallback(demoId, task.id, completion);
  const before = original.overview(demoId);
  const expiry = withRaw(filename, (db) => db.prepare('SELECT expiresAt FROM sessions WHERE id = ?').get(demoId).expiresAt);
  original.close();

  const migrated = open({ clinicWorkspaces: true });
  assert.deepEqual(migrated.overview(demoId), before);
  assert.deepEqual(migrated.book(demoId, voiceBooking), visit);
  assert.deepEqual(migrated.createCallback(demoId, voiceCallback), task);
  assert.deepEqual(migrated.overview(demoId), before);
  withRaw(filename, (db) => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
    const kind = db.prepare('PRAGMA table_xinfo(sessions)').all().find(({ name }) => name === 'kind');
    assert.equal(kind.type, 'TEXT');
    assert.equal(kind.notnull, 1);
    assert.equal(kind.dflt_value, "'demo'");
    assert.deepEqual({ ...db.prepare('SELECT kind, expiresAt FROM sessions WHERE id = ?').get(demoId) }, { kind: 'demo', expiresAt: expiry });
    assert.throws(() => db.prepare('UPDATE sessions SET kind = ? WHERE id = ?').run('other', demoId), /CHECK constraint failed/);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  }, false);
});

test('a conflicting demo row is never adopted as a clinic workspace', (context) => {
  const probe = fixture(context);
  probe.open({ clinicWorkspaces: true }).provisionClinic(workspaceKey);
  const conflictingId = clinicId(probe.filename);

  const { filename, open, setTime } = fixture(context);
  const demo = open();
  demo.createSession(conflictingId);
  const snapshot = demo.overview(conflictingId);
  demo.close();
  const migrated = open({ clinicWorkspaces: true });
  rejects(() => migrated.provisionClinic(workspaceKey), 409, 'workspace_conflict');
  assert.deepEqual(migrated.overview(conflictingId), snapshot);
  setTime(later);
  rejects(() => migrated.provisionClinic(workspaceKey), 409, 'workspace_conflict');
  assert.equal(withRaw(filename, (db) => db.prepare('SELECT kind FROM sessions WHERE id = ?').get(conflictingId).kind), 'demo');
});
