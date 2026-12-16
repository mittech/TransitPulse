import { expect, type Locator, type Page } from '@playwright/test';
import { BaseShellPage } from './BaseShellPage.js';

export class DevicesPage extends BaseShellPage {
  readonly heading: Locator;
  readonly provisionButton: Locator;
  readonly searchInput: Locator;
  readonly statusSelect: Locator;

  constructor(page: Page) {
    super(page);
    this.heading = page.getByRole('heading', { name: 'GPS Device Security Registry' });
    this.provisionButton = page.getByRole('button', { name: /provision device/i });
    this.searchInput = page.getByPlaceholder(/search device/i);
    this.statusSelect = page.locator('select').first();
  }

  async open(): Promise<void> {
    await this.goTo('GPS Devices');
    await expect(this.page.getByRole('heading', { level: 1 })).toBeVisible();
  }

  row(deviceUid: string): Locator {
    return this.page.locator('tbody tr', { hasText: deviceUid });
  }

  async provisionDevice(deviceUid: string, busId?: string): Promise<string> {
    await this.provisionButton.click();
    const form = this.page.locator('form', { hasText: 'Provision GPS Device' });
    await expect(form).toBeVisible();
    await form.locator('input').first().fill(deviceUid);
    if (busId) {
      await form.locator('select').selectOption(busId);
    }
    await form.getByRole('button', { name: 'Generate Key' }).click();
    const revealModal = this.page.locator('div.fixed', { hasText: 'One-Time Device Credential' });
    await expect(revealModal).toBeVisible();
    const keyText = (await revealModal.locator('div.font-mono').innerText()) || '';
    const match = keyText.match(/tp_dev_[A-Za-z0-9_-]+/);
    return match ? match[0] : '';
  }
}
