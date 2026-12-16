import { test, expect, API_URL } from '../fixtures/auth.fixture.js';

test.describe('API Health & Docs @smoke', () => {
  test('liveness, readiness (Postgres/PostGIS + Redis), and Swagger docs return 200 @smoke', async ({
    playwright,
  }) => {
    const req = await playwright.request.newContext({ baseURL: API_URL });

    const live = await req.get('/api/v1/health');
    expect(live.status()).toBe(200);

    const ready = await req.get('/api/v1/health/ready');
    expect(ready.status()).toBe(200);
    const body = (await ready.json()) as {
      data: { status: string; postgres: string; redis: string; postgis: string };
    };
    expect(body.data.status).toBe('ready');
    expect(body.data.postgres).toBe('ok');
    expect(body.data.redis).toBe('ok');
    expect(body.data.postgis).toContain('3.5');

    const docs = await req.get('/api/docs.json');
    expect(docs.status()).toBe(200);

    await req.dispose();
  });
});
