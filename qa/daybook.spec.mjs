import { expect, test } from '@playwright/test';
import { findSlot, overview, readyVoice, voiceControls } from './demo.mjs';

test('the guided booking keeps keyboard focus at the results of a delayed slot lookup', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/#demo');
  await readyVoice(page);
  const { doctors } = await overview(page);
  const { doctor, date, time } = await findSlot(page, doctors);
  const guide = page.getByRole('complementary', { name: 'Try the guided demo' });
  await guide.getByRole('button', { name: 'Book a demo appointment', exact: true }).press('Enter');
  await guide.getByRole('button', { name: doctor.name, exact: true }).press('Enter');

  const address = '**/api/availability?*';
  const lookup = Promise.withResolvers();
  await page.route(address, async (route) => {
    await lookup.promise;
    await route.continue();
  });
  try {
    const { message } = voiceControls(page);
    await message.fill(date);
    await message.press('Enter');
    const cancel = guide.getByRole('button', { name: 'Cancel lookup', exact: true });
    await expect(cancel).toBeVisible();
    await cancel.focus();
    await expect(cancel).toBeFocused();
  } finally {
    lookup.resolve();
  }

  await expect(guide.getByRole('heading', { name: 'Choose an available time', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(guide.getByRole('button', { name: time, exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(guide.getByRole('heading', { name: 'Use a fictional name', exact: true })).toBeVisible();
});

test('appointment navigation keeps keyboard focus while clinic data loads', async ({ page }) => {
  await page.goto('/#demo');
  await readyVoice(page);
  const overviewLoad = Promise.withResolvers();
  await page.route('**/api/overview', async (route) => {
    await overviewLoad.promise;
    await route.continue();
  });
  const main = page.getByRole('main');
  const heading = main.getByRole('heading', { level: 1, name: 'Appointments', exact: true });
  try {
    await page.getByRole('navigation').getByRole('link', { name: 'Appointments', exact: true }).press('Enter');
    await expect(main.getByText('Loading clinic data…', { exact: true })).toBeVisible();
    await expect(heading).toBeFocused();
  } finally {
    overviewLoad.resolve();
  }
  const create = main.getByRole('button', { name: 'New appointment', exact: true });
  await expect(create).toBeVisible();
  await expect(heading).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(create).toBeFocused();
});

test('call history explains clinic questions, staff requests and saved bookings', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Recent calls' }).getByText(/Clinic question/u)).toBeVisible();
  await page.getByRole('navigation').getByRole('link', { name: 'Call History', exact: true }).click();
  const main = page.getByRole('main');
  const clinicQuestion = main.getByRole('listitem').filter({ hasText: 'Ravi Demo' });
  await expect(clinicQuestion.getByText('Clinic question', { exact: true })).toBeVisible();
  await expect(clinicQuestion.getByText('Clinic question answered', { exact: true })).toBeVisible();
  const staffRequest = main.getByRole('listitem').filter({ hasText: 'Maya Demo' });
  await expect(staffRequest.getByText('Staff request', { exact: true })).toBeVisible();
  await expect(staffRequest.getByRole('link', { name: 'Callback: Pending' })).toHaveAttribute('href', '#callbacks');
  await expect(main.getByRole('listitem').filter({ hasText: 'Nila Demo' }).getByText('Appointment booked', { exact: true })).toBeVisible();
});

test('the daybook keeps the schedule before the demo and routes staff to pending follow-ups', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  const main = page.getByRole('main');
  const schedule = main.getByRole('region', { name: 'Upcoming appointments' });
  const receptionist = main.getByRole('region', { name: 'Voice receptionist' });
  await expect(schedule).toBeVisible();
  expect((await schedule.boundingBox()).y).toBeLessThan((await receptionist.boundingBox()).y);
  await expect(receptionist.getByText(/does not connect to a phone line/i)).toBeVisible();

  const { calls, callbacks } = await overview(page);
  const pendingCount = callbacks.filter(({ status }) => status === 'pending').length;
  const summary = main.getByRole('region', { name: 'Front desk summary' });
  await expect(summary.getByRole('link', { name: `${calls.length} Calls recorded` })).toBeVisible();
  const pending = summary.getByRole('link', { name: `${pendingCount} Pending callbacks` });
  await pending.focus();
  await page.keyboard.press('Enter');
  await expect(main.getByRole('heading', { name: 'Callbacks', exact: true })).toBeFocused();
  await expect(main.getByRole('heading', { name: 'Follow-up queue', exact: true })).toBeVisible();

  await page.goBack();
  await receptionist.getByRole('link', { name: 'Open Voice Demo', exact: true }).click();
  await expect(main.getByRole('textbox', { name: 'Your message' })).toBeVisible();
});

test('staff can combine patient search, clinic dates, doctor and appointment status', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/#appointments');
  const schedule = page.getByRole('region', { name: 'Appointment schedule' });
  const search = schedule.getByRole('searchbox', { name: 'Search appointments' });
  await expect(search).toBeEditable();
  const { appointments } = await overview(page);
  const [sample] = appointments.filter(({ status }) => status === 'booked');
  expect(sample).toBeDefined();
  const doctor = schedule.getByRole('combobox', { name: 'Schedule doctor' });
  const range = schedule.getByRole('combobox', { name: 'Date range' });
  const status = schedule.getByRole('combobox', { name: 'Appointment status' });
  const records = schedule.getByRole('listitem');
  await expect(records).toHaveCount(appointments.length);
  await doctor.selectOption(sample.doctorId);
  await status.selectOption('booked');
  await range.selectOption('week');
  await search.fill(sample.patientName.toLowerCase());
  await expect(records).toHaveCount(1);
  await expect(records).toContainText(sample.patientName);
  await search.fill(sample.phone.slice(-4));
  await expect(records).toContainText(sample.patientName);
  await search.fill('No matching demo record');
  await expect(schedule.getByText('No matching appointments', { exact: true })).toBeVisible();
  await schedule.getByRole('button', { name: 'Clear filters' }).click();
  await expect(search).toBeFocused();
  await expect(records).toHaveCount(appointments.length);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
});
