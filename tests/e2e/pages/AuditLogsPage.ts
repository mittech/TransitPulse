import { expect, type Locator, type Page } from '@playwright/test';
import { BaseShellPage } from './BaseShellPage.js';

export class AuditLogsPage extends BaseShellPage {
  readonly heading: Locator;
  readonly actionInput: Locator;
  readonly resourceSelect: Locator;

  constructor(page: Page) {
    super(page);
    this.heading = page.getByRole('heading', { name: /Security & Mutation Audit Logs/i });
    this.actionInput = page.getByPlaceholder(/Filter action/i);
    this.resourceSelect = page.locator('select', {
      has: page.locator('option[value="gps_device"]'),
    });
  }

  async open(): Promise<void> {
    await this.goTo('Audit Logs');
    await expect(this.heading).toBeVisible();
  }

  row(actionText: string): Locator {
    return this.page.locator('tbody tr', { hasText: actionText }).first();
  }
}
