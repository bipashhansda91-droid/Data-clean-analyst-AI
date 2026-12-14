import { describe, it, expect, vi } from 'vitest';
import {
  ApiClient,
  ApiErrorCategory,
  CategorizedApiError,
  categorizeHttpError,
  interceptHttpError,
  onApiError,
  resolveApiUrl,
} from './client';

function makeJsonResponse(
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('src/api/client.ts — HTTP Error Handling Interceptor', () => {
  it('categorizes 400, 401, 403, 429, 500, 503, and 504 codes with distinct categories, titles, and user guidance', () => {
    const matrix: Array<{
      status: number;
      expectedCategory: ApiErrorCategory;
      expectedCode: string;
      expectedRetryable: boolean;
    }> = [
      { status: 400, expectedCategory: ApiErrorCategory.VALIDATION, expectedCode: 'BAD_REQUEST', expectedRetryable: false },
      { status: 401, expectedCategory: ApiErrorCategory.AUTHENTICATION, expectedCode: 'UNAUTHORIZED', expectedRetryable: false },
      { status: 403, expectedCategory: ApiErrorCategory.AUTHORIZATION, expectedCode: 'FORBIDDEN', expectedRetryable: false },
      { status: 429, expectedCategory: ApiErrorCategory.RATE_LIMIT, expectedCode: 'RATE_LIMITED', expectedRetryable: true },
      { status: 500, expectedCategory: ApiErrorCategory.SERVER_ERROR, expectedCode: 'INTERNAL_ERROR', expectedRetryable: true },
      { status: 503, expectedCategory: ApiErrorCategory.SERVICE_UNAVAILABLE, expectedCode: 'SERVICE_UNAVAILABLE', expectedRetryable: true },
      { status: 504, expectedCategory: ApiErrorCategory.TIMEOUT, expectedCode: 'GATEWAY_TIMEOUT', expectedRetryable: true },
    ];

    for (const tc of matrix) {
      const err = categorizeHttpError(tc.status, undefined, { endpoint: '/api/ai/clean' });
      expect(err).toBeInstanceOf(CategorizedApiError);
      expect(err.status).toBe(tc.status);
      expect(err.category).toBe(tc.expectedCategory);
      expect(err.code).toBe(tc.expectedCode);
      expect(err.retryable).toBe(tc.expectedRetryable);
      expect(err.title).toContain(String(tc.status));
      expect(err.userMessage.length).toBeGreaterThan(25);
      expect(err.actionHint.length).toBeGreaterThan(10);
    }
  });

  it('intercepts 400, 403, 429, and 500 without retrying non-503/504 codes and notifies listeners', async () => {
    const observed: CategorizedApiError[] = [];
    const unsubscribe = onApiError((err) => observed.push(err));

    try {
      const statuses: Array<{
        status: number;
        category: ApiErrorCategory;
        headers: Record<string, string>;
      }> = [
        { status: 400, category: ApiErrorCategory.VALIDATION, headers: {} },
        { status: 403, category: ApiErrorCategory.AUTHORIZATION, headers: {} },
        { status: 429, category: ApiErrorCategory.RATE_LIMIT, headers: { 'Retry-After': '12' } },
        { status: 500, category: ApiErrorCategory.SERVER_ERROR, headers: {} },
      ];

      for (const tc of statuses) {
        const fetchMock = vi.fn().mockResolvedValue(
          makeJsonResponse(tc.status, { error: `Upstream ${tc.status}` }, tc.headers)
        );
        const client = new ApiClient({
          fetchImpl: fetchMock as unknown as typeof fetch,
          getAuthToken: async () => 'test-token',
          sleepImpl: async () => {},
        });

        await expect(client.post('/api/ai/clean', { rawData: 'a,b' })).rejects.toMatchObject({
          status: tc.status,
          category: tc.category,
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
      }

      expect(observed).toHaveLength(4);
      expect(observed[2].retryAfterSeconds).toBe(12);
    } finally {
      unsubscribe();
    }
  });

  it('handles 401 by refreshing the auth token once, succeeding if refresh fixes auth, or categorizing 401 if still rejected', async () => {
    // Case A: refresh succeeds
    const getAuthToken = vi
      .fn<(forceRefresh: boolean) => Promise<string | null>>()
      .mockResolvedValueOnce('initial-token')
      .mockResolvedValueOnce('expired-token')
      .mockResolvedValueOnce('fresh-token');

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeJsonResponse(401, { error: 'Token expired' }))
      .mockResolvedValueOnce(makeJsonResponse(200, { ok: true }));

    const client = new ApiClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
      getAuthToken,
      sleepImpl: async () => {},
    });

    const res = await client.post<{ ok: boolean }>('/api/ai/clean', { rawData: 'x' });
    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Case B: refresh still returns 401 -> categorized AUTHENTICATION error
    const failingFetch = vi
      .fn()
      .mockResolvedValue(makeJsonResponse(401, { error: 'Session revoked' }));
    const failingClient = new ApiClient({
      fetchImpl: failingFetch as unknown as typeof fetch,
      getAuthToken: async () => 'bad-token',
      sleepImpl: async () => {},
    });

    await expect(failingClient.post('/api/ai/clean', {})).rejects.toMatchObject({
      status: 401,
      category: ApiErrorCategory.AUTHENTICATION,
      retryable: false,
    });
    expect(failingFetch).toHaveBeenCalledTimes(2);
  });

  it('automatically retries 503 and 504 up to 3 times with Retry-After and live status updates', async () => {
    const statusUpdates: string[] = [];
    const sleepMock = vi.fn().mockResolvedValue(undefined);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeJsonResponse(503, { error: 'High demand' }, { 'Retry-After': '3' })
      )
      .mockResolvedValueOnce(makeJsonResponse(504, { error: 'Timed out' }))
      .mockResolvedValueOnce(makeJsonResponse(200, { summary: 'Cleaned' }));

    const client = new ApiClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
      getAuthToken: async () => 'token',
      sleepImpl: sleepMock,
    });

    const data = await client.post<{ summary: string }>(
      '/api/ai/extract',
      { unstructuredText: 'invoice' },
      { onStatusUpdate: (s) => statusUpdates.push(s) }
    );

    expect(data.summary).toBe('Cleaned');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleepMock).toHaveBeenCalledTimes(2);
    expect(sleepMock.mock.calls[0][0]).toBeGreaterThanOrEqual(3000);
    expect(statusUpdates[0]).toContain('503');
    expect(statusUpdates[1]).toContain('504');
  });

  it('rejects with categorized 503 SERVICE_UNAVAILABLE after exhausting 3 retries', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(makeJsonResponse(503, { error: 'Model overloaded' }));

    const client = new ApiClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
      getAuthToken: async () => 'token',
      sleepImpl: async () => {},
    });

    await expect(client.post('/api/ai/clean', {})).rejects.toMatchObject({
      status: 503,
      category: ApiErrorCategory.SERVICE_UNAVAILABLE,
      retryable: true,
      attempts: 4, // 1 initial + 3 retries
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('broadcasts XHR upload errors through interceptHttpError to listeners', () => {
    const captured: CategorizedApiError[] = [];
    const unsub = onApiError((e) => captured.push(e));
    try {
      const err = interceptHttpError(504, { error: 'PDF parse timed out' }, { endpoint: '/api/files/parse' });
      expect(err.category).toBe(ApiErrorCategory.TIMEOUT);
      expect(captured).toHaveLength(1);
      expect(captured[0].endpoint).toBe('/api/files/parse');
    } finally {
      unsub();
    }
  });

  it('categorizes HTTP 404 explicitly with NOT_FOUND category and meaningful endpoint guidance', async () => {
    const html404Fetch = vi.fn().mockResolvedValue(
      new Response('<html><body>404: NOT_FOUND</body></html>', {
        status: 404,
        headers: { 'Content-Type': 'text/html' },
      })
    );

    const client = new ApiClient({
      fetchImpl: html404Fetch as unknown as typeof fetch,
      getAuthToken: async () => 'valid-token',
      sleepImpl: async () => {},
    });

    await expect(client.get('/api/billing/me')).rejects.toMatchObject({
      status: 404,
      category: ApiErrorCategory.NOT_FOUND,
      code: 'NOT_FOUND',
      retryable: false,
      endpoint: '/api/billing/me',
    });

    const categorized = categorizeHttpError(404, undefined, { endpoint: '/api/ai/clean' });
    expect(categorized.title).toContain('404');
    expect(categorized.userMessage).toContain('/api/ai/clean');
    expect(categorized.userMessage).toContain('preserved');
  });

  it('resolves relative API URLs against optional VITE_API_BASE_URL without breaking same-origin paths', () => {
    expect(resolveApiUrl('/api/health', '')).toBe('/api/health');
    expect(resolveApiUrl('api/health', '')).toBe('/api/health');
    expect(resolveApiUrl('/api/billing/me', 'https://api.dataclean.example/')).toBe(
      'https://api.dataclean.example/api/billing/me'
    );
    expect(resolveApiUrl('https://other.example/api/health', 'https://api.dataclean.example')).toBe(
      'https://other.example/api/health'
    );
  });
});
