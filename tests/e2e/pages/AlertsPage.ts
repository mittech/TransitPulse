import { expect, type Locator, type Page } from '@playwright/test';
import { BaseShellPage } from './BaseShellPage.js';

export class AlertsPage extends BaseShellPage {
  readonly heading: Locator;
  readonly statusSelect: Locator;
  readonly typeSelect: Locator;
  readonly severitySelect: Locator;

  constructor(page: Page) {
    super(page);
    this.heading = page.getByRole('heading', { name: /Spatial Incidents & Alerts/i });
    this.typeSelect = page.locator('select', { has: page.locator('option[value="OVERSPEED"]') });
    this.severitySelect = page.locator('select', { has: page.locator('option[value="CRITICAL"]') });
    this.statusSelect = page.locator('select', { has: page.locator('option[value="OPEN"]') });
  }

  async open(): Promise<void> {
    await this.goTo('Alerts');
    await expect(this.heading).toBeVisible();
  }

  row(busFleet: string): Locator {
    return this.page.locator('tbody tr', { hasText: busFleet }).first();
  }
}
