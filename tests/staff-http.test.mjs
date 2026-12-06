import assert from 'node:assert/strict';
import { randomBytes, scryptSync } from 'node:crypto';
import { mkdtempDisposableSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createStaffAuth } from '../server/auth/staff.mjs';
import { openStore } from '../server/data.mjs';
import { createApp } from '../server/http.mjs';
import { fictionalDirectory } from './fixtures/staff-directory.mjs';

const publicOrigin = 'https://medicall-staff.example.test';
const password = 'Synthetic HTTP fixture only';
const includeOrigin = { origin: publicOrigin };
const start = Date.parse('2026-11-30T03:00:00.000Z');
const salt = randomBytes(16);
const hash = scryptSync(password, salt, 32, { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
const passwordHash = `scrypt-v1$${salt.toString('base64url')}$${hash.toString('base64url')}`;
const accounts = [
  { username: 'desk', role: 'staff', workspaceKey: 'alpha', passwordHash },
  { username: 'operator', role: 'admin', workspaceKey: 'beta', passwordHash },
];

function stubClinic(key) {
  return { overview: () => ({ clinic: { name: key }, doctors: [], appointments: [], callbacks: [], calls: [{ id: key }] }) };
}

async function fixture(context, { enabled = true, persisted = false, profiles, writeStaffAudit, staffAuditReady } = {}) {
  let time = start;
  const auth = createStaffAuth({ accounts, now: () => time });
  const store = openStore(':memory:', { now: () => new Date(time), clinicWorkspaces: persisted });
  context.after(() => store.close());
  const clinics = new Map(accounts.map(({ workspaceKey }) => [workspaceKey,
    persisted ? store.provisionClinic(workspaceKey, profiles?.[workspaceKey]) : stubClinic(workspaceKey),
  ]));
  const staffAccess = enabled ? { auth, clinics } : undefined;
  const server = createApp({ store, publicOrigin, staffAccess, writeStaffAudit, staffAuditReady });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (path, { method = 'GET', body, cookie, origin, fetchSite } = {}) => fetch(
    `http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: {
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(cookie && { cookie }), ...(origin && { origin }), ...(fetchSite && { 'sec-fetch-site': fetchSite }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    },
  );
  const login = (username, options = {}) => request('/api/staff/login', {
    ...includeOrigin, method: 'POST', body: { username, password }, ...options,
  });
  return { request, login, advance: (milliseconds) => { time += milliseconds; } };
}

function staffCookie(response) {
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /^__Secure-medicall_staff=[A-Za-z0-9_-]{43};/u);
  for (const attribute of ['Path=/api/staff', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=28800']) {
    assert.ok(cookie.split('; ').includes(attribute));
  }
  assert.doesNotMatch(cookie, /(?:^|;\s*)Domain=/iu);
  return cookie.split(';')[0];
}

test('staff audit capacity degrades health without discarding existing rows or changing authorized operations', { skip: process.platform === 'win32' }, async (context) => {
  const { openStaffAuditFile } = await import('../server/auth/audit-file.mjs');
  using temp = mkdtempDisposableSync(join(tmpdir(), 'medicall-audit-http-'));
  const path = join(temp.path, 'activity.ndjson');
  const sink = openStaffAuditFile(path, { maxBytes: 400 });
  try {
    const { request, login } = await fixture(context, { persisted: true, writeStaffAudit: sink.write, staffAuditReady: sink.ready });
    assert.equal((await request('/api/health')).status, 200);
    const cookie = staffCookie(await login('desk'));
    const before = readFileSync(path, 'utf8');
    assert.match(before, /"action":"auth.sign_in"/u);
    const creation = await request('/api/staff/callbacks', { ...includeOrigin, method: 'POST', cookie,
      body: { callerName: 'Synthetic Audit Callback', phone: '0000000063', reason: 'staff' } });
    assert.equal(creation.status, 201);
    const { callback } = await creation.json();
    const health = await request('/api/health');
    assert.equal(health.status, 503);
    assert.deepEqual(await health.json(), { status: 'unavailable' });
    assert.equal(readFileSync(path, 'utf8'), before);
    const overview = await request('/api/staff/overview', { cookie });
    assert.equal(overview.status, 200);
    assert.deepEqual((await overview.json()).callbacks, [callback]);
  } finally {
    sink.close();
  }
  assert.throws(() => openStaffAuditFile(path, { maxBytes: 400 }), /Staff audit file/u);
});

test('staff audit records outcomes and pseudonyms without request, credential or record details', async (context) => {
  const events = [];
  const { request, login } = await fixture(context, { persisted: true, writeStaffAudit: (event) => events.push(event) });
  const mutation = (path, cookie, body, method = 'POST') => request(`/api/staff${path}`, { ...includeOrigin, method, body, cookie });
  assert.equal((await request('/api/health')).status, 200);
  assert.equal((await request('/api/session', { method: 'POST', body: {} })).status, 200);
  assert.equal((await request('/api/staff/overview')).status, 401);
  const attemptedUsername = 'fake-account-audit-marker';
  assert.equal((await login(attemptedUsername)).status, 401);
  const desk = staffCookie(await login('desk'));
  const operator = staffCookie(await login('operator'));
  assert.equal((await request('/api/staff/session', { cookie: desk })).status, 200);
  assert.equal((await request('/api/staff/calls?marker=private-query-value', { cookie: desk })).status, 403);
  assert.equal((await request('/api/staff/calls', { cookie: operator })).status, 200);
  const { doctors } = await (await request('/api/staff/overview', { cookie: desk })).json();
  const doctorId = doctors[0].id;
  const date = '2026-12-02';
  const { slots } = await (await request(`/api/staff/availability?doctorId=${doctorId}&date=${date}`, { cookie: desk })).json();
  const details = { doctorId, date, time: slots[0], patientName: 'Synthetic Privacy Marker', phone: '0000000062' };
  const booking = await mutation('/appointments', desk, details);
  assert.equal(booking.status, 201);
  const { appointment } = await booking.json();
  assert.equal((await mutation('/appointments', desk, details)).status, 409);
  const path = `/appointments/${appointment.id}`;
  const initial = { date, time: slots[0], status: 'booked' };
  const cancel = { status: 'cancelled', expected: initial };
  assert.equal((await mutation(path, operator, cancel, 'PATCH')).status, 404);
  assert.equal((await mutation(path, desk, { date, time: slots[1], expected: initial }, 'PATCH')).status, 200);
  assert.equal((await mutation(path, desk, { ...cancel, expected: { ...initial, time: slots[1] } }, 'PATCH')).status, 200);
  const created = await mutation('/callbacks', desk, { callerName: details.patientName, phone: details.phone, reason: 'staff' });
  assert.equal(created.status, 201);
  const { callback } = await created.json();
  assert.equal((await mutation(`/callbacks/${callback.id}`, desk, { status: 'completed' }, 'PATCH')).status, 200);
  assert.equal((await mutation('/logout', desk, {})).status, 200);
  assert.equal((await mutation('/logout', desk, {})).status, 200);

  assert.deepEqual(events.map(({ action, outcome, status }) => [action, outcome, status]), [
    ['workspace.read', 'denied', 401], ['auth.sign_in', 'denied', 401], ['auth.sign_in', 'success', 200],
    ['auth.sign_in', 'success', 200], ['calls.read', 'denied', 403], ['calls.read', 'success', 200],
    ['workspace.read', 'success', 200], ['appointment.create', 'success', 201], ['appointment.create', 'rejected', 409],
    ['appointment.update', 'rejected', 404], ['appointment.reschedule', 'success', 200], ['appointment.cancel', 'success', 200],
    ['callback.create', 'success', 201], ['callback.complete', 'success', 200], ['auth.sign_out', 'success', 200],
    ['auth.sign_out', 'success', 200],
  ]);
  const deskIdentity = events[2];
  const operatorIdentity = events[3];
  for (const index of [4, 6, 7, 8, 10, 11, 12, 13, 14]) {
    assert.equal(events[index].actorTag, deskIdentity.actorTag);
    assert.equal(events[index].clinicTag, deskIdentity.clinicTag);
    assert.equal(events[index].role, 'staff');
  }
  for (const index of [5, 9]) {
    assert.equal(events[index].actorTag, operatorIdentity.actorTag);
    assert.equal(events[index].clinicTag, operatorIdentity.clinicTag);
    assert.equal(events[index].role, 'admin');
  }
  assert.notEqual(deskIdentity.actorTag, operatorIdentity.actorTag);
  assert.notEqual(deskIdentity.clinicTag, operatorIdentity.clinicTag);
  for (const index of [0, 1, 15]) assert.equal(Object.hasOwn(events[index], 'actorTag'), false);
  for (const event of events) {
    assert.deepEqual(Object.keys(event).sort(), [
      'action', 'event', 'outcome', 'status', 'timestamp', ...(event.actorTag ? ['actorTag', 'clinicTag', 'role'] : []),
    ].sort());
    assert.equal(event.event, 'medicall.staff_activity');
    assert.ok(Number.isFinite(Date.parse(event.timestamp)));
    if (event.actorTag) {
      assert.match(event.actorTag, /^[a-f0-9]{24}$/u);
      assert.match(event.clinicTag, /^[a-f0-9]{24}$/u);
    }
  }
  const output = JSON.stringify(events);
  for (const marker of [
    attemptedUsername, 'desk', 'operator', 'alpha', 'beta', password, passwordHash, desk, operator,
    desk.slice(desk.indexOf('=') + 1), details.patientName, details.phone, doctorId, appointment.id, callback.id,
    'private-query-value', '127.0.0.1',
  ]) assert.equal(output.includes(marker), false);
});

test('disabled staff preview emits nothing and a broken audit sink does not change valid responses', async (context) => {
  const disabledEvents = [];
  const disabled = await fixture(context, { enabled: false, writeStaffAudit: (event) => disabledEvents.push(event) });
  assert.equal((await disabled.login('desk')).status, 404);
  assert.deepEqual(disabledEvents, []);

  let attempts = 0;
  const broken = await fixture(context, { writeStaffAudit: () => {
    attempts += 1;
    throw new Error('Do not log this exception or its cause.');
  } });
  const cookie = staffCookie(await broken.login('desk'));
  const result = await broken.request('/api/staff/overview', { cookie });
  assert.equal(result.status, 200);
  assert.equal(attempts, 2);
});

test('staff API is disabled by default and never accepts a demo cookie', async (context) => {
  const disabled = await fixture(context, { enabled: false });
  assert.equal((await disabled.login('desk')).status, 404);
  const { request } = await fixture(context);
  const demo = await request('/api/session', { ...includeOrigin, method: 'POST', body: {} });
  assert.equal(demo.status, 200);
  const cookie = demo.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('/api/staff/session', { cookie })).status, 401);
  assert.equal((await request('/api/staff/overview', { cookie })).status, 401);
});

test('configured profiles and doctor availability are selected by authenticated clinic, never a query or demo session', async (context) => {
  const { request, login } = await fixture(context, { persisted: true, profiles: {
    alpha: fictionalDirectory('Fictional North'), beta: fictionalDirectory('Fictional South', '11:00', '13:00'),
  } });
  const overviewPath = '/api/staff/overview';
  assert.equal((await request(overviewPath)).status, 401);
  const desk = staffCookie(await login('desk'));
  const operator = staffCookie(await login('operator'));
  const north = await (await request(`${overviewPath}?workspaceKey=beta`, { cookie: desk })).json();
  const south = await (await request(`${overviewPath}?workspaceKey=alpha`, { cookie: operator })).json();
  assert.equal(north.clinic.name, 'Fictional North');
  assert.equal(south.clinic.name, 'Fictional South');
  assert.match(south.clinic.faqs[0].answer, /Fictional South/u);
  const date = '2026-12-03';
  const availability = (doctorId) => `/availability?${new URLSearchParams({ doctorId, date })}`;
  const northDoctor = north.doctors[0].id;
  const southDoctor = south.doctors[0].id;
  assert.notEqual(northDoctor, southDoctor);
  assert.equal((await request(`/api/staff${availability(northDoctor)}`, { cookie: operator })).status, 404);
  assert.deepEqual((await (await request(`/api/staff${availability(southDoctor)}`, { cookie: operator })).json()).slots,
    ['11:00', '11:30', '12:00', '12:30']);
  const booking = await request('/api/staff/appointments', { ...includeOrigin, method: 'POST', cookie: desk, body: {
    doctorId: northDoctor, date, time: '09:00', patientName: 'North Demo', phone: '0000000064',
  } });
  assert.equal(booking.status, 201);
  assert.deepEqual((await (await request(overviewPath, { cookie: operator })).json()).appointments, []);
  const demo = await request('/api/session', { ...includeOrigin, method: 'POST', body: {} });
  const demoCookie = demo.headers.get('set-cookie').split(';')[0];
  assert.equal((await request(`/api${availability(northDoctor)}`, { cookie: demoCookie })).status, 404);
  const demoClinic = await (await request('/api/overview', { cookie: demoCookie })).json();
  assert.equal(demoClinic.clinic.name, 'Marina Dental Studio');
});

test('staff login requires the configured origin and delivers only a scoped browser session', async (context) => {
  const { request, login } = await fixture(context);
  assert.equal((await login('desk', { origin: undefined })).status, 403);
  assert.equal((await login('desk', { origin: 'https://other.example.test' })).status, 403);
  assert.equal((await login('desk', { fetchSite: 'same-site' })).status, 403);
  assert.equal((await login('desk', { body: { username: 'desk', password, workspaceKey: 'beta' } })).status, 400);
  const wrong = await login('desk', { body: { username: 'desk', password: 'incorrect fixture password' } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get('set-cookie'), null);
  const signedIn = await login('desk');
  const cookie = staffCookie(signedIn);
  assert.equal(signedIn.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await signedIn.json(), { staff: { username: 'desk', role: 'staff', workspaceKey: 'alpha' } });
  assert.equal((await request('/api/overview', { cookie })).status, 401);
  assert.equal((await request('/api/receptionist', { cookie })).status, 401);
  assert.equal((await request('/api/staff/session', { cookie })).status, 200);
  assert.equal((await request('/api/staff/session', { cookie: `${cookie}; ${cookie}` })).status, 401);
  assert.equal((await request('/api/staff/session', { cookie, origin: 'https://other.example.test' })).status, 403);
});

test('staff roles and scope come from credentials; logout and expiry revoke record access', async (context) => {
  const { request, login, advance } = await fixture(context);
  const desk = staffCookie(await login('desk'));
  const operator = staffCookie(await login('operator'));
  const overview = await request('/api/staff/overview?workspaceKey=beta', { cookie: desk });
  assert.deepEqual(await overview.json(), { clinic: { name: 'alpha' }, doctors: [], appointments: [], callbacks: [] });
  assert.equal((await request('/api/staff/calls', { cookie: desk })).status, 403);
  assert.deepEqual(await (await request('/api/staff/calls', { cookie: operator })).json(), { calls: [{ id: 'beta' }] });
  assert.equal((await request('/api/staff/appointments', { method: 'POST', body: {}, cookie: desk })).status, 403);
  const logout = (origin) => request('/api/staff/logout', { method: 'POST', body: {}, cookie: desk, origin });
  assert.equal((await logout(undefined)).status, 403);
  const signedOut = await logout(publicOrigin);
  assert.equal(signedOut.status, 200);
  assert.match(signedOut.headers.get('set-cookie'), /^__Secure-medicall_staff=;.*Max-Age=0/u);
  assert.deepEqual(await signedOut.json(), { signedOut: true });
  assert.equal((await request('/api/staff/overview', { cookie: desk })).status, 401);
  advance(8 * 60 * 60 * 1000);
  assert.equal((await request('/api/staff/overview', { cookie: operator })).status, 401);
});

test('authenticated staff workflows are scoped to their own persistent clinic records', async (context) => {
  const { request, login } = await fixture(context, { persisted: true });
  const desk = staffCookie(await login('desk'));
  const operator = staffCookie(await login('operator'));
  const demo = await request('/api/session', { ...includeOrigin, method: 'POST', body: {} });
  const demoCookie = demo.headers.get('set-cookie').split(';')[0];
  const overview = async (cookie, path = '/api/staff/overview') => (await request(path, { cookie })).json();
  const initial = await overview(desk);
  assert.deepEqual(initial.appointments, []);
  assert.deepEqual(initial.callbacks, []);
  const { id: doctorId } = initial.doctors[0];
  const date = '2026-12-02';
  const availability = `/api/staff/availability?doctorId=${encodeURIComponent(doctorId)}&date=${date}`;
  const { slots } = await (await request(availability, { cookie: desk })).json();
  assert.ok(slots.length > 1);
  const details = { doctorId, date, time: slots[0], patientName: 'Preview Alpha', phone: '0000000064', requestId: 'preview-booking' };
  const mutation = (path, cookie, body, method = 'POST') => request(`/api/staff${path}`, { method, cookie, body, ...includeOrigin });
  const booking = await mutation('/appointments', desk, details);
  assert.equal(booking.status, 201);
  const { appointment } = await booking.json();
  assert.deepEqual(await (await mutation('/appointments', desk, details)).json(), { appointment });
  assert.equal((await mutation('/appointments', desk, { ...details, requestId: 'competing-booking' })).status, 409);
  assert.equal((await mutation(`/appointments/${appointment.id}`, operator, { status: 'cancelled' }, 'PATCH')).status, 404);
  assert.deepEqual((await overview(operator, '/api/staff/overview?workspaceKey=alpha')).appointments, []);
  assert.deepEqual((await (await request(availability, { cookie: operator })).json()).slots, slots);
  const otherBooking = await mutation('/appointments', operator, { ...details, patientName: 'Preview Beta' });
  assert.equal(otherBooking.status, 201);
  assert.notEqual((await otherBooking.json()).appointment.id, appointment.id);
  const path = `/appointments/${appointment.id}`;
  const expected = { date, time: slots[0], status: 'booked' };
  const move = { date, time: slots[1] };
  for (const change of [move, { status: 'cancelled' }]) {
    const missingState = await mutation(path, desk, change, 'PATCH');
    assert.equal(missingState.status, 400);
    assert.equal((await missingState.json()).code, 'invalid_expected');
  }
  assert.equal((await mutation(path, desk, { ...move, expected }, 'PATCH')).status, 200);
  for (const change of [{ date, time: slots[0] }, { status: 'cancelled' }]) {
    const staleEdit = await mutation(path, desk, { ...change, expected }, 'PATCH');
    assert.equal(staleEdit.status, 409);
    assert.equal((await staleEdit.json()).code, 'appointment_changed');
  }
  assert.deepEqual((await overview(desk)).appointments, [{ ...appointment, ...move }]);
  const cancel = await mutation(path, desk, { status: 'cancelled', expected: { ...expected, ...move } }, 'PATCH');
  assert.equal(cancel.status, 200);
  assert.deepEqual((await overview(desk)).appointments, [{ ...appointment, ...move, status: 'cancelled' }]);

  const callbackResponse = await mutation('/callbacks', desk, { callerName: 'Preview Alpha', phone: '0000000064', reason: 'staff' });
  assert.equal(callbackResponse.status, 201);
  const { callback } = await callbackResponse.json();
  assert.equal((await mutation(`/callbacks/${callback.id}`, operator, { status: 'completed' }, 'PATCH')).status, 404);
  assert.equal((await mutation(`/callbacks/${callback.id}`, desk, { status: 'completed' }, 'PATCH')).status, 200);
  assert.equal((await overview(desk)).callbacks[0].status, 'completed');
  const demoRecords = await overview(demoCookie, '/api/overview');
  assert.ok(!demoRecords.appointments.some((record) => record.id === appointment.id));
  assert.ok(!demoRecords.callbacks.some((record) => record.id === callback.id));
  assert.equal((await mutation('/appointments', demoCookie, details)).status, 401);
});
