import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../server/http.mjs';
import { openStore } from '../server/data.mjs';

async function fixture(context, options = {}) {
  const store = openStore(':memory:', { now: () => new Date('2026-11-30T03:00:00.000Z') });
  const server = createApp({ store, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  });
  const root = `http://127.0.0.1:${server.address().port}`;
  return async (path, { method = 'GET', body, cookie, origin } = {}) => fetch(`${root}${path}`, {
    method,
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(cookie && { cookie }),
      ...(origin && { origin: origin === 'local' ? root : origin }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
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
  const body = { doctorId, date, time: slots[0], patientName: 'Demo Nila', phone: '0000000042', source: 'voice', durationSeconds: 43 };
  const send = (payload) => request('/api/appointments', { method: 'POST', body: payload, cookie });
  assert.equal((await send({ ...body, phone: '9876543210' })).status, 400);
  const responses = await Promise.all([send(body), send({ ...body, patientName: 'Demo Suri' })]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
  const { appointment } = await responses.find(({ status }) => status === 201).json();
  const booked = await (await request('/api/overview', { cookie })).json();
  assert.ok(booked.appointments.some(({ id }) => id === appointment.id));
  assert.equal(booked.calls.length, snapshot.calls.length + 1);
  assert.ok(booked.calls.some((call) => call.callerName === appointment.patientName && call.outcome === 'booked'));
  const isolated = await (await request('/api/overview', { cookie: other })).json();
  assert.ok(!isolated.appointments.some(({ id }) => id === appointment.id));
  assert.equal((await request(`/api/appointments/${appointment.id}`, { method: 'PATCH', body: { status: 'cancelled' }, cookie: other })).status, 404);
  assert.ok(!(await (await request(availability, { cookie })).json()).slots.includes(slots[0]));
});

test('HTTP callback is visible with its linked staff call and accepts completion', async (context) => {
  const request = await fixture(context);
  const cookie = await session(request);
  const response = await request('/api/callbacks', {
    method: 'POST', cookie, body: { source: 'voice', reason: 'staff', callerName: 'Demo Tara', phone: '0000000048', durationSeconds: 14 },
  });
  assert.equal(response.status, 201);
  const { callback } = await response.json();
  assert.equal(callback.status, 'pending');
  const completed = await request(`/api/callbacks/${callback.id}`, { method: 'PATCH', body: { status: 'completed' }, cookie });
  assert.equal((await completed.json()).callback.status, 'completed');
  const snapshot = await (await request('/api/overview', { cookie })).json();
  assert.ok(snapshot.calls.some((call) => call.callbackId === callback.id && call.intent === 'staff'));
});

test('hosted mode issues a Secure cookie and caps JSON request size', async (context) => {
  const origin = 'https://demo.example';
  const request = await fixture(context, { publicOrigin: origin });
  const response = await request('/api/session', { method: 'POST', body: {}, origin });
  assert.match(response.headers.get('set-cookie'), /; Secure/u);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const oversize = await request('/api/calls', { method: 'POST', cookie, body: { intent: 'faq', text: 'A'.repeat(5000) }, origin });
  assert.equal(oversize.status, 413);
});
