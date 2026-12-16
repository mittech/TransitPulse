import { expect, type Locator, type Page } from '@playwright/test';

export type NavLabel =
  | 'Overview'
  | 'Live Tracking'
  | 'Fleet'
  | 'GPS Devices'
  | 'Routes & Stops'
  | 'Trip History'
  | 'Alerts'
  | 'Audit Logs';

export class BaseShellPage {
  readonly sidebar: Locator;
  readonly signOutButton: Locator;
  readonly refreshButton: Locator;
  readonly roleBadge: Locator;

  constructor(protected readonly page: Page) {
    this.sidebar = page.getByRole('complementary', { name: 'Primary Navigation' });
    this.signOutButton = page.getByRole('button', { name: 'Sign out' });
    this.refreshButton = page.getByRole('button', { name: 'Refresh live state' });
    this.roleBadge = page.locator('header span', { hasText: /^(ADMIN|OPERATOR|VIEWER)$/ });
  }

  navButton(label: NavLabel): Locator {
    return this.sidebar.getByRole('button', { name: new RegExp(`^${label}`) });
  }

  async ensureNavVisible(): Promise<void> {
    if (!(await this.sidebar.isVisible())) {
      await this.page.getByRole('button', { name: 'Open navigation menu' }).click();
      await expect(this.sidebar).toBeVisible();
    }
  }

  async closeMobileNavIfOpen(): Promise<void> {
    const closeBtn = this.page.getByRole('button', { name: 'Close navigation menu' });
    if (await closeBtn.isVisible()) {
      await closeBtn.click();
    }
  }

  async goTo(label: NavLabel): Promise<void> {
    const isMobile = !(await this.sidebar.isVisible());
    if (isMobile) {
      await this.ensureNavVisible();
    }
    await this.navButton(label).click();
    if (isMobile) {
      await expect(this.sidebar).toBeHidden();
    } else {
      await expect(this.navButton(label)).toHaveAttribute('aria-current', 'page');
    }
  }

  async signOut(): Promise<void> {
    await this.signOutButton.click();
    await expect(this.page.getByRole('heading', { name: 'Operator Sign-In' })).toBeVisible();
  }
}
