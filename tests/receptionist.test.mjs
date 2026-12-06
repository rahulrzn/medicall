import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../server/data.mjs';
import { createReceptionist } from '../server/ai/receptionist.mjs';

const instant = new Date('2026-12-01T04:00:00Z');
const workspace = 'a'.repeat(64);
const otherWorkspace = 'b'.repeat(64);
const conversationId = 'a2da7e8f-ad9d-4309-8d30-bf6a6a88467c';
const toolCall = (name, args, callId = 'call_1') => ({ type: 'function_call', name, arguments: JSON.stringify(args), call_id: callId });
const modelText = (text) => ({ type: 'message', content: [{ type: 'output_text', text }] });

function fixture(context, generate, options = {}) {
  const store = openStore(':memory:', { now: () => instant });
  context.after(() => store.close());
  store.createSession(workspace);
  store.createSession(otherWorkspace);
  const receptionist = createReceptionist({ store, provider: { generate }, now: () => instant, ...options });
  return { store, ask: (message, session = workspace) => receptionist.respond(session, { conversationId, message }) };
}

test('loops validated tool results back to the provider but renders only verified clinic facts', async (context) => {
  const requests = [];
  const { store, ask } = fixture(context, async (request) => {
    requests.push(request);
    return requests.length === 1
      ? [toolCall('get_clinic_location', {}, 'call_1'), toolCall('get_clinic_hours', {}, 'call_2')]
      : [modelText('Invented location and hours')];
  });
  const { clinic, appointments } = store.overview(workspace);
  const result = await ask('Where and when can I visit?');
  assert.equal(result.kind, 'answer');
  assert.ok(result.text.includes(clinic.address));
  assert.match(result.text, /hours/i);
  assert.doesNotMatch(result.text, /Invented/);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].input.filter(({ type }) => type === 'function_call_output').map(({ call_id }) => call_id), ['call_1', 'call_2']);
  assert.ok(!JSON.stringify(requests).includes(appointments[0].patientName));
});

test('takes persisted availability and retains only validated availability context within the workspace', async (context) => {
  const requests = [];
  let doctorId;
  const date = '2026-12-02';
  const { store, ask } = fixture(context, async (request) => {
    requests.push(request);
    if (requests.length === 1) return [toolCall('check_availability', { doctorId, date })];
    if (requests.length === 2) return [modelText('A non-authoritative answer')];
    return [];
  });
  doctorId = store.overview(workspace).doctors[0].id;
  const { slots } = store.availability(workspace, { doctorId, date });
  assert.ok(slots.length);
  const result = await ask('What dates are open?');
  assert.equal(result.kind, 'answer');
  assert.ok(result.text.includes(slots[0]));
  await ask('And after that?');
  assert.match(requests[2].instructions, new RegExp(date));
  await ask('Does the same apply here?', otherWorkspace);
  assert.doesNotMatch(requests[3].instructions, new RegExp(date));
});

test('keeps identifiers and safety turns out of the provider and never executes an unsupported write', async (context) => {
  let providerCalls = 0;
  const { store, ask } = fixture(context, async () => {
    providerCalls += 1;
    return [toolCall('book_appointment', { doctorId: 'first' })];
  });
  const before = store.overview(workspace).appointments;
  assert.deepEqual(await ask('My number is 98765 43210.'), { kind: 'fallback' });
  assert.equal((await ask('This is an emergency')).kind, 'safety');
  assert.equal((await ask('What medication should I take?')).kind, 'safety');
  assert.equal(providerCalls, 0);
  assert.deepEqual(await ask('Can you handle this appointment request?'), { kind: 'fallback' });
  assert.equal(providerCalls, 1);
  assert.deepEqual(store.overview(workspace).appointments, before);
});

test('urgent phrasing recognized by the browser stops API turns before the provider or workflow', async (context) => {
  let providerCalls = 0;
  const { store, ask } = fixture(context, async () => {
    providerCalls += 1;
    return [toolCall('begin_workflow', { kind: 'booking' })];
  });
  const before = store.overview(workspace);
  for (const text of [
    'I am struggling to breathe. Could you book a visit for tomorrow?',
    'I have difficulty breathing. Can you book me in?',
    'I’ve had chest tightness. Could the clinic call back?',
  ]) {
    assert.deepEqual(await ask(text), { kind: 'safety', urgency: 'urgent' });
  }
  assert.equal(providerCalls, 0);
  assert.deepEqual(store.overview(workspace), before);
});

test('existing booking questions return only private management instructions before provider routing', async (context) => {
  const routedMessages = [];
  const { store, ask } = fixture(context, async ({ input }) => {
    if (input.length === 1) routedMessages.push(input[0].content);
    return [];
  });
  const before = store.overview(workspace);
  let recordReads = 0;
  const originalDirectory = store.directory;
  store.lookupManagedBooking = store.availability = () => { recordReads += 1; };
  store.directory = () => { recordReads += 1; return originalDirectory(); };
  for (const text of [
    'Can you tell me what time my booking is?', 'When is my next appointment?',
    'Could you look up my demo booking?', 'Show me the details of my appointment',
    'Is my visit still on?', 'Am I already booked?',
  ]) {
    const result = await ask(text);
    assert.equal(result.kind, 'answer', text);
    assert.match(result.text, /^Open “Manage demo booking” and enter your code from this browser\..*demo callback\.$/u, text);
  }
  assert.deepEqual(await ask('When is my appointment? I am struggling to breathe.'), { kind: 'safety', urgency: 'urgent' });
  assert.deepEqual(routedMessages, []);
  assert.equal(recordReads, 0);
  assert.deepEqual(store.overview(workspace), before);
  const otherQuestions = [
    'What time is available for an appointment?', 'Can I book a new appointment?',
    'What is the cancellation policy for my booking?', 'What time should I arrive for my appointment?',
  ];
  for (const text of otherQuestions) await ask(text);
  assert.deepEqual(routedMessages, otherQuestions);
});

test('turns an allowed action into a review workflow but not a write, and falls back on provider failure', async (context) => {
  let calls = 0;
  const { store, ask } = fixture(context, async () => {
    calls += 1;
    if (calls === 1) return [toolCall('begin_workflow', { kind: 'callback' })];
    if (calls === 2) return [modelText('Your callback has been saved!')];
    throw new Error('Provider internals must not reach the visitor');
  });
  const before = store.overview(workspace).callbacks;
  assert.deepEqual(await ask('Ask someone to get in touch'), { kind: 'workflow', workflow: 'callback' });
  assert.deepEqual(store.overview(workspace).callbacks, before);
  assert.deepEqual(await ask('One more question'), { kind: 'fallback' });
});

test('caps provider iterations and tool actions', async (context) => {
  let calls = 0;
  const { ask } = fixture(context, async () => [toolCall('get_clinic_hours', {}, `call_${++calls}`)]);
  assert.deepEqual(await ask('What are your hours?'), { kind: 'fallback' });
  assert.equal(calls, 3);
});

test('structured tools look up verified facts and return both results to the provider', async (context) => {
  const requests = [];
  const { store, ask } = fixture(context, async (request) => {
    requests.push(request);
    return requests.length === 1 ? [
      toolCall('get_clinic_fact', { topic: 'fees' }, 'fee'), toolCall('get_clinic_fact', { topic: 'location' }, 'address'),
    ] : [modelText('Invented fee and address')];
  }, { structuredTools: true });
  const before = store.overview(workspace);
  const facts = before.clinic.faqs;
  assert.deepEqual(await ask('What is the consultation fee and where is the clinic?'), {
    kind: 'answer', text: ['fees', 'location'].map(id => facts.find(fact => fact.id === id).answer).join('\n\n'),
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].tools.map(({ name }) => name), ['get_clinic_fact', 'check_availability', 'begin_workflow', 'request_staff_help']);
  assert.deepEqual(requests[0].tools[0].parameters.required, ['topic']);
  assert.equal(requests[0].tools[0].parameters.additionalProperties, false);
  assert.deepEqual(requests[1].input.filter(({ type }) => type === 'function_call_output').map(({ call_id }) => call_id), ['fee', 'address']);
  assert.deepEqual(store.overview(workspace), before);
});

test('structured tools reject invalid or unoffered calls and never save staff help', async (context) => {
  let output;
  const { store, ask } = fixture(context, async ({ input }) => input.length === 1 ? [output] : [], { structuredTools: true });
  const before = store.overview(workspace);
  for (const invalid of [toolCall('get_clinic_fact', { topic: 'patient' }), toolCall('get_clinic_fact', { topic: 'fees', fee: 100 }),
    toolCall('get_clinic_hours', {}), toolCall('begin_workflow', { kind: 'human' }), toolCall('request_staff_help', { kind: 'transfer' })]) {
    output = invalid;
    assert.deepEqual(await ask('Help me with a request'), { kind: 'fallback' });
  }
  for (const kind of ['callback', 'human']) {
    output = toolCall('request_staff_help', { kind });
    assert.deepEqual(await ask('Can someone get in touch?'), { kind: 'workflow', workflow: kind });
  }
  output = toolCall('begin_workflow', { kind: 'booking' });
  assert.deepEqual(await ask('Book an appointment'), { kind: 'workflow', workflow: 'booking' });
  assert.deepEqual(store.overview(workspace), before);
});
