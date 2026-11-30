import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sqlite from 'node:sqlite';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { DataError, openStore } from '../server/data.mjs';

const Database = sqlite.Database ?? sqlite.DatabaseSync;
const start = '2026-11-30T04:30:00.000Z';
const visitDate = '2026-12-03';
const session = digest('first browser');
const otherSession = digest('second browser');
const storeModuleUrl = new URL('../server/data.mjs', import.meta.url).href;

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function fixture(context, filename = ':memory:') {
  let instant = start;
  let store;
  const reopen = () => {
    store?.close();
    store = openStore(filename, { now: () => new Date(instant) });
    return store;
  };
  context.after(() => store?.close());
  return { store: reopen(), reopen, setTime: (value) => { instant = value; } };
}

function diskFixture(context) {
  const directory = mkdtempSync(join(tmpdir(), 'medicall-'));
  const filename = join(directory, 'demo.sqlite');
  let setup;
  try {
    setup = fixture(context, filename);
  } finally {
    context.after(() => rmSync(directory, { recursive: true, force: true }));
  }
  return { filename, ...setup };
}

function rejects(operation, status, code) {
  assert.throws(operation, (error) => error instanceof DataError && error.status === status && error.code === code);
}

function booking(doctorId, overrides = {}) {
  return { doctorId, date: visitDate, time: '10:00', patientName: 'மலர் Demo', phone: '0000000021', ...overrides };
}

function callback(overrides = {}) {
  return { callerName: 'Meera Demo', phone: '0000000033', reason: 'staff', ...overrides };
}

test('seeds the fictional clinic and durable, separate browser workspaces', (context) => {
  const { store, reopen } = diskFixture(context);
  assert.equal(store.hasSession(session), false);
  assert.equal(store.hasSession('raw token'), false);
  rejects(() => store.createSession('raw token'), 400, 'invalid_session');
  store.createSession(session);
  store.createSession(otherSession);
  assert.equal(store.hasSession(session), true);

  const initial = store.overview(session);
  assert.deepEqual(Object.keys(initial).sort(), ['appointments', 'callbacks', 'calls', 'clinic', 'doctors']);
  assert.equal(initial.clinic.name, 'Marina Dental Studio');
  assert.equal(initial.clinic.timezone, 'Asia/Kolkata');
  assert.match(initial.clinic.address, /Chennai/);
  assert.deepEqual(initial.clinic.faqs.map(({ id }) => id), ['hours', 'location', 'services', 'fees', 'policy', 'contact']);
  assert.ok(initial.doctors.length >= 2);
  assert.ok(initial.appointments.some(({ status }) => status === 'booked'));
  assert.ok(initial.calls.length > 0);
  assert.ok(initial.callbacks.length > 0);
  assert.ok(initial.calls.every((call) => call.callbackId === null || initial.callbacks.some(({ id }) => id === call.callbackId)));
  const other = store.overview(otherSession);
  assert.ok(!other.appointments.some(({ id }) => initial.appointments.some((appointment) => appointment.id === id)));

  const added = store.book(session, booking(initial.doctors[0].id));
  const task = store.createCallback(session, callback());
  assert.equal(added.status, 'booked');
  assert.equal(task.status, 'pending');
  assert.deepEqual(store.overview(otherSession), other);
  rejects(() => store.changeAppointment(otherSession, added.id, { status: 'cancelled' }), 404, 'appointment_not_found');
  rejects(() => store.completeCallback(otherSession, task.id, { status: 'completed' }), 404, 'callback_not_found');
  const destination = { date: '2026-12-04', time: '10:30' };
  assert.deepEqual(store.changeAppointment(session, added.id, destination), { ...added, ...destination });
  assert.deepEqual(store.changeAppointment(session, added.id, { status: 'cancelled' }), { ...added, ...destination, status: 'cancelled' });
  assert.deepEqual(store.completeCallback(session, task.id, { status: 'completed' }), { ...task, status: 'completed' });

  const reopened = reopen();
  reopened.createSession(session);
  const persisted = reopened.overview(session);
  assert.deepEqual(persisted.appointments.filter(({ id }) => id === added.id), [{ ...added, ...destination, status: 'cancelled' }]);
  assert.deepEqual(persisted.callbacks.filter(({ id }) => id === task.id), [{ ...task, status: 'completed' }]);
  assert.equal(persisted.appointments.length, initial.appointments.length + 1);
  assert.deepEqual(reopened.overview(otherSession), other);
});

test('expires sessions after seven days without renewal and cascades history cleanup', (context) => {
  const { filename, store, setTime, reopen } = diskFixture(context);
  store.createSession(session);
  const body = callback({ requestId: 'expiring-receipt' });
  store.createCallback(session, body);
  setTime('2026-12-05T04:30:00.000Z');
  store.createSession(otherSession);
  store.createSession(session);
  setTime('2026-12-07T04:29:59.999Z');
  assert.equal(store.hasSession(session), true);
  setTime('2026-12-07T04:30:00.000Z');
  assert.equal(store.hasSession(session), false);
  rejects(() => store.overview(session), 401, 'session_required');
  rejects(() => store.recordCall(session, { intent: 'other', durationSeconds: 3 }), 401, 'session_required');
  rejects(() => store.createCallback(session, body), 401, 'session_required');
  assert.equal(reopen().hasSession(otherSession), true);

  const raw = new Database(filename, { readOnly: true });
  try {
    assert.equal(raw.prepare('SELECT count(*) AS total FROM sessions WHERE id = ?').get(session).total, 0);
    for (const table of ['appointments', 'calls', 'callbacks', 'request_receipts']) {
      assert.equal(raw.prepare(`SELECT count(*) AS total FROM ${table} WHERE session = ?`).get(session).total, 0);
    }
  } finally {
    raw.close();
  }
});

test('upgrades a populated version 1 database without reseeding or changing existing rows', (context) => {
  const { filename, store, reopen } = diskFixture(context);
  store.createSession(session);
  store.createSession(otherSession);
  const [doctor] = store.overview(session).doctors;
  const visit = store.book(session, booking(doctor.id, { source: 'voice' }));
  const task = store.createCallback(session, callback({ source: 'voice' }));
  store.changeAppointment(session, visit.id, { status: 'cancelled' });
  store.completeCallback(session, task.id, { status: 'completed' });
  const before = [store.overview(session), store.overview(otherSession)];
  store.close();

  const raw = new Database(filename);
  try {
    raw.exec('DROP TABLE IF EXISTS request_receipts; PRAGMA user_version = 1;');
  } finally {
    raw.close();
  }

  const migrated = reopen();
  migrated.createSession(session);
  assert.deepEqual([migrated.overview(session), migrated.overview(otherSession)], before);
  const upgraded = new Database(filename, { readOnly: true });
  try {
    assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, 2);
    assert.equal(upgraded.prepare('SELECT count(*) AS total FROM request_receipts').get().total, 0);
    assert.deepEqual(upgraded.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    upgraded.close();
  }
  const body = callback({ requestId: 'new-after-migration' });
  const receipt = migrated.createCallback(session, body);
  assert.deepEqual(reopen().createCallback(session, body), receipt);
});

test('replays original booking and callback receipts in a fresh process after staff changes', (context) => {
  const { filename, store, reopen } = diskFixture(context);
  store.createSession(session);
  const before = store.overview(session);
  const bookBody = booking(before.doctors[0].id, { source: 'voice', durationSeconds: 12, requestId: 'retry-book' });
  const callbackBody = callback({ source: 'voice', durationSeconds: 14, requestId: 'retry-callback' });
  const visit = store.book(session, bookBody);
  const task = store.createCallback(session, callbackBody);
  assert.deepEqual(visit, { id: visit.id, ...booking(before.doctors[0].id), status: 'booked' });
  assert.deepEqual(task, { id: task.id, ...callback(), status: 'pending', createdAt: start });
  assert.deepEqual(store.book(session, Object.fromEntries(Object.entries(bookBody).reverse())), visit);
  assert.deepEqual(store.createCallback(session, Object.fromEntries(Object.entries(callbackBody).reverse())), task);
  store.changeAppointment(session, visit.id, { date: '2026-12-04', time: '10:30' });
  store.changeAppointment(session, visit.id, { status: 'cancelled' });
  store.completeCallback(session, task.id, { status: 'completed' });
  const changed = store.overview(session);
  assert.equal(changed.appointments.length, before.appointments.length + 1);
  assert.equal(changed.callbacks.length, before.callbacks.length + 1);
  assert.equal(changed.calls.length, before.calls.length + 2);
  store.close();

  const result = execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import { openStore } from ${JSON.stringify(storeModuleUrl)};
    const { filename, session, bookBody, callbackBody } = JSON.parse(process.argv[1]);
    const store = openStore(filename, { now: () => new Date('2026-12-05T04:30:00.000Z') });
    try {
      console.log(JSON.stringify([store.book(session, bookBody), store.createCallback(session, callbackBody)]));
    } finally {
      store.close();
    }
  `, JSON.stringify({ filename, session, bookBody, callbackBody })], { encoding: 'utf8', timeout: 5000 });
  assert.deepEqual(JSON.parse(result), [visit, task]);
  assert.deepEqual(reopen().overview(session), changed);
});

test('scopes request keys to a workspace and operation and rejects changed payloads', (context) => {
  const { store } = fixture(context);
  store.createSession(session);
  store.createSession(otherSession);
  const requestId = 'shared-key';
  const [doctor] = store.overview(session).doctors;
  const bookBody = booking(doctor.id, { requestId });
  const callbackBody = callback({ requestId });
  const visit = store.book(session, bookBody);
  const task = store.createCallback(session, callbackBody);
  const before = store.overview(session);

  rejects(() => store.book(session, { ...bookBody, time: '10:30' }), 409, 'idempotency_conflict');
  rejects(() => store.createCallback(session, { ...callbackBody, reason: 'other' }), 409, 'idempotency_conflict');
  rejects(() => store.createCallback(session, { ...callbackBody, source: 'voice' }), 409, 'idempotency_conflict');
  rejects(() => store.createCallback(session, { ...callbackBody, durationSeconds: 0 }), 409, 'idempotency_conflict');
  assert.deepEqual(store.overview(session), before);
  assert.notEqual(store.book(otherSession, { ...bookBody, time: '11:00' }).id, visit.id);
  assert.notEqual(store.createCallback(otherSession, { ...callbackBody, reason: 'other' }).id, task.id);
  assert.notEqual(store.createCallback(session, callback()).id, store.createCallback(session, callback()).id);
  rejects(() => store.book(session, booking(doctor.id)), 409, 'slot_taken');
});

test('rejects invalid request IDs without creating records', (context) => {
  const { store } = fixture(context);
  store.createSession(session);
  const before = store.overview(session);
  for (const requestId of ['', ' ', 'two words', 'retry\n', 'a'.repeat(129), null, 12, []]) {
    rejects(() => store.book(session, booking(before.doctors[0].id, { requestId })), 400, 'invalid_request_id');
    rejects(() => store.createCallback(session, callback({ requestId })), 400, 'invalid_request_id');
  }
  assert.deepEqual(store.overview(session), before);
});

test('offers only future whole slots on the IST schedule', (context) => {
  const { store, setTime } = fixture(context);
  store.createSession(session);
  const [firstDoctor, secondDoctor] = store.overview(session).doctors;
  const slots = (date, doctor = firstDoctor) => store.availability(session, { doctorId: doctor.id, date }).slots;

  assert.deepEqual(store.availability(session, { doctorId: firstDoctor.id, date: '2026-11-30' }), {
    doctorId: firstDoctor.id,
    date: '2026-11-30',
    slots: ['10:30', '11:00', '11:30', '12:00', '12:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00', '17:30'],
  });
  assert.ok(slots(visitDate, secondDoctor).includes('10:45'));
  assert.ok(!slots(visitDate, secondDoctor).includes('10:30'));
  assert.ok(slots('2026-12-05').includes('13:30'));
  assert.ok(!slots('2026-12-05').includes('14:00'));
  assert.deepEqual(slots('2026-12-06'), []);
  assert.deepEqual(slots('2026-11-29'), []);
  assert.ok(slots('2026-12-30').length > 0);
  assert.deepEqual(slots('2026-12-31'), []);
  for (const date of ['2026-02-30', '2026-12-3', '2026-12-03\n', '2026-12-03T00:00:00Z', null]) {
    rejects(() => slots(date), 400, 'invalid_date');
  }
  rejects(() => slots(visitDate, { id: 'unknown' }), 404, 'doctor_not_found');

  setTime('2026-11-29T18:29:59.999Z');
  assert.deepEqual(slots('2026-12-30'), []);
  setTime('2026-11-29T18:30:00.000Z');
  assert.ok(slots('2026-12-30').length > 0);
});

test('books, moves and cancels visits without losing a slot on a rejected move', (context) => {
  const { store } = fixture(context);
  store.createSession(session);
  store.createSession(otherSession);
  const [firstDoctor, secondDoctor] = store.overview(session).doctors;
  const body = booking(firstDoctor.id);
  const available = (workspace, time) => store.availability(workspace, { doctorId: firstDoctor.id, date: visitDate }).slots.includes(time);
  for (const change of [
    { date: '2026-11-30', time: '10:00' }, { date: '2026-11-28' }, { date: '2026-12-31' },
    { date: '2026-12-06' }, { time: '10:15' }, { time: '13:30' }, { time: '17:45' },
  ]) {
    rejects(() => store.book(session, { ...body, ...change }), 400, 'invalid_slot');
  }
  rejects(() => store.book(session, { ...body, time: '24:00' }), 400, 'invalid_time');

  const visit = store.book(session, body);
  assert.deepEqual(visit, { id: visit.id, ...body, status: 'booked' });
  assert.equal(available(session, '10:00'), false);
  assert.equal(available(otherSession, '10:00'), true);
  assert.equal(store.book(session, booking(secondDoctor.id)).time, visit.time);
  rejects(() => store.book(session, body), 409, 'slot_taken');
  const next = store.book(session, booking(firstDoctor.id, { time: '10:30' }));
  rejects(() => store.changeAppointment(session, visit.id, { date: visitDate, time: next.time }), 409, 'slot_taken');
  rejects(() => store.changeAppointment(session, visit.id, { date: visitDate, time: '11:00', doctorId: secondDoctor.id }), 400, 'invalid_body');
  assert.equal(available(session, '10:00'), false);

  const moved = store.changeAppointment(session, visit.id, { date: visitDate, time: '11:00' });
  assert.deepEqual(moved, { ...visit, time: '11:00' });
  assert.equal(available(session, '10:00'), true);
  assert.equal(available(session, '11:00'), false);
  const cancelled = store.changeAppointment(session, visit.id, { status: 'cancelled' });
  assert.deepEqual(cancelled, { ...moved, status: 'cancelled' });
  assert.equal(available(session, '11:00'), true);
  assert.notEqual(store.book(session, { ...body, time: '11:00' }).id, moved.id);
  rejects(() => store.changeAppointment(session, visit.id, { date: visitDate, time: '11:30' }), 409, 'appointment_cancelled');
});

test('rejects an expired IST slot without logging a booking or moving the original visit', (context) => {
  const { store, setTime } = fixture(context);
  store.createSession(session);
  const [doctor] = store.overview(session).doctors;
  const date = '2026-11-30';
  const time = '10:00';
  const original = store.book(session, booking(doctor.id, { date, time: '10:30' }));
  const before = store.overview(session);
  const available = () => store.availability(session, { doctorId: doctor.id, date }).slots;

  setTime('2026-11-30T04:29:59.999Z');
  assert.ok(available().includes(time));
  setTime(start);
  assert.ok(!available().includes(time));
  rejects(() => store.book(session, booking(doctor.id, { date, time, source: 'voice' })), 400, 'invalid_slot');
  rejects(() => store.changeAppointment(session, original.id, { date, time }), 400, 'invalid_slot');
  assert.deepEqual(store.overview(session), before);
});

test('guards staff changes with the full appointment state and leaves stale edits unapplied', (context) => {
  const { store, reopen, setTime } = diskFixture(context);
  store.createSession(session);
  store.createSession(otherSession);
  const [doctor] = store.overview(session).doctors;
  const visit = store.book(session, booking(doctor.id));
  const expected = { date: visit.date, time: visit.time, status: visit.status };
  const destination = { date: '2026-12-04', time: '10:30' };
  const moved = store.changeAppointment(session, visit.id, { ...destination, expected });
  assert.deepEqual(moved, { ...visit, ...destination });
  const reopened = reopen();
  const before = reopened.overview(session);
  rejects(() => reopened.changeAppointment(session, visit.id, { status: 'cancelled', expected }), 409, 'appointment_changed');
  rejects(() => reopened.changeAppointment(session, visit.id, { ...destination, expected }), 409, 'appointment_changed');
  rejects(() => reopened.changeAppointment(otherSession, visit.id, { status: 'cancelled', expected }), 404, 'appointment_not_found');
  for (const invalid of [null, [], {}, { ...expected, status: 'pending' }, { ...expected, date: '2026-02-30' },
    { ...expected, time: '24:00' }, { ...expected, id: visit.id }, { date: visit.date, time: visit.time }]) {
    rejects(() => reopened.changeAppointment(session, visit.id, { status: 'cancelled', expected: invalid }), 400, 'invalid_expected');
  }
  assert.deepEqual(reopened.overview(session), before);
  setTime('2026-12-05T04:30:00.000Z');
  const current = { ...destination, status: 'booked' };
  const cancelled = reopened.changeAppointment(session, visit.id, { status: 'cancelled', expected: current });
  assert.deepEqual(cancelled, { ...moved, status: 'cancelled' });
  rejects(() => reopened.changeAppointment(session, visit.id, { status: 'cancelled', expected: current }), 409, 'appointment_changed');
});

test('enforces slot validity and same-doctor uniqueness for direct SQL inserts and updates', (context) => {
  const { filename, store } = diskFixture(context);
  store.createSession(session);
  const [doctor] = store.overview(session).doctors;
  const occupied = store.book(session, booking(doctor.id));
  const adjacent = store.book(session, booking(doctor.id, { time: '10:30' }));
  const raw = new Database(filename, { enableForeignKeyConstraints: true });
  try {
    const add = raw.prepare(`INSERT INTO appointments (session, id, doctorId, patientName, phone, date, time, status)
      VALUES (?, ?, ?, 'Direct Demo', '0000000022', ?, ?, 'booked')`);
    const move = raw.prepare('UPDATE appointments SET time = ? WHERE session = ? AND id = ?');
    assert.throws(() => add.run(session, randomUUID(), doctor.id, visitDate, '10:00'), /UNIQUE constraint/i);
    assert.throws(() => add.run(session, randomUUID(), doctor.id, visitDate, '10:15'), /FOREIGN KEY constraint/i);
    assert.throws(() => add.run(session, randomUUID(), doctor.id, '2026-12-06', '10:00'), /FOREIGN KEY constraint/i);
    assert.throws(() => move.run(occupied.time, session, adjacent.id), /UNIQUE constraint/i);
    assert.throws(() => move.run('10:15', session, adjacent.id), /FOREIGN KEY constraint/i);
    assert.equal(add.run(session, randomUUID(), doctor.id, visitDate, '11:00').changes, 1);
  } finally {
    raw.close();
  }
});

function writer(filename, method, args) {
  return new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    import(workerData.moduleUrl).then(({ openStore }) => {
      const store = openStore(workerData.filename, { now: () => new Date(workerData.start) });
      parentPort.once('message', () => {
        try {
          parentPort.postMessage(store[workerData.method](workerData.session, ...workerData.args));
        } catch (error) {
          parentPort.postMessage(error.code);
        } finally {
          store.close();
        }
      });
      parentPort.postMessage('ready');
    });
  `, { eval: true, workerData: { moduleUrl: storeModuleUrl, filename, start, session, method, args } });
}

async function writeConcurrently(filename, method, ...requests) {
  const workers = requests.map((args) => writer(filename, method, args));
  try {
    assert.deepEqual(await Promise.all(workers.map(async (worker) => (await once(worker, 'message'))[0])), requests.map(() => 'ready'));
    const results = workers.map(async (worker) => (await once(worker, 'message'))[0]);
    for (const worker of workers) worker.postMessage('go');
    return await Promise.all(results);
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}

test('two concurrent voice writers yield one booking and one success call', { timeout: 10000 }, async (context) => {
  const { filename, store } = diskFixture(context);
  store.createSession(session);
  const before = store.overview(session);
  const body = booking(before.doctors[0].id, { source: 'voice', durationSeconds: 16 });
  const results = await writeConcurrently(filename, 'book', [body], [body]);
  assert.deepEqual(results.map((result) => result.status ?? result).sort(), ['booked', 'slot_taken']);
  const after = store.overview(session);
  assert.equal(after.appointments.length, before.appointments.length + 1);
  assert.equal(after.calls.length, before.calls.length + 1);
  const added = after.calls.find((call) => !before.calls.some(({ id }) => id === call.id));
  assert.equal(added.intent, 'booking');
  assert.equal(added.status, 'resolved');
  assert.equal(added.outcome, 'booked');
  assert.equal(added.durationSeconds, 16);
  assert.equal(added.callbackId, null);
});

test('concurrent keyed writers share one commit per operation', { timeout: 10000 }, async (context) => {
  const { filename, store } = diskFixture(context);
  store.createSession(session);
  const before = store.overview(session);
  const voice = { source: 'voice', durationSeconds: 16, requestId: 'concurrent' };
  const bookBody = booking(before.doctors[0].id, voice);
  const callbackBody = callback(voice);
  const [visit, replayedVisit] = await writeConcurrently(filename, 'book', [bookBody], [bookBody]);
  assert.equal(visit.status, 'booked');
  assert.deepEqual(replayedVisit, visit);
  const [task, replayedTask] = await writeConcurrently(filename, 'createCallback', [callbackBody], [callbackBody]);
  assert.equal(task.status, 'pending');
  assert.deepEqual(replayedTask, task);
  const after = store.overview(session);
  assert.equal(after.appointments.length, before.appointments.length + 1);
  assert.equal(after.callbacks.length, before.callbacks.length + 1);
  assert.equal(after.calls.length, before.calls.length + 2);
});

test('concurrent staff edits with one expected state cannot both win', { timeout: 10000 }, async (context) => {
  const { filename, store } = diskFixture(context);
  store.createSession(session);
  const [doctor] = store.overview(session).doctors;
  const visit = store.book(session, booking(doctor.id));
  const expected = { date: visit.date, time: visit.time, status: visit.status };
  const moved = { date: visit.date, time: '10:30', expected };
  const cancelled = { status: 'cancelled', expected };
  const results = await writeConcurrently(filename, 'changeAppointment', [visit.id, moved], [visit.id, cancelled]);
  const winner = results.find((result) => result.id === visit.id);
  assert.ok(winner);
  assert.equal(results.find((result) => result !== winner), 'appointment_changed');
  assert.deepEqual(store.overview(session).appointments.find(({ id }) => id === visit.id), winner);
});

test('links voice callbacks and rolls back both kinds of voice writes if logging fails', (context) => {
  const { filename, store, reopen } = diskFixture(context);
  store.createSession(session);
  const manual = store.createCallback(session, callback({ reason: 'other' }));
  const before = store.overview(session);
  assert.ok(!before.calls.some(({ callbackId }) => callbackId === manual.id));
  const task = store.createCallback(session, callback({ source: 'voice', durationSeconds: 35 }));
  const linked = store.overview(session).calls.find(({ callbackId }) => callbackId === task.id);
  assert.equal(linked.intent, 'staff');
  assert.equal(linked.status, 'resolved');
  assert.equal(linked.outcome, 'callback_queued');
  assert.equal(linked.callerName, task.callerName);
  assert.equal(linked.phone, task.phone);
  assert.equal(linked.durationSeconds, 35);
  assert.deepEqual(store.completeCallback(session, task.id, { status: 'completed' }), { ...task, status: 'completed' });

  const ordinary = store.createCallback(session, callback({ reason: 'appointment', source: 'voice' }));
  const beforeFailure = store.overview(session);
  assert.equal(beforeFailure.calls.find(({ callbackId }) => callbackId === ordinary.id).intent, 'callback');
  const raw = new Database(filename);
  try {
    raw.exec("CREATE TRIGGER fail_call BEFORE INSERT ON calls BEGIN SELECT RAISE(ABORT, 'test call failure'); END;");
    rejects(() => store.book(session, booking(before.doctors[0].id, { source: 'voice' })), 500, 'store_error');
    rejects(() => store.createCallback(session, callback({ source: 'voice' })), 500, 'store_error');
    assert.deepEqual(store.overview(session), beforeFailure);
  } finally {
    raw.close();
  }
  const reopened = reopen();
  assert.deepEqual(reopened.overview(session), beforeFailure);
  assert.deepEqual(reopened.completeCallback(session, task.id, { status: 'completed' }), { ...task, status: 'completed' });
  assert.deepEqual(reopened.overview(session), beforeFailure);
});

test('a failed outcome or receipt insert does not leave a write or reserve its request key', (context) => {
  const { filename, store, reopen } = diskFixture(context);
  store.createSession(session);
  const before = store.overview(session);
  const voice = { source: 'voice', requestId: 'retry-after-failure' };
  const bookBody = booking(before.doctors[0].id, voice);
  const callbackBody = callback(voice);
  const raw = new Database(filename);
  try {
    for (const table of ['calls', 'request_receipts']) {
      raw.exec(`CREATE TRIGGER fail_insert BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'test insert failure'); END;`);
      rejects(() => store.book(session, bookBody), 500, 'store_error');
      rejects(() => store.createCallback(session, callbackBody), 500, 'store_error');
      assert.deepEqual(store.overview(session), before);
      assert.equal(raw.prepare('SELECT count(*) AS total FROM request_receipts').get().total, 0);
      raw.exec('DROP TRIGGER fail_insert;');
    }
  } finally {
    raw.close();
  }
  const reopened = reopen();
  assert.deepEqual(reopened.overview(session), before);
  assert.equal(reopened.book(session, bookBody).status, 'booked');
  assert.equal(reopened.createCallback(session, callbackBody).status, 'pending');
});

test('only stores validated aliases, demo phones and server-authored call results', (context) => {
  const { store } = fixture(context);
  store.createSession(session);
  const [doctor] = store.overview(session).doctors;
  for (const phone of [21, '+910000000021', '0000000100', '0000000021\n', '000000002\u0661']) {
    rejects(() => store.book(session, booking(doctor.id, { phone })), 400, 'invalid_phone');
    rejects(() => store.createCallback(session, callback({ phone })), 400, 'invalid_phone');
  }
  for (const patientName of ['<script>', 'mail@example.com', 'demo.example.com', 'Demo\n', 'A\u202eB', 'Demo 123', 'A'.repeat(61)]) {
    rejects(() => store.book(session, booking(doctor.id, { patientName })), 400, 'invalid_alias');
  }
  const alias = store.book(session, booking(doctor.id, { patientName: '  R. மலர் Demo  ' }));
  assert.equal(alias.patientName, 'R. மலர் Demo');
  rejects(() => store.createCallback(session, callback({ reason: 'Call me after dinner' })), 400, 'invalid_reason');
  rejects(() => store.book(session, booking(doctor.id, { source: 'web' })), 400, 'invalid_source');
  rejects(() => store.createCallback(session, callback({ transcript: 'private' })), 400, 'invalid_body');
  rejects(() => store.recordCall(session, { intent: 'booking', durationSeconds: 4, outcome: 'booked' }), 400, 'invalid_body');
  for (const durationSeconds of [-1, 1.5, 3601, '4', undefined]) {
    rejects(() => store.recordCall(session, { intent: 'other', durationSeconds }), 400, 'invalid_duration');
  }
  rejects(() => store.recordCall(session, { intent: 'faq', durationSeconds: 2, faqId: 'raw free text' }), 400, 'invalid_faq');

  for (const intent of ['booking', 'callback', 'staff', 'other', 'faq']) {
    const call = store.recordCall(session, { intent, durationSeconds: 4 });
    assert.equal(call.intent, intent);
    assert.equal(call.status, 'unresolved');
    assert.equal(call.outcome, 'unresolved');
    assert.equal(call.callbackId, null);
    assert.match(call.phone, /^00000000[0-9]{2}$/);
    assert.equal(call.createdAt, start);
  }
  const faq = store.recordCall(session, { intent: 'faq', durationSeconds: 5, faqId: 'fees' });
  assert.equal(faq.outcome, 'faq_answered');
  assert.match(faq.summary, /fees/i);
  assert.equal(store.recordCall(session, { intent: 'availability', durationSeconds: 6 }).outcome, 'availability_provided');
  assert.equal(store.recordCall(session, { intent: 'safety', durationSeconds: 7 }).status, 'redirected');
});

test('caps each browser’s call history without committing an unlogged voice booking', (context) => {
  const { store } = fixture(context);
  store.createSession(session);
  store.createSession(otherSession);
  const initial = store.overview(session);
  const body = booking(initial.doctors[0].id, { source: 'voice' });
  for (let index = initial.calls.length; index < 500; index++) {
    store.recordCall(session, { intent: 'other', durationSeconds: 0 });
  }
  rejects(() => store.book(session, body), 429, 'session_limit');
  rejects(() => store.recordCall(session, { intent: 'other', durationSeconds: 0 }), 429, 'session_limit');
  assert.deepEqual(store.overview(session).appointments, initial.appointments);
  assert.equal(store.book(otherSession, body).status, 'booked');
});
