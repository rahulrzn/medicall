import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/http.mjs';
import { openStore } from '../server/data.mjs';
import { createReceptionist } from '../server/ai/receptionist.mjs';
import { bookingReceiptKey } from '../server/booking-code.mjs';

async function fixture(context, options = {}) {
  const store = options.store ?? openStore(':memory:', { now: () => new Date('2026-11-30T03:00:00.000Z') });
  const server = createApp({ ...options, store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  });
  const root = `http://127.0.0.1:${server.address().port}`;
  return (path, { method = 'GET', body, cookie, origin, fetchSite, signal } = {}) => {
    const streamed = body instanceof ReadableStream;
    return fetch(`${root}${path}`, {
      method,
      signal,
      headers: {
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(cookie && { cookie }),
        ...(origin && { origin: origin === 'local' ? root : origin }),
        ...(fetchSite && { 'sec-fetch-site': fetchSite }),
      },
      ...(body !== undefined && (streamed ? { body, duplex: 'half' } : { body: JSON.stringify(body) })),
    });
  };
}

async function session(request) {
  const response = await request('/api/session', { method: 'POST', body: {}, origin: 'local' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { demo: true });
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/u);
  assert.match(cookie, /SameSite=Strict/u);
  return cookie.split(';')[0];
}

test('HTTP requires an isolated demo session and rejects foreign origins', async (context) => {
  const request = await fixture(context);
  assert.deepEqual(await (await request('/api/health')).json(), { status: 'ok' });
  assert.equal((await request('/api/overview')).status, 401);
  assert.equal((await request('/api/session', { method: 'POST', body: {}, origin: 'https://elsewhere.example' })).status, 403);
  const cookie = await session(request);
  const resumed = await request('/api/session', { method: 'POST', body: {}, cookie });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.headers.get('set-cookie'), null);
  assert.equal((await request('/api/overview', { cookie, origin: 'https://elsewhere.example' })).status, 403);
  const overview = await request('/api/overview', { cookie });
  assert.equal(overview.status, 200);
  assert.equal(overview.headers.get('cache-control'), 'no-store');
  assert.ok((await overview.json()).doctors.length >= 2);
});

test('HTTP only accepts same-origin browser requests to session APIs', async (context) => {
  const request = await fixture(context);
  const cookie = await session(request);
  assert.equal((await request('/api/overview', { cookie, fetchSite: 'same-origin' })).status, 200);
  const denied = await request('/api/overview', { cookie, fetchSite: 'same-site' });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'origin_denied');
});

test('the static server never serves a link to a file outside its public assets', { skip: process.platform === 'win32' }, async (context) => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'medicall-static-'));
  const dist = join(temp.path, 'web');
  mkdirSync(dist);
  const privateFile = join(temp.path, 'private.ndjson');
  writeFileSync(privateFile, 'Private synthetic test data.');
  writeFileSync(join(dist, 'index.html'), 'Public UI');
  symlinkSync(privateFile, join(dist, 'unexpected.js'));
  const request = await fixture(context, { dist });
  assert.equal(await (await request('/')).text(), 'Public UI');
  const denied = await request('/unexpected.js');
  assert.equal(denied.status, 404);
  assert.equal((await denied.json()).code, 'not_found');
});

const demoTurn = {
  conversationId: 'a2da7e8f-ad9d-4309-8d30-bf6a6a88467c',
  message: 'What are your hours?',
  synthetic: true,
};

function receptionistTurn(request, cookie, options = {}) {
  return request('/api/receptionist/turn', { method: 'POST', body: demoTurn, cookie, origin: 'local', ...options });
}

async function consentFor(request, cookie) {
  const response = await request('/api/clinic', { cookie });
  assert.equal(response.status, 200);
  return (await response.json()).aiPreview?.consentId;
}

function receptionistAction(request, cookie, operation, details, options = {}) {
  return request(`/api/receptionist/actions/${operation}`, {
    method: 'POST', cookie, origin: 'local',
    body: { synthetic: true, conversationId: demoTurn.conversationId, ...details }, ...options,
  });
}

function manageBooking(request, cookie, operation, fields, options = {}) {
  return request(`/api/receptionist/bookings/${operation}`, {
    method: 'POST', cookie, origin: 'local', body: { synthetic: true, ...fields }, ...options,
  });
}

test('demo booking codes are private, scoped, and change records only on explicit confirmation', async (context) => {
  let instant = Date.parse('2026-11-30T03:00:00.000Z');
  const request = await fixture(context, { store: openStore(':memory:', { now: () => new Date(instant) }) });
  const cookie = await session(request);
  const other = await session(request);
  const { doctors } = await (await request('/api/overview', { cookie })).json();
  const doctorId = doctors[0].id;
  const date = '2026-12-02';
  const { slots } = await (await request(`/api/availability?doctorId=${doctorId}&date=${date}`, { cookie })).json();
  const [time, taken, next] = slots;
  const details = { doctorId, date, time, patientName: 'Demo Leela', phone: '0000000042' };
  const { proposal } = await (await receptionistAction(request, cookie, 'propose', { action: 'book_appointment', details })).json();
  assert.equal(Object.hasOwn(proposal, 'bookingCode'), false);
  const confirmation = { proposalId: proposal.id, confirmed: true };
  const saved = await (await receptionistAction(request, cookie, 'confirm', confirmation)).json();
  const { receipt, bookingCode } = saved;
  assert.match(bookingCode, /^[a-f0-9]{32}$/u);
  assert.equal(Object.hasOwn(receipt, 'bookingCode'), false);
  assert.deepEqual(await (await receptionistAction(request, cookie, 'confirm', confirmation)).json(), saved);
  const lookup = (scope = cookie, code = bookingCode, options) => manageBooking(request, scope, 'lookup', { code }, options);
  const found = await lookup(cookie, bookingCode.toUpperCase());
  const before = { doctorId, date, time, status: 'booked' };
  assert.equal(found.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await found.json(), { appointment: before });
  assert.equal((await lookup(other)).status, 404);
  assert.equal((await lookup(null)).status, 401);
  assert.equal((await lookup(cookie, 'not-a-code')).status, 400);
  assert.equal((await lookup(cookie, bookingCode, { origin: undefined })).status, 403);
  assert.equal((await manageBooking(request, cookie, 'lookup', { appointmentId: receipt.id })).status, 400);
  assert.equal((await manageBooking(request, cookie, 'lookup', { code: bookingCode, synthetic: false })).status, 400);
  for (const requestId of [bookingReceiptKey(bookingCode), `demo-change-${randomUUID()}`]) {
    const reserved = await request('/api/appointments', { method: 'POST', cookie, body: { ...details, requestId } });
    assert.equal(reserved.status, 400);
    assert.equal((await reserved.json()).code, 'invalid_request_id');
  }
  assert.doesNotMatch(await (await request('/api/overview', { cookie })).text(), new RegExp(bookingCode, 'u'));

  const conversationId = randomUUID();
  const propose = async (change) => {
    const response = await manageBooking(request, cookie, 'propose', { code: bookingCode, conversationId, change });
    assert.equal(response.status, 200);
    return (await response.json()).review;
  };
  const confirm = ({ proposalId }, fields = {}, scope = cookie) => manageBooking(request, scope, 'confirm', {
    conversationId, proposalId, confirmed: true, ...fields,
  });
  const move = await propose({ kind: 'move', date, time: taken });
  assert.deepEqual(move, { conversationId, proposalId: move.proposalId, before, after: { ...before, time: taken } });
  assert.equal((await confirm(move, { confirmed: false })).status, 400);
  assert.equal((await confirm(move, { change: {} })).status, 400);
  assert.equal((await confirm(move, {}, other)).status, 404);
  assert.equal((await confirm(move, { conversationId: randomUUID() })).status, 404);
  const occupied = await request('/api/appointments', { method: 'POST', cookie, body: { ...details, patientName: 'Demo Kavi', time: taken } });
  assert.equal(occupied.status, 201);
  assert.equal((await confirm(move)).status, 409);
  assert.deepEqual(await (await lookup()).json(), { appointment: before });

  const stale = await propose({ kind: 'cancel' });
  const valid = await manageBooking(request, cookie, 'propose', {
    code: bookingCode, conversationId: randomUUID(), change: { kind: 'move', date, time: next },
  });
  const { review } = await valid.json();
  for (const result of await Promise.all([confirm(review, { conversationId: review.conversationId }), confirm(review, { conversationId: review.conversationId })])) {
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { appointment: review.after });
  }
  assert.equal((await confirm(stale)).status, 409);
  const abandoned = await propose({ kind: 'cancel' });
  assert.deepEqual(await (await manageBooking(request, cookie, 'discard', {
    conversationId, proposalId: abandoned.proposalId,
  })).json(), { discarded: true });
  assert.equal((await confirm(abandoned)).status, 404);
  const cancellation = await propose({ kind: 'cancel' });
  assert.deepEqual(cancellation.before, review.after);
  assert.deepEqual(cancellation.after, { ...review.after, status: 'cancelled' });
  assert.deepEqual(await (await confirm(cancellation)).json(), { appointment: cancellation.after });
  assert.deepEqual(await (await lookup()).json(), { appointment: cancellation.after });
  assert.deepEqual(await (await confirm(review, { conversationId: review.conversationId })).json(), { appointment: review.after });
  const { appointments, calls } = await (await request('/api/overview', { cookie })).json();
  assert.equal(appointments.find(({ id }) => id === receipt.id).status, 'cancelled');
  assert.equal(calls.filter(({ callerName }) => callerName === receipt.patientName).length, 1);
  instant += 7 * 24 * 60 * 60_000;
  assert.equal((await lookup()).status, 401);
});

test('receptionist booking HTTP review is read-only, isolated and atomically confirmed once', async (context) => {
  const request = await fixture(context);
  const cookie = await session(request);
  const other = await session(request);
  const before = await (await request('/api/overview', { cookie })).json();
  const doctorId = before.doctors[0].id;
  const date = '2026-12-02';
  const { slots } = await (await request(`/api/availability?doctorId=${doctorId}&date=${date}`, { cookie })).json();
  assert.ok(slots.length);
  const details = { doctorId, date, time: slots[0], patientName: 'Demo Nila', phone: '0000000042' };
  const draft = { action: 'book_appointment', details };
  const reviewed = await receptionistAction(request, cookie, 'propose', draft);
  assert.equal(reviewed.status, 200);
  assert.equal(reviewed.headers.get('cache-control'), 'no-store');
  const { proposal } = await reviewed.json();
  assert.equal(proposal.action, draft.action);
  assert.deepEqual(proposal.readback, details);
  const confirm = { proposalId: proposal.id, confirmed: true };
  assert.equal((await receptionistAction(request, undefined, 'confirm', confirm)).status, 401);
  assert.equal((await receptionistAction(request, cookie, 'confirm', confirm, { origin: undefined })).status, 403);
  assert.equal((await receptionistAction(request, cookie, 'confirm', confirm, { origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await receptionistAction(request, other, 'confirm', confirm)).status, 404);
  assert.equal((await receptionistAction(request, cookie, 'confirm', { ...confirm, conversationId: randomUUID() })).status, 404);
  assert.equal((await receptionistAction(request, cookie, 'confirm', { proposalId: proposal.id })).status, 400);
  assert.equal((await receptionistAction(request, cookie, 'confirm', { ...confirm, confirmed: false })).status, 400);
  assert.equal((await receptionistAction(request, cookie, 'confirm', { ...confirm, details })).status, 400);
  assert.deepEqual(await (await request('/api/overview', { cookie })).json(), before);

  const results = await Promise.all(Array.from({ length: 2 }, () => receptionistAction(request, cookie, 'confirm', confirm)));
  assert.deepEqual(results.map(({ status }) => status), [200, 200]);
  const [first, retry] = await Promise.all(results.map((result) => result.json()));
  assert.deepEqual(retry, first);
  assert.equal(first.receipt.status, 'booked');
  assert.equal(first.receipt.patientName, details.patientName);
  const after = await (await request('/api/overview', { cookie })).json();
  assert.equal(after.appointments.length, before.appointments.length + 1);
  assert.equal(after.calls.length, before.calls.length + 1);
  assert.ok(after.calls.some((call) => call.callerName === details.patientName && call.outcome === 'booked'));
});

test('receptionist callback can be declined or reset before an explicit consented write', async (context) => {
  const request = await fixture(context);
  const cookie = await session(request);
  const before = await (await request('/api/overview', { cookie })).json();
  const draft = { action: 'create_callback', details: { callerName: 'Demo Caller', phone: '0000000048', reason: 'staff' } };
  const optOut = await receptionistAction(request, cookie, 'propose', { ...draft, synthetic: false });
  assert.equal(optOut.status, 400);
  assert.equal((await optOut.json()).code, 'synthetic_consent_required');
  async function propose() {
    const response = await receptionistAction(request, cookie, 'propose', draft);
    assert.equal(response.status, 200);
    return (await response.json()).proposal.id;
  }
  const declined = await propose();
  assert.deepEqual(await (await receptionistAction(request, cookie, 'discard', { proposalId: declined })).json(), { discarded: true });
  assert.equal((await receptionistAction(request, cookie, 'confirm', { proposalId: declined, confirmed: true })).status, 404);
  const reset = await propose();
  assert.deepEqual(await (await receptionistAction(request, cookie, 'reset', {})).json(), { reset: true });
  assert.equal((await receptionistAction(request, cookie, 'confirm', { proposalId: reset, confirmed: true })).status, 404);
  assert.deepEqual(await (await request('/api/overview', { cookie })).json(), before);
  const selected = await propose();
  const done = await receptionistAction(request, cookie, 'confirm', { proposalId: selected, confirmed: true });
  assert.equal(done.status, 200);
  const { receipt } = await done.json();
  assert.equal(receipt.status, 'pending');
  const after = await (await request('/api/overview', { cookie })).json();
  assert.equal(after.callbacks.length, before.callbacks.length + 1);
  assert.equal(after.calls.length, before.calls.length + 1);
  assert.ok(after.calls.some((call) => call.callbackId === receipt.id && call.intent === 'staff'));
});

test('receptionist is disabled without configuration', async (context) => {
  const request = await fixture(context);
  const cookie = await session(request);
  const caps = await request('/api/receptionist', { cookie });
  assert.equal(caps.status, 200);
  assert.deepEqual(await caps.json(), { enabled: false });
  assert.equal((await receptionistTurn(request, cookie)).status, 503);
});

test('provider consent from another disclosure is rejected before work begins', async (context) => {
  const old = await fixture(context, {
    aiPreview: { provider: 'ollama', egress: 'loopback_fictional_prompts' },
    receptionist: { respond() { assert.fail('never sent to the old provider'); } },
  });
  const received = [];
  const current = await fixture(context, {
    aiPreview: { provider: 'openai', egress: 'canonical_examples' },
    receptionist: { respond(_session, turn) { received.push(turn); return { kind: 'fallback' }; } },
  });
  const cookie = await session(current);
  const oldId = await consentFor(old, await session(old));
  const currentId = await consentFor(current, cookie);
  assert.match(oldId, /^[a-f0-9-]{36}$/u);
  assert.match(currentId, /^[a-f0-9-]{36}$/u);
  assert.notEqual(currentId, oldId);
  for (const consentId of [undefined, oldId]) {
    const response = await receptionistTurn(current, cookie, { body: { ...demoTurn, consentId } });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'ai_consent_changed');
  }
  assert.deepEqual(received, []);
  assert.equal((await receptionistTurn(current, cookie, { body: { ...demoTurn, consentId: currentId } })).status, 200);
  assert.deepEqual(received, [{ conversationId: demoTurn.conversationId, message: demoTurn.message }]);
});

test('invalid provider consent metadata disables the turn and both capability responses', async (context) => {
  const request = await fixture(context, {
    aiPreview: { provider: 'openai', egress: 'loopback_fictional_prompts' },
    receptionist: { respond() { assert.fail('provider with no matching disclosure was invoked'); } },
  });
  const cookie = await session(request);
  const clinic = await (await request('/api/clinic', { cookie })).json();
  assert.equal(clinic.aiAvailable, false);
  assert.equal(clinic.aiPreview, undefined);
  assert.deepEqual(await (await request('/api/receptionist', { cookie })).json(), { enabled: false });
  assert.equal((await receptionistTurn(request, cookie)).status, 503);
});

test('receptionist requires a workspace, exact same origin and explicit synthetic consent', async (context) => {
  const store = openStore(':memory:');
  let calls = 0;
  const receptionist = createReceptionist({ store, provider: { generate: async ({ input }) => {
    calls += 1;
    return input.length === 1 ? [{ type: 'function_call', name: 'get_clinic_hours', arguments: '{}', call_id: 'hours_1' }] : [];
  } } });
  const request = await fixture(context, { store, receptionist, aiPreview: { provider: 'openai', egress: 'canonical_examples' } });
  const cookie = await session(request);
  const consentId = await consentFor(request, cookie);
  const body = { ...demoTurn, consentId };
  assert.deepEqual(await (await request('/api/receptionist', { cookie })).json(), { enabled: true });
  assert.equal((await receptionistTurn(request)).status, 401);
  assert.equal((await receptionistTurn(request, cookie, { body, origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await receptionistTurn(request, cookie, { body, origin: undefined })).status, 403);
  assert.equal((await receptionistTurn(request, cookie, { body: { ...body, synthetic: false } })).status, 400);
  assert.equal((await receptionistTurn(request, cookie, { body: { ...body, conversationId: 'invalid' } })).status, 400);
  const codeInPrompt = await receptionistTurn(request, cookie, { body: { ...body, message: `My code is ${'ab'.repeat(16)}` } });
  assert.equal(codeInPrompt.status, 400);
  assert.equal((await codeInPrompt.json()).code, 'booking_code_in_message');
  assert.equal(calls, 0);

  const response = await receptionistTurn(request, cookie, { body });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json();
  assert.equal(result.kind, 'answer');
  assert.match(result.text, /Clinic hours:/u);
  assert.equal(calls, 2);
});

test('receptionist aborts disconnected work, rejects concurrent turns, and bounds workspace usage', async (context) => {
  let onStart;
  let onAbort;
  const started = new Promise((resolve) => { onStart = resolve; });
  const aborted = new Promise((resolve) => { onAbort = resolve; });
  let attempts = 0;
  const request = await fixture(context, { aiPreview: { provider: 'openai', egress: 'canonical_examples' }, receptionist: { async respond(_session, _input, signal) {
    attempts += 1;
    if (attempts !== 1) return { kind: 'fallback' };
    await new Promise((resolve) => {
      signal.addEventListener('abort', resolve, { once: true });
      onStart();
    });
    onAbort();
    return { kind: 'fallback' };
  } } });
  const cookie = await session(request);
  const body = { ...demoTurn, consentId: await consentFor(request, cookie) };
  const controller = new AbortController();
  const pending = receptionistTurn(request, cookie, { body, signal: controller.signal });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await Promise.race([started, pending]);
  assert.equal((await receptionistTurn(request, cookie, { body })).status, 429);
  controller.abort();
  await rejected;
  await aborted;
  for (let index = 1; index < 8; index += 1) {
    assert.equal((await receptionistTurn(request, cookie, { body })).status, 200);
  }
  assert.equal((await receptionistTurn(request, cookie, { body })).status, 429);
  assert.equal(attempts, 8);
});

test('health reports datastore failure without exposing internal details', async (context) => {
  const store = openStore(':memory:');
  const request = await fixture(context, { store });
  assert.deepEqual(await (await request('/api/health')).json(), { status: 'ok' });
  store.close();
  const unavailable = await request('/api/health');
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await unavailable.json(), { status: 'unavailable' });
});

test('HTTP workflow books an offered slot with one call entry; prevents conflicts and isolates data', async (context) => {
  const request = await fixture(context);
  const cookie = await session(request);
  const other = await session(request);
  const snapshot = await (await request('/api/overview', { cookie })).json();
  const doctorId = snapshot.doctors[0].id;
  const date = '2026-12-02';
  const availability = `/api/availability?doctorId=${encodeURIComponent(doctorId)}&date=${date}`;
  const { slots } = await (await request(availability, { cookie })).json();
  assert.ok(slots.length > 0);
  const details = { doctorId, date, time: slots[0], patientName: 'Demo Nila', phone: '0000000042' };
  const draft = (fields, conversationId) => receptionistAction(request, cookie, 'propose', {
    conversationId, action: 'book_appointment', details: fields,
  });
  assert.equal((await draft({ ...details, phone: '9876543210' }, randomUUID())).status, 400);
  const reviews = await Promise.all([details, { ...details, patientName: 'Demo Suri' }].map(async (fields) => {
    const conversationId = randomUUID();
    const response = await draft(fields, conversationId);
    assert.equal(response.status, 200);
    return { conversationId, proposalId: (await response.json()).proposal.id, confirmed: true, durationSeconds: 43 };
  }));
  const responses = await Promise.all(reviews.map((review) => receptionistAction(request, cookie, 'confirm', review)));
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  const { receipt: appointment } = await responses.find(({ status }) => status === 200).json();
  const booked = await (await request('/api/overview', { cookie })).json();
  assert.ok(booked.appointments.some(({ id }) => id === appointment.id));
  assert.equal(booked.calls.length, snapshot.calls.length + 1);
  assert.ok(booked.calls.some((call) => call.callerName === appointment.patientName && call.outcome === 'booked' && call.durationSeconds === 43));
  const isolated = await (await request('/api/overview', { cookie: other })).json();
  assert.ok(!isolated.appointments.some(({ id }) => id === appointment.id));
  assert.equal((await request(`/api/appointments/${appointment.id}`, { method: 'PATCH', body: { status: 'cancelled' }, cookie: other })).status, 404);
  assert.ok(!(await (await request(availability, { cookie })).json()).slots.includes(slots[0]));
});

test('HTTP callback is visible with its linked staff call and accepts completion', async (context) => {
  const request = await fixture(context);
  const cookie = await session(request);
  const review = await receptionistAction(request, cookie, 'propose', {
    action: 'create_callback', details: { reason: 'staff', callerName: 'Demo Tara', phone: '0000000048' },
  });
  assert.equal(review.status, 200);
  const { proposal } = await review.json();
  const response = await receptionistAction(request, cookie, 'confirm', { proposalId: proposal.id, confirmed: true, durationSeconds: 14 });
  assert.equal(response.status, 200);
  const { receipt: callback } = await response.json();
  assert.equal(callback.status, 'pending');
  const completed = await request(`/api/callbacks/${callback.id}`, { method: 'PATCH', body: { status: 'completed' }, cookie });
  assert.equal((await completed.json()).callback.status, 'completed');
  const snapshot = await (await request('/api/overview', { cookie })).json();
  assert.ok(snapshot.calls.some((call) => call.callbackId === callback.id && call.intent === 'staff' && call.durationSeconds === 14));
});

test('generic staff creation does not accept receptionist-attributed records', async (context) => {
  const request = await fixture(context);
  const cookie = await session(request);
  const snapshot = await (await request('/api/overview', { cookie })).json();
  const doctorId = snapshot.doctors[0].id;
  const date = '2026-12-02';
  const { slots } = await (await request(`/api/availability?doctorId=${doctorId}&date=${date}`, { cookie })).json();
  const appointment = { doctorId, date, time: slots[0], patientName: 'Demo Mina', phone: '0000000046' };
  const callback = { reason: 'other', callerName: 'Demo Mina', phone: '0000000046' };
  for (const [resource, details] of [['appointments', appointment], ['callbacks', callback]]) {
    const response = await request(`/api/${resource}`, {
      method: 'POST', cookie, body: { ...details, source: 'voice', durationSeconds: 5 },
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'confirmation_required');
  }
  assert.deepEqual(await (await request('/api/overview', { cookie })).json(), snapshot);
  assert.equal((await request('/api/appointments', { method: 'POST', body: appointment, cookie })).status, 201);
  assert.equal((await request('/api/callbacks', { method: 'POST', body: callback, cookie })).status, 201);
  assert.deepEqual((await (await request('/api/overview', { cookie })).json()).calls, snapshot.calls);
});

test('hosted mode issues a Secure cookie and caps JSON request size', async (context) => {
  const origin = 'https://demo.example';
  const request = await fixture(context, { publicOrigin: origin });
  const response = await request('/api/session', { method: 'POST', body: {}, origin });
  assert.match(response.headers.get('set-cookie'), /; Secure/u);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const oversize = await request('/api/calls', { method: 'POST', cookie, body: { intent: 'faq', text: 'A'.repeat(5000) }, origin });
  assert.equal(oversize.status, 413);
  assert.equal(oversize.headers.get('connection'), 'close');
});

test('HTTP closes the connection when a streamed JSON body exceeds the limit', async (context) => {
  const request = await fixture(context);
  const cookie = await session(request);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from(JSON.stringify({ intent: 'faq', durationSeconds: 0 })));
      controller.enqueue(Buffer.alloc(4096, ' '));
      controller.close();
    },
  });
  const oversize = await request('/api/calls', { method: 'POST', cookie, body });
  assert.equal(oversize.status, 413);
  assert.equal(oversize.headers.get('connection'), 'close');
  assert.equal((await oversize.json()).code, 'body_too_large');
});

test('startup rejects malformed PUBLIC_ORIGIN with a fixed validation message', () => {
  const child = spawnSync(process.execPath, ['server/index.mjs'], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, DB_PATH: ':memory:', HOST: '127.0.0.1', PORT: '65535', PUBLIC_ORIGIN: 'https://' },
    encoding: 'utf8',
    timeout: 3000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 1);
  assert.equal(child.stderr.includes('Error: Set PUBLIC_ORIGIN to the exact HTTPS origin, without a trailing slash.'), true);
  assert.equal(child.stderr.includes('ERR_INVALID_URL'), false);
});

test('Render startup fails closed without an exact public HTTPS origin', () => {
  for (const renderOrigin of ['', 'http://medicall.example', 'https://medicall.example/path']) {
    const child = spawnSync(process.execPath, ['server/index.mjs'], {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, DB_PATH: ':memory:', HOST: '127.0.0.1', PORT: '65535',
        PUBLIC_ORIGIN: '', RENDER: 'true', RENDER_EXTERNAL_URL: renderOrigin, MEDICALL_AI_MODE: 'off',
        MEDICALL_STAFF_ACCOUNTS_FILE: '', MEDICALL_STAFF_CLINICS_FILE: '' },
      encoding: 'utf8',
      timeout: 3000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 1);
    assert.match(child.stderr, /Set RENDER_EXTERNAL_URL or PUBLIC_ORIGIN to the exact HTTPS origin/u);
  }
});
