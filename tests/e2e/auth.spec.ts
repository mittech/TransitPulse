import { test, expect } from '@playwright/test';
import { LoginPage } from './pages/LoginPage.js';
import { BaseShellPage } from './pages/BaseShellPage.js';

test.describe('Authentication UI Flows', () => {
  test('signs in as Admin via UI and signs out cleanly @smoke', async ({ page }) => {
    const loginPage = new LoginPage(page);
    await loginPage.goto();
    await loginPage.login('admin@transitpulse.local', 'Admin@Transit2026!');

    const shell = new BaseShellPage(page);
    await expect(shell.signOutButton).toBeVisible();
    await expect(shell.roleBadge).toHaveText('ADMIN');
    await shell.ensureNavVisible();
    await expect(shell.navButton('Audit Logs')).toBeVisible();
    await shell.closeMobileNavIfOpen();
    await shell.goTo('Trip History');
    await expect(page).toHaveURL(/\/trips$/);

    await shell.signOut();
    await expect(loginPage.heading).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
  });

  test('displays error on invalid password or unknown email @negative', async ({
    page,
  }, testInfo) => {
    // Run negative credential flood only on Chromium to stay well below authLoginLimiter (20/15m per ip:email)
    test.skip(testInfo.project.name !== 'chromium', 'Covered via chromium + auth.api.spec.ts');
    const loginPage = new LoginPage(page);
    await loginPage.goto();

    await loginPage.login('admin@transitpulse.local', 'WrongPassword123!');
    await expect(loginPage.errorAlert).toContainText(/invalid email or password/i);

    await loginPage.login(`unknown-${Date.now()}@transitpulse.local`, 'WrongPassword123!');
    await expect(loginPage.errorAlert).toContainText(/invalid email or password/i);
  });

  test('preserves authenticated session across browser reload (verifies BUG-001) @regression', async ({
    page,
  }) => {
    const loginPage = new LoginPage(page);
    await loginPage.goto();
    await loginPage.login('operator@transitpulse.local', 'Operator@Transit2026!');

    const shell = new BaseShellPage(page);
    await expect(shell.signOutButton).toBeVisible();

    await page.reload();
    await expect(shell.signOutButton).toBeVisible({ timeout: 5_000 });
  });
});
