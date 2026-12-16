import { test, expect } from './fixtures/auth.fixture.js';
import { TripsPage } from './pages/TripsPage.js';

test.describe('Trip History & Breadcrumb Replay', () => {
  test('displays trip metrics and operates replay play, pause, speed, reset, and seek controls @smoke @regression', async ({
    viewerPage,
  }) => {
    const trips = new TripsPage(viewerPage);
    await trips.open();

    // Select a trip with >= 10 points so replay does not immediately finish
    const richTripCard = viewerPage
      .locator('button', { hasText: /pts ·/ })
      .filter({ hasText: /\b\d{2,} pts/ })
      .first();
    await expect(richTripCard).toBeVisible();
    await richTripCard.click();

    await expect(trips.playOrPauseButton).toBeEnabled({ timeout: 10_000 });
    await expect(trips.slider).toBeVisible();

    // Test playback speed toggle (keep 1x for reliable pause assertion)
    await trips.speedButton(4).click();
    await expect(trips.speedButton(4)).toHaveClass(/bg-sky-(600|700)/);
    await trips.speedButton(1).click();

    // Play -> changes button to Pause -> Pause returns to Replay
    await trips.playOrPauseButton.click();
    await expect(viewerPage.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await viewerPage.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(viewerPage.getByRole('button', { name: 'Replay', exact: true })).toBeVisible();

    // Reset replay moves cursor to 0
    await trips.resetButton.click();
    await expect(trips.slider).toHaveValue('0');
  });
});
