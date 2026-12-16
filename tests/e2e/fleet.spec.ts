import { test, expect } from './fixtures/auth.fixture.js';
import { FleetPage } from './pages/FleetPage.js';

test.describe('Fleet Management CRUD & Validation', () => {
  test('creates, edits, cancels retire, confirms retire, and rejects duplicates @smoke @regression', async ({
    adminPage,
  }) => {
    const fleet = new FleetPage(adminPage);
    await fleet.open();

    const suffix = `${Date.now().toString().slice(-6)}`;
    const fleetNumber = `E2E-B-${suffix}`;
    const plate = `GJ01E${suffix}`;

    await fleet.createBus({ fleetNumber, plate, model: 'Tata Starbus E2E', capacity: 44 });

    // Search so E2E bus appears on page 1 despite alphabetical pagination (pageSize=10)
    await fleet.searchInput.fill(fleetNumber);
    const busRow = fleet.row(fleetNumber);
    await expect(busRow).toBeVisible();

    // Edit capacity
    await busRow.getByRole('button', { name: 'Edit' }).click();
    const form = adminPage.locator('form', { hasText: `Edit ${fleetNumber}` });
    await form.locator('input[type="number"]').fill('52');
    await form.getByRole('button', { name: 'Save Bus' }).click();
    await expect(form).toBeHidden();

    // Duplicate fleet number rejected
    await fleet.createBus({ fleetNumber, plate: `GJ01D${suffix}`, model: 'Dup', capacity: 40 });
    await expect(adminPage.locator('form div.text-red-400')).toContainText(
      /unique identifier|already exists/i,
    );
    await adminPage.locator('form button', { hasText: 'Cancel' }).click();

    // Retire confirmation: Cancel keeps ACTIVE, Confirm sets RETIRED
    await busRow.getByRole('button', { name: 'Retire' }).click();
    const dialog = adminPage.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(busRow).toContainText('ACTIVE');

    await busRow.getByRole('button', { name: 'Retire' }).click();
    await adminPage.getByRole('dialog').getByRole('button', { name: 'Retire Bus' }).click();
    await expect(busRow).toContainText('RETIRED');
  });
});
