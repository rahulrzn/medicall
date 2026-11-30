import { expect, test } from '@playwright/test';
import { overview } from './demo.mjs';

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
