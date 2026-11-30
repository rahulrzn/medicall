import { expect, test } from '@playwright/test';
import { demoName, demoPhone, findSlot, openSection, overview, readyVoice, recordFor, sendVoice } from './demo.mjs';

async function chooseSlot(panel, { date, time }) {
  await panel.getByLabel('Date', { exact: true }).fill(date);
  const slots = panel.getByRole('group', { name: /available slots.*IST/i });
  await slots.getByRole('radio', { name: time, exact: true }).check();
}

function dateTime({ date, time }) {
  return `${date}T${time}+05:30`;
}

async function openTimes(page, { doctor, date }) {
  const response = await page.request.get('/api/availability', { params: { doctorId: doctor.id, date } });
  await expect(response).toBeOK();
  return (await response.json()).slots;
}

test('staff can book, reschedule, and cancel a visit while availability follows the changes', async ({ page }) => {
  await page.goto('/');
  await openSection(page, 'Appointments');
  const booking = page.getByRole('region', { name: 'Find a slot', exact: true });
  const doctorField = booking.getByRole('combobox', { name: 'Doctor', exact: true });
  await expect(doctorField).toBeEnabled();
  const { doctors } = await overview(page);
  const original = await findSlot(page, doctors);
  const patientName = demoName('Staff');

  await page.getByRole('button', { name: 'New appointment', exact: true }).click();
  await doctorField.selectOption(original.doctor.id);
  await chooseSlot(booking, original);
  await booking.getByLabel('Patient name', { exact: true }).fill(patientName);
  await booking.getByLabel('Phone', { exact: true }).fill(demoPhone);
  await booking.getByRole('button', { name: 'Book appointment', exact: true }).click();

  const appointment = recordFor(page, patientName);
  await expect(appointment.getByText(/^booked$/i)).toBeVisible();
  await expect(appointment.locator('time')).toHaveAttribute('datetime', dateTime(original));
  const created = (await overview(page)).appointments.find((item) => item.patientName === patientName);
  expect(created).toMatchObject({
    id: expect.any(String), doctorId: original.doctor.id, date: original.date, time: original.time,
    patientName, phone: demoPhone, status: 'booked',
  });
  expect(await openTimes(page, original)).not.toContain(original.time);

  await openSection(page, 'Dashboard');
  await expect(page.getByRole('heading', { name: 'Upcoming appointments', exact: true })).toBeVisible();
  const dashboardVisit = recordFor(page, patientName);
  await expect(dashboardVisit.getByText(original.time, { exact: true })).toBeVisible();
  await openSection(page, 'Appointments');

  const moved = await findSlot(page, [original.doctor]);
  expect(dateTime(moved)).not.toBe(dateTime(original));
  await appointment.getByRole('button', { name: 'Reschedule', exact: true }).click();
  const reschedule = page.getByRole('dialog', { name: 'Reschedule appointment', exact: true });
  await chooseSlot(reschedule, moved);
  await reschedule.getByRole('button', { name: 'Save new time', exact: true }).click();
  await expect(reschedule).toBeHidden();
  await expect(appointment.locator('time')).toHaveAttribute('datetime', dateTime(moved));
  expect(await openTimes(page, original)).toContain(original.time);
  expect(await openTimes(page, moved)).not.toContain(moved.time);

  await appointment.getByRole('button', { name: 'Cancel', exact: true }).click();
  const cancellation = page.getByRole('dialog', { name: 'Cancel appointment', exact: true });
  await cancellation.getByRole('button', { name: 'Cancel appointment', exact: true }).click();
  await expect(cancellation).toBeHidden();
  await expect(appointment.getByText(/^cancelled$/i)).toBeVisible();
  await expect(appointment.getByRole('button', { name: 'Reschedule', exact: true })).toBeHidden();
  expect(await openTimes(page, moved)).toContain(moved.time);

  await page.reload();
  await expect(appointment.getByText(/^cancelled$/i)).toBeVisible();
  await expect(appointment.locator('time')).toHaveAttribute('datetime', dateTime(moved));
  expect((await overview(page)).appointments.filter((item) => item.patientName === patientName)).toEqual([
    expect.objectContaining({ id: created.id, date: moved.date, time: moved.time, status: 'cancelled' }),
  ]);
});

test('returning to an open staff tab refreshes callbacks saved in another tab', async ({ page, context }) => {
  await page.goto('/#callbacks');
  await expect(page.getByRole('heading', { name: 'Follow-up queue' })).toBeVisible();
  const caller = demoName('Refresh');
  const voiceTab = await context.newPage();
  await voiceTab.goto('/#demo');
  await readyVoice(voiceTab);
  await sendVoice(voiceTab, 'Request a callback', /what fictional name/i);
  await sendVoice(voiceTab, caller, /what demo phone number/i);
  await sendVoice(voiceTab, demoPhone, /review your demo callback/i);
  await sendVoice(voiceTab, 'Confirm callback', /demo callback request saved/i);

  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(recordFor(page, caller)).toBeVisible();
});
