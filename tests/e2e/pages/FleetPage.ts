import { expect, type Locator, type Page } from '@playwright/test';
import { BaseShellPage } from './BaseShellPage.js';

export class FleetPage extends BaseShellPage {
  readonly heading: Locator;
  readonly addBusButton: Locator;
  readonly searchInput: Locator;

  constructor(page: Page) {
    super(page);
    this.heading = page.getByRole('heading', { name: 'Fleet Management' });
    this.addBusButton = page.getByRole('button', { name: /add bus/i });
    this.searchInput = page.getByPlaceholder('Search fleet #, plate, or route...');
  }

  async open(): Promise<void> {
    await this.goTo('Fleet');
    await expect(this.heading).toBeVisible();
  }

  row(fleetNumber: string): Locator {
    return this.page.locator('tbody tr', { hasText: fleetNumber });
  }

  async createBus(input: {
    fleetNumber: string;
    plate: string;
    model?: string;
    capacity?: number;
  }): Promise<void> {
    await this.addBusButton.click();
    const form = this.page.locator('form', { hasText: 'Register Simulated Bus' });
    await expect(form).toBeVisible();
    const textInputs = form.locator('input[type="text"], input:not([type])');
    await textInputs.nth(0).fill(input.fleetNumber);
    await textInputs.nth(1).fill(input.plate);
    if (input.model) await textInputs.nth(2).fill(input.model);
    if (input.capacity !== undefined) {
      await form.locator('input[type="number"]').fill(String(input.capacity));
    }
    await form.getByRole('button', { name: 'Save Bus' }).click();
  }
}
