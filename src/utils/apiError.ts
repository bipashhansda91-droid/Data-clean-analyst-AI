import { auth } from '../firebase';

/**
 * Client-side API resilience & structured error handling:
 * - Automatic retry for 503 UNAVAILABLE (and 504) up to max 3 retries
 * - Exponential backoff with random jitter
 * - Respects Retry-After response headers (seconds or HTTP-date)
 * - Handles 400, 401, 403, 429, 500, 503, and 504 distinctly
 * - Prevents duplicate concurrent requests per endpoint
 * - Emits live retry/loading status updates for clear user feedback
 */

export interface ApiErrorDetails {
  status: number;
  code: string;
  retryable: boolean;
  retryAfterSeconds?: number;
  attempts: number;
}

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly retryAfterSeconds?: number;
  public readonly attempts: number;

  constructor(message: string, details: ApiErrorDetails) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = details.status;
    this.code = details.code;
    this.retryable = details.retryable;
    this.retryAfterSeconds = details.retryAfterSeconds;
    this.attempts = details.attempts;
  }
}

export function isRetryableApiError(err: unknown): boolean {
  if (err instanceof ApiRequestError) {
    return err.retryable;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  return (
    msg.includes('503') ||
    msg.includes('high demand') ||
    msg.includes('unavailable') ||
    msg.includes('504') ||
    msg.includes('timed out') ||
    msg.includes('429') ||
    msg.includes('network error')
  );
}

export function parseRetryAfterHeaderSeconds(
  headerValue: string | null | undefined,
  nowMs = Date.now()
): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  const num = Number(trimmed);
  if (Number.isFinite(num) && num > 0) {
    return Math.max(1, Math.min(30, Math.ceil(num)));
  }

  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    const deltaSec = Math.ceil((dateMs - nowMs) / 1000);
    if (deltaSec > 0) {
      return Math.max(1, Math.min(30, deltaSec));
    }
  }
  return undefined;
}

export function computeClientRetryDelayMs(
  retryAttempt: number,
  retryAfterSeconds?: number,
  randomFn: () => number = Math.random
): number {
  const baseMs = 1000 * Math.pow(2, Math.max(0, retryAttempt - 1)); // 1s, 2s, 4s
  const jitterMs = Math.floor(Math.max(0, Math.min(1, randomFn())) * 500);
  const expWithJitter = Math.min(10000, baseMs + jitterMs);

  if (retryAfterSeconds !== undefined && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    const retryAfterMs = Math.min(15000, Math.max(500, retryAfterSeconds * 1000));
    return Math.max(retryAfterMs, Math.min(expWithJitter, retryAfterMs + 500));
  }
  return expWithJitter;
}

export function formatHttpErrorMessage(
  status: number,
  serverMessage?: string
): { message: string; code: string; retryable: boolean } {
  const cleanedServerMsg = typeof serverMessage === 'string' ? serverMessage.trim() : '';

  switch (status) {
    case 400:
      return {
        message:
          cleanedServerMsg ||
          'Invalid request or unsupported input format (400). Your files and inputs are preserved—please review and try again.',
        code: 'BAD_REQUEST',
        retryable: false,
      };
    case 401:
      return {
        message:
          cleanedServerMsg ||
          'Your session has expired or requires sign-in (401). Please sign in again to continue.',
        code: 'UNAUTHORIZED',
        retryable: false,
      };
    case 403:
      return {
        message:
          cleanedServerMsg ||
          'Access denied (403). You do not have permission for this action or the AI model key lacks access.',
        code: 'FORBIDDEN',
        retryable: false,
      };
    case 404:
      return {
        message:
          cleanedServerMsg ||
          'The requested API endpoint could not be found (404). Please refresh and try again—your files and inputs are preserved.',
        code: 'NOT_FOUND',
        retryable: false,
      };
    case 429:
      return {
        message:
          cleanedServerMsg ||
          'Too many requests or AI quota limit reached (429). Your files and inputs are preserved—wait a few seconds and click Retry Now.',
        code: 'RATE_LIMITED',
        retryable: true,
      };
    case 503:
      return {
        message:
          cleanedServerMsg ||
          'The selected AI model is currently experiencing high demand (503). Your uploaded files, datasets, and inputs are safely preserved—please click Retry Now in a few seconds.',
        code: 'SERVICE_UNAVAILABLE',
        retryable: true,
      };
    case 504:
      return {
        message:
          cleanedServerMsg ||
          'The AI request timed out while processing (504). Your files and datasets are preserved—click Retry Now or try a smaller batch.',
        code: 'GATEWAY_TIMEOUT',
        retryable: true,
      };
    case 500:
      return {
        message:
          cleanedServerMsg ||
          'The server encountered an unexpected error (500). Your files and inputs are safely preserved—click Retry Now to try again.',
        code: 'INTERNAL_ERROR',
        retryable: true,
      };
    default:
      return {
        message:
          cleanedServerMsg ||
          (status === 0
            ? 'Network connection interrupted. Your files and inputs are preserved—check your connection and click Retry Now.'
            : `Request failed (HTTP ${status}). Your files and inputs are preserved.`),
        code: status === 0 ? 'NETWORK_ERROR' : 'HTTP_ERROR',
        retryable: status === 0 || status >= 500,
      };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Endpoint-level in-flight deduplication guard to prevent duplicate API requests
const activeEndpointRequests = new Set<string>();

export interface AuthenticatedPostOptions {
  maxRetries?: number;
  onStatusUpdate?: (statusText: string) => void;
  dedupeKey?: string;
}

export async function authenticatedPostWithRetry<T>(
  endpoint: string,
  body: Record<string, unknown>,
  options: AuthenticatedPostOptions = {}
): Promise<T> {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiRequestError('Please sign in to run AI data processing.', {
      status: 401,
      code: 'UNAUTHORIZED',
      retryable: false,
      attempts: 0,
    });
  }

  const lockKey = options.dedupeKey || endpoint;
  if (activeEndpointRequests.has(lockKey)) {
    throw new ApiRequestError('A request is already in progress. Please wait for it to finish.', {
      status: 429,
      code: 'DUPLICATE_REQUEST',
      retryable: false,
      attempts: 0,
    });
  }

  const maxRetries = Math.max(0, Math.min(3, options.maxRetries ?? 3));
  activeEndpointRequests.add(lockKey);

  try {
    let lastError: ApiRequestError | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const doFetch = async (forceRefresh: boolean) => {
        const token = await user.getIdToken(forceRefresh);
        return fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'X-Client-Retry-Managed': '1',
          },
          body: JSON.stringify(body),
        });
      };

      let res: Response;
      try {
        res = await doFetch(false);
        if (res.status === 401) {
          res = await doFetch(true);
        }
      } catch {
        const netErr = new ApiRequestError(
          'Network error while contacting the AI server. Your files and inputs are preserved.',
          {
            status: 0,
            code: 'NETWORK_ERROR',
            retryable: true,
            attempts: attempt + 1,
          }
        );
        lastError = netErr;

        if (attempt < maxRetries) {
          const delayMs = computeClientRetryDelayMs(attempt + 1);
          const delaySec = Math.max(1, Math.round(delayMs / 1000));
          options.onStatusUpdate?.(
            `Connection interrupted. Retrying automatically in ${delaySec}s (retry ${attempt + 1} of ${maxRetries})...`
          );
          await sleep(delayMs);
          continue;
        }
        throw netErr;
      }

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        retryable?: boolean;
        retryAfterSeconds?: number;
      } & T;

      if (res.ok) {
        return data;
      }

      const retryAfterFromHeader = parseRetryAfterHeaderSeconds(res.headers.get('Retry-After'));
      const retryAfterSeconds =
        retryAfterFromHeader ??
        (typeof data.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined);

      const formatted = formatHttpErrorMessage(res.status, data.error);
      const apiErr = new ApiRequestError(formatted.message, {
        status: res.status,
        code: data.code || formatted.code,
        retryable: data.retryable ?? formatted.retryable,
        retryAfterSeconds,
        attempts: attempt + 1,
      });
      lastError = apiErr;

      // Auto-retry 503 UNAVAILABLE and 504 GATEWAY_TIMEOUT up to maxRetries (3)
      const shouldAutoRetry = res.status === 503 || res.status === 504;
      if (shouldAutoRetry && attempt < maxRetries) {
        const delayMs = computeClientRetryDelayMs(attempt + 1, retryAfterSeconds);
        const delaySec = Math.max(1, Math.round(delayMs / 1000));
        options.onStatusUpdate?.(
          res.status === 503
            ? `AI model experiencing high demand (503). Retrying automatically in ${delaySec}s (retry ${attempt + 1} of ${maxRetries})...`
            : `AI request timed out (504). Retrying automatically in ${delaySec}s (retry ${attempt + 1} of ${maxRetries})...`
        );
        await sleep(delayMs);
        continue;
      }

      throw apiErr;
    }

    throw (
      lastError ||
      new ApiRequestError(
        'The selected AI model is currently unavailable. Your data is preserved—please click Retry Now.',
        {
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          retryable: true,
          attempts: maxRetries + 1,
        }
      )
    );
  } finally {
    activeEndpointRequests.delete(lockKey);
  }
}
