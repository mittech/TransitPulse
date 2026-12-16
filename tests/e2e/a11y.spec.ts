import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures/auth.fixture.js';
import { LoginPage } from './pages/LoginPage.js';
import { BaseShellPage, type NavLabel } from './pages/BaseShellPage.js';

test.describe('Accessibility Checks (@axe-core/playwright) @a11y', () => {
  test('login screen passes WCAG AA accessibility checks (flags BUG-007 unlinked labels)', async ({
    page,
  }) => {
    const login = new LoginPage(page);
    await login.goto();

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();

    expect(
      results.violations,
      `Accessibility violations on Login:\n${results.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.length} nodes)`).join('\n')}`,
    ).toEqual([]);
  });

  test('authenticated control-room views pass axe-core WCAG AA checks', async ({ adminPage }) => {
    const shell = new BaseShellPage(adminPage);
    const pagesToCheck: NavLabel[] = [
      'Overview',
      'Fleet',
      'GPS Devices',
      'Routes & Stops',
      'Trip History',
      'Alerts',
      'Audit Logs',
    ];

    const allViolations: string[] = [];
    for (const label of pagesToCheck) {
      await shell.goTo(label);
      const scan = await new AxeBuilder({ page: adminPage })
        .withTags(['wcag2a', 'wcag2aa'])
        .analyze();
      if (scan.violations.length > 0) {
        allViolations.push(
          `[${label}] ${scan.violations.map((v) => `${v.id}(${v.nodes.length})`).join(', ')}`,
        );
      }
    }

    expect(allViolations, `WCAG violations found:\n${allViolations.join('\n')}`).toEqual([]);
  });
});
