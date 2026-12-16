import { expect, type Locator, type Page } from '@playwright/test';

export class LoginPage {
  readonly heading: Locator;
  readonly emailInput: Locator;
  readonly passwordInput: Locator;
  readonly submitButton: Locator;
  readonly errorAlert: Locator;

  constructor(private readonly page: Page) {
    this.heading = page.getByRole('heading', { name: 'Operator Sign-In' });
    // Labels in LoginView.tsx lack htmlFor/id (logged in TESTABILITY_NOTES.md)
    this.emailInput = page.locator('input[type="email"]');
    this.passwordInput = page.locator('input[type="password"]');
    this.submitButton = page.getByRole('button', { name: /enter operations console/i });
    this.errorAlert = page.locator('form div.text-red-300');
  }

  async goto(): Promise<void> {
    await this.page.goto('/');
    await expect(this.heading).toBeVisible();
  }

  async login(email: string, password: string): Promise<void> {
    await this.emailInput.fill(email);
    await this.passwordInput.fill(password);
    await this.submitButton.click();
  }

  demoFillButton(roleLabel: 'Admin' | 'Operator' | 'Viewer'): Locator {
    return this.page.getByRole('button', { name: roleLabel, exact: true });
  }
}
