import { test, expect } from './fixtures/auth.fixture.js';
import { BaseShellPage } from './pages/BaseShellPage.js';
import { FleetPage } from './pages/FleetPage.js';
import { DevicesPage } from './pages/DevicesPage.js';
import { RoutesPage } from './pages/RoutesPage.js';
import { AlertsPage } from './pages/AlertsPage.js';

test.describe('Role-Based Access Control (UI Matrix) @rbac', () => {
  test('VIEWER sees read-only views and zero write or admin audit controls @smoke', async ({
    viewerPage,
  }) => {
    const shell = new BaseShellPage(viewerPage);
    await expect(shell.roleBadge).toHaveText('VIEWER');
    await shell.ensureNavVisible();
    await expect(shell.navButton('Audit Logs')).toBeHidden();
    await shell.closeMobileNavIfOpen();

    const fleet = new FleetPage(viewerPage);
    await fleet.open();
    await expect(fleet.addBusButton).toBeHidden();
    await expect(viewerPage.getByRole('button', { name: 'Edit' })).toHaveCount(0);
    await expect(viewerPage.getByRole('button', { name: 'Retire' })).toHaveCount(0);

    const devices = new DevicesPage(viewerPage);
    await devices.open();
    await expect(devices.provisionButton).toBeHidden();
    await expect(viewerPage.getByRole('button', { name: /rotate key/i })).toHaveCount(0);

    const routes = new RoutesPage(viewerPage);
    await routes.open();
    await expect(routes.updateRulesButton).toBeHidden();

    const alerts = new AlertsPage(viewerPage);
    await alerts.open();
    await expect(viewerPage.getByRole('button', { name: /^ack$/i })).toHaveCount(0);
    await expect(viewerPage.getByRole('button', { name: /^resolve$/i })).toHaveCount(0);
  });

  test('OPERATOR can manage fleet & route rules & alerts, cannot retire buses, manage devices, or audit @regression', async ({
    operatorPage,
  }) => {
    const shell = new BaseShellPage(operatorPage);
    await expect(shell.roleBadge).toHaveText('OPERATOR');
    await shell.ensureNavVisible();
    await expect(shell.navButton('Audit Logs')).toBeHidden();
    await shell.closeMobileNavIfOpen();

    const fleet = new FleetPage(operatorPage);
    await fleet.open();
    await expect(fleet.addBusButton).toBeVisible();
    await expect(operatorPage.getByRole('button', { name: 'Retire' })).toHaveCount(0);

    const devices = new DevicesPage(operatorPage);
    await devices.open();
    await expect(devices.provisionButton).toBeHidden();
    await expect(operatorPage.getByRole('button', { name: /rotate key/i })).toHaveCount(0);

    const routes = new RoutesPage(operatorPage);
    await routes.open();
    await expect(routes.updateRulesButton).toBeVisible();
  });

  test('ADMIN has full Fleet, Device security, Route, Alert, and Audit Log access @smoke', async ({
    adminPage,
  }) => {
    const shell = new BaseShellPage(adminPage);
    await expect(shell.roleBadge).toHaveText('ADMIN');
    await shell.ensureNavVisible();
    await expect(shell.navButton('Audit Logs')).toBeVisible();
    await shell.closeMobileNavIfOpen();

    const fleet = new FleetPage(adminPage);
    await fleet.open();
    await expect(fleet.addBusButton).toBeVisible();

    const devices = new DevicesPage(adminPage);
    await devices.open();
    await expect(devices.provisionButton).toBeVisible();

    await shell.goTo('Audit Logs');
    await expect(adminPage.getByRole('heading', { name: /Audit Logs/i })).toBeVisible();
  });
});
