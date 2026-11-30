import { randomBytes } from 'node:crypto';
import { expect } from '@playwright/test';

export const demoPhone = '0000000042';

export async function navItem(page, name) {
  const options = { name, exact: true };
  const item = page.getByRole('link', options).or(page.getByRole('button', options)).first();
  if (!(await item.isVisible())) {
    const menu = page.getByRole('button', { name: /^(?:(?:open|show|toggle) (?:the )?)?(?:menu|navigation)$/i });
    if (await menu.isVisible()) await menu.click();
  }
  await expect(item, `${name} navigation is available`).toBeVisible();
  return item;
}

export async function openSection(page, name) {
  await (await navItem(page, name)).click();
  await expect(page.getByRole('heading', { name, level: 1, exact: true })).toBeVisible();
}

export function voiceControls(page) {
  return {
    message: page.getByRole('textbox', { name: 'Your message', exact: true }),
    send: page.getByRole('button', { name: 'Send', exact: true }),
  };
}

export async function readyVoice(page) {
  const { message, send } = voiceControls(page);
  await expect(page).toHaveURL(/\/#demo$/);
  await expect(message).toBeEditable();
  await expect(send).toBeVisible();
  await expect(page.getByText(/loading the demo clinic directory|demo clinic directory is temporarily unavailable/i),
    'The clinic directory is ready to answer demo questions').toBeHidden();
}

export async function sendVoice(page, text, expectedReply) {
  const { message, send } = voiceControls(page);
  const replies = page.getByRole('log', { name: /demo conversation/i }).getByText(expectedReply).and(page.locator(':visible'));
  const before = await replies.count();
  await message.fill(text);
  await send.click();
  await expect.poll(() => replies.count(), { message: `Voice Demo replies with ${expectedReply}` }).toBeGreaterThan(before);
}

export function demoName(kind) {
  const suffix = Array.from(randomBytes(6), (value) => String.fromCharCode(97 + (value % 26))).join('');
  return `Demo ${kind}${suffix}`;
}

export function recordFor(page, name) {
  return page.getByRole('listitem').or(page.getByRole('row')).or(page.getByRole('article'))
    .filter({ has: page.getByText(name, { exact: true }) });
}

async function readApi(page, path, params) {
  const response = await page.request.get(path, { params, timeout: 5_000 });
  await expect(response, `GET ${path} succeeds in the browser's session`).toBeOK();
  return response.json();
}

export function overview(page) {
  return readApi(page, '/api/overview');
}

export async function findSlot(page, doctors) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const { year, month, day } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const dateCursor = new Date(`${year}-${month}-${day}T00:00:00Z`);
  expect(doctors.length, 'Demo clinic has doctors to book').toBeGreaterThan(0);

  for (let offset = 1; offset <= 14; offset += 1) {
    dateCursor.setUTCDate(dateCursor.getUTCDate() + 1);
    const date = dateCursor.toISOString().slice(0, 10);
    for (const doctor of doctors) {
      const { slots } = await readApi(page, '/api/availability', { doctorId: String(doctor.id), date });
      expect(Array.isArray(slots), `Availability returns slots for ${doctor.name} on ${date}`).toBe(true);
      const time = slots.find((slot) => typeof slot === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(slot));
      if (time) return { doctor, date, time };
    }
  }
  throw new Error('No bookable HH:mm slot found for any doctor in the next 14 IST days');
}
