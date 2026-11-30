import { expect, test } from '@playwright/test';

const doctor = { id: 'fixture-doctor', name: 'Dr. Preview', specialty: 'General dentistry', durationMinutes: 30, hours: { monday: ['14:00–16:00'] } };
const phone = '0000000042';
const directory = {
  clinic: {
    name: 'Fictional Harbour Clinic', address: '12 Example Lane', phone, email: 'harbour@example.test', timezone: 'Asia/Kolkata',
    hours: { monday: ['13:00–17:00'] }, appointmentPolicy: 'Book a fictional visit in advance.',
    faqs: [{ id: 'preview-faq', question: 'Where is the preview entrance?', answer: 'Use the fictional courtyard entrance.' }],
  },
  doctors: [doctor],
};
const demoDirectory = { clinic: { ...directory.clinic, name: 'Public Demo Clinic', faqs: [] }, doctors: [] };
const callback = { id: 'fixture-callback', callerName: 'Fictional Caller', phone, reason: 'staff', status: 'pending', createdAt: '2026-01-01T09:00:00Z' };
const call = { id: 'fixture-call', callerName: 'Fictional Admin Caller', phone, intent: 'faq', status: 'completed', durationSeconds: 42, summary: 'Synthetic call summary', outcome: 'Answered', callbackId: null, createdAt: callback.createdAt };
const password = 'mock-preview-password';

async function mockApi(page, { enabled = true, signedIn = false, role = 'staff' } = {}) {
  const staff = { username: 'preview-user', role, workspaceKey: 'fictional-workspace' };
  const requests = [];
  const appointments = [];
  const callbacks = [{ ...callback }];
  let callsAllowed = role === 'admin';
  let logoutAllowed = true;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const body = request.postDataJSON();
    requests.push({ path, method, query: url.search, body });
    const send = (status, json) => route.fulfill({ status, json });
    const unauthorized = () => send(401, { error: 'Staff authentication required' });

    if (path === '/api/session' && method === 'POST') return send(200, { demo: true });
    if (path === '/api/overview' && method === 'GET') return send(200, { ...demoDirectory, appointments: [], callbacks: [], calls: [] });
    if (!enabled) return send(404, { error: 'Not found' });
    if (path === '/api/staff/session' && method === 'GET') return signedIn ? send(200, { staff }) : unauthorized();
    if (path === '/api/staff/login' && method === 'POST') {
      if (body?.username !== staff.username || body?.password !== password) return unauthorized();
      signedIn = true;
      return send(200, { staff });
    }
    if (!signedIn) return unauthorized();
    if (path === '/api/staff/logout' && method === 'POST') {
      if (!logoutAllowed) return send(503, { error: 'Unavailable' });
      signedIn = false;
      return send(200, { signedOut: true });
    }
    if (path === '/api/staff/overview' && method === 'GET') return send(200, { ...directory, appointments, callbacks });
    if (path === '/api/staff/calls' && method === 'GET') return callsAllowed ? send(200, { calls: [call] }) : send(403, { error: 'Forbidden' });
    if (path === '/api/staff/availability' && method === 'GET') return send(200, { slots: ['14:00', '15:00'] });
    if (path === '/api/staff/appointments' && method === 'POST') {
      const appointment = { ...body, id: 'fixture-visit', status: 'booked' };
      appointments.push(appointment);
      return send(201, { appointment });
    }
    if (path === '/api/staff/appointments/fixture-visit' && method === 'PATCH') {
      const { expected, ...change } = body;
      const { date, time, status } = appointments[0];
      if (expected?.date !== date || expected?.time !== time || expected?.status !== status) {
        return send(409, { code: 'appointment_changed', error: 'This appointment changed.' });
      }
      Object.assign(appointments[0], change);
      return send(200, { appointment: appointments[0] });
    }
    if (path === '/api/staff/callbacks' && method === 'POST') {
      const item = { ...callback, ...body, id: 'created-callback' };
      callbacks.push(item);
      return send(201, { callback: item });
    }
    if (path === '/api/staff/callbacks/fixture-callback' && method === 'PATCH') {
      Object.assign(callbacks[0], body);
      return send(200, { callback: callbacks[0] });
    }
    return send(500, { error: `Unexpected mock request: ${method} ${path}` });
  });
  return {
    requests,
    expire: () => { signedIn = false; },
    forbidCalls: () => { callsAllowed = false; },
    setLogoutAllowed: (allowed) => { logoutAllowed = allowed; },
  };
}

function expectStaffOnly(requests) {
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.filter(({ path }) => !path.startsWith('/api/staff/'))).toEqual([]);
}

test('demo startup never probes staff and a disabled staff preview does not start the demo', async ({ page }) => {
  const { requests } = await mockApi(page, { enabled: false });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Front desk summary' })).toBeVisible();
  expect(requests.map(({ path }) => path)).toEqual(expect.arrayContaining(['/api/session', '/api/overview']));
  expect(requests.every(({ path }) => !path.startsWith('/api/staff/'))).toBe(true);

  requests.length = 0;
  await page.goto('/#staff');
  await expect(page.getByText('The staff preview is not enabled here.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
  await expect(page).toHaveURL(/\/#staff$/);
  expectStaffOnly(requests);
  expect([...new Set(requests.map(({ path }) => path))]).toEqual(['/api/staff/session']);
});

test('staff sign in and manage fictional visits and callbacks without crossing realms', async ({ page }) => {
  const { requests } = await mockApi(page);
  await page.goto('/#staff');
  await expect(page.getByRole('note')).toContainText('Do not enter real patient information.');
  const username = page.getByLabel('Username', { exact: true });
  const passwordField = page.getByLabel('Password', { exact: true });
  const signIn = page.getByRole('button', { name: 'Sign in', exact: true });
  await username.fill('preview-user');
  await passwordField.fill('invalid-mock-password');
  await signIn.click();
  await expect(page.getByRole('alert')).toContainText('Username or password is incorrect.');
  await expect(passwordField).toHaveValue('');
  expect(requests.some(({ path }) => path.endsWith('/overview'))).toBe(false);
  await passwordField.fill(password);
  await signIn.click();
  await expect(page.getByRole('heading', { name: 'Front desk summary' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Call History' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Recent calls' })).toHaveCount(0);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);

  await page.getByRole('link', { name: 'New appointment' }).click();
  await expect(page).toHaveURL(/\/#staff\/appointments\/new$/);
  const booking = page.getByRole('region', { name: 'Find a slot' });
  await booking.getByRole('radio', { name: '14:00' }).check();
  await booking.getByLabel('Patient name').fill('Fictional Visit');
  await booking.getByLabel('Phone', { exact: true }).fill(phone);
  await booking.getByRole('button', { name: 'Book appointment' }).click();
  const visit = page.getByRole('listitem').filter({ hasText: 'Fictional Visit' });
  await expect(visit.getByText('Booked', { exact: true })).toBeVisible();
  const { date } = requests.find(({ path, method }) => path === '/api/staff/appointments' && method === 'POST').body;
  await visit.getByRole('button', { name: 'Reschedule' }).click();
  const move = page.getByRole('dialog', { name: 'Reschedule appointment' });
  await move.getByRole('radio', { name: '15:00' }).check();
  await move.getByRole('button', { name: 'Save new time' }).click();
  await expect(visit.getByText('15:00')).toBeVisible();
  await visit.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('dialog', { name: 'Cancel appointment' }).getByRole('button', { name: 'Cancel appointment' }).click();
  await expect(visit.getByText('Cancelled', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Callbacks', exact: true }).click();
  const existing = page.getByRole('listitem').filter({ hasText: 'Fictional Caller' });
  await existing.getByRole('button', { name: 'Mark complete' }).click();
  await expect(existing.getByText('Completed', { exact: true })).toBeVisible();
  await page.getByLabel('Caller name').fill('Fictional Follow-up');
  await page.getByLabel('Phone', { exact: true }).fill(phone);
  await page.getByRole('button', { name: 'Add callback' }).click();
  await expect(page.getByRole('heading', { name: 'Fictional Follow-up' })).toBeVisible();

  await page.goto('/#staff/calls');
  await expect(page.getByText('Only preview admins can view call history.')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(signIn).toBeVisible();
  await expect(page.getByText('Fictional Follow-up')).toHaveCount(0);
  await expect(page).toHaveURL(/\/#staff/);
  expect(requests.filter(({ path }) => path === '/api/staff/calls')).toEqual([]);
  expect(requests).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: '/api/staff/login', method: 'POST', body: { username: 'preview-user', password } }),
    expect.objectContaining({ path: '/api/staff/availability', method: 'GET', query: expect.stringContaining(`doctorId=${doctor.id}&date=`) }),
    expect.objectContaining({ path: '/api/staff/appointments', method: 'POST', body: expect.objectContaining({ time: '14:00', patientName: 'Fictional Visit', phone }) }),
    expect.objectContaining({ path: '/api/staff/appointments/fixture-visit', method: 'PATCH', body: { date, time: '15:00', expected: { date, time: '14:00', status: 'booked' } } }),
    expect.objectContaining({ path: '/api/staff/appointments/fixture-visit', method: 'PATCH', body: { status: 'cancelled', expected: { date, time: '15:00', status: 'booked' } } }),
    expect.objectContaining({ path: '/api/staff/callbacks/fixture-callback', method: 'PATCH', body: { status: 'completed' } }),
    expect.objectContaining({ path: '/api/staff/callbacks', method: 'POST', body: { callerName: 'Fictional Follow-up', phone, reason: 'staff' } }),
    expect.objectContaining({ path: '/api/staff/logout', method: 'POST', body: {} }),
  ]));
  expectStaffOnly(requests);
});

for (const role of ['staff', 'admin']) {
  test(`${role} can read the configured clinic directory in staff settings`, async ({ page }) => {
    const { requests } = await mockApi(page, { role, signedIn: true });
    await page.goto('/#staff');
    await expect(page.getByText(`Appointments and follow-up for ${directory.clinic.name}.`)).toBeVisible();

    const settings = page.getByRole('navigation', { name: 'Staff navigation' }).getByRole('link', { name: 'Clinic Settings' });
    await settings.focus();
    await settings.press('Enter');
    await expect(page).toHaveURL(/\/#staff\/settings$/);
    await expect(settings).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { name: 'Clinic Settings', level: 1 })).toBeFocused();
    await expect(page.getByText('Read-only clinic settings managed by the workspace operator.')).toBeVisible();
    await expect(page.getByRole('heading', { name: directory.clinic.name })).toBeVisible();
    await expect(page.getByText(directory.clinic.address, { exact: true })).toBeVisible();
    await expect(page.getByText(directory.clinic.email, { exact: true })).toBeVisible();
    await expect(page.getByText('13:00–17:00', { exact: true })).toBeVisible();
    await expect(page.getByText(directory.clinic.appointmentPolicy, { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: doctor.name })).toBeVisible();
    await expect(page.getByText('14:00–16:00', { exact: true })).toBeVisible();
    await expect(page.getByText('These workspace FAQs are not used by the public demo assistant.')).toBeVisible();
    const [faq] = directory.clinic.faqs;
    await page.getByText(faq.question, { exact: true }).press('Enter');
    await expect(page.getByText(faq.answer, { exact: true })).toBeVisible();
    await expect(page.getByRole('note')).toContainText('Do not enter real patient information.');
    await expect(page.getByText(/static fixture/i)).toHaveCount(0);
    expectStaffOnly(requests);
    expect(requests.every(({ method }) => method === 'GET')).toBe(true);
  });
}

test('a workspace 401 clears staff views without switching to the demo', async ({ page }) => {
  const api = await mockApi(page, { signedIn: true });
  await page.goto('/#staff/callbacks');
  await expect(page.getByRole('heading', { name: 'Fictional Caller' })).toBeVisible();
  api.expire();
  await page.getByRole('button', { name: 'Mark complete' }).click();
  await expect(page.getByRole('alert')).toContainText(/session ended|session expired/i);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('Fictional Caller')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Staff navigation' })).toHaveCount(0);
  await expect(page).toHaveURL(/\/#staff\/callbacks$/);
  expectStaffOnly(api.requests);
});

test('only admins load the staff call log and a later 403 clears it without sign-out', async ({ page }) => {
  const api = await mockApi(page, { role: 'admin', signedIn: true });
  await page.goto('/#staff');
  await expect(page.getByRole('heading', { name: 'Front desk summary' })).toBeVisible();
  expect(api.requests.some(({ path }) => path.endsWith('/calls'))).toBe(false);
  await page.getByRole('link', { name: 'Call History' }).click();
  await expect(page.getByRole('heading', { name: 'Fictional Admin Caller' })).toBeVisible();
  api.forbidCalls();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Only preview admins can view call history.')).toBeVisible();
  await expect(page.getByText('Fictional Admin Caller')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.getByRole('link', { name: 'Callbacks', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Fictional Caller' })).toBeVisible();
  expectStaffOnly(api.requests);
});

test('logout clears visible records even when the server cannot confirm sign-out', async ({ page }) => {
  const api = await mockApi(page, { signedIn: true });
  await page.goto('/#staff/callbacks');
  await expect(page.getByRole('heading', { name: 'Fictional Caller' })).toBeVisible();
  api.setLogoutAllowed(false);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('alert')).toContainText(/could not confirm sign-out/i);
  await expect(page.getByText('Fictional Caller')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
  api.setLogoutAllowed(true);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  expectStaffOnly(api.requests);
});
