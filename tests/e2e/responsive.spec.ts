import { test, expect } from './fixtures/auth.fixture.js';
import { OverviewPage } from './pages/OverviewPage.js';
import { LiveTrackingPage } from './pages/LiveTrackingPage.js';

test.describe('Responsive Layout & Visual Smoke @regression', () => {
  test('main pages render without horizontal page overflow on desktop & capture visual baselines', async ({
    adminPage,
  }, testInfo) => {
    const overview = new OverviewPage(adminPage);
    await overview.open();

    const docOverflow = await adminPage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(docOverflow).toBe(false);

    await adminPage.screenshot({
      path: `tests/e2e/visual-snapshots/${testInfo.project.name}-overview.png`,
      fullPage: false,
    });

    const live = new LiveTrackingPage(adminPage);
    await live.open();

    // Verify map occupies reasonable usable width (accounts for right rail on xl viewports, flags BUG-003 on narrow screens)
    const mapBox = await live.mapContainer.boundingBox();
    const viewport = adminPage.viewportSize()!;
    expect(mapBox).not.toBeNull();
    const minRatio = viewport.width >= 1280 ? 0.55 : 0.72;
    expect(
      mapBox!.width / viewport.width,
      `BUG-003: map width ${mapBox!.width}px on ${viewport.width}px viewport is squeezed by uncollapsed sidebar`,
    ).toBeGreaterThanOrEqual(minRatio);
  });
});
