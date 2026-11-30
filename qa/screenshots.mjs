import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { openSection, readyVoice } from './demo.mjs';

const baseURL = new URL(process.env.MEDICALL_BASE_URL || 'http://127.0.0.1:8080');
const loopback = ['localhost', '127.0.0.1', '[::1]'];
if (!loopback.includes(baseURL.hostname) || !['http:', 'https:'].includes(baseURL.protocol)) {
  throw new Error('Submission screenshots require a loopback HTTP(S) MEDICALL_BASE_URL.');
}

const outputDir = new URL('../docs/screenshots/', import.meta.url);
const browser = await chromium.launch();

try {
  const page = await browser.newPage({
    baseURL: baseURL.origin,
    timezoneId: 'Asia/Kolkata',
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(10_000);
  await page.route('**/*', (route) => new URL(route.request().url()).origin === baseURL.origin ? route.continue() : route.abort());
  await page.goto('/');

  async function capture(filename) {
    await page.evaluate(async () => { await document.fonts.ready; });
    const path = fileURLToPath(new URL(filename, outputDir));
    await page.screenshot({ path, fullPage: true, animations: 'disabled', caret: 'hide' });
    console.log(`Captured ${path}`);
  }

  await expect(page.getByRole('region', { name: 'Front desk summary' })).toBeVisible();
  await mkdir(outputDir, { recursive: true });
  await capture('dashboard-desktop.png');

  await openSection(page, 'Appointments');
  await expect(page.getByRole('region', { name: 'Appointment schedule' })).toBeVisible();
  await capture('appointments-desktop.png');

  await openSection(page, 'Voice Demo');
  await readyVoice(page);
  await capture('voice-demo-desktop.png');

  await page.setViewportSize({ width: 375, height: 812 });
  await capture('voice-demo-mobile.png');
} finally {
  await browser.close();
}
