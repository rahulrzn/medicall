import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createConfirmedActions } from '../server/ai/confirmed-actions.mjs';
import { createBookingManagement } from '../server/booking-management.mjs';
import { bookingReceiptKey, changeReceiptPrefix } from '../server/booking-code.mjs';
import { openStore } from '../server/data.mjs';

test('saved demo codes and changes survive SQLite reopen; plaintext codes and unsubmitted proposals do not', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'medicall-managed-'));
  const file = join(directory.path, 'demo.sqlite');
  let instant = Date.parse('2026-11-30T03:00:00.000Z');
  const now = () => new Date(instant);
  const session = 'a'.repeat(64);
  const conversation = randomUUID();
  let store = openStore(file, { now });
  try {
    store.createSession(session);
    const doctorId = store.directory().doctors[0].id;
    const date = '2026-12-02';
    const [time, nextTime] = store.availability(session, { doctorId, date }).slots;
    const actions = createConfirmedActions({ store, now });
    const booking = actions.propose(session, conversation, 'book_appointment', { doctorId, date, time, patientName: 'Demo Guest', phone: '0000000042' });
    const { bookingCode } = actions.confirmWithCode(session, conversation, booking.id);
    const management = createBookingManagement(store, () => instant);
    const expired = management.propose(session, conversation, bookingCode, { kind: 'cancel' });
    instant += 2 * 60_000;
    assert.throws(() => management.confirm(session, conversation, expired.proposalId), { code: 'proposal_not_found' });
    const move = management.propose(session, conversation, bookingCode, { kind: 'move', date, time: nextTime });
    assert.deepEqual(management.confirm(session, conversation, move.proposalId), move.after);
    const unsaved = management.propose(session, conversation, bookingCode, { kind: 'cancel' });
    store.close();
    assert.equal(readFileSync(file).includes(bookingCode), false);

    store = openStore(file, { now });
    const reopened = createBookingManagement(store, () => instant);
    assert.deepEqual(reopened.lookup(session, bookingCode), move.after);
    assert.deepEqual(reopened.confirm(session, conversation, move.proposalId), move.after);
    assert.throws(() => reopened.confirm(session, conversation, unsaved.proposalId), { code: 'proposal_not_found' });
    assert.deepEqual(reopened.lookup(session, bookingCode), move.after);
  } finally {
    store.close();
  }
});

test('legacy booking receipts do not authorize managed lookup or replay', (context) => {
  const store = openStore(':memory:', { now: () => new Date('2026-11-30T03:00:00.000Z') });
  context.after(store.close);
  const session = 'a'.repeat(64);
  const legacyCode = '0'.repeat(32);
  const conversation = randomUUID();
  const proposalId = randomUUID();
  store.createSession(session);
  const doctorId = store.directory().doctors[0].id;
  const date = '2026-12-02';
  const [first, second] = store.availability(session, { doctorId, date }).slots;
  const details = { doctorId, date, patientName: 'Demo Guest', phone: '0000000042' };
  store.book(session, { ...details, time: first, requestId: bookingReceiptKey(legacyCode) });
  store.book(session, { ...details, time: second, requestId: `${changeReceiptPrefix}${conversation}_${proposalId}` });
  const management = createBookingManagement(store);
  assert.throws(() => management.lookup(session, legacyCode), { code: 'booking_not_found' });
  assert.throws(() => management.confirm(session, conversation, proposalId), { code: 'proposal_not_found' });
});

test('one workspace cannot take all pending review slots', () => {
  const store = { previewManagedBooking: () => ({ before: {}, after: {} }) };
  const management = createBookingManagement(store);
  const code = '0'.repeat(32);
  const session = 'a'.repeat(64);
  const prepare = (scope = session, conversation = randomUUID()) => management.propose(scope, conversation, code, { kind: 'cancel' });
  const first = prepare();
  for (let index = 1; index < 8; index += 1) prepare();
  assert.throws(() => prepare(), { code: 'proposal_limit' });
  assert.ok(prepare('b'.repeat(64)));
  const replacement = prepare(session, first.conversationId);
  assert.equal(management.discard(session, replacement.conversationId, replacement.proposalId), true);
  assert.ok(prepare());
});
