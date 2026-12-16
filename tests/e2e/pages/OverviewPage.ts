import { expect, type Locator, type Page } from '@playwright/test';
import { BaseShellPage } from './BaseShellPage.js';

export class OverviewPage extends BaseShellPage {
  readonly heading: Locator;
  readonly openLiveLink: Locator;

  constructor(page: Page) {
    super(page);
    this.heading = page.getByRole('heading', { name: 'Operations Overview' });
    this.openLiveLink = page.getByRole('button', { name: /open full live tracking/i });
  }

  async open(): Promise<void> {
    await this.goTo('Overview');
    await expect(this.heading).toBeVisible();
  }

  kpiCardValue(label: string): Locator {
    return this.page.locator('div.rounded-xl', { hasText: label }).locator('div.text-2xl').first();
  }

  corridorRow(code: string): Locator {
    return this.page.locator('tr', { hasText: code });
  }
}
