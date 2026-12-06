import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConfirmedActions } from '../server/ai/confirmed-actions.mjs';
import { openStore } from '../server/data.mjs';
import { createLocalVoiceConversation } from '../server/voice/conversation.mjs';

const clock = () => new Date('2026-12-01T04:00:00Z');
const first = 'a'.repeat(64);
const second = 'b'.repeat(64);
const conversationId = 'a2da7e8f-ad9d-4309-8d30-bf6a6a88467c';
const select = (name, details) => [{ type: 'function_call', name, arguments: JSON.stringify(details) }];

function setup(context, generate) {
  const store = openStore(':memory:', { now: clock });
  context.after(() => store.close());
  store.createSession(first);
  store.createSession(second);
  const actions = createConfirmedActions({ store, now: clock });
  const voice = createLocalVoiceConversation({ store, actions, provider: { generate }, now: clock });
  const ask = (message, options = {}) => voice.turn(options.session ?? first, {
    conversationId: options.conversationId ?? conversationId, message, language: options.language ?? 'auto',
  }, options.signal);
  return { ask, voice, actions, store };
}

test('uses bounded conversation context for a Tamil-English follow-up and displays only verified slots', async (context) => {
  const requests = [];
  let doctorId;
  const { ask, store, voice } = setup(context, async (request) => {
    requests.push(request);
    return requests.length === 2
      ? select('check_availability', { language: 'ta', doctorId, date: '2026-12-02' })
      : select('respond', { language: 'ta', response: 'date' });
  });
  doctorId = store.directory().doctors[0].id;
  const firstReply = await ask('டாக்டர் Iyer-க்கு slot இருக்கா?');
  assert.equal(firstReply.language, 'ta');
  assert.match(firstReply.text, /தேதி/u);
  const reply = await ask('Tomorrow, same doctor');
  const { slots } = store.availability(first, { doctorId, date: '2026-12-02' });
  assert.ok(slots.length);
  assert.equal(reply.kind, 'answer');
  assert.equal(reply.language, 'ta');
  assert.match(reply.text, /நேரங்கள்/u);
  for (const slot of slots) assert.ok(reply.text.includes(slot));
  assert.deepEqual(requests[1].history, [{ user: 'டாக்டர் Iyer-க்கு slot இருக்கா?', assistant: firstReply.text }]);
  assert.match(requests[1].instructions, /2026-12-01/u);
  await ask('Tomorrow, same doctor', { session: second });
  assert.deepEqual(requests[2].history, []);
  voice.reset(first, conversationId);
  await ask('Tomorrow, same doctor');
  assert.deepEqual(requests[3].history, []);
});

test('prepares a real booking, invalidates stale readback on correction, and confirms at most once', async (context) => {
  let booking;
  const { ask, store, actions } = setup(context, async () => select('prepare_booking', { ...booking, language: 'en' }));
  const doctorId = store.directory().doctors[0].id;
  const date = '2026-12-02';
  const [firstSlot, secondSlot] = store.availability(first, { doctorId, date }).slots;
  booking = { patientName: 'Sample Guest', phone: '0000000007', date, doctorId, time: firstSlot };
  const before = store.overview(first).appointments.length;
  const initial = await ask(`Book ${date} at ${firstSlot} for Sample Guest, 0000000007`);
  assert.equal(initial.kind, 'review');
  assert.equal(store.overview(first).appointments.length, before);
  booking.time = secondSlot;
  const corrected = await ask(`Actually, change it to ${secondSlot}`);
  assert.equal(corrected.proposal.readback.time, secondSlot);
  assert.throws(() => actions.confirmWithCode(first, conversationId, initial.proposal.id), { code: 'proposal_not_found' });
  assert.throws(() => actions.confirmWithCode(second, conversationId, corrected.proposal.id), { code: 'proposal_not_found' });
  const saved = actions.confirmWithCode(first, conversationId, corrected.proposal.id);
  assert.deepEqual(actions.confirmWithCode(first, conversationId, corrected.proposal.id), saved);
  assert.equal(store.overview(first).appointments.length, before + 1);
  assert.equal(saved.receipt.time, secondSlot);
});

test('rejects medical turns, invalid model output, and interrupted inference without writing', async (context) => {
  const pending = new AbortController();
  let calls = 0;
  const { ask, store } = setup(context, async () => {
    calls += 1;
    if (calls === 1) return [{ type: 'message', content: 'Your visit is booked.' }];
    if (calls > 2) pending.abort();
    return select('prepare_callback', { language: 'hi', callerName: 'Sample Guest', phone: '9999999999', reason: 'staff' });
  });
  const before = store.overview(first);
  const urgent = await ask('எனக்கு மூச்சு விட முடியவில்லை. எனக்கு நேரம் பதிவு செய்யுங்கள்.');
  assert.equal(urgent.kind, 'safety');
  assert.equal(urgent.language, 'ta');
  assert.equal(calls, 0);
  assert.equal((await ask('Please help')).kind, 'unresolved');
  const invalid = await ask('मुझे रिसेप्शन से बात करनी है।');
  assert.equal(invalid.kind, 'unresolved');
  assert.equal(invalid.language, 'hi');
  await assert.rejects(ask('Cancel my request', { signal: pending.signal }), { name: 'AbortError' });
  assert.deepEqual(store.overview(first), before);
});
