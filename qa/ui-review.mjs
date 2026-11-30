import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { readyVoice } from './demo.mjs';

const origin = new URL(process.env.MEDICALL_BASE_URL || 'http://127.0.0.1:8080');
const stage = process.argv[2] ?? 'final';
if (!['http:', 'https:'].includes(origin.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)) {
  throw new Error('Visual review requires a loopback MEDICALL_BASE_URL.');
}
if (!/^[a-z0-9-]{1,32}$/u.test(stage)) throw new Error('Use a short visual review stage name.');

const output = new URL(`../.cache/ui-review/${stage}/`, import.meta.url);
const routes = [
  ['dashboard', '/', 'region', 'Front desk summary'],
  ['appointments', '/#appointments', 'region', 'Appointment schedule'],
  ['call-history', '/#calls', 'heading', 'Call log'],
  ['callbacks', '/#callbacks', 'heading', 'Follow-up queue'],
  ['clinic-settings', '/#settings', 'heading', 'Frequently asked questions'],
  ['voice-demo', '/#demo', 'textbox', 'Your message'],
];
const views = [['desktop', 1440, 900], ['mobile', 375, 812], ['narrow', 320, 720]];

await mkdir(output, { recursive: true });
const browser = await chromium.launch();
try {
  for (const [view, width, height] of views) {
    const context = await browser.newContext({ baseURL: origin.origin, timezoneId: 'Asia/Kolkata', viewport: { width, height } });
    try {
      await context.route('**/*', (route) => new URL(route.request().url()).origin === origin.origin ? route.continue() : route.abort());
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.name));
      for (const [name, path, role, label] of routes) {
        await page.goto(path);
        await expect(page.getByRole(role, { name: label, exact: true })).toBeVisible();
        if (name === 'voice-demo') await readyVoice(page);
        await page.evaluate(async () => { await document.fonts.ready; });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        const image = fileURLToPath(new URL(`${name}-${view}.png`, output));
        await page.screenshot({ path: image, fullPage: true, animations: 'disabled', caret: 'hide' });
        assert.ok(overflow <= 1, `${name} ${width}px exceeds the viewport by ${overflow}px`);
        assert.deepEqual(errors, [], `${name} ${width}px has an uncaught browser error`);
        console.log(`${name} ${width}px: captured without page overflow`);
      }
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
