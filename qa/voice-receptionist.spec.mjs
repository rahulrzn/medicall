import { expect, test } from '@playwright/test';
import { openStore } from '../server/data.mjs';
import { createApp } from '../server/http.mjs';

test('local voice gives setup instructions without disabling the dashboard', async ({ page }) => {
  const store = openStore(':memory:');
  const server = createApp({ store });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    await page.goto(`${origin}/#voice`);
    await expect(page.getByRole('heading', { name: 'Voice receptionist', level: 1 })).toBeVisible();
    await expect(page.getByText(/local voice is not configured/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    await page.goto(`${origin}/#demo`);
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
});
