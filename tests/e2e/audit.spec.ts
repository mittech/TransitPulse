import { test, expect } from './fixtures/auth.fixture.js';
import { AuditLogsPage } from './pages/AuditLogsPage.js';

test.describe('Security & Mutation Audit Logs', () => {
  test('renders audit trail, supports action/resource filters, and redacts secrets @smoke @regression', async ({
    adminPage,
  }) => {
    const audit = new AuditLogsPage(adminPage);
    await audit.open();

    await expect(adminPage.locator('tbody tr').first()).toBeVisible();

    await audit.resourceSelect.selectOption('auth');
    await audit.actionInput.fill('AUTH_LOGIN_SUCCESS');
    await expect(audit.row('AUTH_LOGIN_SUCCESS')).toBeVisible();

    // Open details drawer/modal if row clickable and ensure no raw passwords or device keys appear
    await audit.actionInput.fill('');
    await audit.resourceSelect.selectOption('');
    await expect(adminPage.locator('body')).not.toContainText('Admin@Transit2026!');
  });
});
