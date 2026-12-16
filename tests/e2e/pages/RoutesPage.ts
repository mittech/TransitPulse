import { expect, type Locator, type Page } from '@playwright/test';
import { BaseShellPage } from './BaseShellPage.js';

export class RoutesPage extends BaseShellPage {
  readonly heading: Locator;
  readonly bufferCheckbox: Locator;
  readonly updateRulesButton: Locator;

  constructor(page: Page) {
    super(page);
    this.heading = page.getByRole('heading', { name: /Routes & Stops/i });
    this.bufferCheckbox = page.getByLabel('Show Deviation Corridor Buffer');
    this.updateRulesButton = page.getByRole('button', { name: 'Update Rules' });
  }

  async open(): Promise<void> {
    await this.goTo('Routes & Stops');
    await expect(this.heading).toBeVisible();
  }

  routeCard(code: string): Locator {
    return this.page.locator('button', { hasText: code }).first();
  }
}
