import type { AuthUser } from '../types/models';

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

let inMemoryAccessToken: string | null = null;
let refreshInFlight: Promise<{ accessToken: string; user: AuthUser } | null> | null = null;

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export function refreshSession(): Promise<{ accessToken: string; user: AuthUser } | null> {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  refreshInFlight = (async () => {
    try {
      const res = await fetch('/api/v1/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        inMemoryAccessToken = null;
        return null;
      }
      const json = (await res.json()) as { data: { accessToken: string; user: AuthUser } };
      inMemoryAccessToken = json.data.accessToken;
      return json.data;
    } catch {
      inMemoryAccessToken = null;
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { skipAuthRetry?: boolean } = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryAccessToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }

  let res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && !options.skipAuthRetry && !path.includes('/auth/login')) {
    const refreshed = await refreshSession();
    const newToken = refreshed?.accessToken ?? null;
    if (newToken) {
      headers.set('Authorization', `Bearer ${newToken}`);
      res = await fetch(path, {
        ...options,
        headers,
        credentials: 'include',
      });
    }
  }

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string; details?: unknown } }).error;
    throw new ApiClientError(
      res.status,
      err?.code ?? `HTTP_${res.status}`,
      err?.message ?? 'Request failed',
      err?.details,
    );
  }

  return json as T;
}

export async function fetchAllBuses<T>(query?: string): Promise<T[]> {
  const all: T[] = [];
  const prefix = query ? `&${query.replace(/^[?&]+/, '')}` : '';
  let page = 1;
  let totalPages: number;

  do {
    const res = await apiFetch<{ data: T[]; pagination?: { totalPages: number } }>(
      `/api/v1/buses?limit=100&page=${page}${prefix}`,
    );
    all.push(...res.data);
    totalPages = res.pagination?.totalPages ?? 1;
    page += 1;
  } while (page <= totalPages);

  return all;
}
