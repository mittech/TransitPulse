import { test, expect } from './fixtures/auth.fixture.js';
import { RoutesPage } from './pages/RoutesPage.js';

test.describe('Routes & Stops Corridor Rules', () => {
  test('renders corridors, numbered stops, and buffer visualization @smoke', async ({
    viewerPage,
  }) => {
    const routes = new RoutesPage(viewerPage);
    await routes.open();

    await routes.routeCard('TP-102').click();
    await expect(viewerPage.getByText('Ashram Heritage Corridor')).toBeVisible();
    const stopList = viewerPage.locator('ol');
    await expect(stopList.getByText('START', { exact: true })).toBeVisible();
    await expect(stopList.getByText('END', { exact: true })).toBeVisible();

    await expect(routes.bufferCheckbox).toBeChecked();
    await routes.bufferCheckbox.uncheck();
    await expect(routes.bufferCheckbox).not.toBeChecked();
    await routes.bufferCheckbox.check();
  });

  test('validates speed/deviation rule bounds and saves updates cleanly @regression', async ({
    operatorPage,
  }) => {
    const routes = new RoutesPage(operatorPage);
    await routes.open();

    await routes.routeCard('TP-102').click();
    const form = operatorPage.locator('form', { has: routes.updateRulesButton });
    const inputs = form.locator('input[type="number"]');
    const originalSpeed = await inputs.nth(0).inputValue();

    // Invalid out-of-bounds speed blocked client-side (avoid browser native max=140 block by testing server or client message via min/max attributes)
    await expect(inputs.nth(0)).toHaveAttribute('min', '10');
    await expect(inputs.nth(0)).toHaveAttribute('max', '140');
    await expect(inputs.nth(1)).toHaveAttribute('min', '20');
    await expect(inputs.nth(1)).toHaveAttribute('max', '2000');

    // Update valid value and revert
    const nextSpeed = originalSpeed === '55' ? '56' : '55';
    await inputs.nth(0).fill(nextSpeed);
    await routes.updateRulesButton.click();
    await expect(form.getByText('Spatial rule thresholds updated.')).toBeVisible();

    await inputs.nth(0).fill(originalSpeed);
    await routes.updateRulesButton.click();
    await expect(form.getByText('Spatial rule thresholds updated.')).toBeVisible();
  });
});
