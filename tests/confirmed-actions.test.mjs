import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createConfirmedActions } from '../server/ai/confirmed-actions.mjs';
import { DataError, openStore } from '../server/data.mjs';

const start = Date.parse('2026-11-30T04:30:00.000Z');
const reviewLifetime = 120_000;
const session = 'a'.repeat(64);
const otherSession = 'b'.repeat(64);
const conversation = 'a2da7e8f-ad9d-4309-8d30-bf6a6a88467c';
const otherConversation = '740edde5-5310-4c62-b1de-08e24c1ec744';
const booking = {
  doctorId: 'ananya-rajan', date: '2026-12-03', time: '10:00', patientName: 'Meera Demo', phone: '0000000021',
};
const callback = { callerName: 'Maya Demo', phone: '0000000033', reason: 'staff' };

function fixture(context) {
  let instant = start;
  const now = () => new Date(instant);
  const store = openStore(':memory:', { now });
  context.after(() => store.close());
  store.createSession(session);
  store.createSession(otherSession);
  const actions = createConfirmedActions({ store, now });
  return { store, actions, now, advance: (duration) => { instant += duration; } };
}

function rejects(operation, status, code) {
  assert.throws(operation, (error) => error instanceof DataError && error.status === status && error.code === code);
}

function unavailable(operation) {
  rejects(operation, 404, 'proposal_not_found');
}

test('booking requires confirmation and writes only the server-owned, normalized details', (context) => {
  const { store, actions } = fixture(context);
  const before = store.overview(session);
  const details = { ...booking, patientName: '  Jose\u0301 Demo  ' };
  const expected = { ...booking, patientName: 'Jos\u00e9 Demo' };
  const proposal = actions.propose(session, conversation, 'book_appointment', details);
  assert.match(proposal.id, /^[0-9a-f-]{36}$/u);
  assert.deepEqual(proposal, {
    id: proposal.id, action: 'book_appointment', readback: expected, expiresAt: '2026-11-30T04:32:00.000Z',
  });
  assert.deepEqual(store.overview(session), before);
  details.time = '10:30';
  proposal.readback.phone = '0000000001';

  const receipt = actions.confirm(session, conversation, proposal.id);
  assert.deepEqual(receipt, { id: receipt.id, ...expected, status: 'booked' });
  const overview = store.overview(session);
  assert.deepEqual(overview.appointments.find(({ id }) => id === receipt.id), receipt);
  assert.equal(overview.appointments.length, before.appointments.length + 1);
  assert.deepEqual(overview.callbacks, before.callbacks);
  const [call, ...earlierCalls] = overview.calls;
  assert.equal(call.callerName, receipt.patientName);
  assert.equal(call.outcome, 'booked');
  assert.deepEqual(earlierCalls, before.calls);
  const original = { ...receipt };
  receipt.patientName = 'Changed Demo';
  store.changeAppointment(session, original.id, { status: 'cancelled' });
  assert.deepEqual(actions.confirm(session, conversation, proposal.id), original);
  assert.equal(store.overview(session).appointments.length, before.appointments.length + 1);
});

test('identical proposals and callback confirmations replay without creating duplicate rows', (context) => {
  const { store, actions, advance } = fixture(context);
  const before = store.overview(session);
  const proposal = actions.propose(session, conversation, 'create_callback', callback);
  assert.deepEqual(proposal.readback, callback);
  advance(15_000);
  const retry = () => actions.propose(session, conversation, 'create_callback', { ...callback, callerName: ' Maya Demo ' });
  assert.deepEqual(retry(), proposal);
  assert.deepEqual(store.overview(session), before);

  const receipt = actions.confirm(session, conversation, proposal.id);
  assert.deepEqual(receipt, { id: receipt.id, ...callback, status: 'pending', createdAt: '2026-11-30T04:30:15.000Z' });
  assert.deepEqual(store.overview(session).callbacks.find(({ id }) => id === receipt.id), receipt);
  store.completeCallback(session, receipt.id, { status: 'completed' });
  assert.equal(actions.discard(session, conversation, proposal.id), false);
  assert.deepEqual(retry(), proposal);
  assert.deepEqual(actions.confirm(session, conversation, proposal.id), receipt);
  const after = store.overview(session);
  assert.equal(after.callbacks.length, before.callbacks.length + 1);
  assert.deepEqual(after.appointments, before.appointments);
  const [call, ...earlierCalls] = after.calls;
  assert.equal(call.callbackId, receipt.id);
  assert.equal(call.outcome, 'callback_queued');
  assert.deepEqual(earlierCalls, before.calls);
});

test('only the owning session and conversation can confirm, discard, or reset a review', (context) => {
  const { store, actions } = fixture(context);
  const before = store.overview(session);
  const otherBefore = store.overview(otherSession);
  const proposal = actions.propose(session, conversation, 'create_callback', callback);
  const confirm = (scopeSession, scopeConversation, id = proposal.id) => actions.confirm(scopeSession, scopeConversation, id);
  for (const [scopeSession, scopeConversation] of [[otherSession, conversation], [session, otherConversation]]) {
    unavailable(() => confirm(scopeSession, scopeConversation));
    assert.equal(actions.discard(scopeSession, scopeConversation, proposal.id), false);
    assert.equal(actions.reset(scopeSession, scopeConversation), false);
  }
  unavailable(() => confirm(session, conversation, { id: proposal.id }));
  unavailable(() => confirm(session, conversation, randomUUID()));
  rejects(() => confirm('c'.repeat(64), conversation), 401, 'session_required');
  assert.deepEqual(store.overview(session), before);
  assert.deepEqual(store.overview(otherSession), otherBefore);

  confirm(session, conversation);
  unavailable(() => confirm(otherSession, conversation));
  unavailable(() => confirm(session, otherConversation));
  const pending = actions.propose(session, conversation, 'book_appointment', booking);
  assert.equal(actions.reset(session, conversation), true);
  assert.equal(actions.reset(session, conversation), false);
  unavailable(() => confirm(session, conversation));
  unavailable(() => confirm(session, conversation, pending.id));
  assert.equal(store.overview(session).callbacks.length, before.callbacks.length + 1);
  assert.deepEqual(store.overview(session).appointments, before.appointments);
});

test('discarded and superseded proposal IDs never write', (context) => {
  const { store, actions } = fixture(context);
  const before = store.overview(session);
  const first = actions.propose(session, conversation, 'book_appointment', booking);
  const next = actions.propose(session, conversation, 'create_callback', callback);
  assert.notEqual(next.id, first.id);
  unavailable(() => actions.confirm(session, conversation, first.id));
  assert.equal(actions.discard(session, conversation, next.id), true);
  assert.equal(actions.discard(session, conversation, next.id), false);
  unavailable(() => actions.confirm(session, conversation, next.id));
  assert.deepEqual(store.overview(session), before);
});

test('proposal schemas reject extra fields, invalid fictional details and unavailable bookings', (context) => {
  const { store, actions } = fixture(context);
  store.book(session, booking);
  const before = store.overview(session);
  const create = (action, details) => actions.propose(session, conversation, action, details);
  for (const action of ['reschedule', 'cancel_appointment', 'check_availability', 'confirm', '__proto__']) {
    rejects(() => create(action, booking), 400, 'invalid_action');
  }
  const getter = { ...callback, get phone() { assert.fail('A review field cannot be an accessor'); } };
  for (const details of [null, [], {}, Object.create(callback), getter, { ...callback, phone: 33 },
    { ...callback, requestId: 'supplied' }, { ...callback, durationSeconds: 1 }, { ...callback, transcript: 'demo text' },
    { ...callback, [Symbol('extra')]: true }]) {
    rejects(() => create('create_callback', details), 400, 'invalid_action_details');
  }
  for (const [changes, code] of [
    [{ callerName: 'Demo  Caller' }, 'invalid_alias'], [{ callerName: 'X'.repeat(61) }, 'invalid_alias'],
    [{ phone: '0000000100' }, 'invalid_phone'], [{ phone: ' 0000000033 ' }, 'invalid_phone'],
    [{ reason: 'Please call later' }, 'invalid_reason'],
  ]) {
    rejects(() => create('create_callback', { ...callback, ...changes }), 400, code);
  }
  for (const [changes, status, code] of [
    [{ source: 'voice' }, 400, 'invalid_action_details'], [{ date: '2026-11-31' }, 400, 'invalid_date'],
    [{ time: '24:00' }, 400, 'invalid_time'], [{ doctorId: 'unknown-doctor' }, 404, 'doctor_not_found'],
    [{ date: '2026-11-29' }, 409, 'slot_unavailable'], [{ date: '2027-01-04' }, 409, 'slot_unavailable'],
    [{ time: '10:01' }, 409, 'slot_unavailable'], [{}, 409, 'slot_unavailable'],
  ]) {
    rejects(() => create('book_appointment', { ...booking, ...changes }), status, code);
  }
  rejects(() => actions.propose(session, 'invalid', 'create_callback', callback), 400, 'invalid_conversation');
  rejects(() => actions.propose(null, conversation, 'create_callback', callback), 401, 'session_required');
  assert.deepEqual(store.overview(session), before);
});

test('a slot taken after review is rejected by SQLite and the stale ID stays invalid', (context) => {
  const { store, actions } = fixture(context);
  const first = actions.propose(session, conversation, 'book_appointment', booking);
  const second = actions.propose(session, otherConversation, 'book_appointment', booking);
  const receipt = actions.confirm(session, otherConversation, second.id);
  rejects(() => actions.confirm(session, conversation, first.id), 409, 'slot_taken');

  store.changeAppointment(session, receipt.id, { status: 'cancelled' });
  unavailable(() => actions.confirm(session, conversation, first.id));
  assert.deepEqual(actions.confirm(session, otherConversation, second.id), receipt);
  assert.notEqual(actions.propose(session, conversation, 'book_appointment', booking).id, first.id);
  assert.equal(store.overview(session).appointments.filter(({ date }) => date === booking.date).length, 1);
});

test('a booking can become too late before the review expires', (context) => {
  const { store, actions, advance } = fixture(context);
  const before = store.overview(session);
  advance(29 * 60_000);
  const proposal = actions.propose(session, conversation, 'book_appointment', { ...booking, date: '2026-11-30', time: '10:30' });
  advance(60_000);
  rejects(() => actions.confirm(session, conversation, proposal.id), 400, 'invalid_slot');
  unavailable(() => actions.confirm(session, conversation, proposal.id));
  assert.deepEqual(store.overview(session), before);
});

test('re-requesting a pending booking does not return a review for a newly occupied slot', (context) => {
  const { store, actions } = fixture(context);
  const propose = () => actions.propose(session, conversation, 'book_appointment', booking);
  const original = propose();
  const occupied = store.book(session, booking);
  rejects(propose, 409, 'slot_unavailable');
  store.changeAppointment(session, occupied.id, { status: 'cancelled' });
  unavailable(() => actions.confirm(session, conversation, original.id));
  assert.notEqual(propose().id, original.id);
});

test('reviews and replay IDs expire without extension and do not survive a new sidecar', (context) => {
  const { store, actions, now, advance } = fixture(context);
  const before = store.overview(session);
  const draft = actions.propose(session, conversation, 'book_appointment', booking);
  const saved = actions.propose(session, otherConversation, 'create_callback', callback);
  actions.confirm(session, otherConversation, saved.id);
  const restarted = createConfirmedActions({ store, now });
  unavailable(() => restarted.confirm(session, conversation, draft.id));
  unavailable(() => restarted.confirm(session, otherConversation, saved.id));

  advance(reviewLifetime - 1);
  assert.deepEqual(actions.propose(session, conversation, 'book_appointment', booking), draft);
  advance(1);
  unavailable(() => actions.confirm(session, conversation, draft.id));
  unavailable(() => actions.confirm(session, otherConversation, saved.id));
  assert.equal(actions.discard(session, conversation, draft.id), false);
  assert.notEqual(actions.propose(session, conversation, 'book_appointment', booking).id, draft.id);
  assert.deepEqual(store.overview(session).appointments, before.appointments);
  assert.equal(store.overview(session).callbacks.length, before.callbacks.length + 1);
});

test('an active proposal never authorizes confirmation after its session expires', (context) => {
  const { actions, advance } = fixture(context);
  advance(7 * 24 * 60 * 60_000 - 1);
  const proposal = actions.propose(session, conversation, 'create_callback', callback);
  advance(1);
  rejects(() => actions.confirm(session, conversation, proposal.id), 401, 'session_required');
});

test('a retry after an uncertain commit uses the original SQLite receipt', (context) => {
  const { store, now } = fixture(context);
  const durations = [];
  let committed;
  const actions = createConfirmedActions({
    now,
    store: { ...store, bookManaged(scopeSession, details) {
      durations.push(details.durationSeconds);
      const receipt = store.bookManaged(scopeSession, details);
      if (!committed) {
        committed = receipt;
        throw new DataError(503, 'store_busy', 'Simulated interruption after committing.');
      }
      return receipt;
    } },
  });
  const countBefore = store.overview(session).appointments.length;
  const proposal = actions.propose(session, conversation, 'book_appointment', booking);
  rejects(() => actions.confirm(session, conversation, proposal.id, 7), 503, 'store_busy');
  assert.deepEqual(actions.propose(session, conversation, 'book_appointment', booking), proposal);
  assert.deepEqual(actions.confirm(session, conversation, proposal.id, 22), committed);
  const saved = store.overview(session);
  assert.equal(saved.appointments.length, countBefore + 1);
  assert.deepEqual(durations, [7, 7]);
  assert.ok(saved.calls.some((call) => call.callerName === committed.patientName && call.outcome === 'booked' && call.durationSeconds === 7));
});

test('the review cache rejects excess drafts without evicting live ones and recovers after expiry', (context) => {
  const { store, actions, advance } = fixture(context);
  const before = store.overview(session);
  const first = actions.propose(session, conversation, 'create_callback', callback);
  for (let index = 1; index < 300; index++) {
    actions.propose(session, randomUUID(), 'create_callback', callback);
  }
  rejects(() => actions.propose(session, otherConversation, 'create_callback', callback), 429, 'proposal_limit');
  assert.deepEqual(actions.propose(session, conversation, 'create_callback', callback), first);
  const replacement = actions.propose(session, conversation, 'create_callback', { ...callback, reason: 'appointment' });
  unavailable(() => actions.confirm(session, conversation, first.id));
  advance(reviewLifetime);
  unavailable(() => actions.confirm(session, conversation, replacement.id));
  actions.propose(session, otherConversation, 'create_callback', callback);
  assert.deepEqual(store.overview(session), before);
});
