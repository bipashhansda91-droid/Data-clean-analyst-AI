import { describe, it, expect, vi } from 'vitest';
import type { GenerateContentResponse } from '@google/genai';
import {
  classifyGeminiError,
  computeBackoffDelayMs,
  extractGeminiHttpStatus,
  GeminiClassifiedError,
  generateContentWithRetry,
  parseRetryAfterMs,
} from './geminiResilience';
import {
  computeClientRetryDelayMs,
  formatHttpErrorMessage,
  parseRetryAfterHeaderSeconds,
} from './apiError';

describe('geminiResilience — 503 Retry, Backoff, Jitter, Retry-After & Error Classification', () => {
  it('classifies 400, 401, 403, 429, 500, 503, and 504 errors separately with accurate messages', () => {
    const cases: Array<{ err: unknown; expectedStatus: number; expectedRetryable: boolean }> = [
      { err: { status: 400, message: 'INVALID_ARGUMENT' }, expectedStatus: 400, expectedRetryable: false },
      { err: { status: 401, message: 'UNAUTHENTICATED' }, expectedStatus: 401, expectedRetryable: false },
      { err: { status: 403, message: 'PERMISSION_DENIED' }, expectedStatus: 403, expectedRetryable: false },
      { err: { status: 429, message: 'RESOURCE_EXHAUSTED' }, expectedStatus: 429, expectedRetryable: true },
      { err: { status: 500, message: 'INTERNAL' }, expectedStatus: 500, expectedRetryable: true },
      {
        err: { status: 503, message: 'The selected AI model is currently experiencing high demand.' },
        expectedStatus: 503,
        expectedRetryable: true,
      },
      { err: { status: 504, message: 'DEADLINE_EXCEEDED' }, expectedStatus: 504, expectedRetryable: true },
    ];

    for (const tc of cases) {
      expect(extractGeminiHttpStatus(tc.err)).toBe(tc.expectedStatus);
      const classified = classifyGeminiError(tc.err, 1, 'gemini-4-hydrogen');
      expect(classified.status).toBe(tc.expectedStatus);
      expect(classified.retryable).toBe(tc.expectedRetryable);
      expect(classified.userMessage.length).toBeGreaterThan(20);
    }
  });

  it('parses Retry-After headers in seconds and HTTP-date formats', () => {
    expect(parseRetryAfterMs('4')).toBe(4000);
    expect(
      parseRetryAfterMs({
        response: { headers: { 'Retry-After': '6' } },
      })
    ).toBe(6000);

    const now = Date.parse('2026-11-21T12:00:00Z');
    expect(parseRetryAfterMs('Sat, 21 Nov 2026 12:00:08 GMT', now)).toBe(8000);
    expect(parseRetryAfterHeaderSeconds('7')).toBe(7);
    expect(parseRetryAfterHeaderSeconds('Sat, 21 Nov 2026 12:00:05 GMT', now)).toBe(5);
  });

  it('applies exponential backoff with random jitter and respects Retry-After', () => {
    const d1 = computeBackoffDelayMs(1, undefined, { baseDelayMs: 1000, maxJitterMs: 400, randomFn: () => 0.5 });
    const d2 = computeBackoffDelayMs(2, undefined, { baseDelayMs: 1000, maxJitterMs: 400, randomFn: () => 0.5 });
    const d3 = computeBackoffDelayMs(3, undefined, { baseDelayMs: 1000, maxJitterMs: 400, randomFn: () => 0.5 });

    expect(d1).toBe(1200);
    expect(d2).toBe(2200);
    expect(d3).toBe(4200);

    // Retry-After of 5000ms overrides smaller 1s backoff
    const dWithRetryAfter = computeBackoffDelayMs(1, 5000, {
      baseDelayMs: 1000,
      maxJitterMs: 400,
      randomFn: () => 0,
    });
    expect(dWithRetryAfter).toBe(5000);

    // Client helper also honors Retry-After
    expect(computeClientRetryDelayMs(1, 4, () => 0)).toBe(4000);
  });

  it('retries failed 503 UNAVAILABLE requests and succeeds when the model recovers', async () => {
    const sleeps: number[] = [];
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce({
        status: 503,
        message: 'UNAVAILABLE: The selected AI model is currently experiencing high demand.',
        headers: { 'retry-after': '2' },
      })
      .mockRejectedValueOnce({
        status: 503,
        message: 'UNAVAILABLE: high demand',
      })
      .mockResolvedValueOnce({ text: '{"ok":true}' } as GenerateContentResponse);

    const result = await generateContentWithRetry(
      { models: { generateContent } as never },
      { model: 'gemini-4-hydrogen', contents: 'clean rows' },
      {
        maxRetries: 3,
        fallbackModel: null,
        baseDelayMs: 500,
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
        randomFn: () => 0.25,
      }
    );

    expect(result.text).toBe('{"ok":true}');
    expect(generateContent).toHaveBeenCalledTimes(3);
    expect(sleeps).toHaveLength(2);
    expect(sleeps[0]).toBeGreaterThanOrEqual(2000); // Honored Retry-After: 2
  });

  it('retries a maximum of 3 times on primary 503 then falls back to configured supported model', async () => {
    const calledModels: string[] = [];
    const generateContent = vi.fn().mockImplementation(async (args: { model: string }) => {
      calledModels.push(args.model);
      if (args.model === 'gemini-4-hydrogen') {
        throw {
          status: 503,
          message: '503 UNAVAILABLE: The selected AI model is currently experiencing high demand.',
        };
      }
      return { text: '{"fallback":true}' } as GenerateContentResponse;
    });

    const result = await generateContentWithRetry(
      { models: { generateContent } as never },
      { model: 'gemini-4-hydrogen', contents: 'extract invoice' },
      {
        maxRetries: 3,
        fallbackModel: 'gemini-3.1-flash-lite',
        sleepFn: async () => {},
        randomFn: () => 0.1,
      }
    );

    expect(result.text).toBe('{"fallback":true}');
    // 1 initial + 3 retries on primary = 4 calls, then 1 fallback call
    expect(calledModels).toEqual([
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-3.1-flash-lite',
    ]);
  });

  it('does NOT retry non-retryable 400, 401, or 403 errors', async () => {
    const generateContent = vi.fn().mockRejectedValue({
      status: 403,
      message: 'PERMISSION_DENIED',
    });

    await expect(
      generateContentWithRetry(
        { models: { generateContent } as never },
        { model: 'gemini-4-hydrogen', contents: 'test' },
        { maxRetries: 3, fallbackModel: 'gemini-3.1-flash-lite', sleepFn: async () => {} }
      )
    ).rejects.toMatchObject({
      status: 403,
      retryable: false,
    } satisfies Partial<GeminiClassifiedError>);

    expect(generateContent).toHaveBeenCalledTimes(1);
  });

  it('formats distinct client HTTP error messages for 400, 401, 403, 429, 500, 503, and 504', () => {
    for (const status of [400, 401, 403, 429, 500, 503, 504]) {
      const formatted = formatHttpErrorMessage(status);
      expect(formatted.message).toContain(String(status));
      expect(formatted.code.length).toBeGreaterThan(0);
    }
    expect(formatHttpErrorMessage(503).retryable).toBe(true);
    expect(formatHttpErrorMessage(400).retryable).toBe(false);
  });
});
