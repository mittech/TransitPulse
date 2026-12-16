import fs from 'node:fs';
import path from 'node:path';
import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';

const authDir = path.resolve(process.cwd(), 'tests/e2e/.auth');

export type RoleName = 'admin' | 'operator' | 'viewer';

export const API_URL = process.env.E2E_API_URL || 'http://127.0.0.1:4000';

export interface StoredSession {
  accessToken: string;
  user: { id: string; email: string; fullName: string; role: 'ADMIN' | 'OPERATOR' | 'VIEWER' };
  cookieHeader: string;
}

export function getStoredSession(role: RoleName): StoredSession {
  const raw = fs.readFileSync(path.join(authDir, 'sessions.json'), 'utf8');
  const parsed = JSON.parse(raw) as Record<RoleName, StoredSession>;
  return parsed[role];
}

/**
 * Opens an authenticated Page for the specified role using stored auth state from auth.setup.ts.
 * Intercepts initial /auth/refresh calls during bootstrap so React StrictMode double-mount (BUG-001)
 * and parallel browser workers do not rotate/revoke the shared refresh token family, while all API
 * and Socket.IO traffic still executes live against Express using the real signed JWT.
 */
export async function createAuthenticatedContext(
  browser: Browser,
  role: RoleName,
): Promise<{ context: BrowserContext; page: Page; session: StoredSession }> {
  const storagePath = path.join(authDir, `${role}.json`);
  const session = getStoredSession(role);
  const context = await browser.newContext({ storageState: storagePath });
  const page = await context.newPage();

  await page.route('**/api/v1/auth/refresh', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        data: {
          accessToken: session.accessToken,
          user: session.user,
        },
      }),
    });
  });

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  return { context, page, session };
}

export const test = base.extend<{
  adminPage: Page;
  operatorPage: Page;
  viewerPage: Page;
}>({
  adminPage: async ({ browser }, use) => {
    const { context, page } = await createAuthenticatedContext(browser, 'admin');
    await use(page);
    await context.close();
  },
  operatorPage: async ({ browser }, use) => {
    const { context, page } = await createAuthenticatedContext(browser, 'operator');
    await use(page);
    await context.close();
  },
  viewerPage: async ({ browser }, use) => {
    const { context, page } = await createAuthenticatedContext(browser, 'viewer');
    await use(page);
    await context.close();
  },
});

export { expect };
