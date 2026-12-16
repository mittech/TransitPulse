import { test, expect, API_URL, getStoredSession } from '../fixtures/auth.fixture.js';

test.describe('API Auth, Refresh Rotation & Boundaries @regression', () => {
  test('login omits refreshToken from JSON and sets httpOnly tp_refresh_token cookie @smoke', async ({
    playwright,
  }) => {
    const req = await playwright.request.newContext({ baseURL: API_URL });
    const res = await req.post('/api/v1/auth/login', {
      data: { email: 'viewer@transitpulse.local', password: 'Viewer@Transit2026!' },
    });
    expect(res.status()).toBe(200);
    const json = (await res.json()) as { data: { accessToken?: string; refreshToken?: string } };
    expect(json.data.accessToken).toBeTruthy();
    expect(json.data.refreshToken).toBeUndefined();

    const state = await req.storageState();
    const refreshCookie = state.cookies.find((c) => c.name === 'tp_refresh_token');
    expect(refreshCookie).toBeDefined();
    expect(refreshCookie?.httpOnly).toBe(true);
    await req.dispose();
  });

  test('rejects invalid credentials and password boundary lengths @negative', async ({
    playwright,
  }) => {
    const req = await playwright.request.newContext({ baseURL: API_URL });

    const badPass = await req.post('/api/v1/auth/login', {
      data: { email: 'viewer@transitpulse.local', password: 'WrongPassword123!' },
    });
    expect(badPass.status()).toBe(401);

    const unknown = await req.post('/api/v1/auth/login', {
      data: { email: `unknown-${Date.now()}@transitpulse.local`, password: 'SomePassword1!' },
    });
    expect(unknown.status()).toBe(401);

    const shortPass = await req.post('/api/v1/auth/login', {
      data: { email: 'viewer@transitpulse.local', password: '12345' },
    });
    expect(shortPass.status()).toBe(400);

    const longPass = await req.post('/api/v1/auth/login', {
      data: { email: 'viewer@transitpulse.local', password: 'x'.repeat(129) },
    });
    expect(longPass.status()).toBe(400);

    await req.dispose();
  });

  test('reused refresh cookie triggers TOKEN_REUSE_DETECTED and revokes family @negative', async ({
    playwright,
  }) => {
    const req = await playwright.request.newContext({ baseURL: API_URL });
    const loginRes = await req.post('/api/v1/auth/login', {
      data: { email: 'viewer@transitpulse.local', password: 'Viewer@Transit2026!' },
    });
    expect(loginRes.status()).toBe(200);

    const initialCookies = await req.storageState();
    const oldCookie = initialCookies.cookies.find((c) => c.name === 'tp_refresh_token')!;

    // First legitimate rotation
    const rotRes = await req.post('/api/v1/auth/refresh', { data: {} });
    expect(rotRes.status()).toBe(200);
    const rotJson = (await rotRes.json()) as { data: { refreshToken?: string } };
    expect(rotJson.data.refreshToken).toBeUndefined();

    // Replay old cookie via isolated context
    const replayCtx = await playwright.request.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { Cookie: `tp_refresh_token=${oldCookie.value}` },
    });
    const replayRes = await replayCtx.post('/api/v1/auth/refresh', { data: {} });
    expect(replayRes.status()).toBe(401);
    const errJson = (await replayRes.json()) as { error: { code: string } };
    expect(errJson.error.code).toBe('TOKEN_REUSE_DETECTED');
    await replayCtx.dispose();

    // Child cookie in revoked family is now rejected
    const afterReuse = await req.post('/api/v1/auth/refresh', { data: {} });
    expect(afterReuse.status()).toBe(401);
    await req.dispose();
  });

  test('authenticated /auth/me works with stored access token @smoke', async ({ playwright }) => {
    const admin = getStoredSession('admin');
    const req = await playwright.request.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { Authorization: `Bearer ${admin.accessToken}` },
    });
    const me = await req.get('/api/v1/auth/me');
    expect(me.status()).toBe(200);
    const json = (await me.json()) as { data: { role: string } };
    expect(json.data.role).toBe('ADMIN');
    await req.dispose();
  });
});
