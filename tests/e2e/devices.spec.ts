import { test, expect } from './fixtures/auth.fixture.js';
import { DevicesPage } from './pages/DevicesPage.js';

test.describe('GPS Device Registry & Credential Lifecycle', () => {
  test('provisions device with one-time key reveal, suspends, activates, and rotates key @smoke @regression', async ({
    adminPage,
  }) => {
    const devices = new DevicesPage(adminPage);
    await devices.open();

    const deviceUid = `E2E-DEV-${Date.now().toString().slice(-7)}`;
    const rawKey = await devices.provisionDevice(deviceUid);
    expect(rawKey).toMatch(/^tp_dev_/);

    await adminPage.getByRole('button', { name: 'I Have Stored It' }).click();

    await devices.searchInput.fill(deviceUid);
    const row = devices.row(deviceUid);
    await expect(row).toBeVisible();
    await expect(row).not.toContainText(rawKey);
    await expect(row).toContainText(rawKey.slice(0, 12));

    // Rotate Key reveals new key once
    await row.getByRole('button', { name: /rotate key/i }).click();
    await adminPage.getByRole('dialog').getByRole('button', { name: 'Rotate Key' }).click();
    const rotatedModal = adminPage.locator('div.fixed', { hasText: 'One-Time Device Credential' });
    await expect(rotatedModal).toBeVisible();
    await adminPage.getByRole('button', { name: 'I Have Stored It' }).click();

    // Suspend -> SUSPENDED -> Activate -> ACTIVE
    await row.getByRole('button', { name: 'Suspend' }).click();
    await adminPage.getByRole('dialog').getByRole('button', { name: 'Suspend Device' }).click();
    await expect(row).toContainText('SUSPENDED');

    await row.getByRole('button', { name: 'Activate' }).click();
    await adminPage.getByRole('dialog').getByRole('button', { name: 'Activate Device' }).click();
    await expect(row).toContainText('ACTIVE');

    // Leave suspended so test device does not stay active
    await row.getByRole('button', { name: 'Suspend' }).click();
    await adminPage.getByRole('dialog').getByRole('button', { name: 'Suspend Device' }).click();
  });
});
