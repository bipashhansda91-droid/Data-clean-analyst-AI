import type { GenerateContentParameters, GenerateContentResponse, GoogleGenAI } from '@google/genai';
import type { Response } from 'express';

/**
 * Server-side Gemini API resilience layer:
 * - Automatic retry with exponential backoff + random jitter (max 3 retries)
 * - Respects Retry-After response headers (seconds or HTTP-date)
 * - Distinct classification for HTTP 400, 401, 403, 429, 500, 503, 504
 * - Optional fallback to a configured supported model only when primary is unavailable
 * - Never fabricates or mocks AI responses when upstream models fail
 */

export type ClassifiedHttpStatus = 400 | 401 | 403 | 429 | 500 | 503 | 504;

export interface ClassifiedAiErrorPayload {
  status: ClassifiedHttpStatus;
  code:
    | 'BAD_REQUEST'
    | 'UNAUTHORIZED'
    | 'FORBIDDEN'
    | 'RATE_LIMITED'
    | 'INTERNAL_ERROR'
    | 'SERVICE_UNAVAILABLE'
    | 'GATEWAY_TIMEOUT';
  userMessage: string;
  retryable: boolean;
  retryAfterSeconds?: number;
  attempts: number;
  modelTried?: string;
}

export class GeminiClassifiedError extends Error {
  public readonly status: ClassifiedHttpStatus;
  public readonly code: ClassifiedAiErrorPayload['code'];
  public readonly userMessage: string;
  public readonly retryable: boolean;
  public readonly retryAfterSeconds?: number;
  public readonly attempts: number;
  public readonly modelTried?: string;

  constructor(payload: ClassifiedAiErrorPayload) {
    super(payload.userMessage);
    this.name = 'GeminiClassifiedError';
    this.status = payload.status;
    this.code = payload.code;
    this.userMessage = payload.userMessage;
    this.retryable = payload.retryable;
    this.retryAfterSeconds = payload.retryAfterSeconds;
    this.attempts = payload.attempts;
    this.modelTried = payload.modelTried;
  }

  toJSON(): ClassifiedAiErrorPayload {
    return {
      status: this.status,
      code: this.code,
      userMessage: this.userMessage,
      retryable: this.retryable,
      retryAfterSeconds: this.retryAfterSeconds,
      attempts: this.attempts,
      modelTried: this.modelTried,
    };
  }
}

const DEPRECATED_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
]);

const SUPPORTED_FREE_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
]);

export function resolvePrimaryGeminiModel(): string {
  const configured = (process.env.GEMINI_PRIMARY_MODEL || '').trim();
  if (configured && !DEPRECATED_MODELS.has(configured.toLowerCase())) {
    return configured;
  }
  return 'gemini-4-hydrogen';
}

/**
 * Returns a supported fallback model only when configured and available.
 * Defaults to 'gemini-3.1-flash-lite' (active supported free-tier model) unless
 * explicitly disabled via GEMINI_FALLBACK_MODEL=none.
 */
export function resolveFallbackGeminiModel(primaryModel: string): string | null {
  const raw = process.env.GEMINI_FALLBACK_MODEL;
  if (raw !== undefined) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === 'none' || trimmed.toLowerCase() === 'false') {
      return null;
    }
    if (DEPRECATED_MODELS.has(trimmed.toLowerCase()) || trimmed === primaryModel) {
      return null;
    }
    return trimmed;
  }
  const defaultFallback = 'gemini-3.1-flash-lite';
  if (defaultFallback !== primaryModel && SUPPORTED_FREE_MODELS.has(defaultFallback)) {
    return defaultFallback;
  }
  return null;
}

function getHeaderValue(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== 'object') return null;
  const target = name.toLowerCase();

  // Fetch Headers instance
  if ('get' in headers && typeof (headers as { get?: unknown }).get === 'function') {
    const val = (headers as { get: (k: string) => string | null }).get(name);
    if (val) return val;
  }

  // Plain object map
  for (const [key, val] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === target && val !== undefined && val !== null) {
      return Array.isArray(val) ? String(val[0] ?? '') : String(val);
    }
  }
  return null;
}

/**
 * Parses Retry-After value from HTTP header string, SDK error object, or error message.
 * Supports integer seconds ("5") and HTTP-date ("Sat, 21 Nov 2026 12:30:00 GMT").
 */
export function parseRetryAfterMs(errOrHeader: unknown, nowMs = Date.now()): number | undefined {
  let rawHeader: string | null = null;

  if (typeof errOrHeader === 'string') {
    rawHeader = errOrHeader.trim();
  } else if (errOrHeader && typeof errOrHeader === 'object') {
    const obj = errOrHeader as {
      headers?: unknown;
      response?: { headers?: unknown };
      retryAfter?: string | number;
      message?: string;
    };
    if (typeof obj.retryAfter === 'number' && Number.isFinite(obj.retryAfter) && obj.retryAfter > 0) {
      return Math.round(obj.retryAfter * 1000);
    }
    if (typeof obj.retryAfter === 'string' && obj.retryAfter.trim()) {
      rawHeader = obj.retryAfter.trim();
    }
    rawHeader =
      rawHeader ||
      getHeaderValue(obj.response?.headers, 'retry-after') ||
      getHeaderValue(obj.headers, 'retry-after');

    if (!rawHeader && typeof obj.message === 'string') {
      const msgMatch = obj.message.match(/retry[- ]after[:\s]+(\d+(?:\.\d+)?)/i) ||
        obj.message.match(/retry in\s+(\d+(?:\.\d+)?)\s*s/i);
      if (msgMatch?.[1]) {
        rawHeader = msgMatch[1];
      }
    }
  }

  if (!rawHeader) return undefined;

  const numericSeconds = Number(rawHeader);
  if (Number.isFinite(numericSeconds) && numericSeconds > 0) {
    return Math.round(numericSeconds * 1000);
  }

  const parsedDateMs = Date.parse(rawHeader);
  if (!Number.isNaN(parsedDateMs)) {
    const delta = parsedDateMs - nowMs;
    if (delta > 0) return delta;
  }

  return undefined;
}

export function extractGeminiHttpStatus(err: unknown): ClassifiedHttpStatus {
  if (err instanceof GeminiClassifiedError) {
    return err.status;
  }

  const obj = (err && typeof err === 'object' ? err : {}) as {
    status?: number | string;
    statusCode?: number | string;
    code?: number | string;
    response?: { status?: number | string };
    error?: { code?: number | string; status?: string; message?: string };
    message?: string;
  };

  const numericCandidates = [
    obj.status,
    obj.statusCode,
    obj.code,
    obj.response?.status,
    obj.error?.code,
  ];

  for (const candidate of numericCandidates) {
    const n = typeof candidate === 'number' ? candidate : Number(candidate);
    if (n === 400 || n === 401 || n === 403 || n === 429 || n === 500 || n === 503 || n === 504) {
      return n;
    }
    if (n === 502) return 503;
  }

  const combinedText = [
    typeof obj.message === 'string' ? obj.message : '',
    typeof obj.status === 'string' ? obj.status : '',
    typeof obj.code === 'string' ? obj.code : '',
    typeof obj.error?.status === 'string' ? obj.error.status : '',
    typeof obj.error?.message === 'string' ? obj.error.message : '',
    typeof err === 'string' ? err : '',
  ]
    .join(' ')
    .toLowerCase();

  if (
    combinedText.includes('503') ||
    combinedText.includes('unavailable') ||
    combinedText.includes('high demand') ||
    combinedText.includes('overloaded') ||
    combinedText.includes('service temporarily unavailable')
  ) {
    return 503;
  }
  if (
    combinedText.includes('504') ||
    combinedText.includes('deadline_exceeded') ||
    combinedText.includes('gateway timeout') ||
    combinedText.includes('timed out') ||
    combinedText.includes('timeout')
  ) {
    return 504;
  }
  if (
    combinedText.includes('429') ||
    combinedText.includes('resource_exhausted') ||
    combinedText.includes('quota') ||
    combinedText.includes('too many requests') ||
    combinedText.includes('rate limit')
  ) {
    return 429;
  }
  if (
    combinedText.includes('401') ||
    combinedText.includes('unauthenticated') ||
    combinedText.includes('invalid authentication')
  ) {
    return 401;
  }
  if (
    combinedText.includes('403') ||
    combinedText.includes('permission_denied') ||
    combinedText.includes('forbidden')
  ) {
    return 403;
  }
  if (
    combinedText.includes('400') ||
    combinedText.includes('invalid_argument') ||
    combinedText.includes('api_key_invalid') ||
    combinedText.includes('api key not valid') ||
    combinedText.includes('bad request')
  ) {
    return 400;
  }

  return 500;
}

export function classifyGeminiError(
  err: unknown,
  attempts = 1,
  modelTried?: string
): GeminiClassifiedError {
  if (err instanceof GeminiClassifiedError) {
    return err;
  }

  const status = extractGeminiHttpStatus(err);
  const rawMessage = err instanceof Error ? err.message : String(err ?? '');
  const lowerMsg = rawMessage.toLowerCase();
  const retryAfterMs = parseRetryAfterMs(err);
  const retryAfterSeconds =
    retryAfterMs !== undefined ? Math.max(1, Math.min(60, Math.ceil(retryAfterMs / 1000))) : undefined;

  switch (status) {
    case 400: {
      const isKeyErr =
        lowerMsg.includes('api_key_invalid') || lowerMsg.includes('api key not valid');
      return new GeminiClassifiedError({
        status: 400,
        code: 'BAD_REQUEST',
        userMessage: isKeyErr
          ? 'The configured Gemini API key appears invalid (400). Please check your API key in Settings > Secrets.'
          : 'The AI request could not be processed due to an invalid input format (400). Your files and data are preserved—please check your input and try again.',
        retryable: false,
        attempts,
        modelTried,
      });
    }
    case 401:
      return new GeminiClassifiedError({
        status: 401,
        code: 'UNAUTHORIZED',
        userMessage:
          'Authentication failed or your session expired (401). Please refresh or sign in again—your workspace data is safely saved.',
        retryable: false,
        attempts,
        modelTried,
      });
    case 403:
      return new GeminiClassifiedError({
        status: 403,
        code: 'FORBIDDEN',
        userMessage:
          'Access to the AI model was denied (403). Please verify your account permissions or API key in Settings > Secrets.',
        retryable: false,
        attempts,
        modelTried,
      });
    case 429:
      return new GeminiClassifiedError({
        status: 429,
        code: 'RATE_LIMITED',
        userMessage:
          'The AI service rate limit or quota was reached (429). Your files and inputs are preserved—please wait a few seconds and click Retry Now, or check your billing quota in Settings > Secrets.',
        retryable: true,
        retryAfterSeconds: retryAfterSeconds ?? 5,
        attempts,
        modelTried,
      });
    case 503:
      return new GeminiClassifiedError({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        userMessage:
          'The selected AI model is currently experiencing high demand (503). Your uploaded files, datasets, and inputs are safely preserved—please wait a moment and click Retry Now.',
        retryable: true,
        retryAfterSeconds: retryAfterSeconds ?? 3,
        attempts,
        modelTried,
      });
    case 504:
      return new GeminiClassifiedError({
        status: 504,
        code: 'GATEWAY_TIMEOUT',
        userMessage:
          'The AI service timed out while processing your request (504). Your files and inputs are preserved—click Retry Now or try processing a smaller batch.',
        retryable: true,
        retryAfterSeconds: retryAfterSeconds ?? 3,
        attempts,
        modelTried,
      });
    case 500:
    default:
      return new GeminiClassifiedError({
        status: 500,
        code: 'INTERNAL_ERROR',
        userMessage:
          'The AI service encountered a temporary internal error (500). Your files and inputs are safely preserved—please click Retry Now to try again.',
        retryable: true,
        retryAfterSeconds: retryAfterSeconds ?? 2,
        attempts,
        modelTried,
      });
  }
}

/**
 * Exponential backoff with random jitter, honoring Retry-After when available.
 */
export function computeBackoffDelayMs(
  retryAttempt: number,
  retryAfterMs?: number,
  options?: {
    baseDelayMs?: number;
    maxDelayMs?: number;
    maxJitterMs?: number;
    randomFn?: () => number;
  }
): number {
  const baseDelayMs = options?.baseDelayMs ?? 1000;
  const maxDelayMs = options?.maxDelayMs ?? 12000;
  const maxJitterMs = options?.maxJitterMs ?? 450;
  const randomFn = options?.randomFn ?? Math.random;

  const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, retryAttempt - 1)));
  const jitter = Math.floor(Math.max(0, Math.min(1, randomFn())) * maxJitterMs);
  const backoffWithJitter = Math.min(maxDelayMs, expDelay + jitter);

  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    const clampedRetryAfter = Math.min(maxDelayMs, Math.max(250, retryAfterMs));
    return Math.min(maxDelayMs, Math.max(clampedRetryAfter, Math.min(backoffWithJitter, clampedRetryAfter + maxJitterMs)));
  }

  return backoffWithJitter;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface RetryGenerateOptions {
  /** Max retries for retryable errors (hard-capped at 3). Default: 3 */
  maxRetries?: number;
  /** Override fallback model (or null to disable fallback). Defaults to configured fallback. */
  fallbackModel?: string | null;
  /** Base exponential delay in ms. Default: 900 */
  baseDelayMs?: number;
  /** Max backoff delay per retry in ms. Default: 10000 */
  maxDelayMs?: number;
  /** Optional custom sleep function for testing */
  sleepFn?: (ms: number) => Promise<void>;
  /** Optional custom random function for deterministic testing */
  randomFn?: () => number;
  /** Optional label for server logs */
  routeLabel?: string;
}

/**
 * Calls ai.models.generateContent with:
 * - Automatic retry on 503 UNAVAILABLE (and 504 / transient 429) up to max 3 retries
 * - Exponential backoff + random jitter, respecting Retry-After headers
 * - Automatic fallback to a configured supported model only when primary remains unavailable
 * - Structured error classification for 400, 401, 403, 429, 500, 503, 504
 */
function isUpstreamModelNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const obj = err as {
    status?: number | string;
    statusCode?: number | string;
    code?: number | string;
    response?: { status?: number | string };
    error?: { code?: number | string; status?: string; message?: string };
    message?: string;
  };
  const numericCandidates = [
    obj.status,
    obj.statusCode,
    obj.code,
    obj.response?.status,
    obj.error?.code,
  ];
  for (const candidate of numericCandidates) {
    if (Number(candidate) === 404) return true;
  }
  const combined = `${obj.message || ''} ${obj.error?.status || ''} ${obj.error?.message || ''}`.toLowerCase();
  return combined.includes('not_found') || (combined.includes('404') && combined.includes('model'));
}

export async function generateContentWithRetry(
  ai: Pick<GoogleGenAI, 'models'>,
  params: Omit<GenerateContentParameters, 'model'> & { model?: string },
  options: RetryGenerateOptions = {}
): Promise<GenerateContentResponse> {
  const primaryModel = params.model || resolvePrimaryGeminiModel();
  const maxRetries = Math.max(0, Math.min(3, options.maxRetries ?? 3));
  const fallbackModel =
    options.fallbackModel !== undefined
      ? options.fallbackModel
      : resolveFallbackGeminiModel(primaryModel);
  const sleep = options.sleepFn ?? defaultSleep;
  const routeLabel = options.routeLabel || 'gemini';

  let lastError: unknown = null;
  let totalAttempts = 0;
  let primaryModelNotFound = false;

  // Phase 1: Primary model with up to maxRetries (max 3) retries on retryable errors
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    totalAttempts++;
    try {
      return await ai.models.generateContent({
        ...params,
        model: primaryModel,
      } as GenerateContentParameters);
    } catch (err) {
      lastError = err;
      if (isUpstreamModelNotFoundError(err)) {
        primaryModelNotFound = true;
        break;
      }
      const status = extractGeminiHttpStatus(err);
      const isRetryable = status === 503 || status === 504 || status === 429;

      if (!isRetryable) {
        throw classifyGeminiError(err, totalAttempts, primaryModel);
      }

      if (attempt < maxRetries) {
        const retryAfterMs = parseRetryAfterMs(err);
        const delayMs = computeBackoffDelayMs(attempt + 1, retryAfterMs, {
          baseDelayMs: options.baseDelayMs ?? 900,
          maxDelayMs: options.maxDelayMs ?? 10000,
          randomFn: options.randomFn,
        });
        console.warn(
          `[${routeLabel}] Gemini ${primaryModel} returned HTTP ${status} (attempt ${attempt + 1}/${maxRetries + 1}). Retrying in ${delayMs}ms...`
        );
        await sleep(delayMs);
      }
    }
  }

  // Phase 2: Optional fallback to another configured supported model when primary stays unavailable or model not found
  const primaryStatus = extractGeminiHttpStatus(lastError);
  if (
    fallbackModel &&
    fallbackModel !== primaryModel &&
    !DEPRECATED_MODELS.has(fallbackModel.toLowerCase()) &&
    (primaryStatus === 503 || primaryStatus === 504 || primaryModelNotFound)
  ) {
    totalAttempts++;
    try {
      console.warn(
        `[${routeLabel}] Primary model ${primaryModel} remained unavailable (${primaryModelNotFound ? 404 : primaryStatus}). Falling back to configured model ${fallbackModel}.`
      );
      return await ai.models.generateContent({
        ...params,
        model: fallbackModel,
      } as GenerateContentParameters);
    } catch (fallbackErr) {
      // If fallback fails with 400/404 (unsupported feature or model), preserve the primary 503/504 error
      const fbStatus = extractGeminiHttpStatus(fallbackErr);
      if (fbStatus === 503 || fbStatus === 504 || fbStatus === 429) {
        lastError = fallbackErr;
      }
    }
  }

  throw classifyGeminiError(lastError, totalAttempts, primaryModel);
}

/**
 * Writes a structured, status-accurate JSON error response and Retry-After header.
 */
export function sendClassifiedAiError(
  res: Response,
  err: unknown,
  routeLabel: string
): void {
  const classified = classifyGeminiError(err);
  console.error(
    `[${routeLabel}] Request failed with HTTP ${classified.status} (${classified.code}) after ${classified.attempts} attempt(s):`,
    err instanceof Error ? err.message : err
  );

  if (classified.retryAfterSeconds) {
    res.setHeader('Retry-After', String(classified.retryAfterSeconds));
  }

  res.status(classified.status).json({
    error: classified.userMessage,
    code: classified.code,
    status: classified.status,
    retryable: classified.retryable,
    retryAfterSeconds: classified.retryAfterSeconds,
    attempts: classified.attempts,
  });
}
