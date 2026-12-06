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
const bookingReviewId = '5169daf4-64e0-4b0b-bd4d-ed025e610ae0';
const callbackReviewId = '5169daf4-64e0-4b0b-bd4d-ed025e610ae1';
const demoBookingCode = '7e408cced58d4815b4da79485edd6164';

async function setup(respond = () => undefined, clock = () => new Date('2026-11-30T20:00:00Z')) {
  const requests = [];
  const api = createVoiceApi(async (path, options) => {
    const url = new URL(path, 'https://test.invalid');
    const payload = options.body ? JSON.parse(options.body) : undefined;
    const request = { url, payload, method: options.method, signal: options.signal };
    requests.push(request);
    return respond(request) ?? (
      url.pathname === '/api/clinic' ? json(overview) :
      url.pathname === '/api/availability' ? json({
        doctorId: url.searchParams.get('doctorId'), date: url.searchParams.get('date'), slots: ['14:00', '09:30'],
      }) :
      url.pathname === '/api/receptionist/actions/propose' ? json({ proposal: {
        id: payload.action === 'book_appointment' ? bookingReviewId : callbackReviewId,
        action: payload.action, readback: payload.details, expiresAt: '2026-11-30T20:02:00.000Z',
      } }) :
      url.pathname === '/api/receptionist/actions/confirm' ? json({ receipt: {
        id: payload.proposalId === bookingReviewId ? 'demo-1' : 'demo-2',
      }, ...(payload.proposalId === bookingReviewId && { bookingCode: demoBookingCode }) }) :
      url.pathname === '/api/receptionist/actions/discard' ? json({ discarded: true }) :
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

test('guided fallback recognizes a request to get in touch without contacting staff', async () => {
  const { send, last, byPath } = await setup();
  await send('Can someone get in touch?');
  assert.match(last(), /demo callback request.*no live transfer/i);
  assert.equal(byPath('/api/receptionist/actions/propose').length, 0);
  assert.equal(byPath('/api/receptionist/actions/confirm').length, 0);
});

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

const localConsent = { provider: 'ollama', egress: 'loopback_fictional_prompts', consentId: 'a2da7e8f-ad9d-4309-8d30-bf6a6a88467c' };
const remoteConsent = { provider: 'openai', egress: 'canonical_examples', consentId: '3dbd0fe8-bed9-4c05-bfef-3358b983ea62' };

test('missing or incompatible AI consent disclosure keeps typed guided mode available', async () => {
  for (const aiPreview of [undefined, { ...localConsent, consentId: undefined }, { ...localConsent, provider: 'openai' }]) {
    const { voice, send, last, byPath } = await setup(({ url }) => {
      if (url.pathname === '/api/clinic') return json({ ...overview, aiAvailable: true, aiPreview });
    });
    assert.equal(voice.getSnapshot().overview.aiAvailable, false);
    voice.setAiEnabled(true);
    await send('where is the clinic?');
    assert.match(last(), /1 Demo Road/);
    assert.equal(byPath('/api/receptionist/turn').length, 0);
  }
});

test('stale AI consent refreshes disclosure without automatically resending the message', { timeout: 2000 }, async () => {
  let clientsConsent = localConsent;
  const { voice, send, last, byPath } = await setup(({ url, payload }) => {
    if (url.pathname === '/api/clinic') return json({ ...overview, aiAvailable: true, aiPreview: clientsConsent });
    if (url.pathname === '/api/receptionist/turn') {
      assert.ok(payload.consentId);
      return payload.consentId === clientsConsent.consentId
        ? json({ kind: 'answer', text: 'Reply after new consent' })
        : json({ code: 'ai_consent_changed' }, 409);
    }
  });
  voice.setAiEnabled(true);
  clientsConsent = remoteConsent;
  const refreshed = new Promise((resolve) => {
    const unsubscribe = voice.subscribe(() => {
      if (voice.getSnapshot().overview?.aiPreview?.consentId !== remoteConsent.consentId) return;
      unsubscribe();
      resolve();
    });
  });
  await send('where is the clinic?');
  assert.match(last(), /1 Demo Road/);
  assert.equal(voice.getSnapshot().aiEnabled, false);
  assert.equal(byPath('/api/clinic').length, 2);
  await refreshed;
  assert.equal(byPath('/api/receptionist/turn').length, 1);
  await send('where is the clinic?');
  assert.match(last(), /1 Demo Road/);
  assert.equal(byPath('/api/receptionist/turn').length, 1);
  voice.setAiEnabled(true);
  await send('where is the clinic?');
  assert.match(last(), /Reply after new consent/);
  const turns = byPath('/api/receptionist/turn');
  assert.deepEqual(turns.map(({ payload }) => payload.consentId), [localConsent.consentId, remoteConsent.consentId]);
  assert.notEqual(turns[0].payload.conversationId, turns[1].payload.conversationId);
});

test('AI is opt-in and starts a local workflow without transmitting identity fields or confirmation', async () => {
  const { voice, send, last, byPath } = await setup(({ url }) => {
    if (url.pathname === '/api/clinic') return json({ ...overview, aiAvailable: true, aiPreview: localConsent });
    if (url.pathname === '/api/receptionist/turn') return json({ kind: 'workflow', workflow: 'booking' });
  });
  await send('when are you open?');
  assert.equal(byPath('/api/receptionist/turn').length, 0);
  voice.setAiEnabled(true);
  await send('Could you find me a time to come in?');
  assert.equal(voice.getSnapshot().flow.step, 'doctor');
  const [turn] = byPath('/api/receptionist/turn');
  assert.deepEqual(turn.payload, {
    synthetic: true, consentId: localConsent.consentId, conversationId: turn.payload.conversationId, message: 'Could you find me a time to come in?',
  });
  assert.match(turn.payload.conversationId, /^[a-f0-9-]{36}$/);
  await send('Rao', 'tomorrow', '09:30', 'Sample Guest', '0000000007');
  assert.notEqual(byPath('/api/receptionist/actions/propose')[0].payload.conversationId, turn.payload.conversationId);
  assert.equal(byPath('/api/receptionist/actions/confirm').length, 0);
  await send('confirm booking');
  assert.match(last(), /demo-1/);
  assert.equal(byPath('/api/appointments').length, 0);
  assert.equal(byPath('/api/receptionist/actions/confirm').length, 1);
  assert.equal(byPath('/api/receptionist/turn').length, 1);
});

test('AI failure falls back to the clinic directory and reset cancels stale responses', async () => {
  let finish;
  const { voice, send, last, byPath } = await setup(({ url, payload }) => {
    if (url.pathname === '/api/clinic') return json({ ...overview, aiAvailable: true, aiPreview: localConsent });
    if (url.pathname === '/api/receptionist/turn') {
      return payload.message === 'Slow question?' ? new Promise((resolve) => { finish = resolve; }) : json({}, 503);
    }
  });
  voice.setAiEnabled(true);
  const pending = voice.send('Slow question?');
  assert.equal(voice.getSnapshot().pending, 'assistant');
  const [first] = byPath('/api/receptionist/turn');
  voice.reset();
  assert.equal(first.signal.aborted, true);
  finish(json({ kind: 'answer', text: 'Stale AI answer' }));
  await pending;
  assert.doesNotMatch(last(), /Stale AI answer/);
  voice.setAiEnabled(true);
  await send('where is the clinic?');
  assert.match(last(), /1 Demo Road/);
  assert.notEqual(byPath('/api/receptionist/turn').at(-1).payload.conversationId, first.payload.conversationId);
  await send('Demo example: I have chest pain.');
  assert.equal(voice.getSnapshot().flow.step, 'safety');
  assert.equal(byPath('/api/receptionist/turn').length, 2);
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
  const [{ payload: proposal }] = byPath('/api/receptionist/actions/propose');
  assert.equal(proposal.action, 'book_appointment');
  assert.equal(proposal.synthetic, true);
  assert.deepEqual(proposal.details, {
    doctorId: 'rao', date: '2026-12-02', time: '09:30', patientName: 'Sample Guest', phone: '0000000007',
  });
  assert.equal(byPath('/api/receptionist/actions/confirm').length, 0);
  await send('Confirm booking', 'Confirm booking');
  assert.deepEqual(byPath('/api/receptionist/actions/confirm').map(({ payload }) => payload), [{
    conversationId: proposal.conversationId, proposalId: bookingReviewId, synthetic: true, confirmed: true, durationSeconds: 1,
  }]);
  assert.equal(byPath('/api/appointments').length, 0);
  assert.equal(byPath('/api/calls').length, 0);
  assert.match(voice.getSnapshot().messages.at(-3).text, /Demo booking saved/);
  assert.doesNotMatch(last(), /saved/);
});

test('a lost reviewed callback response retries the original confirmation, not a new request', async () => {
  const proposalId = '5169daf4-64e0-4b0b-bd4d-ed025e610ae1';
  let confirmations = 0;
  const { voice, send, last, byPath } = await setup(({ url, payload }) => {
    if (url.pathname === '/api/receptionist/actions/propose') return json({ proposal: {
      id: proposalId, action: payload.action, readback: payload.details, expiresAt: '2026-11-30T20:02:00.000Z',
    } });
    if (url.pathname === '/api/receptionist/actions/confirm') {
      confirmations += 1;
      return confirmations === 1 ? Promise.reject(new TypeError('Response lost')) : json({ receipt: {
        id: 'demo-2', callerName: 'Sample Guest', phone: '0000000007', reason: 'other', status: 'pending',
      } });
    }
  });
  await send('request a callback', 'Sample Guest', '0000000007');
  const proposals = () => byPath('/api/receptionist/actions/propose');
  const confirms = () => byPath('/api/receptionist/actions/confirm');
  assert.equal(proposals().length, 1);
  assert.match(last(), /review your demo callback/i);
  assert.equal(confirms().length, 0);
  await send('Confirm callback');
  assert.match(last(), /check the demo dashboard.*retry/i);
  voice.reset();
  assert.equal(voice.getSnapshot().flow.step, 'confirm');
  assert.match(last(), /check the demo dashboard.*retry/i);
  await send('Yes');
  assert.equal(confirms().length, 1);
  await send('Confirm callback');
  assert.equal(proposals().length, 1);
  assert.deepEqual(confirms().map(({ payload }) => payload), Array.from({ length: 2 }, () => ({
    synthetic: true, conversationId: proposals()[0].payload.conversationId, proposalId, confirmed: true, durationSeconds: 1,
  })));
  assert.equal(byPath('/api/callbacks').length, 0);
  assert.match(last(), /demo callback request saved.*demo-2/i);
});

test('a mismatched server review never enables confirmation', async () => {
  const { send, last, byPath } = await setup(({ url, payload }) => {
    if (url.pathname === '/api/receptionist/actions/propose') return json({ proposal: {
      id: '5169daf4-64e0-4b0b-bd4d-ed025e610ae1', action: payload.action,
      readback: { ...payload.details, time: '14:00' }, expiresAt: '2026-11-30T20:02:00.000Z',
    } });
  });
  await prepareBooking(send);
  assert.match(last(), /couldn’t prepare.*nothing was submitted/i);
  await send('Confirm booking');
  assert.equal(byPath('/api/receptionist/actions/confirm').length, 0);
  assert.equal(byPath('/api/appointments').length, 0);
});

test('staff handoff explicitly saves a callback, not a transfer or duplicate call log', async () => {
  const { send, last, byPath } = await setup();
  await send('I want to talk to human staff');
  assert.match(last(), /no live transfer/i);
  await send('My name is Sample Guest', '0000000099');
  assert.match(last(), /reason: speak with clinic staff/i);
  assert.equal(byPath('/api/receptionist/actions/confirm').length, 0);
  await send('Confirm callback');
  const [{ payload: proposal }] = byPath('/api/receptionist/actions/propose');
  assert.equal(proposal.action, 'create_callback');
  assert.deepEqual(proposal.details, { callerName: 'Sample Guest', phone: '0000000099', reason: 'staff' });
  assert.equal(byPath('/api/receptionist/actions/confirm')[0].payload.proposalId, callbackReviewId);
  assert.equal(byPath('/api/callbacks').length, 0);
  assert.match(last(), /Demo callback.*saved.*No one will call/i);
  assert.equal(byPath('/api/calls').length, 0);
});

test('requests to change existing visits do not start bookings or collect aliases', async () => {
  const { voice, send, last, byPath } = await setup();
  for (const request of ['Can I cancel my booking?', 'Reschedule my appointment', 'Move my dental appointment']) {
    await send(request);
    assert.match(last(), /manage demo booking.*talk to staff/i);
    assert.equal(voice.getSnapshot().flow.step, 'idle');
  }
  await send('Request a callback', 'Cancel an existing appointment');
  assert.equal(voice.getSnapshot().flow.step, 'alias');
  assert.match(last(), /unsaved.*say “cancel”/i);
  assert.equal(byPath('/api/appointments').length, 0);
  assert.equal(byPath('/api/callbacks').length, 0);
  await send('Cancel');
  assert.equal(voice.getSnapshot().flow.step, 'idle');
});

test('guided and enabled AI chat route existing booking questions without requests or disclosure', async () => {
  for (const aiEnabled of [false, true]) {
    const { voice, send, last, requests } = await setup(({ url }) => {
      if (url.pathname === '/api/clinic') return json({ ...overview, aiAvailable: true, aiPreview: localConsent });
      if (url.pathname === '/api/receptionist/turn') return json({ kind: 'workflow', workflow: 'booking' });
    });
    voice.setAiEnabled(aiEnabled);
    assert.equal(voice.getSnapshot().aiEnabled, aiEnabled);
    const requestCount = requests.length;
    for (const text of ['Can you tell me what time my booking is?', 'Please show me my next appointment', 'Do I have an appointment?']) {
      await send(text);
      assert.match(last(), /manage demo booking.*enter your code from this browser.*demo callback/i, text);
      assert.equal(voice.getSnapshot().flow.step, 'idle');
      assert.equal(voice.getSnapshot().bookingCode, null);
    }
    assert.equal(requests.length, requestCount);
  }
});

test('existing booking guidance preserves a pending review and distinguishes new availability and policy questions', async () => {
  const { voice, send, last, requests, byPath } = await setup();
  await send('What is the cancellation policy for my booking?');
  assert.match(last(), /Arrive ten minutes early\./u);
  await send('Is Dr. Sample Rao available tomorrow?');
  assert.equal(byPath('/api/availability').length, 1);
  await prepareBooking(send);
  const { flow } = voice.getSnapshot();
  assert.equal(flow.step, 'confirm');
  const requestCount = requests.length;
  await send('When is my next appointment?');
  assert.match(last(), /manage demo booking.*unsaved.*say “cancel”/iu);
  assert.deepEqual(voice.getSnapshot().flow, flow);
  assert.equal(requests.length, requestCount);
  await send('Confirm booking');
  assert.equal(byPath('/api/receptionist/actions/confirm').length, 1);
});

test('only saved bookings show a code and chat never echoes or forwards it', async () => {
  const { voice, send, requests, last } = await setup();
  await prepareBooking(send);
  assert.equal(voice.getSnapshot().bookingCode, null);
  await send('Confirm booking');
  assert.equal(voice.getSnapshot().bookingCode, demoBookingCode);
  const requestCount = requests.length;
  await send(`My code is ${demoBookingCode.toUpperCase()}`);
  assert.match(last(), /enter booking codes only.*manage demo booking/i);
  assert.equal(requests.length, requestCount);
  assert.ok(voice.getSnapshot().messages.every(({ text }) => !text.toLowerCase().includes(demoBookingCode)));
  voice.reset();
  assert.equal(voice.getSnapshot().bookingCode, null);
  await send(`I have chest pain and my code is ${demoBookingCode}`);
  assert.equal(voice.getSnapshot().flow.step, 'safety');
  assert.ok(voice.getSnapshot().messages.every(({ text }) => !text.includes(demoBookingCode)));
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
  assert.equal(byPath('/api/receptionist/actions/confirm').length, 0);
  assert.equal(byPath('/api/receptionist/actions/discard')[0].payload.proposalId, bookingReviewId);
  assert.equal(byPath('/api/calls').at(-1).payload.intent, 'safety');
});

test('a second confirmation cannot duplicate a callback while the first save is pending', async () => {
  let finishCallback;
  const { voice, send, last, byPath } = await setup(({ url }) => {
    if (url.pathname === '/api/receptionist/actions/confirm') return new Promise((resolve) => { finishCallback = resolve; });
  });
  await send('request a callback', 'Sample Guest', '0000000007');
  const pending = voice.send('Confirm callback');
  await send('Confirm callback', 'cancel');
  assert.equal(byPath('/api/receptionist/actions/confirm').length, 1);
  assert.match(last(), /already been submitted/);
  finishCallback(json({ receipt: { id: 'demo-callback' } }));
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
    url.pathname === '/api/receptionist/actions/confirm' ? json({ error: 'Unavailable', code: 'SLOT_UNAVAILABLE' }, 409) : undefined
  ));
  await prepareBooking(send);
  await send('confirm booking');
  assert.match(last(), /slot is no longer available/i);
  assert.equal(voice.getSnapshot().flow.step, 'date');
  await send('confirm booking');
  assert.equal(byPath('/api/receptionist/actions/confirm').length, 1);
});

test('malformed booking or callback success never produces a receipt', async () => {
  const { voice, send, last, byPath } = await setup(({ url, payload }) => (
    url.pathname === '/api/receptionist/actions/confirm' ? json({ receipt: payload.proposalId === bookingReviewId ? {} : true }) : undefined
  ));
  await prepareBooking(send);
  await send('confirm booking');
  assert.match(last(), /couldn’t verify.*check the demo dashboard/i);
  assert.equal(voice.getSnapshot().flow.step, 'confirm');
  await send('Cancel');
  assert.match(last(), /check the demo dashboard.*submitted request/i);
  assert.equal(voice.getSnapshot().flow.step, 'idle');
  await send('call me back about an appointment', 'Example Guest', '0000000000', 'confirm callback');
  assert.equal(byPath('/api/receptionist/actions/propose').at(-1).payload.details.reason, 'appointment');
  assert.match(last(), /couldn’t verify.*check the demo dashboard/i);
  assert.equal(byPath('/api/calls').length, 0);
});
