import fs from 'node:fs/promises';
import path from 'node:path';
import { test as setup, expect } from '@playwright/test';

const authDir = path.resolve(process.cwd(), 'tests/e2e/.auth');
const API_BASE = process.env.E2E_API_URL || 'http://127.0.0.1:4000';

const DEMO_USERS = [
  { role: 'admin', email: 'admin@transitpulse.local', password: 'Admin@Transit2026!' },
  { role: 'operator', email: 'operator@transitpulse.local', password: 'Operator@Transit2026!' },
  { role: 'viewer', email: 'viewer@transitpulse.local', password: 'Viewer@Transit2026!' },
] as const;

setup('authenticate seeded RBAC roles once and store auth state', async ({ playwright }) => {
  await fs.mkdir(authDir, { recursive: true });
  const sessions: Record<string, { accessToken: string; user: unknown; cookieHeader: string }> = {};

  for (const cred of DEMO_USERS) {
    const reqCtx = await playwright.request.newContext({ baseURL: API_BASE });
    const res = await reqCtx.post('/api/v1/auth/login', {
      data: { email: cred.email, password: cred.password },
    });
    expect(res.status(), `Failed setup login for ${cred.role}`).toBe(200);
    const body = (await res.json()) as { data: { accessToken: string; user: unknown } };
    const storagePath = path.join(authDir, `${cred.role}.json`);
    const storageState = await reqCtx.storageState({ path: storagePath });

    const refreshCookie = storageState.cookies.find((c) => c.name === 'tp_refresh_token');
    sessions[cred.role] = {
      accessToken: body.data.accessToken,
      user: body.data.user,
      cookieHeader: refreshCookie ? `tp_refresh_token=${refreshCookie.value}` : '',
    };
    await reqCtx.dispose();
  }

  await fs.writeFile(
    path.join(authDir, 'sessions.json'),
    JSON.stringify(sessions, null, 2),
    'utf8',
  );
});
