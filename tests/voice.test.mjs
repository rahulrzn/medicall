import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const voiceDirectory = new URL('../frontend/src/voice/', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const localVoiceModule = context.parentURL?.startsWith(voiceDirectory) && /^\.\/[a-zA-Z]+$/.test(specifier);
    return nextResolve(localVoiceModule ? `${specifier}.ts` : specifier, context);
  },
});
const [{ createVoiceConversation }, { createVoiceApi }] = await Promise.all([
  import('../frontend/src/voice/conversation.ts'), import('../frontend/src/voice/voiceApi.ts'),
]);
hooks.deregister();

const overview = {
  clinic: {
    name: 'Sample Clinic', address: '1 Demo Road, Chennai', phone: '0000000099',
    email: 'clinic@example.test', hours: { Monday: '09:00–17:00' }, timezone: 'Asia/Kolkata',
    appointmentPolicy: 'Arrive ten minutes early.',
    faqs: [
      { id: 'consultation-cost', question: 'What is the consultation fee?', answer: 'The demo fee is ₹500.' },
      { id: 'clinical_specialities', question: 'What services are offered?', answer: 'General medicine.' },
    ],
  },
  doctors: [{ id: 'rao', name: 'Dr. Sample Rao', specialty: 'General medicine', durationMinutes: 30, hours: {} }],
};

const json = (data, status = 200) => Response.json(data, { status });

async function setup(respond = () => undefined, clock = () => new Date('2026-11-30T20:00:00Z')) {
  const requests = [];
  const api = createVoiceApi(async (path, options) => {
    const url = new URL(path, 'https://test.invalid');
    const payload = options.body ? JSON.parse(options.body) : undefined;
    const request = { url, payload, method: options.method, signal: options.signal };
    requests.push(request);
    return respond(request) ?? (
      url.pathname === '/api/overview' ? json(overview) :
      url.pathname === '/api/availability' ? json({
        doctorId: url.searchParams.get('doctorId'), date: url.searchParams.get('date'), slots: ['14:00', '09:30'],
      }) :
      url.pathname === '/api/appointments' ? json({ appointment: { id: 'demo-1' } }, 201) :
      url.pathname === '/api/callbacks' ? json({ callback: { id: 'demo-2' } }, 201) :
      json({ call: { id: 'call-1' } }, 201)
    );
  });
  const voice = createVoiceConversation(api, clock);
  await voice.load();
  const send = async (...messages) => {
    for (const message of messages) await voice.send(message);
  };
  const last = () => voice.getSnapshot().messages.at(-1).text;
  const byPath = (pathname) => requests.filter((request) => request.url.pathname === pathname);
  return { voice, requests, send, last, byPath };
}

async function prepareBooking(send) {
  await send('book an appointment', 'Rao', 'tomorrow', '9:30 a.m.', 'Sample Guest', '0000000007');
}

test('answers directory FAQs and logs matching backend IDs without conversation text', async () => {
  const { send, last, byPath } = await setup();
  await send('How much does a consultation cost?');
  assert.match(last(), /₹500/);
  await send('clinical_specialities');
  assert.match(last(), /General medicine/);
  await send('when are you open?');
  assert.match(last(), /Monday: 09:00–17:00/);
  await send('where is the clinic?');
  assert.match(last(), /1 Demo Road/);
  await send('how can I contact the clinic?');
  assert.match(last(), /clinic@example\.test/);
  await send('what is the appointment policy?');
  assert.match(last(), /ten minutes early/);
  assert.deepEqual(byPath('/api/calls').map(({ payload }) => payload), [
    { intent: 'faq', faqId: 'consultation-cost', durationSeconds: 1 },
    { intent: 'faq', faqId: 'clinical_specialities', durationSeconds: 1 },
    ...Array.from({ length: 4 }, () => ({ intent: 'faq', durationSeconds: 1 })),
  ]);
});

test('standalone availability uses the IST date and reports only validated slots', async () => {
  const { send, last, byPath } = await setup();
  await send('Is Dr. Sample Rao available today?');
  assert.equal(byPath('/api/availability')[0].url.search, '?doctorId=rao&date=2026-12-01');
  assert.match(last(), /09:30.*14:00.*IST/);
  assert.deepEqual(byPath('/api/calls')[0].payload, { intent: 'availability', durationSeconds: 1 });
  assert.equal(byPath('/api/appointments').length, 0);
});

test('resolves an abbreviated doctor name in a natural availability request', async () => {
  const { send, last, byPath } = await setup();
  await send('Dr. Rao free tomorrow?');
  assert.equal(byPath('/api/availability')[0]?.url.search, '?doctorId=rao&date=2026-12-02');
  assert.match(last(), /No appointment has been booked/);
});

test('booking advances one field at a time and posts only a reviewed, explicitly confirmed booking', async () => {
  const { voice, send, last, byPath, requests } = await setup();
  await send('book an appointment with Dr. Rao tomorrow at 09:30');
  assert.equal(voice.getSnapshot().flow.step, 'doctor');
  assert.equal(requests.length, 1);
  await send('Rao', '2026-11-30', '2026-12-35');
  assert.equal(byPath('/api/availability').length, 0);
  await send('tomorrow', '10:00');
  assert.equal(voice.getSnapshot().flow.step, 'slot');
  await send('09:30', 'Sample Guest', '9876543210', '0000000100');
  assert.equal(voice.getSnapshot().flow.step, 'phone');
  await send('0000000007', 'yes', 'confirm callback');
  assert.equal(byPath('/api/appointments').length, 0);
  await send('Confirm booking', 'Confirm booking');
  assert.deepEqual(byPath('/api/appointments').map(({ payload }) => payload), [{
    doctorId: 'rao', date: '2026-12-02', time: '09:30', patientName: 'Sample Guest',
    phone: '0000000007', source: 'voice', durationSeconds: 1,
  }]);
  assert.equal(byPath('/api/calls').length, 0);
  assert.match(voice.getSnapshot().messages.at(-3).text, /Demo booking saved/);
  assert.doesNotMatch(last(), /saved/);
});

test('staff handoff explicitly saves a callback, not a transfer or duplicate call log', async () => {
  const { send, last, byPath } = await setup();
  await send('I want to talk to human staff');
  assert.match(last(), /no live transfer/i);
  await send('My name is Sample Guest', '0000000099');
  assert.equal(byPath('/api/callbacks').length, 0);
  await send('Confirm callback');
  assert.deepEqual(byPath('/api/callbacks')[0].payload, {
    callerName: 'Sample Guest', phone: '0000000099', reason: 'staff', source: 'voice', durationSeconds: 1,
  });
  assert.match(last(), /Demo callback.*saved.*No one will call/i);
  assert.equal(byPath('/api/calls').length, 0);
});

test('safety interrupts a pending lookup, suppresses stale replies and locks out further actions until reset', async () => {
  let finishLookup;
  const { voice, send, last, byPath } = await setup(({ url }) => {
    if (url.pathname === '/api/availability') return new Promise((resolve) => { finishLookup = resolve; });
  });
  const lookup = voice.send('Is Dr. Sample Rao available tomorrow?');
  await send('I have chest pressure and cannot breathe, book me in');
  assert.equal(voice.getSnapshot().flow.step, 'safety');
  assert.match(last(), /contact your local emergency services now/i);
  assert.equal(byPath('/api/availability')[0].signal.aborted, true);
  finishLookup(json({ doctorId: 'rao', date: '2026-12-02', slots: ['09:30'] }));
  await lookup;
  await send('book an appointment', 'this is an emergency');
  assert.match(last(), /local emergency services/i);
  assert.deepEqual(byPath('/api/calls').map(({ payload }) => payload), [{ intent: 'safety', durationSeconds: 1 }]);
  assert.equal(byPath('/api/appointments').length, 0);
  voice.reset();
  assert.equal(voice.getSnapshot().flow.step, 'idle');
});

test('clinical advice is declined before alias or phone collection advances', async () => {
  const { voice, send, last } = await setup();
  await send('request a callback', 'what medicine should I take?');
  assert.match(last(), /can’t.*medical advice/i);
  assert.equal(voice.getSnapshot().flow.step, 'alias');
  await send('I have a toothache');
  assert.match(last(), /can’t.*medical advice/i);
  assert.equal(voice.getSnapshot().flow.step, 'alias');
});

test('a concerning symptom discards a reviewed request before any booking is sent', async () => {
  const { voice, send, last, byPath } = await setup();
  await prepareBooking(send);
  await send('I am bleeding heavily', 'Confirm booking');
  assert.equal(voice.getSnapshot().flow.step, 'safety');
  assert.match(last(), /local emergency services now/i);
  assert.equal(byPath('/api/appointments').length, 0);
  assert.equal(byPath('/api/calls').at(-1).payload.intent, 'safety');
});

test('a second confirmation cannot duplicate a callback while the first save is pending', async () => {
  let finishCallback;
  const { voice, send, last, byPath } = await setup(({ url }) => {
    if (url.pathname === '/api/callbacks') return new Promise((resolve) => { finishCallback = resolve; });
  });
  await send('request a callback', 'Sample Guest', '0000000007');
  const pending = voice.send('Confirm callback');
  await send('Confirm callback', 'cancel');
  assert.equal(byPath('/api/callbacks').length, 1);
  assert.match(last(), /already been submitted/);
  finishCallback(json({ callback: { id: 'demo-callback' } }, 201));
  await pending;
  assert.match(last(), /demo callback request saved/i);
});

test('rejects another doctor’s availability response and lets the same date be retried', async () => {
  let first = true;
  const { voice, send, last, byPath } = await setup(({ url }) => {
    if (url.pathname === '/api/availability' && first) {
      first = false;
      return json({ doctorId: 'wrong-doctor', date: '2026-12-02', slots: ['09:30'] });
    }
  });
  await send('book an appointment', 'Rao', 'tomorrow');
  assert.match(last(), /couldn’t check/i);
  assert.equal(voice.getSnapshot().flow.step, 'date');
  assert.equal(byPath('/api/calls').length, 0);
  await send('tomorrow');
  assert.equal(voice.getSnapshot().flow.step, 'slot');
});

test('a booking conflict discards the selected slot and asks to refresh availability', async () => {
  const { voice, send, last, byPath } = await setup(({ url }) => (
    url.pathname === '/api/appointments' ? json({ error: 'Unavailable', code: 'SLOT_UNAVAILABLE' }, 409) : undefined
  ));
  await prepareBooking(send);
  await send('confirm booking');
  assert.match(last(), /slot is no longer available/i);
  assert.equal(voice.getSnapshot().flow.step, 'date');
  await send('confirm booking');
  assert.equal(byPath('/api/appointments').length, 1);
});

test('malformed booking or callback success never produces a receipt', async () => {
  const { voice, send, last, byPath } = await setup(({ url }) => (
    url.pathname === '/api/appointments' ? json({ appointment: {} }, 201) :
    url.pathname === '/api/callbacks' ? json({ callback: true }, 201) : undefined
  ));
  await prepareBooking(send);
  await send('confirm booking');
  assert.match(last(), /couldn’t verify.*check the demo dashboard/i);
  assert.equal(voice.getSnapshot().flow.step, 'idle');
  await send('call me back about an appointment', 'Example Guest', '0000000000', 'confirm callback');
  assert.equal(byPath('/api/callbacks')[0].payload.reason, 'appointment');
  assert.match(last(), /couldn’t verify.*check the demo dashboard/i);
  assert.equal(byPath('/api/calls').length, 0);
});
