import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadStaffConfig } from '../server/auth/config.mjs';
import { openStore } from '../server/data.mjs';
import { createApp } from '../server/http.mjs';
import { loadTrustedProxy } from '../server/trusted-proxy.mjs';
import { fictionalDirectory } from '../tests/fixtures/staff-directory.mjs';

const host = '127.0.0.1';
const openssl = process.env.MEDICALL_STAFF_TEST_OPENSSL;
const password = 'Fictional local HTTPS test';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

function stop(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

test('staff reads its configured clinic, protects a changed visit and saves a callback over HTTPS and SQLite', async ({ browser }, testInfo) => {
  test.skip(!openssl, 'Set MEDICALL_STAFF_TEST_OPENSSL to run the local HTTPS smoke.');
  using temp = mkdtempDisposableSync(join(tmpdir(), 'medicall-staff-tls-'));
  const certificate = join(temp.path, 'local.pem');
  const privateKey = join(temp.path, 'local-key.pem');
  const accounts = join(temp.path, 'accounts.json');
  const clinicsFile = join(temp.path, 'clinics.json');
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${host}`, '-addext', `subjectAltName=IP:${host}`,
    '-days', '1', '-keyout', privateKey, '-out', certificate], { stdio: 'ignore', timeout: 10_000 });
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
  const passwordHash = `scrypt-v1$${salt.toString('base64url')}$${hash.toString('base64url')}`;
  writeFileSync(accounts, JSON.stringify([{ username: 'preview-desk', role: 'staff', workspaceKey: 'synthetic-clinic', passwordHash }]), { mode: 0o600 });
  const clinicName = 'TLS Fictional Clinic';
  writeFileSync(clinicsFile, JSON.stringify({ 'synthetic-clinic': fictionalDirectory(clinicName) }), { mode: 0o600 });

  const proxyToken = randomBytes(32).toString('hex');
  let apiPort;
  const tls = createServer({ key: readFileSync(privateKey), cert: readFileSync(certificate) }, (incoming, outgoing) => {
    const headers = {
      ...incoming.headers,
      'x-medicall-client-ip': incoming.socket.remoteAddress,
      'x-medicall-proxy-token': proxyToken,
    };
    const upstream = request({ hostname: host, port: apiPort, method: incoming.method, path: incoming.url, headers }, (reply) => {
      outgoing.writeHead(reply.statusCode, reply.headers);
      reply.pipe(outgoing);
    });
    upstream.on('error', () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  let server;
  let store;
  let context;
  try {
    const publicOrigin = `https://${host}:${await listen(tls)}`;
    const trustedProxy = loadTrustedProxy({ token: proxyToken, host, publicOrigin });
    const staff = loadStaffConfig({ file: accounts, clinicsFile, host, publicOrigin });
    store = openStore(join(temp.path, 'preview.sqlite'), { clinicWorkspaces: true });
    const clinics = store.provisionClinics(staff.workspaceKeys.map((key) => [key, staff.clinicProfiles.get(key)]));
    server = createApp({ store, publicOrigin, trustedProxy, staffAccess: { auth: staff.auth, clinics } });
    apiPort = await listen(server);

    const apiOrigin = `http://${host}:${apiPort}`;
    expect((await fetch(apiOrigin, { redirect: 'manual' })).status).toBe(403);
    const health = await fetch(`${apiOrigin}/api/health`, { redirect: 'manual' });
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });

    context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 375, height: 812 } });
    const page = await context.newPage();
    await page.goto(`${publicOrigin}/#staff`);
    const signIn = page.getByRole('button', { name: 'Sign in', exact: true });
    await expect(signIn).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await page.screenshot({ path: testInfo.outputPath('staff-login-mobile.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByLabel('Username', { exact: true }).fill('preview-desk');
    await page.getByLabel('Password', { exact: true }).fill(password);
    await signIn.click();
    await expect(page.getByRole('heading', { name: 'Front desk summary' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('staff-dashboard-desktop.png') });
    const staffCookies = await context.cookies(`${publicOrigin}/api/staff/session`);
    expect(staffCookies.map(({ name, path, secure, httpOnly, sameSite }) => ({ name, path, secure, httpOnly, sameSite }))).toEqual([
      { name: '__Secure-medicall_staff', path: '/api/staff', secure: true, httpOnly: true, sameSite: 'Strict' },
    ]);
    expect(await page.evaluate(() => document.cookie)).not.toContain('medicall_staff');

    await page.locator('a[href="#staff/settings"]').click();
    await expect(page.getByRole('heading', { name: clinicName, exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Dr. Synthetic', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 375, height: 812 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await page.screenshot({ path: testInfo.outputPath('staff-settings-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: testInfo.outputPath('staff-settings-desktop.png'), fullPage: true });

    const clinic = clinics.get('synthetic-clinic');
    const doctorId = clinic.overview().doctors[0].id;
    const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
    const opening = Array.from({ length: 7 }, (_, offset) => calendar.format(Date.now() + (offset + 1) * 86_400_000))
      .map((date) => clinic.availability({ doctorId, date })).find(({ slots }) => slots.length >= 2);
    expect(opening).toBeDefined();
    const { date, slots: [earlier, later] } = opening;
    const visit = clinic.book({ doctorId, date, time: earlier, patientName: 'TLS Demo Visit', phone: '0000000043' });
    await page.getByRole('link', { name: 'Appointments', exact: true }).click();
    const row = page.getByRole('listitem').filter({ hasText: 'TLS Demo Visit' });
    await row.getByRole('button', { name: 'Cancel', exact: true }).click();
    const cancellation = page.getByRole('dialog', { name: 'Cancel appointment' });
    await expect(cancellation).toContainText(`${earlier} IST`);
    clinic.changeAppointment(visit.id, { date, time: later, expected: { date, time: earlier, status: 'booked' } });
    await cancellation.getByRole('button', { name: 'Cancel appointment' }).click();
    await expect(page.getByRole('alert')).toContainText('This appointment changed. Review the latest schedule');
    await expect(cancellation).toBeHidden();
    await expect(row).toContainText(later);
    expect(clinic.overview().appointments).toEqual([{ ...visit, time: later }]);
    await row.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(cancellation).toContainText(`${later} IST`);
    await cancellation.getByRole('button', { name: 'Cancel appointment' }).click();
    await expect(row.getByText('Cancelled', { exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'Callbacks', exact: true }).click();
    await page.getByLabel('Caller name').fill('TLS Fixture');
    await page.getByLabel('Phone', { exact: true }).fill('0000000042');
    await page.getByRole('button', { name: 'Add callback' }).click();
    await expect(page.getByRole('heading', { name: 'TLS Fixture' })).toBeVisible();
    const [saved] = clinics.get('synthetic-clinic').overview().callbacks;
    expect(saved.callerName).toBe('TLS Fixture');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(signIn).toBeVisible();
    await expect(page.getByText('TLS Fixture')).toHaveCount(0);
    expect((await context.request.get(`${publicOrigin}/api/staff/overview`)).status()).toBe(401);
  } finally {
    await context?.close();
    await stop(tls);
    await stop(server);
    store?.close();
  }
});
