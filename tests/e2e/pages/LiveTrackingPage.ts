import { expect, type Locator, type Page } from '@playwright/test';
import { BaseShellPage } from './BaseShellPage.js';

export class LiveTrackingPage extends BaseShellPage {
  readonly searchInput: Locator;
  readonly routeSelect: Locator;
  readonly fitFleetButton: Locator;
  readonly tileThemeButton: Locator;
  readonly liveBusesCheckbox: Locator;
  readonly heatmapCheckbox: Locator;
  readonly corridorsCheckbox: Locator;
  readonly stopsCheckbox: Locator;
  readonly mapContainer: Locator;

  constructor(page: Page) {
    super(page);
    this.searchInput = page.getByLabel('Search bus or route');
    this.routeSelect = page.getByLabel('Filter by route');
    this.fitFleetButton = page.getByRole('button', { name: /fit fleet/i });
    this.tileThemeButton = page.locator('button', { hasText: /^(Dark|OSM)$/ });
    this.liveBusesCheckbox = page.getByLabel('Live Buses');
    this.heatmapCheckbox = page.getByLabel('H3 Heatmap');
    this.corridorsCheckbox = page.getByLabel('Corridors');
    this.stopsCheckbox = page.getByLabel('Stops');
    this.mapContainer = page.getByLabel('Ahmedabad simulated transit live map');
  }

  async open(): Promise<void> {
    await this.goTo('Live Tracking');
    await expect(this.mapContainer).toBeVisible();
  }

  statusFilterButton(status: 'ALL' | 'ONLINE' | 'OFFLINE'): Locator {
    return this.page.getByRole('button', { name: status, exact: true });
  }

  fleetStripButton(fleetNumber: string): Locator {
    return this.page
      .locator('div.w-80 button', { hasText: fleetNumber })
      .filter({ hasText: 'km/h' });
  }

  drawer(): Locator {
    return this.page.locator('div.w-80', {
      has: this.page.getByRole('button', { name: /view trip history/i }),
    });
  }
}
