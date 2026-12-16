import { test, expect } from './fixtures/auth.fixture.js';
import { OverviewPage } from './pages/OverviewPage.js';

test.describe('Overview Dashboard', () => {
  test('renders KPI totals, health distribution, trend chart, and 5 corridors @smoke', async ({
    viewerPage,
  }) => {
    const overview = new OverviewPage(viewerPage);
    await overview.open();

    await expect
      .poll(async () => Number((await overview.kpiCardValue('Total Fleet').innerText()).trim()), {
        timeout: 10_000,
      })
      .toBeGreaterThanOrEqual(20);

    await expect(viewerPage.getByText('Fleet Health Distribution')).toBeVisible();
    await expect(viewerPage.getByText('Stored Telemetry Speed & Incident Trend')).toBeVisible();

    for (const code of ['TP-101', 'TP-102', 'TP-103', 'TP-104', 'TP-105']) {
      await expect(overview.corridorRow(code)).toBeVisible();
    }
  });

  test('Open Full Live Tracking link transitions to Live Tracking view @regression', async ({
    viewerPage,
  }) => {
    const overview = new OverviewPage(viewerPage);
    await overview.open();
    await overview.openLiveLink.click();
    await expect(viewerPage.getByLabel('Ahmedabad simulated transit live map')).toBeVisible();
  });
});
