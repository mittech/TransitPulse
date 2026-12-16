import { test, expect, API_URL } from '../fixtures/auth.fixture.js';

test.describe('API Rate Limiting @negative', () => {
  test('triggers 429 on repeated failed logins for an isolated email without blocking demo accounts', async ({
    playwright,
  }) => {
    const req = await playwright.request.newContext({ baseURL: API_URL });
    const dummyEmail = `e2e-rl-${Date.now()}@transitpulse.local`;

    let got429 = false;
    for (let i = 0; i < 22; i++) {
      const res = await req.post('/api/v1/auth/login', {
        data: { email: dummyEmail, password: 'WrongPassword1!' },
      });
      if (res.status() === 429) {
        got429 = true;
        break;
      }
    }
    expect(got429).toBe(true);
    await req.dispose();
  });
});
