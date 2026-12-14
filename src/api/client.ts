import { auth } from '../firebase';
import {
  ApiRequestError,
  computeClientRetryDelayMs,
  parseRetryAfterHeaderSeconds,
} from '../utils/apiError';

/**
 * Categorized HTTP error interceptor & API client for DataClean AI.
 *
 * Explicitly categorizes and handles:
 * - 400 Bad Request       (VALIDATION)
 * - 401 Unauthorized      (AUTHENTICATION — with automatic token refresh retry)
 * - 403 Forbidden         (AUTHORIZATION)
 * - 404 Not Found         (NOT_FOUND)
 * - 429 Too Many Requests (RATE_LIMIT — honors Retry-After)
 * - 500 Internal Error    (SERVER_ERROR)
 * - 503 Unavailable       (SERVICE_UNAVAILABLE — automatic retry w/ backoff + jitter + Retry-After)
 * - 504 Gateway Timeout   (TIMEOUT — automatic retry w/ backoff + jitter)
 */

export enum ApiErrorCategory {
  VALIDATION = 'VALIDATION',
  AUTHENTICATION = 'AUTHENTICATION',
  AUTHORIZATION = 'AUTHORIZATION',
  NOT_FOUND = 'NOT_FOUND',
  RATE_LIMIT = 'RATE_LIMIT',
  SERVER_ERROR = 'SERVER_ERROR',
  SERVICE_UNAVAILABLE = 'SERVICE_UNAVAILABLE',
  TIMEOUT = 'TIMEOUT',
  NETWORK = 'NETWORK',
  UNKNOWN = 'UNKNOWN',
}

export type HandledHttpStatus = 400 | 401 | 403 | 404 | 429 | 500 | 503 | 504;

/**
 * Resolves a relative API path against optional VITE_API_BASE_URL when configured,
 * otherwise keeps same-origin relative URLs (e.g. "/api/billing/me").
 */
export function resolveApiUrl(url: string, explicitBaseUrl?: string): string {
  const trimmedUrl = url.trim();
  if (/^https?:\/\//i.test(trimmedUrl)) {
    return trimmedUrl;
  }

  const rawBase =
    explicitBaseUrl !== undefined
      ? explicitBaseUrl
      : typeof import.meta !== 'undefined' &&
          typeof import.meta.env?.VITE_API_BASE_URL === 'string'
        ? import.meta.env.VITE_API_BASE_URL
        : '';
  const sanitizedBase = rawBase.trim().replace(/\/+$/, '');
  const normalizedPath = trimmedUrl.startsWith('/') ? trimmedUrl : `/${trimmedUrl}`;
  return sanitizedBase ? `${sanitizedBase}${normalizedPath}` : normalizedPath;
}

export interface CategorizedErrorMetadata {
  status: number;
  category: ApiErrorCategory;
  code: string;
  title: string;
  userMessage: string;
  actionHint: string;
  retryable: boolean;
  retryAfterSeconds?: number;
  endpoint?: string;
  attempts: number;
}

export class CategorizedApiError extends ApiRequestError {
  public readonly category: ApiErrorCategory;
  public readonly title: string;
  public readonly userMessage: string;
  public readonly actionHint: string;
  public readonly endpoint?: string;

  constructor(meta: CategorizedErrorMetadata) {
    super(meta.userMessage, {
      status: meta.status,
      code: meta.code,
      retryable: meta.retryable,
      retryAfterSeconds: meta.retryAfterSeconds,
      attempts: meta.attempts,
    });
    this.name = 'CategorizedApiError';
    this.category = meta.category;
    this.title = meta.title;
    this.userMessage = meta.userMessage;
    this.actionHint = meta.actionHint;
    this.endpoint = meta.endpoint;
  }
}

export interface ServerErrorPayload {
  error?: string;
  message?: string;
  code?: string;
  retryable?: boolean;
  retryAfterSeconds?: number;
}

export interface CategorizeOptions {
  endpoint?: string;
  retryAfterSeconds?: number;
  attempts?: number;
}

/**
 * Categorizes HTTP status codes (specifically 400, 401, 403, 429, 500, 503, 504,
 * plus network errors) into structured, user-friendly feedback objects.
 */
export function categorizeHttpError(
  status: number,
  payload?: ServerErrorPayload | null,
  options: CategorizeOptions = {}
): CategorizedApiError {
  const serverMessage =
    typeof payload?.error === 'string' && payload.error.trim()
      ? payload.error.trim()
      : typeof payload?.message === 'string' && payload.message.trim()
        ? payload.message.trim()
        : '';

  const retryAfterSeconds =
    options.retryAfterSeconds ??
    (typeof payload?.retryAfterSeconds === 'number' && payload.retryAfterSeconds > 0
      ? payload.retryAfterSeconds
      : undefined);

  const attempts = options.attempts ?? 1;
  const endpoint = options.endpoint;

  switch (status) {
    case 400:
      return new CategorizedApiError({
        status: 400,
        category: ApiErrorCategory.VALIDATION,
        code: payload?.code || 'BAD_REQUEST',
        title: 'Invalid Request (400)',
        userMessage:
          serverMessage ||
          'The request contained invalid input or an unsupported file format (400). Your data is preserved—please check your input and try again.',
        actionHint: 'Review your uploaded file, column names, or instructions and resubmit.',
        retryable: false,
        endpoint,
        attempts,
      });

    case 401:
      return new CategorizedApiError({
        status: 401,
        category: ApiErrorCategory.AUTHENTICATION,
        code: payload?.code || 'UNAUTHORIZED',
        title: 'Authentication Required (401)',
        userMessage:
          serverMessage ||
          'Your sign-in session has expired or could not be verified (401). Please sign in again to continue.',
        actionHint: 'Sign in again to refresh your account session.',
        retryable: false,
        endpoint,
        attempts,
      });

    case 402:
      return new CategorizedApiError({
        status: 402,
        category: ApiErrorCategory.AUTHORIZATION,
        code: payload?.code || 'PAYMENT_REQUIRED',
        title: 'Plan Limit or Subscription Required',
        userMessage:
          serverMessage ||
          'Your plan usage limit has been reached or an active subscription is required to continue.',
        actionHint: 'Review your usage limits or upgrade your subscription plan.',
        retryable: false,
        endpoint,
        attempts,
      });

    case 403:
      return new CategorizedApiError({
        status: 403,
        category: ApiErrorCategory.AUTHORIZATION,
        code: payload?.code || 'FORBIDDEN',
        title: 'Access Denied (403)',
        userMessage:
          serverMessage ||
          'You do not have permission to perform this action, or the AI service credentials lack access (403).',
        actionHint: 'Verify your account permissions or contact an administrator if this persists.',
        retryable: false,
        endpoint,
        attempts,
      });

    case 404: {
      const endpointLabel = endpoint ? ` (${endpoint})` : '';
      return new CategorizedApiError({
        status: 404,
        category: ApiErrorCategory.NOT_FOUND,
        code: payload?.code || 'NOT_FOUND',
        title: 'API Endpoint Not Found (404)',
        userMessage:
          serverMessage ||
          `The requested backend API route${endpointLabel} could not be reached (HTTP 404). The server may be updating or API routing is unavailable—your files and inputs are safely preserved.`,
        actionHint:
          'Refresh the page and try again. If this persists on a hosted deployment, verify backend API routing (/api/*).',
        retryable: false,
        endpoint,
        attempts,
      });
    }

    case 429: {
      const waitHint = retryAfterSeconds
        ? `Please wait about ${retryAfterSeconds} second${retryAfterSeconds === 1 ? '' : 's'} and click Retry Now.`
        : 'Wait a few seconds and click Retry Now.';
      return new CategorizedApiError({
        status: 429,
        category: ApiErrorCategory.RATE_LIMIT,
        code: payload?.code || 'RATE_LIMITED',
        title: 'Too Many Requests (429)',
        userMessage:
          serverMessage ||
          `Request rate limit or AI quota reached (429). Your files and inputs are safely preserved—${waitHint}`,
        actionHint: waitHint,
        retryable: payload?.retryable ?? true,
        retryAfterSeconds,
        endpoint,
        attempts,
      });
    }

    case 500:
      return new CategorizedApiError({
        status: 500,
        category: ApiErrorCategory.SERVER_ERROR,
        code: payload?.code || 'INTERNAL_ERROR',
        title: 'Internal Server Error (500)',
        userMessage:
          serverMessage ||
          'The server encountered an unexpected error while processing your request (500). Your files and inputs are safely preserved—please click Retry Now.',
        actionHint: 'Click Retry Now. If the issue repeats, try a smaller dataset or contact support.',
        retryable: payload?.retryable ?? true,
        endpoint,
        attempts,
      });

    case 503: {
      const waitText = retryAfterSeconds
        ? `in ~${retryAfterSeconds}s`
        : 'in a few seconds';
      return new CategorizedApiError({
        status: 503,
        category: ApiErrorCategory.SERVICE_UNAVAILABLE,
        code: payload?.code || 'SERVICE_UNAVAILABLE',
        title: 'AI Service Temporarily Busy (503)',
        userMessage:
          serverMessage ||
          `The selected AI model is currently experiencing high demand (503). Your uploaded files, datasets, and inputs are safely preserved—please click Retry Now ${waitText}.`,
        actionHint: `Click Retry Now ${waitText} once demand subsides.`,
        retryable: payload?.retryable ?? true,
        retryAfterSeconds,
        endpoint,
        attempts,
      });
    }

    case 504:
      return new CategorizedApiError({
        status: 504,
        category: ApiErrorCategory.TIMEOUT,
        code: payload?.code || 'GATEWAY_TIMEOUT',
        title: 'Request Timed Out (504)',
        userMessage:
          serverMessage ||
          'The request timed out while waiting for the AI model to respond (504). Your files and datasets are safely preserved—click Retry Now or process a smaller batch.',
        actionHint: 'Click Retry Now or split large files into smaller batches.',
        retryable: payload?.retryable ?? true,
        retryAfterSeconds,
        endpoint,
        attempts,
      });

    case 0:
      return new CategorizedApiError({
        status: 0,
        category: ApiErrorCategory.NETWORK,
        code: payload?.code || 'NETWORK_ERROR',
        title: 'Network Connection Interrupted',
        userMessage:
          serverMessage ||
          'Unable to reach the server due to a network interruption. Your files and inputs are safely preserved—check your connection and click Retry Now.',
        actionHint: 'Verify your internet connection and click Retry Now.',
        retryable: true,
        endpoint,
        attempts,
      });

    default:
      if (status >= 200 && status < 300) {
        return new CategorizedApiError({
          status,
          category: ApiErrorCategory.SERVER_ERROR,
          code: payload?.code || 'INVALID_RESPONSE',
          title: 'Unexpected Server Response',
          userMessage:
            serverMessage ||
            'The server returned an unexpected non-JSON or incomplete response instead of valid API data. Your files and inputs are preserved—please click Retry Now or refresh the page.',
          actionHint: 'Click Retry Now. If the issue persists, refresh the app and try again.',
          retryable: payload?.retryable ?? true,
          retryAfterSeconds,
          endpoint,
          attempts,
        });
      }

      return new CategorizedApiError({
        status,
        category: ApiErrorCategory.UNKNOWN,
        code: payload?.code || 'HTTP_ERROR',
        title: `Request Failed (HTTP ${status})`,
        userMessage:
          serverMessage ||
          `The request could not be completed (HTTP ${status}). Your files and inputs are preserved.`,
        actionHint: status >= 500 ? 'Click Retry Now to try again.' : 'Review your request and try again.',
        retryable: payload?.retryable ?? status >= 500,
        retryAfterSeconds,
        endpoint,
        attempts,
      });
  }
}

export interface ApiRequestConfig {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: unknown;
  requireAuth?: boolean;
  maxRetries?: number;
  dedupeKey?: string;
  onStatusUpdate?: (statusText: string) => void;
  signal?: AbortSignal;
}

export interface ApiResponseContext<T = unknown> {
  status: number;
  headers: Headers;
  data: T;
  config: ApiRequestConfig;
}

export type RequestInterceptor = (
  config: ApiRequestConfig
) => Promise<ApiRequestConfig> | ApiRequestConfig;

export type ResponseSuccessInterceptor = <T>(
  response: ApiResponseContext<T>
) => Promise<ApiResponseContext<T>> | ApiResponseContext<T>;

export type ResponseErrorInterceptor = (
  error: CategorizedApiError
) => Promise<CategorizedApiError> | CategorizedApiError;

export type ApiErrorListener = (error: CategorizedApiError) => void;

const errorListeners = new Set<ApiErrorListener>();

/**
 * Subscribe to categorized errors emitted by the response error interceptor.
 * Returns an unsubscribe function.
 */
export function onApiError(listener: ApiErrorListener): () => void {
  errorListeners.add(listener);
  return () => {
    errorListeners.delete(listener);
  };
}

/**
 * Runs an HTTP failure through the global error categorization & listener pipeline.
 * Also used by XHR-based uploads so every API surface shares identical error handling.
 */
export function interceptHttpError(
  status: number,
  payload?: ServerErrorPayload | null,
  options: CategorizeOptions = {}
): CategorizedApiError {
  const categorized = categorizeHttpError(status, payload, options);
  notifyErrorListeners(categorized);
  return categorized;
}

function notifyErrorListeners(error: CategorizedApiError): void {
  errorListeners.forEach((listener) => {
    try {
      listener(error);
    } catch {
      // Never allow a UI error listener to break request rejection flow
    }
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ApiClientDependencies {
  fetchImpl?: typeof fetch;
  getAuthToken?: (forceRefresh: boolean) => Promise<string | null>;
  sleepImpl?: (ms: number) => Promise<void>;
}

export class ApiClient {
  private readonly requestInterceptors: RequestInterceptor[] = [];
  private readonly responseSuccessInterceptors: ResponseSuccessInterceptor[] = [];
  private readonly responseErrorInterceptors: ResponseErrorInterceptor[] = [];
  private readonly inFlightKeys = new Set<string>();
  private readonly fetchImpl: typeof fetch;
  private readonly getAuthToken: (forceRefresh: boolean) => Promise<string | null>;
  private readonly sleepImpl: (ms: number) => Promise<void>;

  public readonly interceptors = {
    request: {
      use: (onFulfilled: RequestInterceptor): (() => void) => {
        this.requestInterceptors.push(onFulfilled);
        return () => {
          const idx = this.requestInterceptors.indexOf(onFulfilled);
          if (idx >= 0) this.requestInterceptors.splice(idx, 1);
        };
      },
    },
    response: {
      use: (
        onFulfilled?: ResponseSuccessInterceptor,
        onRejected?: ResponseErrorInterceptor
      ): (() => void) => {
        if (onFulfilled) this.responseSuccessInterceptors.push(onFulfilled);
        if (onRejected) this.responseErrorInterceptors.push(onRejected);
        return () => {
          if (onFulfilled) {
            const i = this.responseSuccessInterceptors.indexOf(onFulfilled);
            if (i >= 0) this.responseSuccessInterceptors.splice(i, 1);
          }
          if (onRejected) {
            const j = this.responseErrorInterceptors.indexOf(onRejected);
            if (j >= 0) this.responseErrorInterceptors.splice(j, 1);
          }
        };
      },
    },
  };

  constructor(deps: ApiClientDependencies = {}) {
    this.fetchImpl = deps.fetchImpl ?? ((...args) => fetch(...args));
    this.sleepImpl = deps.sleepImpl ?? sleep;
    this.getAuthToken =
      deps.getAuthToken ??
      (async (forceRefresh: boolean) => {
        const user = auth.currentUser;
        if (!user) return null;
        return user.getIdToken(forceRefresh);
      });

    // Register default error handling interceptor to ensure every rejected error is
    // categorized (400, 401, 403, 429, 500, 503, 504) and broadcast for user feedback.
    this.interceptors.response.use(undefined, (err) => {
      notifyErrorListeners(err);
      return err;
    });
  }

  private async runErrorInterceptors(error: CategorizedApiError): Promise<CategorizedApiError> {
    let current = error;
    for (const interceptor of this.responseErrorInterceptors) {
      current = await interceptor(current);
    }
    return current;
  }

  public async request<T>(initialConfig: ApiRequestConfig): Promise<T> {
    let config: ApiRequestConfig = {
      method: 'GET',
      requireAuth: true,
      maxRetries: 3,
      ...initialConfig,
      headers: { ...(initialConfig.headers || {}) },
    };

    for (const interceptor of this.requestInterceptors) {
      config = await interceptor(config);
    }

    const lockKey = config.dedupeKey;
    if (lockKey && this.inFlightKeys.has(lockKey)) {
      const dupErr = categorizeHttpError(
        429,
        {
          error: 'A request is already in progress. Please wait for it to finish.',
          code: 'DUPLICATE_REQUEST',
          retryable: false,
        },
        { endpoint: config.url, attempts: 0 }
      );
      throw await this.runErrorInterceptors(dupErr);
    }

    if (config.requireAuth) {
      const initialToken = await this.getAuthToken(false);
      if (!initialToken) {
        const authErr = categorizeHttpError(
          401,
          { error: 'Please sign in to run AI data processing.' },
          { endpoint: config.url, attempts: 0 }
        );
        throw await this.runErrorInterceptors(authErr);
      }
    }

    const maxRetries = Math.max(0, Math.min(3, config.maxRetries ?? 3));
    if (lockKey) this.inFlightKeys.add(lockKey);

    try {
      let lastError: CategorizedApiError | null = null;

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const executeFetch = async (forceRefreshToken: boolean): Promise<Response> => {
          const headers: Record<string, string> = {
            'X-Client-Retry-Managed': '1',
            ...(config.headers || {}),
          };

          if (config.body !== undefined && !(config.body instanceof FormData) && !headers['Content-Type']) {
            headers['Content-Type'] = 'application/json';
          }

          if (config.requireAuth) {
            const token = await this.getAuthToken(forceRefreshToken);
            if (token) {
              headers.Authorization = `Bearer ${token}`;
            }
          }

          const targetUrl = resolveApiUrl(config.url);
          return this.fetchImpl(targetUrl, {
            method: config.method || 'GET',
            credentials: 'same-origin',
            headers,
            body:
              config.body === undefined
                ? undefined
                : config.body instanceof FormData || typeof config.body === 'string'
                  ? config.body
                  : JSON.stringify(config.body),
            signal: config.signal,
          });
        };

        let response: Response;
        try {
          response = await executeFetch(false);
          // Automatic single token refresh on 401 before surfacing AUTHENTICATION error
          if (response.status === 401 && config.requireAuth) {
            response = await executeFetch(true);
          }
        } catch {
          const netErr = categorizeHttpError(
            0,
            { error: 'Network error while contacting the server. Your files and inputs are preserved.' },
            { endpoint: config.url, attempts: attempt + 1 }
          );
          lastError = netErr;

          if (attempt < maxRetries) {
            const delayMs = computeClientRetryDelayMs(attempt + 1);
            const delaySec = Math.max(1, Math.round(delayMs / 1000));
            config.onStatusUpdate?.(
              `Connection interrupted. Retrying automatically in ${delaySec}s (retry ${attempt + 1} of ${maxRetries})...`
            );
            await this.sleepImpl(delayMs);
            continue;
          }
          throw await this.runErrorInterceptors(netErr);
        }

        const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
        let rawPayload: (ServerErrorPayload & T) | Record<string, unknown> = {};
        let isInvalidNonJsonOk = false;

        if (typeof response.text === 'function') {
          const rawText = await response.text().catch(() => '');
          const trimmed = rawText.trim();
          const looksLikeHtml =
            contentType.includes('text/html') || /^\s*<(?:!doctype|html)\b/i.test(trimmed);

          if (trimmed) {
            try {
              rawPayload = JSON.parse(trimmed) as ServerErrorPayload & T;
            } catch {
              if (response.ok && (looksLikeHtml || config.url.startsWith('/api/'))) {
                isInvalidNonJsonOk = true;
              }
            }
          } else if (response.ok && looksLikeHtml) {
            isInvalidNonJsonOk = true;
          }

          if (response.ok && looksLikeHtml) {
            isInvalidNonJsonOk = true;
          }
        } else {
          rawPayload = (await response.json().catch(() => ({}))) as ServerErrorPayload & T;
        }

        if (response.ok && !isInvalidNonJsonOk) {
          let ctx: ApiResponseContext<T> = {
            status: response.status,
            headers: response.headers,
            data: rawPayload as T,
            config,
          };
          for (const interceptor of this.responseSuccessInterceptors) {
            ctx = await interceptor(ctx);
          }
          return ctx.data;
        }

        if (response.ok && isInvalidNonJsonOk) {
          const invalidRespErr = categorizeHttpError(
            response.status,
            {
              code: 'INVALID_RESPONSE',
              retryable: true,
              error:
                'The API returned an HTML page instead of JSON data. Your preview session may need a refresh or the backend service is still starting. Your files and inputs are preserved.',
            },
            { endpoint: config.url, attempts: attempt + 1 }
          );
          throw await this.runErrorInterceptors(invalidRespErr);
        }

        const retryAfterHeader = parseRetryAfterHeaderSeconds(
          response.headers?.get?.('Retry-After')
        );
        const categorizedError = categorizeHttpError(response.status, rawPayload, {
          endpoint: config.url,
          retryAfterSeconds: retryAfterHeader,
          attempts: attempt + 1,
        });
        lastError = categorizedError;

        // Auto-retry transient 503 UNAVAILABLE and 504 GATEWAY_TIMEOUT up to maxRetries (3)
        // Never retry non-retryable 503s (such as AI processing paused or payment provider unconfigured)
        const shouldAutoRetry =
          (response.status === 503 || response.status === 504) && categorizedError.retryable;
        if (shouldAutoRetry && attempt < maxRetries) {
          const delayMs = computeClientRetryDelayMs(attempt + 1, categorizedError.retryAfterSeconds);
          const delaySec = Math.max(1, Math.round(delayMs / 1000));
          config.onStatusUpdate?.(
            response.status === 503
              ? `AI model experiencing high demand (503). Retrying automatically in ${delaySec}s (retry ${attempt + 1} of ${maxRetries})...`
              : `Request timed out (504). Retrying automatically in ${delaySec}s (retry ${attempt + 1} of ${maxRetries})...`
          );
          await this.sleepImpl(delayMs);
          continue;
        }

        throw await this.runErrorInterceptors(categorizedError);
      }

      const fallbackErr =
        lastError ||
        categorizeHttpError(503, undefined, {
          endpoint: config.url,
          attempts: maxRetries + 1,
        });
      throw await this.runErrorInterceptors(fallbackErr);
    } finally {
      if (lockKey) this.inFlightKeys.delete(lockKey);
    }
  }

  public get<T>(
    url: string,
    options: Omit<ApiRequestConfig, 'url' | 'method' | 'body'> = {}
  ): Promise<T> {
    return this.request<T>({ ...options, url, method: 'GET' });
  }

  public post<T>(
    url: string,
    body?: unknown,
    options: Omit<ApiRequestConfig, 'url' | 'method' | 'body'> = {}
  ): Promise<T> {
    return this.request<T>({
      ...options,
      url,
      method: 'POST',
      body,
      dedupeKey: options.dedupeKey ?? url,
    });
  }

  public patch<T>(
    url: string,
    body?: unknown,
    options: Omit<ApiRequestConfig, 'url' | 'method' | 'body'> = {}
  ): Promise<T> {
    return this.request<T>({
      ...options,
      url,
      method: 'PATCH',
      body,
      dedupeKey: options.dedupeKey ?? url,
    });
  }
}

export const apiClient = new ApiClient();
