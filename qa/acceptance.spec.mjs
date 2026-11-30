import { expect, test } from '@playwright/test';
import {
  demoName, demoPhone, findSlot, navItem, openSection, overview, readyVoice,
  recordFor, sendVoice, voiceControls,
} from './demo.mjs';

const sections = [
  ['Dashboard', 'region', 'Front desk summary'],
  ['Appointments', 'region', 'Appointment schedule'],
  ['Call History', 'heading', 'Call log'],
  ['Callbacks', 'heading', 'Follow-up queue'],
  ['Clinic Settings', 'heading', 'Frequently asked questions'],
  ['Voice Demo', 'textbox', 'Your message'],
];

test('voice fallback discloses privacy limits and answers a clinic FAQ', async ({ page }) => {
  await page.goto('/#demo');
  await readyVoice(page);
  const voice = page.getByRole('region', { name: 'Talk to the receptionist' });
  await expect(voice.getByText(/\b(?:text fallback|text[- ]only)\b/i).first(),
    'The text fallback is explicit').toBeVisible();
  await expect(voice.getByText(/synthetic (?:data|information) only/i).first()).toBeVisible();
  await expect(voice.getByText(/\bmedicall server\b.*\bno recordings\b.*\btranscript\b/),
    'The caller sees what medicall does not store').toBeVisible();
  await expect(voice.getByText(/(?:browser|vendor).{0,50}(?:may|can) process (?:microphone )?audio/i),
    'The caller sees the separate browser audio disclosure').toBeVisible();

  const { clinic, calls: before } = await overview(page);
  const hours = clinic.faqs?.find(({ id }) => id === 'hours')?.answer ?? clinic.hours;
  expect(typeof hours, 'The demo directory has an hours answer').toBe('string');
  expect(hours.trim()).not.toBe('');
  await sendVoice(page, 'What are the clinic hours?', hours);
  await expect.poll(async () => {
    const { calls } = await overview(page);
    return calls.filter((call) => call.intent === 'faq' && call.outcome === 'faq_answered' &&
      !before.some(({ id }) => id === call.id)).length;
  }, { message: 'The FAQ answer is logged as a new call' }).toBe(1);
});

test('a voice booking persists the selected IST slot and appears in staff views', async ({ page }) => {
  await page.goto('/');
  await openSection(page, 'Voice Demo');
  await readyVoice(page);
  const { doctors } = await overview(page);
  const { doctor, date, time } = await findSlot(page, doctors);
  const patientName = demoName('Patient');

  await sendVoice(page, 'Book an appointment', /which doctor/i);
  await sendVoice(page, doctor.name, /what date/i);
  await sendVoice(page, date, /which of these times/i);
  await sendVoice(page, time, /what fictional name/i);
  await sendVoice(page, patientName, /what demo phone number/i);
  await sendVoice(page, demoPhone, /review your demo booking/i);
  const review = page.getByText(/review your demo booking/i);
  await expect(review).toContainText(doctor.name);
  await expect(review).toContainText(`${time} IST`);
  await expect(review).toContainText(patientName);
  expect((await overview(page)).appointments.some((item) => item.patientName === patientName),
    'Reviewing is not the same as booking').toBe(false);
  await sendVoice(page, 'Confirm booking', /demo booking saved/i);

  const { appointments, calls } = await overview(page);
  expect(appointments.filter((item) => item.patientName === patientName)).toEqual([
    expect.objectContaining({ doctorId: doctor.id, date, time, patientName, phone: demoPhone, status: 'booked' }),
  ]);
  expect(calls.filter((item) => item.callerName === patientName && item.intent === 'booking')).toEqual([
    expect.objectContaining({ outcome: 'booked' }),
  ]);

  await openSection(page, 'Dashboard');
  for (const heading of ['Upcoming appointments', 'Recent calls']) {
    const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: heading, exact: true }) });
    await expect(panel.getByText(patientName, { exact: true })).toBeVisible();
  }

  await openSection(page, 'Appointments');
  const appointment = recordFor(page, patientName);
  await expect(appointment).toBeVisible();
  await expect(appointment.getByText(doctor.name, { exact: false })).toBeVisible();
  await expect(appointment.getByText(new RegExp(`\\b${time}\\b`)).first()).toBeVisible();

  await openSection(page, 'Call History');
  const call = recordFor(page, patientName);
  await expect(call.getByText(/^booking$/i)).toBeVisible();
  await expect(call.getByText(/^(?:appointment )?booked$/i)).toBeVisible();
});

test('a staff request discloses no live handoff and can be marked complete', async ({ page }) => {
  await page.goto('/#demo');
  await readyVoice(page);
  const callerName = demoName('Caller');

  await sendVoice(page, 'I want to talk to human staff', /no live transfer|nobody will call/i);
  await sendVoice(page, callerName, /what demo phone number/i);
  await sendVoice(page, demoPhone, /review your demo callback/i);
  expect((await overview(page)).callbacks.some((item) => item.callerName === callerName),
    'Reviewing is not the same as queuing a callback').toBe(false);
  await sendVoice(page, 'Confirm callback', /no one will call|nobody will call/i);
  await expect(page.getByText(/demo callback (?:request )?saved/i)).toBeVisible();

  const { callbacks, calls } = await overview(page);
  const matches = callbacks.filter((item) => item.callerName === callerName);
  expect(matches).toEqual([expect.objectContaining({ reason: 'staff', status: 'pending' })]);
  const [callback] = matches;
  expect(calls).toContainEqual(expect.objectContaining({ intent: 'staff', outcome: 'callback_queued', callbackId: callback.id }));

  await openSection(page, 'Dashboard');
  await openSection(page, 'Callbacks');
  const entry = recordFor(page, callerName);
  await expect(entry.getByText(/^pending$/i)).toBeVisible();
  const complete = entry.getByRole('button', { name: /^(?:mark (?:as )?)?complete(?:d)?$/i });
  await complete.click();
  await expect(entry.getByText(/^completed$/i)).toBeVisible();
  await expect(complete).toBeHidden();

  await page.reload();
  await expect(entry.getByText(/^completed$/i)).toBeVisible();
  expect((await overview(page)).callbacks.find(({ id }) => id === callback.id)?.status).toBe('completed');
});

test('simulated urgent symptoms stop the conversation without scheduling or promising a callback', async ({ page }) => {
  await page.goto('/#demo');
  await readyVoice(page);
  const before = await overview(page);
  await page.getByRole('button', { name: 'Try an emergency example', exact: true }).click();
  const conversation = page.getByRole('log', { name: /demo conversation/i });
  await expect(conversation.getByText(/contact your local emergency services now/i)).toBeVisible();
  await expect(voiceControls(page).message).toBeDisabled();
  await expect(voiceControls(page).send).toBeDisabled();
  await expect.poll(async () => (await overview(page)).calls.length).toBe(before.calls.length + 1);
  const after = await overview(page);
  expect(after.appointments).toEqual(before.appointments);
  expect(after.callbacks).toEqual(before.callbacks);
  expect(after.calls).toContainEqual(expect.objectContaining({ intent: 'safety', outcome: 'safety_redirect' }));
  await page.getByRole('button', { name: 'Start over', exact: true }).click();
  await expect(voiceControls(page).message).toBeEditable();
});

async function assertNoHorizontalOverflow(page, surface) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), {
    message: `${surface} fits horizontally`,
  }).toBeLessThanOrEqual(1);
}

async function assertInWidth(locator, width, label) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  expect(box, `${label} has a visible box`).not.toBeNull();
  expect(box.x, `${label} left edge`).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width, `${label} right edge`).toBeLessThanOrEqual(width + 1);
}

for (const { width, height } of [{ width: 375, height: 812 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
  test(`staff navigation and voice controls fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    for (const [section, role, contentName] of sections) {
      const item = await navItem(page, section);
      await assertInWidth(item, width, section);
      await item.click();
      await expect(page.getByRole('heading', { name: section, exact: true, level: 1 })).toBeVisible();
      await expect(page.getByRole(role, { name: contentName, exact: true })).toBeVisible();
      await assertNoHorizontalOverflow(page, section);
    }

    await readyVoice(page);
    const { message, send } = voiceControls(page);
    await assertInWidth(message, width, 'Your message');
    await assertInWidth(send, width, 'Send');
    await assertNoHorizontalOverflow(page, 'Voice Demo');
  });
}
