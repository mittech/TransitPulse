import { expect, type Locator, type Page } from '@playwright/test';
import { BaseShellPage } from './BaseShellPage.js';

export class TripsPage extends BaseShellPage {
  readonly heading: Locator;
  readonly refreshButton: Locator;
  readonly playOrPauseButton: Locator;
  readonly resetButton: Locator;
  readonly slider: Locator;
  readonly summaryMetrics: Locator;
  readonly telemetryReadout: Locator;

  constructor(page: Page) {
    super(page);
    this.heading = page.getByRole('heading', { name: /Trip History/i });
    this.refreshButton = page.getByRole('button', { name: 'Refresh trips' });
    this.playOrPauseButton = page.getByRole('button', { name: /^(Replay|Pause)$/ });
    this.resetButton = page.getByTitle('Reset replay');
    this.slider = page.locator('input[type="range"]');
    this.summaryMetrics = page.getByTestId('trip-summary-metrics');
    this.telemetryReadout = page.getByTestId('trip-replay-readout');
  }

  async open(): Promise<void> {
    await this.goTo('Trip History');
    await expect(this.heading).toBeVisible();
  }

  tripCardById(tripId: string): Locator {
    return this.page.getByTestId(`trip-card-${tripId}`);
  }

  speedButton(speed: 1 | 2 | 4 | 8): Locator {
    return this.page.getByRole('button', { name: `${speed}x`, exact: true });
  }
}
