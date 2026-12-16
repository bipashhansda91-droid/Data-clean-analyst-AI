import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import multer from 'multer';
import mammoth from 'mammoth';
import JSZip from 'jszip';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  buildXlsxArrayBuffer,
  matrixToCsvText,
  parseCsvTextToMatrix,
  readXlsxToSheets,
} from './src/utils/excelWorkbook.ts';
import { runLocalDeterministicClean } from './src/utils/dataQuality.ts';
import {
  computeDataQualityScore,
  detectDatasetPatternsAndInsights,
} from './src/utils/dataAnalytics.ts';
import { validateFileSignature } from './src/utils/fileValidation.ts';
import {
  generateContentWithRetry,
  resolvePrimaryGeminiModel,
  sendClassifiedAiError,
} from './src/utils/geminiResilience.ts';
import {
  saasStore,
  SaasEnforcementError,
} from './server/saasStore.ts';
import {
  getPayPerFileOfferForRegion,
  PLAN_ORDER,
  type PublicUsageRecord,
  type SaasPlanId,
} from './src/shared/saasPlans.ts';

interface SaasAuthContext {
  uid: string;
  email?: string;
  displayName?: string;
  emailVerified?: boolean;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load Firebase projectId for cryptographic ID token verification (zero IAM required)
function resolveFirebaseProjectId(): string {
  const candidatePaths = [
    path.resolve(__dirname, 'firebase-applet-config.json'),
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(__dirname, '..', 'firebase-applet-config.json'),
  ];

  for (const candidatePath of candidatePaths) {
    try {
      if (fs.existsSync(candidatePath)) {
        const cfg = JSON.parse(fs.readFileSync(candidatePath, 'utf-8'));
        if (typeof cfg?.projectId === 'string' && cfg.projectId.trim()) {
          return cfg.projectId.trim();
        }
      }
    } catch {
      // Try next candidate path or environment variable fallback
    }
  }

  return (
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.VITE_FIREBASE_PROJECT_ID?.trim() ||
    ''
  );
}

const firebaseProjectId = resolveFirebaseProjectId();

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

interface AuthenticatedRequest extends Request {
  authUser?: {
    uid: string;
    email?: string;
    displayName?: string;
    emailVerified?: boolean;
  };
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getServerRetryBudget(req: Request): number {
  return req.headers['x-client-retry-managed'] === '1' ? 1 : 3;
}

async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!firebaseProjectId) {
    res.status(503).json({
      error: 'Authentication service is not configured on the server.',
      code: 'AUTH_NOT_CONFIGURED',
      retryable: false,
    });
    return;
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication token is empty.' });
    return;
  }

  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${firebaseProjectId}`,
      audience: firebaseProjectId,
    });

    const uid = typeof payload.sub === 'string' ? payload.sub : '';
    if (!uid) {
      res.status(401).json({ error: 'Invalid authentication token subject.' });
      return;
    }

    if (payload.email_verified !== true) {
      res.status(403).json({
        error: 'Please verify your email address before accessing DataClean AI.',
        code: 'EMAIL_NOT_VERIFIED',
        retryable: false,
      });
      return;
    }

    req.authUser = {
      uid,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      displayName: typeof payload.name === 'string' ? payload.name : undefined,
      emailVerified: true,
    };
    next();
  } catch (err) {
    console.error('Firebase token verification failed:', err);
    res.status(401).json({ error: 'Invalid or expired Firebase authentication token.' });
  }
}

function toSaasAuth(req: AuthenticatedRequest): SaasAuthContext {
  return {
    uid: req.authUser?.uid || '',
    email: req.authUser?.email,
    displayName: req.authUser?.displayName,
    emailVerified: req.authUser?.emailVerified,
  };
}

function requireAdminAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.authUser || !saasStore.isAdminUser(toSaasAuth(req))) {
    res.status(403).json({
      error: 'Administrator access is required to view or manage platform controls.',
      code: 'ADMIN_REQUIRED',
      retryable: false,
    });
    return;
  }
  next();
}

function handleRouteError(res: Response, err: unknown, routeLabel: string): void {
  if (err instanceof SaasEnforcementError) {
    res.status(err.status).json({
      error: err.message,
      code: err.code,
      status: err.status,
      retryable: false,
      ...(err.details ? { details: err.details } : {}),
    });
    return;
  }
  sendClassifiedAiError(res, err, routeLabel);
}

function handleAdminRouteError(
  res: Response,
  err: unknown,
  routeLabel: string,
  actorUid?: string
): void {
  if (err instanceof SaasEnforcementError) {
    console.warn(`[ADMIN_API] ${routeLabel} rejected (${err.status} ${err.code}): ${err.message}`, {
      actorUid: actorUid || 'unknown',
    });
    res.status(err.status).json({
      error: err.message,
      code: err.code,
      status: err.status,
      retryable: false,
      ...(err.details ? { details: err.details } : {}),
    });
    return;
  }

  const message = err instanceof Error ? err.message : String(err ?? 'Unknown admin error');
  console.error(`[ADMIN_API_ERROR] ${routeLabel} failed with HTTP 500`, {
    actorUid: actorUid || 'unknown',
    message,
    stack: err instanceof Error ? err.stack : undefined,
  });

  res.status(500).json({
    error: 'Admin service encountered an unexpected server error (HTTP 500). Please click Refresh Live Metrics or try again.',
    code: 'ADMIN_INTERNAL_ERROR',
    status: 500,
    retryable: true,
  });
}

function extractGeminiTokenUsage(
  response: { text?: string; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } },
  fallbackInputChars: number
): { inputTokens: number; outputTokens: number } {
  const meta = response.usageMetadata;
  const promptTokens =
    typeof meta?.promptTokenCount === 'number' && Number.isFinite(meta.promptTokenCount) && meta.promptTokenCount > 0
      ? Math.round(meta.promptTokenCount)
      : Math.max(1, Math.ceil(Math.max(1, fallbackInputChars) / 4));
  const rawOutput =
    (typeof meta?.candidatesTokenCount === 'number' && Number.isFinite(meta.candidatesTokenCount)
      ? meta.candidatesTokenCount
      : 0) +
    (typeof meta?.thoughtsTokenCount === 'number' && Number.isFinite(meta.thoughtsTokenCount)
      ? meta.thoughtsTokenCount
      : 0);
  const outputTokens =
    rawOutput > 0
      ? Math.round(rawOutput)
      : Math.max(1, Math.ceil(Math.max(1, (response.text || '').length) / 4));
  return {
    inputTokens: Math.max(0, promptTokens),
    outputTokens: Math.max(0, outputTokens),
  };
}

async function executeGuardedGeminiCall<T extends { text?: string; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } }>(
  req: AuthenticatedRequest,
  meta: {
    action: string;
    fileName?: string;
    estimatedInputChars: number;
    estimatedOutputTokens?: number;
  },
  invoke: (model: string) => Promise<T>
): Promise<T> {
  const model = resolvePrimaryGeminiModel();
  const authCtx = toSaasAuth(req);
  const estimatedInputTokens = Math.max(50, Math.ceil(Math.max(1, meta.estimatedInputChars) / 4));
  const reservation = await saasStore.reserveAiExecution(authCtx, {
    estimatedInputTokens,
    estimatedOutputTokens: meta.estimatedOutputTokens ?? 1200,
    model,
  });

  try {
    const response = await invoke(model);
    const usage = extractGeminiTokenUsage(response, meta.estimatedInputChars);
    const normalizedAction: PublicUsageRecord['action'] =
      meta.action === 'ai_clean' ||
      meta.action === 'ai_extract' ||
      meta.action === 'ai_transform' ||
      meta.action === 'ai_analysis' ||
      meta.action === 'ai_support' ||
      meta.action === 'file_upload'
        ? meta.action
        : meta.action.includes('support')
          ? 'ai_support'
          : meta.action.includes('extract') || meta.action.includes('pdf')
            ? 'ai_extract'
            : meta.action.includes('transform')
              ? 'ai_transform'
              : meta.action.includes('analy')
                ? 'ai_analysis'
                : 'ai_clean';
    await saasStore.settleAiExecution(authCtx, {
      reservationId: reservation.reservationId,
      action: normalizedAction,
      fileName: meta.fileName || 'Workspace dataset',
      model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
    });
    return response;
  } catch (err) {
    saasStore.releaseAiReservation(reservation.reservationId);
    throw err;
  }
}

function resolveAppBaseUrl(req: Request): string {
  const configured = (process.env.APP_URL || '').trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`.replace(/\/+$/, '');
}

function parseJsonSafely<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const unfenced = trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim();
    try {
      return JSON.parse(unfenced) as T;
    } catch {
      const start = unfenced.indexOf('{');
      const end = unfenced.lastIndexOf('}');
      if (start !== -1 && end > start) {
        try {
          return JSON.parse(unfenced.slice(start, end + 1)) as T;
        } catch {
          return fallback;
        }
      }
      return fallback;
    }
  }
}

function truncateUtf8Bytes(value: string, maxBytes: number): string {
  const str = String(value ?? '');
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) {
    return str;
  }
  let low = 0;
  let high = str.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(str.slice(0, mid), 'utf8') <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return str.slice(0, low);
}

function deduplicateColumns(rawColumns: unknown[], maxCols = 30): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (let i = 0; i < rawColumns.length && out.length < maxCols; i++) {
    const cleaned = truncateUtf8Bytes(String(rawColumns[i] ?? '').trim() || `Column_${i + 1}`, 74);
    const count = seen.get(cleaned) || 0;
    seen.set(cleaned, count + 1);
    const uniqueName = count === 0 ? cleaned : `${cleaned} (${count + 1})`;
    out.push(truncateUtf8Bytes(uniqueName, 80));
  }
  return out;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security headers for every response
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  next();
});

// Block public HTTP access to private server, database, secret, and configuration files (Audit Fix 10.4)
const BLOCKED_EXACT_PATHS = new Set([
  '/server.ts',
  '/server.js',
  '/server.mjs',
  '/server.cjs',
  '/package.json',
  '/package-lock.json',
  '/bun.lock',
  '/bun.lockb',
  '/yarn.lock',
  '/pnpm-lock.yaml',
  '/tsconfig.json',
  '/vite.config.ts',
  '/vite.config.js',
  '/eslint.config.js',
  '/eslint.config.mjs',
  '/firebase-blueprint.json',
  '/firestore.rules',
  '/firestore.rules.test.ts',
  '/firebase.json',
  '/.firebaserc',
  '/security_spec.md',
  '/audit.md',
  '/readme.md',
  '/metadata.json',
]);

const BLOCKED_PREFIXES = ['/data/', '/server/'];

function isSensitiveServerPath(rawUrlPath: string): boolean {
  let decoded = rawUrlPath;
  try {
    decoded = decodeURIComponent(rawUrlPath);
  } catch {
    return true;
  }
  const normalized = decoded.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();

  // Reject path traversal attempts
  if (normalized.includes('..') || normalized.includes('\0')) {
    return true;
  }

  // Never interfere with legitimate /api/* routes
  if (normalized.startsWith('/api/')) {
    return false;
  }

  // In Vite dev mode, allow Vite's own pre-bundled frontend dependency cache (/node_modules/.vite/)
  if (process.env.NODE_ENV !== 'production' && normalized.startsWith('/node_modules/.vite/')) {
    return false;
  }

  // Block hidden dotfiles/dotdirs (e.g., /.env, /.env.local, /.git/*) except /.well-known/
  const segments = normalized.split('/').filter(Boolean);
  if (
    segments.some((seg) => seg.startsWith('.') && seg !== '.well-known')
  ) {
    return true;
  }

  if (normalized === '/data' || normalized === '/server') {
    return true;
  }
  if (BLOCKED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return true;
  }
  if (BLOCKED_EXACT_PATHS.has(normalized)) {
    return true;
  }

  // Also block Vite /@fs/ filesystem access targeting private server/config files
  if (normalized.startsWith('/@fs/')) {
    if (
      normalized.includes('/data/') ||
      normalized.includes('/server/') ||
      normalized.endsWith('/server.ts') ||
      normalized.endsWith('/package.json') ||
      normalized.endsWith('/firebase-blueprint.json') ||
      normalized.endsWith('/firestore.rules') ||
      normalized.includes('/.env') ||
      normalized.endsWith('/audit.md')
    ) {
      return true;
    }
  }

  return false;
}

app.use((req: Request, res: Response, next: NextFunction) => {
  if (isSensitiveServerPath(req.path || req.originalUrl || '')) {
    res.status(404).type('text/plain').send('Not Found');
    return;
  }
  next();
});

// Memory-safe sliding window rate limiter with stale-key eviction and key cap (Audit Fix 6.1)
function createSlidingWindowRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  maxTrackedKeys?: number;
  keyGenerator: (req: AuthenticatedRequest) => string;
  message?: string;
}) {
  const buckets = new Map<string, number[]>();
  const maxTrackedKeys = options.maxTrackedKeys ?? 10_000;
  let lastSweepAt = Date.now();

  const evictStale = (now: number) => {
    for (const [k, stamps] of buckets.entries()) {
      const fresh = stamps.filter((t) => now - t < options.windowMs);
      if (fresh.length === 0) {
        buckets.delete(k);
      } else {
        buckets.set(k, fresh);
      }
    }
    if (buckets.size > maxTrackedKeys) {
      const overflow = buckets.size - maxTrackedKeys;
      let removed = 0;
      for (const k of buckets.keys()) {
        buckets.delete(k);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
    lastSweepAt = now;
  };

  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const now = Date.now();
    if (now - lastSweepAt >= options.windowMs || buckets.size > maxTrackedKeys) {
      evictStale(now);
    }

    const key = options.keyGenerator(req) || 'anon';
    const existing = buckets.get(key) || [];
    const timestamps = existing.filter((t) => now - t < options.windowMs);

    if (timestamps.length >= options.maxRequests) {
      const oldestTs = timestamps[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestTs + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.status(429).json({
        error:
          options.message ||
          'Too many requests in a short window. Please wait a few seconds and try again.',
        code: 'RATE_LIMITED',
        retryable: true,
        retryAfterSeconds,
      });
      return;
    }

    timestamps.push(now);
    buckets.delete(key);
    buckets.set(key, timestamps);
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.maxRequests - timestamps.length)));
    next();
  };
}

const rateLimitPublic = createSlidingWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 120,
  keyGenerator: (req) => `pub:${req.ip || 'anon'}`,
});

const rateLimitWebhook = createSlidingWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 120,
  keyGenerator: (req) => `wh:${req.ip || 'anon'}`,
});

const rateLimitBilling = createSlidingWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  keyGenerator: (req) => `bill:${req.authUser?.uid || req.ip || 'anon'}`,
});

const rateLimitAdmin = createSlidingWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 90,
  keyGenerator: (req) => `adm:${req.authUser?.uid || req.ip || 'anon'}`,
});

const rateLimitByUid = createSlidingWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 45,
  keyGenerator: (req) => `ai:${req.authUser?.uid || req.ip || 'anon'}`,
});

// Stripe Webhook MUST receive raw Buffer BEFORE express.json() for cryptographic HMAC-SHA256 verification
app.post(
  '/api/webhooks/stripe',
  rateLimitWebhook,
  express.raw({ type: 'application/json', limit: '2mb' }),
  async (req: Request, res: Response) => {
    try {
      const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
      if (!webhookSecret) {
        res.status(503).json({
          error: 'Stripe webhook secret is not configured on the server.',
          code: 'WEBHOOK_NOT_CONFIGURED',
        });
        return;
      }

      const sigHeader = req.headers['stripe-signature'];
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body || ''), 'utf8');
      const verified = saasStore.verifyStripeWebhookSignature(
        rawBody,
        typeof sigHeader === 'string' ? sigHeader : undefined,
        webhookSecret
      );
      if (!verified) {
        res.status(400).json({
          error: 'Invalid Stripe webhook signature.',
          code: 'INVALID_WEBHOOK_SIGNATURE',
        });
        return;
      }

      let event: Parameters<typeof saasStore.processVerifiedStripeEvent>[0];
      try {
        event = JSON.parse(rawBody.toString('utf8')) as Parameters<typeof saasStore.processVerifiedStripeEvent>[0];
      } catch {
        res.status(400).json({ error: 'Invalid JSON payload in Stripe webhook.' });
        return;
      }

      if (!event || typeof event.id !== 'string' || typeof event.type !== 'string') {
        res.status(400).json({ error: 'Malformed Stripe webhook event payload.' });
        return;
      }

      const result = await saasStore.processVerifiedStripeEvent(event);
      res.json({ received: true, ...result });
    } catch (err) {
      console.error('Stripe webhook processing error:', err);
      res.status(500).json({ error: 'Webhook processing failed.' });
    }
  }
);

app.use(express.json({ limit: '12mb' }));

function replaceMissingInText(value: string): string {
  return value.replace(/\[MISSING\]/gi, 'NA').replace(/\bMISSING\b/g, 'NA');
}

function replaceMissingInCell(value: string): string {
  const trimmed = value.trim();
  if (/^\[?missing\]?$/i.test(trimmed)) {
    return 'NA';
  }
  return replaceMissingInText(value);
}

function formatCellValue(cell: unknown): string {
  if (cell === null || cell === undefined) return '';
  if (cell instanceof Date && !Number.isNaN(cell.getTime())) {
    const y = cell.getFullYear();
    const m = String(cell.getMonth() + 1).padStart(2, '0');
    const d = String(cell.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return replaceMissingInCell(String(cell));
}

function flattenJsonObject(
  obj: Record<string, unknown>,
  prefix = '',
  out: Record<string, string> = {}
): Record<string, string> {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v === null || v === undefined) {
      out[key] = '';
    } else if (Array.isArray(v)) {
      out[key] = v
        .map((item) => (typeof item === 'object' && item !== null ? JSON.stringify(item) : String(item)))
        .join(', ');
    } else if (typeof v === 'object') {
      flattenJsonObject(v as Record<string, unknown>, key, out);
    } else {
      out[key] = replaceMissingInCell(String(v));
    }
  }
  return out;
}

function parseJsonBufferToTable(buffer: Buffer): {
  columns: string[];
  rows: Record<string, string>[];
  extractedText: string;
  extractedRowCount: number;
} {
  const rawStr = buffer.toString('utf-8').replace(/^\uFEFF/, '').trim();
  if (!rawStr) {
    throw new Error('The uploaded JSON file is empty.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawStr);
  } catch {
    // Attempt NDJSON / JSON Lines fallback (one JSON object per non-empty line)
    const ndLines = rawStr
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (ndLines.length >= 2) {
      try {
        parsed = ndLines.map((line) => JSON.parse(line));
      } catch {
        throw new Error('Invalid JSON syntax. Please check commas, quotes, or brackets and try again.');
      }
    } else {
      throw new Error('Invalid JSON syntax. Please check commas, quotes, or brackets and try again.');
    }
  }

  let items: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    for (const candidateKey of ['data', 'rows', 'items', 'records', 'results', 'entries', 'list']) {
      if (Array.isArray(record[candidateKey])) {
        items = record[candidateKey] as unknown[];
        break;
      }
    }
    if (!items) {
      items = [record];
    }
  } else {
    items = [{ Value: String(parsed) }];
  }

  const flattenedList = items.slice(0, 200).map((item) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      return flattenJsonObject(item as Record<string, unknown>);
    }
    return { Value: item === null || item === undefined ? '' : String(item) };
  });

  const colSet = new Set<string>();
  flattenedList.forEach((row) => Object.keys(row).forEach((k) => colSet.add(k)));
  const columns = deduplicateColumns(Array.from(colSet), 30);
  const rows = flattenedList.map((row) => {
    const rec: Record<string, string> = {};
    columns.forEach((col) => {
      rec[col] = row[col] ?? '';
    });
    return rec;
  });

  const prettyText = truncateUtf8Bytes(
    replaceMissingInText(JSON.stringify(parsed, null, 2)),
    60000
  );

  return {
    columns,
    rows,
    extractedText: prettyText,
    extractedRowCount: items.length,
  };
}

function splitDelimitedLine(line: string, delim: string): string[] {
  if (delim !== ',') {
    return line.split(delim).map((p) => p.trim().replace(/^"(.*)"$/, '$1'));
  }
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function tryParseKeyValueBlocks(text: string): {
  columns: string[];
  rows: Record<string, string>[];
} {
  const blocks = text
    .split(/\n\s*\n+/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length < 2) return { columns: [], rows: [] };

  const parsedBlocks: Record<string, string>[] = [];
  const colOrder: string[] = [];
  for (const block of blocks.slice(0, 200)) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const kvPairs = lines
      .map((l) => l.match(/^([A-Za-z][A-Za-z0-9 _/-]{1,36}):\s*(.+)$/))
      .filter((m): m is RegExpMatchArray => Boolean(m));
    if (kvPairs.length < 2) continue;
    const rec: Record<string, string> = {};
    for (const match of kvPairs) {
      const key = match[1].trim();
      const val = replaceMissingInCell(match[2].trim());
      if (!colOrder.includes(key)) colOrder.push(key);
      rec[key] = val;
    }
    parsedBlocks.push(rec);
  }

  if (parsedBlocks.length < 2 || colOrder.length < 2) {
    return { columns: [], rows: [] };
  }

  const columns = deduplicateColumns(colOrder, 30);
  const rows = parsedBlocks.map((b) => {
    const rec: Record<string, string> = {};
    columns.forEach((col) => {
      rec[col] = b[col] ?? '';
    });
    return rec;
  });
  return { columns, rows };
}

function tryParseDelimitedText(text: string): {
  columns: string[];
  rows: Record<string, string>[];
} {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return { columns: [], rows: [] };

  const delimiters = ['\t', '|', ';', ','];
  for (const delim of delimiters) {
    const firstParts = splitDelimitedLine(lines[0], delim);
    if (firstParts.length < 2 || firstParts.length > 30) continue;
    const sampleLines = lines.slice(1, Math.min(lines.length, 8));
    const consistentCount = sampleLines.filter(
      (l) => splitDelimitedLine(l, delim).length === firstParts.length
    ).length;
    if (consistentCount >= Math.max(1, Math.floor(sampleLines.length * 0.7))) {
      const columns = deduplicateColumns(firstParts, 30);
      const rows = lines.slice(1, 201).map((line) => {
        const parts = splitDelimitedLine(line, delim);
        const rec: Record<string, string> = {};
        columns.forEach((col, idx) => {
          rec[col] = replaceMissingInCell((parts[idx] ?? '').trim());
        });
        return rec;
      });
      return { columns, rows };
    }
  }
  return tryParseKeyValueBlocks(text);
}

function extractHtmlTableFromDocx(html: string): {
  columns: string[];
  rows: Record<string, string>[];
} {
  const tableMatches = html.match(/<table[\s\S]*?<\/table>/gi);
  if (!tableMatches || tableMatches.length === 0) return { columns: [], rows: [] };

  const decodeEntities = (s: string) =>
    s
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  let bestMatrix: string[][] = [];
  for (const tableHtml of tableMatches) {
    const rowMatches = tableHtml.match(/<tr[\s\S]*?<\/tr>/gi);
    if (!rowMatches || rowMatches.length < 2) continue;
    const matrix = rowMatches
      .map((tr) => {
        const cells = tr.match(/<(?:th|td)[\s\S]*?<\/(?:th|td)>/gi) || [];
        return cells.map((c) => decodeEntities(c));
      })
      .filter((r) => r.some((cell) => cell.length > 0));
    if (matrix.length >= 2 && matrix.length > bestMatrix.length) {
      bestMatrix = matrix;
    }
  }

  if (bestMatrix.length < 2) return { columns: [], rows: [] };

  const columns = deduplicateColumns(bestMatrix[0], 30);
  const rows = bestMatrix.slice(1, 201).map((arr) => {
    const rec: Record<string, string> = {};
    columns.forEach((col, idx) => {
      rec[col] = replaceMissingInCell(arr[idx] ?? '');
    });
    return rec;
  });
  return { columns, rows };
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB strict limit

const ALLOWED_EXTENSIONS: Record<
  string,
  'pdf' | 'doc' | 'docx' | 'txt' | 'csv' | 'xlsx' | 'zip' | 'json'
> = {
  '.pdf': 'pdf',
  '.doc': 'doc',
  '.docx': 'docx',
  '.txt': 'txt',
  '.csv': 'csv',
  '.xlsx': 'xlsx',
  '.xls': 'xlsx',
  '.zip': 'zip',
  '.json': 'json',
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
  },
});

function extractLegacyDocText(buffer: Buffer): string {
  // Extract printable UTF-16LE runs and ASCII runs from legacy Word .doc binary streams
  const utf16Chunks: string[] = [];
  let current = '';
  for (let i = 0; i + 1 < buffer.length; i += 2) {
    const code = buffer.readUInt16LE(i);
    if (
      (code >= 32 && code <= 126) ||
      code === 9 ||
      code === 10 ||
      code === 13 ||
      (code >= 160 && code <= 255)
    ) {
      current += code === 13 ? '\n' : String.fromCharCode(code);
    } else {
      if (current.trim().length >= 8) {
        utf16Chunks.push(current.trim());
      }
      current = '';
    }
  }
  if (current.trim().length >= 8) {
    utf16Chunks.push(current.trim());
  }

  const asciiMatches = buffer
    .toString('latin1')
    .replace(/\r/g, '\n')
    .match(/[A-Za-z0-9 ,.;:!?'"()\-/@#$%&*+=\n\t]{12,}/g);

  const combined =
    utf16Chunks.join('\n').length >= 40
      ? utf16Chunks.join('\n')
      : (asciiMatches || []).join('\n');

  // Filter obvious OLE/Word structural headers
  const cleanedLines = combined
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(
      (line) =>
        line.length >= 2 &&
        !/^(Root Entry|WordDocument|1Table|0Table|SummaryInformation|DocumentSummaryInformation|CompObj|Microsoft Word)$/i.test(
          line
        )
    );

  return cleanedLines.join('\n').slice(0, 60000);
}

app.get('/api/health', rateLimitPublic, (_req: Request, res: Response) => {
  res.json({
    ok: true,
    status: 'healthy',
    service: 'Data Clean AI API',
    authConfigured: Boolean(firebaseProjectId),
    timestamp: new Date().toISOString(),
  });
});

function resolveTrustedCountryCode(req: Request): string | null {
  const candidates = [
    req.headers['x-vercel-ip-country'],
    req.headers['cf-ipcountry'],
    req.headers['x-appengine-country'],
    req.headers['x-country-code'],
  ];
  for (const raw of candidates) {
    if (typeof raw === 'string') {
      const code = raw.trim().toUpperCase();
      if (/^[A-Z]{2}$/.test(code) && code !== 'XX' && code !== 'T1') {
        return code;
      }
    }
  }
  return null;
}

// ============================================================================
// PUBLIC PRICING ROUTE — Strictly Customer-Safe (ZERO Internal AI Cost Data)
// ============================================================================
app.get('/api/public/plans', rateLimitPublic, (req: Request, res: Response) => {
  const trustedCountryCode = resolveTrustedCountryCode(req);
  const resolvedOffer = saasStore.resolveSpecialOfferRegion({
    trustedCountryCode,
    regionHint: typeof req.query.region === 'string' ? req.query.region : null,
  });
  res.json({
    plans: saasStore.getPublicPlans(resolvedOffer.region),
    resetTimezone: 'Asia/Kolkata',
    detectedCountryCode: resolvedOffer.countryCode,
    detectedRegion: resolvedOffer.region,
    payPerFileOffer: getPayPerFileOfferForRegion(resolvedOffer.region),
  });
});

// ============================================================================
// AUTHENTICATED USER BILLING, USAGE & SUBSCRIPTION ROUTES
// ============================================================================
app.get(
  '/api/billing/me',
  requireFirebaseAuth,
  rateLimitBilling,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const trustedCountryCode = resolveTrustedCountryCode(req);
      const regionHint =
        typeof req.query.region === 'string'
          ? req.query.region
          : typeof req.headers['x-region-hint'] === 'string'
            ? req.headers['x-region-hint']
            : null;
      const snapshot = await saasStore.getUserBillingSnapshot(toSaasAuth(req), new Date(), {
        trustedCountryCode,
        regionHint,
      });
      res.json(snapshot);
    } catch (err) {
      handleRouteError(res, err, '/api/billing/me');
    }
  }
);

app.post(
  '/api/billing/authorize-export',
  requireFirebaseAuth,
  rateLimitBilling,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { format } = (req.body || {}) as { format?: string };
      const allowedFormats = ['pdf', 'docx', 'xlsx', 'csv', 'json', 'zip'] as const;
      if (!format || !allowedFormats.includes(format as (typeof allowedFormats)[number])) {
        res.status(400).json({
          error: 'Please specify a valid export format (pdf, docx, xlsx, csv, json, zip).',
          code: 'INVALID_EXPORT_FORMAT',
          retryable: false,
        });
        return;
      }
      const decision = await saasStore.authorizeExportFormat(
        toSaasAuth(req),
        format as (typeof allowedFormats)[number]
      );
      res.json(decision);
    } catch (err) {
      handleRouteError(res, err, '/api/billing/authorize-export');
    }
  }
);

app.post(
  '/api/billing/checkout',
  requireFirebaseAuth,
  rateLimitBilling,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { planId, regionHint } = (req.body || {}) as {
        planId?: string;
        regionHint?: string;
      };
      if (!planId || !PLAN_ORDER.includes(planId as SaasPlanId)) {
        res.status(400).json({
          error: 'Please select a valid subscription plan.',
          code: 'INVALID_PLAN',
          retryable: false,
        });
        return;
      }
      const result = await saasStore.createCheckoutSession(toSaasAuth(req), {
        planId: planId as SaasPlanId,
        appBaseUrl: resolveAppBaseUrl(req),
        trustedCountryCode: resolveTrustedCountryCode(req),
        regionHint,
      });
      res.json(result);
    } catch (err) {
      handleRouteError(res, err, '/api/billing/checkout');
    }
  }
);

app.post(
  '/api/billing/subscription/cancel',
  requireFirebaseAuth,
  rateLimitBilling,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const snapshot = await saasStore.cancelUserSubscription(toSaasAuth(req));
      res.json(snapshot);
    } catch (err) {
      handleRouteError(res, err, '/api/billing/subscription/cancel');
    }
  }
);

app.post(
  '/api/billing/referral/link',
  requireFirebaseAuth,
  rateLimitBilling,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { referrerUid } = (req.body || {}) as { referrerUid?: string };
      if (!referrerUid || typeof referrerUid !== 'string') {
        res.status(400).json({
          error: 'Please provide a valid referrer identifier.',
          code: 'INVALID_REFERRER_UID',
          retryable: false,
        });
        return;
      }
      const result = await saasStore.linkReferral(toSaasAuth(req), referrerUid);
      res.json(result);
    } catch (err) {
      handleRouteError(res, err, '/api/billing/referral/link');
    }
  }
);

// ============================================================================
// ONE-TIME PAYMENT PER FILE ROUTES (Server-Verified Payment + Locked Processing)
// India Special Offer: $6 (Original $20) | Other Countries: $15 (1 file access)
// Supports PDF, CSV, and Excel (.xlsx / .xls) upload & download. Never auto-renews.
// ============================================================================
function sanitizeDownloadFilename(rawName: string, ext: 'csv' | 'xlsx' | 'pdf'): string {
  const base = path
    .basename(rawName || 'dataset')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return `cleaned_${base || 'dataset'}.${ext}`;
}

function neutralizeCsvFormulaCell(value: unknown): string {
  const str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function extractTextFromPdfBufferFallback(buffer: Buffer): string {
  const chunks: string[] = [];
  const raw = buffer.toString('latin1');
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\n?endstream/g;
  let match: RegExpExecArray | null;

  const collectTextOperators = (content: string) => {
    const literalRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*(?:Tj|'|")/g;
    let lit: RegExpExecArray | null;
    while ((lit = literalRegex.exec(content)) !== null) {
      const decoded = lit[1]
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\n')
        .replace(/\\t/g, '\t')
        .replace(/\\\(/g, '(')
        .replace(/\\\)/g, ')')
        .replace(/\\\\/g, '\\')
        .trim();
      if (decoded.length >= 2) {
        chunks.push(decoded);
      }
    }
    const arrayRegex = /\[((?:[^[\]]|\n)*?)\]\s*TJ/g;
    let arrMatch: RegExpExecArray | null;
    while ((arrMatch = arrayRegex.exec(content)) !== null) {
      const inner = arrMatch[1];
      const parts: string[] = [];
      const partRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
      let p: RegExpExecArray | null;
      while ((p = partRegex.exec(inner)) !== null) {
        parts.push(
          p[1]
            .replace(/\\\(/g, '(')
            .replace(/\\\)/g, ')')
            .replace(/\\\\/g, '\\')
        );
      }
      const line = parts.join('').trim();
      if (line.length >= 2) {
        chunks.push(line);
      }
    }
  };

  while ((match = streamRegex.exec(raw)) !== null) {
    const startIdx = match.index + match[0].indexOf(match[1]);
    const streamBuf = buffer.subarray(startIdx, startIdx + match[1].length);
    try {
      const inflated = zlib.inflateSync(streamBuf).toString('utf8');
      collectTextOperators(inflated);
    } catch {
      collectTextOperators(match[1]);
    }
  }

  if (chunks.length === 0) {
    collectTextOperators(raw);
  }

  if (chunks.length > 0) {
    return chunks.join('\n').slice(0, 60000);
  }

  // Last-resort printable UTF-8 lines excluding PDF header/object tokens
  const lines = buffer
    .toString('utf8')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[^\x20-\x7E\t]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(
      (l) =>
        l.length >= 4 &&
        !/^(%PDF-|%|\d+\s+\d+\s+obj|endobj|stream|endstream|xref|trailer|startxref|%%EOF|<<|>>|\/\w+)/i.test(
          l
        )
    );
  return lines.join('\n').slice(0, 60000);
}

function buildPayPerFilePdfBuffer(params: {
  fileName: string;
  cleaningSummary: string;
  analysisInsights: string[];
  qualityScoreBefore: number;
  qualityScoreAfter: number;
  stats: {
    originalRows: number;
    cleanedRows: number;
    duplicatesRemoved: number;
    fieldsNormalized: number;
    missingFlagged: number;
  };
  cleanedColumns: string[];
  cleanedRows: Record<string, string>[];
}): Buffer {
  const landscape = params.cleanedColumns.length > 5;
  const doc = new jsPDF({
    orientation: landscape ? 'landscape' : 'portrait',
    unit: 'pt',
    format: 'a4',
  });
  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 36;
  const contentWidth = pageWidth - marginX * 2;

  // Header Banner
  doc.setFillColor(15, 36, 96);
  doc.rect(0, 0, pageWidth, 68, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text('DataClean AI — Cleaned File Report', marginX, 28);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    `Source: ${params.fileName.slice(0, 60)}   |   Quality Score: ${params.qualityScoreBefore}/100 -> ${params.qualityScoreAfter}/100   |   Cleaned Rows: ${params.cleanedRows.length}`,
    marginX,
    47
  );

  let cursorY = 88;
  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('Executive Cleaning Summary', marginX, cursorY);
  cursorY += 15;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  const summaryText =
    params.cleaningSummary ||
    `Removed ${params.stats.duplicatesRemoved} duplicates, normalized ${params.stats.fieldsNormalized} fields, and flagged ${params.stats.missingFlagged} missing cells.`;
  const summaryLines = doc.splitTextToSize(summaryText, contentWidth);
  doc.text(summaryLines, marginX, cursorY);
  cursorY += summaryLines.length * 12 + 10;

  if (params.analysisInsights.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text('Key Analysis Insights', marginX, cursorY);
    cursorY += 14;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    for (const insight of params.analysisInsights.slice(0, 5)) {
      const wrapped = doc.splitTextToSize(`• ${insight}`, contentWidth);
      doc.text(wrapped, marginX, cursorY);
      cursorY += wrapped.length * 11 + 3;
    }
    cursorY += 8;
  }

  const maxCols = params.cleanedColumns.slice(0, 10);
  const bodyRows = params.cleanedRows.slice(0, 200).map((row) =>
    maxCols.map((col) => String(row[col] ?? '').slice(0, 120))
  );

  autoTable(doc, {
    startY: cursorY,
    head: [maxCols],
    body: bodyRows,
    margin: { left: marginX, right: marginX },
    styles: {
      fontSize: 8,
      cellPadding: 4,
      textColor: [30, 41, 59],
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [37, 99, 235],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
  });

  return Buffer.from(doc.output('arraybuffer'));
}

app.get(
  '/api/pay-per-file/jobs',
  requireFirebaseAuth,
  rateLimitBilling,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const jobs = await saasStore.listUserPayPerFileJobs(toSaasAuth(req));
      res.json({
        jobs,
        paymentProviderConfigured: saasStore.isPaymentProviderConfigured(),
      });
    } catch (err) {
      handleRouteError(res, err, '/api/pay-per-file/jobs');
    }
  }
);

app.post(
  '/api/pay-per-file/jobs',
  requireFirebaseAuth,
  rateLimitByUid,
  (req: Request, res: Response, next: NextFunction) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err) {
        const multerErr = err as { code?: string; message?: string };
        if (multerErr.code === 'LIMIT_FILE_SIZE') {
          res.status(400).json({ error: 'File exceeds the 10 MB maximum upload size limit.' });
          return;
        }
        res.status(400).json({ error: multerErr.message || 'File upload failed validation.' });
        return;
      }
      next();
    });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const file = req.file;
      if (!file || !file.buffer || file.size === 0) {
        res.status(400).json({
          error: 'Please upload a non-empty PDF, CSV, or Excel (.xlsx) file.',
          code: 'EMPTY_FILE',
        });
        return;
      }

      const originalName =
        path.basename(file.originalname || '').trim().slice(0, 200) || 'uploaded-dataset.csv';
      const ext = path.extname(originalName).toLowerCase();
      if (ext !== '.csv' && ext !== '.xlsx' && ext !== '.xls' && ext !== '.pdf') {
        res.status(400).json({
          error: 'Only PDF (.pdf), CSV (.csv), and Excel (.xlsx / .xls) files are supported for single-file processing.',
          code: 'UNSUPPORTED_FILE_TYPE',
        });
        return;
      }

      const signatureCheck = validateFileSignature(file.buffer, ext);
      if (!signatureCheck.valid) {
        res.status(400).json({
          error: signatureCheck.error || 'Uploaded file failed security signature validation.',
          code: 'INVALID_FILE_SIGNATURE',
        });
        return;
      }

      const fileType: 'csv' | 'xlsx' | 'pdf' =
        ext === '.csv' ? 'csv' : ext === '.pdf' ? 'pdf' : 'xlsx';
      let nonEmptyMatrix: unknown[][] = [];

      if (fileType === 'csv') {
        const rawCsvText = file.buffer.toString('utf-8').replace(/^\uFEFF/, '');
        if (!rawCsvText.trim()) {
          res.status(400).json({ error: 'The uploaded CSV file is empty.', code: 'EMPTY_FILE' });
          return;
        }
        nonEmptyMatrix = parseCsvTextToMatrix(rawCsvText);
      } else if (fileType === 'pdf') {
        let extractedText = '';
        let aiColumns: string[] = [];
        let aiRows: string[][] = [];

        if (process.env.GEMINI_API_KEY) {
          try {
            const ai = getGeminiClient();
            const base64Pdf = file.buffer.toString('base64');
            const aiResp = await generateContentWithRetry(
              ai,
              {
                model: resolvePrimaryGeminiModel(),
                contents: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: 'application/pdf',
                        data: base64Pdf,
                      },
                    },
                    {
                      text: 'Extract all readable text verbatim into extractedText, and if the PDF contains tables or structured records/line items, extract them into columns and rows (2D string array aligned with columns).',
                    },
                  ],
                },
                config: {
                  systemInstruction:
                    'You are DataClean AI, an accurate PDF parser. Extract readable text and tables faithfully without hallucination. Return valid JSON only.',
                  responseMimeType: 'application/json',
                  responseSchema: {
                    type: Type.OBJECT,
                    properties: {
                      extractedText: { type: Type.STRING },
                      columns: { type: Type.ARRAY, items: { type: Type.STRING } },
                      rows: {
                        type: Type.ARRAY,
                        items: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                    },
                    required: ['extractedText', 'columns', 'rows'],
                  },
                },
              },
              { maxRetries: 1, routeLabel: '/api/pay-per-file/jobs:pdf' }
            );
            const parsedPdf = parseJsonSafely<{
              extractedText?: string;
              columns?: string[];
              rows?: string[][];
            }>(aiResp.text, {});
            extractedText = String(parsedPdf.extractedText || '').trim();
            aiColumns = Array.isArray(parsedPdf.columns) ? parsedPdf.columns.map(String) : [];
            aiRows = Array.isArray(parsedPdf.rows) ? parsedPdf.rows : [];
          } catch (pdfAiErr) {
            console.warn('Gemini PDF parse fallback triggered for pay-per-file job:', pdfAiErr);
          }
        }

        if (aiColumns.length > 0 && aiRows.length > 0) {
          nonEmptyMatrix = [aiColumns, ...aiRows];
        } else {
          const textToParse = extractedText || extractTextFromPdfBufferFallback(file.buffer);
          const delimited = tryParseDelimitedText(textToParse);
          if (delimited.columns.length > 0 && delimited.rows.length > 0) {
            nonEmptyMatrix = [
              delimited.columns,
              ...delimited.rows.map((r) => delimited.columns.map((c) => r[c] ?? '')),
            ];
          } else {
            const textLines = textToParse
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean)
              .slice(0, 300);
            if (textLines.length > 0) {
              nonEmptyMatrix = [
                ['Line', 'Extracted Text'],
                ...textLines.map((line, idx) => [String(idx + 1), replaceMissingInCell(line)]),
              ];
            }
          }
        }
      } else {
        let parsedWorkbook: Awaited<ReturnType<typeof readXlsxToSheets>>;
        try {
          parsedWorkbook = await readXlsxToSheets(file.buffer, 20);
        } catch (xlsxErr) {
          res.status(400).json({
            error:
              xlsxErr instanceof Error
                ? xlsxErr.message
                : `Could not read "${originalName}". Please re-save as .xlsx, .csv, or .pdf and try again.`,
            code: 'INVALID_SPREADSHEET',
          });
          return;
        }

        for (const sName of parsedWorkbook.sheetNames) {
          const candidateMatrix = parsedWorkbook.sheets[sName] || [];
          const filtered = candidateMatrix.filter(
            (row) => Array.isArray(row) && row.some((cell) => String(cell ?? '').trim() !== '')
          );
          if (filtered.length > 0) {
            nonEmptyMatrix = filtered;
            break;
          }
        }
      }

      if (nonEmptyMatrix.length < 2) {
        res.status(400).json({
          error:
            fileType === 'pdf'
              ? 'No readable text or tabular rows could be extracted from this PDF. It may be blank, image-only without text, or password-protected.'
              : 'The spreadsheet must include a header row and at least 1 data row.',
          code: 'EMPTY_SPREADSHEET',
        });
        return;
      }

      const headerRow = nonEmptyMatrix[0] as unknown[];
      const columns = deduplicateColumns(headerRow, 40);
      const rows: Record<string, string>[] = nonEmptyMatrix.slice(1, 301).map((r) => {
        const arr = r as unknown[];
        const rec: Record<string, string> = {};
        columns.forEach((col, idx) => {
          rec[col] = formatCellValue(arr[idx]);
        });
        return rec;
      });

      const rawCsv = matrixToCsvText([
        columns,
        ...rows.map((r) => columns.map((c) => r[c] ?? '')),
      ]);
      const qualityBefore = computeDataQualityScore(columns, rows).score;

      const trustedCountryCode = resolveTrustedCountryCode(req);
      const regionHint =
        typeof (req.body as { regionHint?: unknown })?.regionHint === 'string'
          ? String((req.body as { regionHint: string }).regionHint)
          : typeof req.query.region === 'string'
            ? req.query.region
            : null;

      const job = await saasStore.createPayPerFileJob(toSaasAuth(req), {
        fileName: originalName,
        fileType,
        fileSize: file.size,
        columns,
        rows,
        rawCsvText: rawCsv,
        qualityScoreBefore: qualityBefore,
        trustedCountryCode,
        regionHint,
      });

      res.status(201).json({
        job,
        paymentProviderConfigured: saasStore.isPaymentProviderConfigured(),
      });
    } catch (err) {
      handleRouteError(res, err, '/api/pay-per-file/jobs');
    }
  }
);

app.get(
  '/api/pay-per-file/jobs/:jobId',
  requireFirebaseAuth,
  rateLimitBilling,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const jobId = String(req.params.jobId || '').trim();
      const job = await saasStore.getUserPayPerFileJob(toSaasAuth(req), jobId);
      res.json({
        job,
        paymentProviderConfigured: saasStore.isPaymentProviderConfigured(),
      });
    } catch (err) {
      handleRouteError(res, err, '/api/pay-per-file/jobs/:jobId');
    }
  }
);

app.post(
  '/api/pay-per-file/jobs/:jobId/checkout',
  requireFirebaseAuth,
  rateLimitBilling,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const jobId = String(req.params.jobId || '').trim();
      const { regionHint } = (req.body || {}) as { regionHint?: string };
      const result = await saasStore.createPayPerFileCheckoutSession(toSaasAuth(req), {
        jobId,
        appBaseUrl: resolveAppBaseUrl(req),
        trustedCountryCode: resolveTrustedCountryCode(req),
        regionHint,
      });
      res.json(result);
    } catch (err) {
      handleRouteError(res, err, '/api/pay-per-file/jobs/:jobId/checkout');
    }
  }
);

app.post(
  '/api/pay-per-file/jobs/:jobId/verify',
  requireFirebaseAuth,
  rateLimitBilling,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const jobId = String(req.params.jobId || '').trim();
      const job = await saasStore.verifyPayPerFilePaymentOnServer(toSaasAuth(req), jobId);
      res.json({
        job,
        paymentProviderConfigured: saasStore.isPaymentProviderConfigured(),
      });
    } catch (err) {
      handleRouteError(res, err, '/api/pay-per-file/jobs/:jobId/verify');
    }
  }
);

app.post(
  '/api/pay-per-file/jobs/:jobId/process',
  requireFirebaseAuth,
  rateLimitByUid,
  async (req: AuthenticatedRequest, res: Response) => {
    const jobId = String(req.params.jobId || '').trim();
    const authCtx = toSaasAuth(req);
    let claimed = false;
    try {
      const claim = await saasStore.claimPayPerFileJobForProcessing(authCtx, jobId);
      if (claim.alreadyCompleted) {
        res.json({ job: claim.job });
        return;
      }
      claimed = true;

      // Step 1: Deterministic high-precision cleaning (deduplication, dates, contacts, casing, missing flags)
      const cleaned = runLocalDeterministicClean(claim.rawCsvText, {
        deduplicate: true,
        standardizeDates: true,
        normalizeContacts: true,
        fixCasing: true,
        flagMissing: true,
      });

      const qualityBefore = claim.job.qualityScoreBefore || computeDataQualityScore(
        claim.job.originalColumns,
        claim.job.originalRows
      ).score;
      const qualityAfter = computeDataQualityScore(cleaned.columns, cleaned.rows).score;
      const deterministicInsights = detectDatasetPatternsAndInsights(
        cleaned.columns,
        cleaned.rows
      ).map((item) => `${item.title}: ${item.detail}`);

      let finalSummary = cleaned.summary;
      let finalInsights = deterministicInsights.slice(0, 6);

      // Step 2: Optional Gemini executive AI analysis summary (strictly grounded on cleaned preview)
      if (process.env.GEMINI_API_KEY && cleaned.columns.length > 0 && cleaned.rows.length > 0) {
        try {
          const sampleRowsCsv = matrixToCsvText([
            cleaned.columns,
            ...cleaned.rows.slice(0, 25).map((r) => cleaned.columns.map((c) => r[c] ?? '')),
          ]);
          const prompt = `You are a senior data analyst reviewing a freshly cleaned spreadsheet ("${claim.job.fileName}").
Cleaning stats: originalRows=${cleaned.stats.originalRows}, cleanedRows=${cleaned.stats.cleanedRows}, duplicatesRemoved=${cleaned.stats.duplicatesRemoved}, fieldsNormalized=${cleaned.stats.fieldsNormalized}, missingFlagged=${cleaned.stats.missingFlagged}, qualityScoreBefore=${qualityBefore}, qualityScoreAfter=${qualityAfter}.
Return ONLY valid JSON with:
- "summary": 2-sentence plain-English executive summary of what was cleaned and the dataset's readiness.
- "insights": array of 3 to 5 concise, data-grounded analytical observations strictly based on the provided sample.

Cleaned dataset sample (CSV):
${truncateUtf8Bytes(sampleRowsCsv, 8000)}`;

          const ai = getGeminiClient();
          const aiResponse = await generateContentWithRetry(
            ai,
            {
              model: resolvePrimaryGeminiModel(),
              contents: prompt,
              config: {
                temperature: 0.15,
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    summary: { type: Type.STRING },
                    insights: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  required: ['summary', 'insights'],
                },
              },
            },
            { maxRetries: 1, routeLabel: '/api/pay-per-file/jobs/:jobId/process' }
          );

          const parsedAi = parseJsonSafely<{ summary?: string; insights?: string[] }>(
            aiResponse.text,
            {}
          );
          if (typeof parsedAi.summary === 'string' && parsedAi.summary.trim().length > 12) {
            finalSummary = parsedAi.summary.trim();
          }
          if (Array.isArray(parsedAi.insights)) {
            const cleanAiInsights = parsedAi.insights
              .map((s) => String(s || '').trim())
              .filter((s) => s.length > 0)
              .slice(0, 5);
            if (cleanAiInsights.length > 0) {
              finalInsights = [
                ...cleanAiInsights,
                ...deterministicInsights.slice(0, 2),
              ].slice(0, 7);
            }
          }
        } catch (aiErr) {
          console.warn('Optional Gemini insight enrichment skipped for pay-per-file job:', aiErr);
        }
      }

      const completedJob = await saasStore.completePayPerFileJob(authCtx, jobId, {
        cleanedColumns: cleaned.columns,
        cleanedRows: cleaned.rows,
        cleaningSummary: finalSummary,
        analysisInsights: finalInsights,
        changes: cleaned.changes.slice(0, 40),
        stats: cleaned.stats,
        qualityScoreBefore: qualityBefore,
        qualityScoreAfter: qualityAfter,
      });

      res.json({ job: completedJob });
    } catch (err) {
      if (claimed) {
        const msg = err instanceof Error ? err.message : 'File processing failed unexpectedly.';
        await saasStore.failPayPerFileJob(authCtx, jobId, msg).catch(() => {});
      }
      handleRouteError(res, err, '/api/pay-per-file/jobs/:jobId/process');
    }
  }
);

app.get(
  '/api/pay-per-file/jobs/:jobId/download',
  requireFirebaseAuth,
  rateLimitBilling,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const jobId = String(req.params.jobId || '').trim();
      const formatRaw = String(req.query.format || 'csv').trim().toLowerCase();
      if (formatRaw !== 'csv' && formatRaw !== 'xlsx' && formatRaw !== 'pdf') {
        res.status(400).json({
          error: 'Download format must be "csv", "xlsx", or "pdf".',
          code: 'INVALID_DOWNLOAD_FORMAT',
        });
        return;
      }

      const authorized = await saasStore.getAuthorizedPayPerFileDownload(
        toSaasAuth(req),
        jobId
      );

      if (formatRaw === 'pdf') {
        const pdfBuffer = buildPayPerFilePdfBuffer(authorized);
        const safeName = sanitizeDownloadFilename(authorized.fileName, 'pdf');
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.setHeader('Cache-Control', 'no-store');
        res.send(pdfBuffer);
        return;
      }

      if (formatRaw === 'xlsx') {
        const xlsxBuffer = await buildXlsxArrayBuffer([
          {
            name: 'Cleaned Data',
            columns: authorized.cleanedColumns,
            rows: authorized.cleanedRows,
          },
        ]);
        const safeName = sanitizeDownloadFilename(authorized.fileName, 'xlsx');
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.setHeader('Cache-Control', 'no-store');
        res.send(Buffer.from(xlsxBuffer));
        return;
      }

      const csvMatrix: unknown[][] = [
        authorized.cleanedColumns,
        ...authorized.cleanedRows.map((row) =>
          authorized.cleanedColumns.map((col) => neutralizeCsvFormulaCell(row[col] ?? ''))
        ),
      ];
      const csvText = matrixToCsvText(csvMatrix);
      const safeName = sanitizeDownloadFilename(authorized.fileName, 'csv');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(`\uFEFF${csvText}`);
    } catch (err) {
      handleRouteError(res, err, '/api/pay-per-file/jobs/:jobId/download');
    }
  }
);

app.post(
  '/api/pay-per-file/jobs/:jobId/link-project',
  requireFirebaseAuth,
  rateLimitBilling,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const jobId = String(req.params.jobId || '').trim();
      const { projectId } = (req.body || {}) as { projectId?: string };
      if (!projectId || typeof projectId !== 'string') {
        res.status(400).json({ error: 'Valid projectId is required.', code: 'INVALID_PROJECT_ID' });
        return;
      }
      const summary = await saasStore.linkPayPerFileJobProject(toSaasAuth(req), jobId, projectId);
      res.json({ job: summary });
    } catch (err) {
      handleRouteError(res, err, '/api/pay-per-file/jobs/:jobId/link-project');
    }
  }
);

// ============================================================================
// PRIVATE ADMIN-ONLY MANAGEMENT & AI COST BUDGET PROTECTION ROUTES
// Strictly verified by requireFirebaseAuth + requireAdminAuth + rateLimitAdmin
// ============================================================================
app.use('/api/admin', (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

app.get(
  '/api/admin/health',
  requireFirebaseAuth,
  requireAdminAuth,
  rateLimitAdmin,
  (req: AuthenticatedRequest, res: Response) => {
    res.json({
      ok: true,
      adminVerified: true,
      uid: req.authUser?.uid || '',
      email: req.authUser?.email || '',
      timestamp: new Date().toISOString(),
    });
  }
);

app.get(
  '/api/admin/overview',
  requireFirebaseAuth,
  requireAdminAuth,
  rateLimitAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const snapshot = await saasStore.getAdminDashboardSnapshot(new Date(), toSaasAuth(req));
      res.json(snapshot);
    } catch (err) {
      handleAdminRouteError(res, err, '/api/admin/overview', req.authUser?.uid);
    }
  }
);

app.patch(
  '/api/admin/plans/:planId',
  requireFirebaseAuth,
  requireAdminAuth,
  rateLimitAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const planId = req.params.planId as SaasPlanId;
      if (!PLAN_ORDER.includes(planId)) {
        res.status(400).json({ error: 'Invalid plan ID.', code: 'INVALID_PLAN', retryable: false });
        return;
      }
      const body = (req.body || {}) as {
        monthlyPriceUsd?: number;
        monthlyInputTokens?: number;
        monthlyOutputTokens?: number;
        inputTokenLimit?: number;
        outputTokenLimit?: number;
        dailyFileLimit?: number | null;
        monthlyFileLimit?: number | null;
        aiCostBudgetUsd?: number | null;
      };
      const updated = await saasStore.adminUpdatePlanConfig(toSaasAuth(req), planId, {
        monthlyPriceUsd: body.monthlyPriceUsd,
        monthlyInputTokens: body.monthlyInputTokens ?? body.inputTokenLimit,
        monthlyOutputTokens: body.monthlyOutputTokens ?? body.outputTokenLimit,
        dailyFileLimit: body.dailyFileLimit,
        monthlyFileLimit: body.monthlyFileLimit,
        aiCostBudgetUsd: body.aiCostBudgetUsd,
      });
      res.json({ plan: updated });
    } catch (err) {
      handleAdminRouteError(res, err, '/api/admin/plans/:planId', req.authUser?.uid);
    }
  }
);

app.post(
  '/api/admin/ai-control',
  requireFirebaseAuth,
  requireAdminAuth,
  rateLimitAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = (req.body || {}) as {
        scope?: 'global' | SaasPlanId;
        planId?: 'global' | SaasPlanId;
        paused?: boolean;
        reason?: string;
      };
      const scope = body.scope ?? body.planId;
      if (!scope || (scope !== 'global' && !PLAN_ORDER.includes(scope))) {
        res.status(400).json({ error: 'Invalid AI control scope.', retryable: false });
        return;
      }
      const control = await saasStore.adminSetAiProcessingControl(toSaasAuth(req), {
        planId: scope,
        paused: Boolean(body.paused),
        reason: typeof body.reason === 'string' ? body.reason : undefined,
      });
      res.json({ aiControl: control });
    } catch (err) {
      handleAdminRouteError(res, err, '/api/admin/ai-control', req.authUser?.uid);
    }
  }
);

app.post(
  '/api/admin/users/:uid/suspend',
  requireFirebaseAuth,
  requireAdminAuth,
  rateLimitAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      const { reason, email, displayName } = (req.body || {}) as {
        reason?: string;
        email?: string;
        displayName?: string;
      };
      const user = await saasStore.adminSetUserSuspension(
        toSaasAuth(req),
        targetUid,
        true,
        reason,
        { email, displayName }
      );
      res.json({ user });
    } catch (err) {
      handleAdminRouteError(res, err, '/api/admin/users/:uid/suspend', req.authUser?.uid);
    }
  }
);

app.post(
  '/api/admin/users/:uid/restore',
  requireFirebaseAuth,
  requireAdminAuth,
  rateLimitAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      const { reason, email, displayName } = (req.body || {}) as {
        reason?: string;
        email?: string;
        displayName?: string;
      };
      const user = await saasStore.adminSetUserSuspension(
        toSaasAuth(req),
        targetUid,
        false,
        reason,
        { email, displayName }
      );
      res.json({ user });
    } catch (err) {
      handleAdminRouteError(res, err, '/api/admin/users/:uid/restore', req.authUser?.uid);
    }
  }
);

app.post(
  '/api/admin/users/:uid/role',
  requireFirebaseAuth,
  requireAdminAuth,
  rateLimitAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      const body = (req.body || {}) as {
        role?: 'user' | 'admin';
        email?: string;
        displayName?: string;
      };
      if (body.role !== 'user' && body.role !== 'admin') {
        res.status(400).json({
          error: 'Valid target role ("user" or "admin") is required.',
          code: 'INVALID_ROLE',
          retryable: false,
        });
        return;
      }
      const user = await saasStore.adminSetUserRole(
        toSaasAuth(req),
        targetUid,
        body.role,
        { email: body.email, displayName: body.displayName }
      );
      res.json({ user });
    } catch (err) {
      handleAdminRouteError(res, err, '/api/admin/users/:uid/role', req.authUser?.uid);
    }
  }
);

app.post(
  '/api/admin/subscriptions/:uid',
  requireFirebaseAuth,
  requireAdminAuth,
  rateLimitAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      const body = (req.body || {}) as {
        planId?: SaasPlanId;
        status?: 'active' | 'past_due' | 'canceled' | 'expired';
        resetMonthlyUsage?: boolean;
        resetUsage?: boolean;
        resetAiCost?: boolean;
        resetAiBudget?: boolean;
        email?: string;
        displayName?: string;
        reason?: string;
      };
      if (!body.planId || !PLAN_ORDER.includes(body.planId)) {
        res.status(400).json({ error: 'Valid target planId is required.', retryable: false });
        return;
      }
      const user = await saasStore.adminManageUserSubscription(toSaasAuth(req), targetUid, {
        planId: body.planId,
        status: body.status,
        resetUsage: Boolean(body.resetUsage ?? body.resetMonthlyUsage),
        resetAiBudget: Boolean(body.resetAiBudget ?? body.resetAiCost),
        email: typeof body.email === 'string' ? body.email : undefined,
        displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
      });
      res.json({ user });
    } catch (err) {
      handleAdminRouteError(res, err, '/api/admin/subscriptions/:uid', req.authUser?.uid);
    }
  }
);

app.post(
  '/api/admin/alerts/:alertId/ack',
  requireFirebaseAuth,
  requireAdminAuth,
  rateLimitAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const alertId = String(req.params.alertId || '').trim();
      const result = await saasStore.adminAcknowledgeAlert(toSaasAuth(req), alertId);
      res.json({ ok: true, ...result });
    } catch (err) {
      handleAdminRouteError(res, err, '/api/admin/alerts/:alertId/ack', req.authUser?.uid);
    }
  }
);

// ============================================================================
// POST /api/files/parse — Private In-Memory Document Upload & Extraction
// Supports PDF (text + tables), DOC, DOCX, TXT, CSV, and Excel (XLSX/XLS)
// ============================================================================
app.post(
  '/api/files/parse',
  requireFirebaseAuth,
  rateLimitByUid,
  (req: Request, res: Response, next: NextFunction) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err) {
        const multerErr = err as { code?: string; message?: string };
        if (multerErr.code === 'LIMIT_FILE_SIZE') {
          res.status(400).json({ error: 'File exceeds the 10 MB maximum upload size limit.' });
          return;
        }
        res.status(400).json({ error: multerErr.message || 'File upload failed validation.' });
        return;
      }
      next();
    });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    let consumedFileUsageId: string | null = null;
    try {
      const file = req.file;
      if (!file || !file.buffer || file.size === 0) {
        res.status(400).json({ error: 'No valid file was received. Please choose a non-empty file.' });
        return;
      }

      const originalName =
        path.basename(file.originalname || '').trim().slice(0, 200) || 'uploaded-file';
      const ext = path.extname(originalName).toLowerCase();
      const fileType = ALLOWED_EXTENSIONS[ext];

      if (!fileType) {
        res.status(400).json({
          error: `Unsupported file type "${ext || 'unknown'}". Allowed formats: PDF, DOC, DOCX, TXT, CSV, XLSX, XLS, JSON, ZIP.`,
        });
        return;
      }

      const signatureCheck = validateFileSignature(file.buffer, ext);
      if (!signatureCheck.valid) {
        res.status(400).json({
          error: signatureCheck.error || 'Uploaded file failed security signature validation.',
        });
        return;
      }

      // Pre-flight SaaS Verification: Auth, Suspension, Subscription, IST Daily / Free Monthly File Limit,
      // Monthly Input & Output Tokens > 0, and Concurrent/Duplicate Bypass Prevention
      const idempotencyHeader = req.headers['x-request-idempotency-key'];
      const allowance = await saasStore.verifyAndConsumeFileAllowance(toSaasAuth(req), {
        fileName: originalName,
        fileType,
        requestIdempotencyKey:
          typeof idempotencyHeader === 'string' && idempotencyHeader.trim()
            ? idempotencyHeader.trim().slice(0, 120)
            : undefined,
      });
      consumedFileUsageId = allowance.usageId;

      const mimeType = (file.mimetype || 'application/octet-stream').slice(0, 120);

      // 0. JSON Document (.json)
      if (fileType === 'json') {
        const jsonParsed = parseJsonBufferToTable(file.buffer);
        res.json({
          fileName: originalName,
          fileType: 'json',
          mimeType: 'application/json',
          fileSize: file.size,
          sheetNames: [],
          extractedText: jsonParsed.extractedText,
          columns: jsonParsed.columns,
          rows: jsonParsed.rows,
          extractedRowCount: jsonParsed.extractedRowCount,
          summary: `Parsed JSON file "${originalName}" (${jsonParsed.extractedRowCount} record${jsonParsed.extractedRowCount === 1 ? '' : 's'}, ${jsonParsed.columns.length} columns).`,
        });
        return;
      }

      // 1. CSV & Excel (XLSX) — Securely parsed with PapaParse + ExcelJS (Audit Fix 9.1)
      if (fileType === 'csv' || fileType === 'xlsx') {
        let sheetNames: string[] = [];
        let nonEmptyMatrix: unknown[][] = [];

        if (fileType === 'csv') {
          const rawCsvText = file.buffer.toString('utf-8').replace(/^\uFEFF/, '');
          if (!rawCsvText.trim()) {
            res.status(400).json({ error: 'The uploaded CSV file is empty.' });
            return;
          }
          sheetNames = ['Sheet1'];
          nonEmptyMatrix = parseCsvTextToMatrix(rawCsvText);
        } else {
          let parsedWorkbook: Awaited<ReturnType<typeof readXlsxToSheets>>;
          try {
            parsedWorkbook = await readXlsxToSheets(file.buffer, 20);
          } catch (xlsxErr) {
            res.status(400).json({
              error:
                xlsxErr instanceof Error
                  ? xlsxErr.message
                  : `Could not read "${originalName}". The spreadsheet may be corrupted or password-protected.`,
            });
            return;
          }

          sheetNames = parsedWorkbook.sheetNames;
          if (sheetNames.length === 0) {
            res.status(400).json({ error: 'The spreadsheet file contains no readable worksheets.' });
            return;
          }

          // Pick the first non-empty worksheet if sheet 0 is blank
          for (const sName of sheetNames) {
            const candidateMatrix = parsedWorkbook.sheets[sName] || [];
            const filtered = candidateMatrix.filter(
              (row) => Array.isArray(row) && row.some((cell) => String(cell ?? '').trim() !== '')
            );
            if (filtered.length > 0) {
              nonEmptyMatrix = filtered;
              break;
            }
          }
        }

        let columns: string[] = [];
        let rows: Record<string, string>[] = [];

        if (nonEmptyMatrix.length > 0) {
          const headerRow = nonEmptyMatrix[0] as unknown[];
          columns = deduplicateColumns(headerRow, 30);

          rows = nonEmptyMatrix.slice(1, 201).map((r) => {
            const arr = r as unknown[];
            const rec: Record<string, string> = {};
            columns.forEach((col, idx) => {
              rec[col] = formatCellValue(arr[idx]);
            });
            return rec;
          });
        }

        const rawCsv = nonEmptyMatrix.length > 0 ? matrixToCsvText(nonEmptyMatrix) : '';
        const cleanedCsvLines = rawCsv
          .split(/\r?\n/)
          .filter((line) => line.replace(/,/g, '').trim().length > 0)
          .join('\n');
        const csvText = truncateUtf8Bytes(
          replaceMissingInText(cleanedCsvLines),
          60000
        );

        res.json({
          fileName: originalName,
          fileType,
          mimeType,
          fileSize: file.size,
          sheetNames,
          extractedText: csvText,
          columns,
          rows,
          extractedRowCount: Math.max(0, nonEmptyMatrix.length - 1),
          summary: `Parsed ${fileType.toUpperCase()} file "${originalName}" (${sheetNames.length} sheet${sheetNames.length === 1 ? '' : 's'}, ${Math.max(0, nonEmptyMatrix.length - 1)} data rows, ${columns.length} columns).`,
        });
        return;
      }

      // 2. Plain Text (.txt) — Auto-detects tabular CSV/TSV/pipe lines when present
      if (fileType === 'txt') {
        const text = truncateUtf8Bytes(
          replaceMissingInText(
            file.buffer.toString('utf-8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim()
          ),
          60000
        );
        if (!text) {
          res.status(400).json({ error: 'The uploaded TXT file is empty.' });
          return;
        }

        const detectedTable = tryParseDelimitedText(text);

        res.json({
          fileName: originalName,
          fileType,
          mimeType,
          fileSize: file.size,
          sheetNames: [],
          extractedText: text,
          columns: detectedTable.columns,
          rows: detectedTable.rows,
          extractedRowCount: detectedTable.rows.length,
          summary:
            detectedTable.rows.length > 0
              ? `Extracted ${detectedTable.rows.length} structured rows (${detectedTable.columns.length} columns) and readable text from "${originalName}".`
              : `Extracted ${text.split('\n').length} lines of readable text from "${originalName}".`,
        });
        return;
      }

      // 3. Word Document (.docx) — Extracts both readable text AND embedded Word tables
      if (fileType === 'docx') {
        const [rawResult, htmlResult] = await Promise.all([
          mammoth.extractRawText({ buffer: file.buffer }),
          mammoth.convertToHtml({ buffer: file.buffer }).catch(() => ({ value: '' })),
        ]);
        const text = truncateUtf8Bytes(
          replaceMissingInText((rawResult.value || '').replace(/\r\n/g, '\n').trim()),
          60000
        );
        const extractedTable = extractHtmlTableFromDocx(htmlResult.value || '');

        if (!text && extractedTable.rows.length === 0) {
          res.status(400).json({
            error: 'No readable text or tables could be extracted from this DOCX document.',
          });
          return;
        }

        res.json({
          fileName: originalName,
          fileType,
          mimeType,
          fileSize: file.size,
          sheetNames: [],
          extractedText: text,
          columns: extractedTable.columns,
          rows: extractedTable.rows,
          extractedRowCount: extractedTable.rows.length,
          summary:
            extractedTable.rows.length > 0
              ? `Extracted readable text and ${extractedTable.rows.length} Word table rows (${extractedTable.columns.length} columns) from "${originalName}".`
              : `Extracted readable text (${text.length.toLocaleString()} characters) from Word document "${originalName}".`,
        });
        return;
      }

      // 4. Legacy Word Document (.doc)
      if (fileType === 'doc') {
        const text = truncateUtf8Bytes(
          replaceMissingInText(extractLegacyDocText(file.buffer)),
          60000
        );
        if (!text || text.length < 10) {
          res.status(400).json({
            error:
              'Could not extract readable text from this legacy .doc file. Try saving it as .docx or .pdf and uploading again.',
          });
          return;
        }

        res.json({
          fileName: originalName,
          fileType,
          mimeType,
          fileSize: file.size,
          sheetNames: [],
          extractedText: text,
          columns: [],
          rows: [],
          extractedRowCount: 0,
          summary: `Extracted readable text (${text.length.toLocaleString()} characters) from legacy Word document "${originalName}".`,
        });
        return;
      }

      // 5. PDF Document (.pdf) — Multimodal Gemini PDF text + table extraction
      if (fileType === 'pdf') {
        const ai = getGeminiClient();
        const base64Pdf = file.buffer.toString('base64');

        const response = await executeGuardedGeminiCall(
          req,
          {
            action: 'pdf_parse',
            fileName: originalName,
            estimatedInputChars: Math.min(40000, Math.max(2000, file.size)),
            estimatedOutputTokens: 2000,
          },
          (model) =>
            generateContentWithRetry(
              ai,
              {
                model,
                contents: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: 'application/pdf',
                        data: base64Pdf,
                      },
                    },
                    {
                      text: 'Extract all readable text verbatim from this PDF document into extractedText. Additionally, if the PDF contains any tables, line items, records, invoices, or structured lists, extract them cleanly into columns and rows (2D string array aligned with columns). If no clear table exists, extract key structured fields or return empty columns/rows.',
                    },
                  ],
                },
                config: {
                  systemInstruction:
                    'You are DataClean AI, a high-accuracy PDF document parser. Faithfully extract readable text and tabular data from PDFs without hallucinating content. Return strictly valid JSON conforming to the schema.',
                  responseMimeType: 'application/json',
                  responseSchema: {
                    type: Type.OBJECT,
                    properties: {
                      extractedText: {
                        type: Type.STRING,
                        description: 'Complete readable text extracted from the PDF.',
                      },
                      columns: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                        description: 'Column headers of any tables or structured records detected in the PDF.',
                      },
                      rows: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                        },
                        description: '2D array of string values aligned with columns.',
                      },
                      summary: {
                        type: Type.STRING,
                        description: 'Concise 1-2 sentence summary of the extracted PDF contents.',
                      },
                    },
                    required: ['extractedText', 'columns', 'rows', 'summary'],
                  },
                },
              },
              { maxRetries: getServerRetryBudget(req), routeLabel: '/api/files/parse:pdf' }
            )
        );

        const parsed = parseJsonSafely<{
          extractedText: string;
          columns: string[];
          rows: string[][];
          summary: string;
        }>(response.text, {
          extractedText: '',
          columns: [],
          rows: [],
          summary: `Parsed PDF "${originalName}".`,
        });

        const columns = deduplicateColumns(parsed.columns || [], 30);
        const objectRows = (parsed.rows || []).slice(0, 200).map((rowArr) => {
          const rec: Record<string, string> = {};
          columns.forEach((col, idx) => {
            const rawCell = rowArr[idx] !== undefined && rowArr[idx] !== null ? String(rowArr[idx]) : '';
            rec[col] = replaceMissingInCell(rawCell);
          });
          return rec;
        });

        const cleanedPdfText = truncateUtf8Bytes(
          replaceMissingInText(parsed.extractedText || ''),
          60000
        );

        if (!cleanedPdfText.trim() && objectRows.length === 0) {
          res.status(400).json({
            error:
              'No readable text or tables could be extracted from this PDF. It may be blank, corrupted, or password-protected.',
          });
          return;
        }

        res.json({
          fileName: originalName,
          fileType: 'pdf',
          mimeType,
          fileSize: file.size,
          sheetNames: [],
          extractedText: cleanedPdfText,
          columns,
          rows: objectRows,
          extractedRowCount: objectRows.length,
          summary: replaceMissingInText(
            parsed.summary ||
              `Extracted readable text and ${objectRows.length} table rows from PDF "${originalName}".`
          ),
        });
        return;
      }

      // 6. ZIP Archive (.zip) — Extract readable inner CSV/XLSX/TXT/DOCX/DOC/PDF files safely
      if (fileType === 'zip') {
        const archive = await JSZip.loadAsync(file.buffer);
        const entries = Object.values(archive.files).filter((entry) => {
          if (entry.dir) return false;
          const cleanName = entry.name.replace(/\\/g, '/');
          if (cleanName.startsWith('__MACOSX/') || path.basename(cleanName).startsWith('._')) {
            return false;
          }
          const innerExt = path.extname(cleanName).toLowerCase();
          return Boolean(ALLOWED_EXTENSIONS[innerExt] && innerExt !== '.zip');
        });

        if (entries.length === 0) {
          res.status(400).json({
            error:
              'This ZIP archive does not contain any supported documents (PDF, DOC, DOCX, XLSX, CSV, or TXT).',
          });
          return;
        }

        const innerFileNames: string[] = [];
        const textSections: string[] = [];
        let primaryColumns: string[] = [];
        let primaryRows: Record<string, string>[] = [];
        let primaryRowCount = 0;
        let totalDecompressed = 0;
        const MAX_UNCOMPRESSED_TOTAL = 20 * 1024 * 1024; // 20 MB zip-bomb safety cap

        for (const entry of entries.slice(0, 20)) {
          const innerBuf = await entry.async('nodebuffer');
          totalDecompressed += innerBuf.length;
          if (totalDecompressed > MAX_UNCOMPRESSED_TOTAL) {
            break;
          }

          const innerBaseName = path.basename(entry.name).slice(0, 78);
          const innerExt = path.extname(innerBaseName).toLowerCase();
          const innerType = ALLOWED_EXTENSIONS[innerExt];
          if (!innerType || innerType === 'zip') continue;

          innerFileNames.push(innerBaseName);

          if (innerType === 'csv' || innerType === 'xlsx') {
            try {
              let nonEmpty: unknown[][] = [];
              if (innerType === 'csv') {
                nonEmpty = parseCsvTextToMatrix(innerBuf.toString('utf-8'));
              } else {
                const parsedInner = await readXlsxToSheets(innerBuf, 20);
                const firstSheet = parsedInner.sheetNames[0];
                if (firstSheet) {
                  nonEmpty = (parsedInner.sheets[firstSheet] || []).filter(
                    (row) => Array.isArray(row) && row.some((cell) => String(cell ?? '').trim() !== '')
                  );
                }
              }

              if (nonEmpty.length > 0) {
                const csvChunk = matrixToCsvText(nonEmpty).trim();
                if (csvChunk) {
                  textSections.push(`=== File: ${innerBaseName} ===\n${csvChunk}`);
                }
                if (primaryColumns.length === 0) {
                  primaryColumns = deduplicateColumns(nonEmpty[0] as unknown[], 30);
                  primaryRows = nonEmpty.slice(1, 201).map((r) => {
                    const arr = r as unknown[];
                    const rec: Record<string, string> = {};
                    primaryColumns.forEach((col, idx) => {
                      rec[col] = formatCellValue(arr[idx]);
                    });
                    return rec;
                  });
                  primaryRowCount = Math.max(0, nonEmpty.length - 1);
                }
              }
            } catch (sheetErr) {
              console.warn(`Skipped unreadable spreadsheet "${innerBaseName}" inside ZIP:`, sheetErr);
            }
          } else if (innerType === 'json') {
            try {
              const jsonRes = parseJsonBufferToTable(innerBuf);
              if (jsonRes.extractedText) {
                textSections.push(`=== File: ${innerBaseName} ===\n${jsonRes.extractedText}`);
              }
              if (primaryColumns.length === 0 && jsonRes.columns.length > 0) {
                primaryColumns = jsonRes.columns;
                primaryRows = jsonRes.rows;
                primaryRowCount = jsonRes.extractedRowCount;
              }
            } catch (jsonErr) {
              console.warn(`Skipped invalid JSON "${innerBaseName}" inside ZIP:`, jsonErr);
            }
          } else if (innerType === 'txt') {
            const txtChunk = innerBuf.toString('utf-8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
            if (txtChunk) {
              textSections.push(`=== File: ${innerBaseName} ===\n${txtChunk}`);
              if (primaryColumns.length === 0) {
                const table = tryParseDelimitedText(txtChunk);
                if (table.rows.length > 0) {
                  primaryColumns = table.columns;
                  primaryRows = table.rows;
                  primaryRowCount = table.rows.length;
                }
              }
            }
          } else if (innerType === 'docx') {
            const docRes = await mammoth.extractRawText({ buffer: innerBuf });
            const docxChunk = (docRes.value || '').replace(/\r\n/g, '\n').trim();
            if (docxChunk) {
              textSections.push(`=== File: ${innerBaseName} ===\n${docxChunk}`);
            }
          } else if (innerType === 'doc') {
            const docChunk = extractLegacyDocText(innerBuf).trim();
            if (docChunk) {
              textSections.push(`=== File: ${innerBaseName} ===\n${docChunk}`);
            }
          } else if (innerType === 'pdf' && innerBuf.length <= 6 * 1024 * 1024) {
            try {
              const ai = getGeminiClient();
              const pdfResp = await executeGuardedGeminiCall(
                req,
                {
                  action: 'zip_pdf_parse',
                  fileName: innerBaseName,
                  estimatedInputChars: Math.min(30000, Math.max(2000, innerBuf.length)),
                  estimatedOutputTokens: 1500,
                },
                (model) =>
                  generateContentWithRetry(
                    ai,
                    {
                      model,
                      contents: {
                        parts: [
                          {
                            inlineData: {
                              mimeType: 'application/pdf',
                              data: innerBuf.toString('base64'),
                            },
                          },
                          {
                            text: 'Extract all readable text and tables cleanly from this PDF. If there is a table, format rows clearly as CSV lines.',
                          },
                        ],
                      },
                    },
                    { maxRetries: getServerRetryBudget(req), routeLabel: '/api/files/parse:zip-pdf' }
                  )
              );
              const pdfText = (pdfResp.text || '').trim();
              if (pdfText) {
                textSections.push(`=== File: ${innerBaseName} ===\n${pdfText}`);
              }
            } catch (pdfErr) {
              if (pdfErr instanceof SaasEnforcementError) {
                throw pdfErr;
              }
              console.warn(`Skipped PDF "${innerBaseName}" inside ZIP:`, pdfErr);
            }
          }
        }

        const combinedText = truncateUtf8Bytes(textSections.join('\n\n'), 60000);
        if (!combinedText && primaryRows.length === 0) {
          res.status(400).json({
            error: 'No readable text or tables could be extracted from the files inside this ZIP archive.',
          });
          return;
        }

        res.json({
          fileName: originalName,
          fileType: 'zip',
          mimeType,
          fileSize: file.size,
          sheetNames: innerFileNames.slice(0, 20),
          extractedText: combinedText,
          columns: primaryColumns,
          rows: primaryRows,
          extractedRowCount: primaryRowCount,
          summary: `Extracted ${innerFileNames.length} file${innerFileNames.length === 1 ? '' : 's'} from ZIP archive "${originalName}"${primaryRowCount > 0 ? ` (${primaryRowCount} primary table rows detected)` : ''}. Original archive remains untouched.`,
        });
        return;
      }

      res.status(400).json({ error: 'Unsupported file format.' });
    } catch (err) {
      handleRouteError(res, err, '/api/files/parse');
    } finally {
      if (consumedFileUsageId) {
        const finalStatus = res.statusCode >= 200 && res.statusCode < 300 ? 'completed' : 'failed';
        await saasStore.markFileUsageStatus(consumedFileUsageId, finalStatus).catch(() => {});
      }
    }
  }
);

// ============================================================================
// POST /api/ai/clean — AI Data Cleaning & Normalization
// ============================================================================
app.post('/api/ai/clean', requireFirebaseAuth, rateLimitByUid, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { rawData, instructions, options } = req.body as {
      rawData?: string;
      instructions?: string;
      options?: {
        deduplicate?: boolean;
        standardizeDates?: boolean;
        normalizeContacts?: boolean;
        fixCasing?: boolean;
        flagMissing?: boolean;
      };
    };

    if (!rawData || typeof rawData !== 'string' || rawData.trim().length < 5) {
      res.status(400).json({ error: 'Please provide raw CSV, TSV, or tabular text to clean.' });
      return;
    }

    const activeRules: string[] = [];
    if (options?.deduplicate !== false) activeRules.push('Remove exact and near-duplicate records.');
    if (options?.standardizeDates !== false) activeRules.push('Standardize all date fields to ISO-8601 (YYYY-MM-DD).');
    if (options?.normalizeContacts !== false) activeRules.push('Lowercase and trim emails; normalize 10-digit Indian phone numbers to "+91 XXXXX XXXXX" (or consistent international format) and strip stray spaces/hyphens.');
    if (options?.fixCasing !== false) activeRules.push('Standardize names, cities, and states to clean Title Case, normalize address punctuation/spacing, and strip extra whitespace.');
    activeRules.push('Validate 6-digit Indian PIN codes (digits 1–9 first, no "PIN -" prefixes) and verify city/PIN consistency without inventing fake addresses.');
    if (options?.flagMissing !== false) activeRules.push('Mark missing required cells clearly as "NA" rather than leaving broken nulls or MISSING placeholders.');
    if (instructions && instructions.trim()) {
      activeRules.push(`Custom user instruction (HIGHEST PRIORITY — follow faithfully even if written in Hinglish, Hindi, Bengali, or shorthand like "City alag, pin code alag"): ${instructions.trim().slice(0, 2000)}`);
    }

    const ai = getGeminiClient();
    const cleanPrompt = [
      'Clean and normalize the following raw dataset according to the rules.',
      '',
      'Cleaning Rules:',
      ...activeRules.map((r, i) => `${i + 1}. ${r}`),
      '',
      'Raw Dataset:',
      rawData.slice(0, 35000),
    ].join('\n');
    const response = await executeGuardedGeminiCall(
      req,
      {
        action: 'ai_clean',
        estimatedInputChars: cleanPrompt.length + 800,
        estimatedOutputTokens: 2000,
      },
      (model) =>
        generateContentWithRetry(
          ai,
          {
            model,
            contents: cleanPrompt,
        config: {
          systemInstruction: [
            'You are DataClean AI, a multilingual enterprise data quality engineer fluent in English, Hindi (हिन्दी), Bengali (বাংলা), Hinglish (e.g., "City alag, pin code alag"), and Benglish.',
            'Clean messy tabular data accurately without hallucinating records.',
            'Standardize person/customer names to Title Case, normalize phone numbers consistently (+91 XXXXX XXXXX for 10-digit Indian numbers), clean messy address spacing/commas, and validate 6-digit Indian PIN codes & city values.',
            'When the user asks to separate/split fields (e.g., "City Alag, pin code Alag", "split city and PIN code", or splitting address parts), create clean separate columns (such as "City", "PIN Code", and "State" if requested), extract exact city names and clean 6-digit Indian PIN / postal codes with no stray hyphens or "PIN -" prefixes, and remove the extracted PIN/city cleanly from the original combined address/city column so values are not duplicated.',
            'Return strictly valid JSON conforming to the schema. Keep columns concise (max 25 columns) and rows accurate (max 150 rows). Every row in rows must have the exact same length as columns, with string values.',
          ].join('\n'),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              columns: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Clean, standardized column header names.',
              },
              rows: {
                type: Type.ARRAY,
                items: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                description: '2D array of cleaned string values aligned positionally with columns.',
              },
              summary: {
                type: Type.STRING,
                description: 'Concise 2-3 sentence executive summary of what was cleaned.',
              },
              changes: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    rowIndex: { type: Type.INTEGER },
                    column: { type: Type.STRING },
                    before: { type: Type.STRING },
                    after: { type: Type.STRING },
                    reason: { type: Type.STRING },
                  },
                  required: ['rowIndex', 'column', 'before', 'after', 'reason'],
                },
                description: 'Up to 30 representative cell-level fixes or deduplications made.',
              },
              stats: {
                type: Type.OBJECT,
                properties: {
                  originalRows: { type: Type.INTEGER },
                  cleanedRows: { type: Type.INTEGER },
                  duplicatesRemoved: { type: Type.INTEGER },
                  fieldsNormalized: { type: Type.INTEGER },
                  missingFlagged: { type: Type.INTEGER },
                },
                required: [
                  'originalRows',
                  'cleanedRows',
                  'duplicatesRemoved',
                  'fieldsNormalized',
                  'missingFlagged',
                ],
              },
            },
            required: ['columns', 'rows', 'summary', 'changes', 'stats'],
          },
        },
      },
      { maxRetries: getServerRetryBudget(req), routeLabel: '/api/ai/clean' }
        )
    );

    const parsed = parseJsonSafely<{
      columns: string[];
      rows: string[][];
      summary: string;
      changes: Array<{
        rowIndex: number;
        column: string;
        before: string;
        after: string;
        reason: string;
      }>;
      stats: {
        originalRows: number;
        cleanedRows: number;
        duplicatesRemoved: number;
        fieldsNormalized: number;
        missingFlagged: number;
      };
    }>(response.text, {
      columns: [],
      rows: [],
      summary: 'No records could be parsed.',
      changes: [],
      stats: {
        originalRows: 0,
        cleanedRows: 0,
        duplicatesRemoved: 0,
        fieldsNormalized: 0,
        missingFlagged: 0,
      },
    });

    const columns = deduplicateColumns(parsed.columns || [], 30);
    const objectRows = (parsed.rows || []).slice(0, 200).map((rowArr) => {
      const record: Record<string, string> = {};
      columns.forEach((col, idx) => {
        const rawCell = rowArr[idx] !== undefined && rowArr[idx] !== null ? String(rowArr[idx]) : '';
        record[col] = replaceMissingInCell(rawCell);
      });
      return record;
    });

    res.json({
      columns,
      rows: objectRows,
      summary: replaceMissingInText(parsed.summary || 'Data cleaning completed.'),
      changes: (parsed.changes || []).slice(0, 40).map((chg) => ({
        ...chg,
        after: replaceMissingInCell(chg.after || ''),
        reason: replaceMissingInText(chg.reason || ''),
      })),
      stats: parsed.stats,
    });
  } catch (err) {
    handleRouteError(res, err, '/api/ai/clean');
  }
});

// ============================================================================
// POST /api/ai/extract — AI Data Entry (Unstructured Text or Document Image)
// ============================================================================
app.post('/api/ai/extract', requireFirebaseAuth, rateLimitByUid, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { unstructuredText, targetColumns, instructions, imageBase64, imageMimeType } = req.body as {
      unstructuredText?: string;
      targetColumns?: string[];
      instructions?: string;
      imageBase64?: string;
      imageMimeType?: string;
    };

    const hasText = typeof unstructuredText === 'string' && unstructuredText.trim().length > 0;
    const hasImage = typeof imageBase64 === 'string' && imageBase64.trim().length > 0;

    if (!hasText && !hasImage) {
      res.status(400).json({ error: 'Provide unstructured text or upload a document image to extract.' });
      return;
    }

    const columnHint =
      Array.isArray(targetColumns) && targetColumns.length > 0
        ? `Extract strictly into these columns: ${targetColumns.slice(0, 25).join(', ')}.`
        : 'Infer the most logical, clean column headers for the extracted structured records.';

    const promptText = [
      'Extract all structured records from the provided source content for automated data entry.',
      columnHint,
      instructions && instructions.trim()
        ? `Additional instructions: ${instructions.trim().slice(0, 500)}`
        : '',
      hasText ? `\nSource Text:\n${unstructuredText!.slice(0, 35000)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    if (hasImage) {
      const mimeType =
        typeof imageMimeType === 'string' && imageMimeType.startsWith('image/')
          ? imageMimeType
          : 'image/png';
      parts.push({
        inlineData: {
          mimeType,
          data: imageBase64!.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, ''),
        },
      });
    }
    parts.push({ text: promptText });

    const ai = getGeminiClient();
    const response = await executeGuardedGeminiCall(
      req,
      {
        action: 'ai_extract',
        estimatedInputChars: promptText.length + (hasImage ? 4000 : 0) + 500,
        estimatedOutputTokens: 1800,
      },
      (model) =>
        generateContentWithRetry(
          ai,
          {
            model,
            contents: { parts },
            config: {
              systemInstruction:
                'You are DataClean AI, a high-precision structured data entry engine. Extract clean, normalized tabular rows from invoices, receipts, emails, business cards, notes, or images. Never invent values not grounded in the input; use empty string "" when a field is absent. Return strictly valid JSON.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  columns: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  rows: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  summary: {
                    type: Type.STRING,
                  },
                  extractedCount: {
                    type: Type.INTEGER,
                  },
                },
                required: ['columns', 'rows', 'summary', 'extractedCount'],
              },
            },
          },
          { maxRetries: getServerRetryBudget(req), routeLabel: '/api/ai/extract' }
        )
    );

    const parsed = parseJsonSafely<{
      columns: string[];
      rows: string[][];
      summary: string;
      extractedCount: number;
    }>(response.text, {
      columns: targetColumns || [],
      rows: [],
      summary: 'No structured rows found in the provided input.',
      extractedCount: 0,
    });

    const columns = deduplicateColumns(parsed.columns || [], 30);
    const objectRows = (parsed.rows || []).slice(0, 200).map((rowArr) => {
      const record: Record<string, string> = {};
      columns.forEach((col, idx) => {
        const rawCell = rowArr[idx] !== undefined && rowArr[idx] !== null ? String(rowArr[idx]) : '';
        record[col] = replaceMissingInCell(rawCell);
      });
      return record;
    });

    res.json({
      columns,
      rows: objectRows,
      summary: replaceMissingInText(parsed.summary || `Extracted ${objectRows.length} records.`),
      extractedCount: objectRows.length,
    });
  } catch (err) {
    handleRouteError(res, err, '/api/ai/extract');
  }
});

// ============================================================================
// POST /api/ai/transform — Natural Language Spreadsheet Transformation
// ============================================================================
app.post('/api/ai/transform', requireFirebaseAuth, rateLimitByUid, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { columns, rows, prompt } = req.body as {
      columns?: string[];
      rows?: Record<string, string>[];
      prompt?: string;
    };

    if (!Array.isArray(columns) || !Array.isArray(rows) || rows.length === 0 || !prompt?.trim()) {
      res.status(400).json({ error: 'Provide current table columns, rows, and a transformation prompt.' });
      return;
    }

    const compactRows = rows.slice(0, 120).map((r) => columns.map((c) => r[c] ?? ''));
    const ai = getGeminiClient();
    const transformPrompt = [
      `Transformation instruction: ${prompt.trim().slice(0, 500)}`,
      '',
      `Current columns: ${JSON.stringify(columns)}`,
      `Current rows (2D array aligned with columns): ${JSON.stringify(compactRows)}`,
    ].join('\n');

    const response = await executeGuardedGeminiCall(
      req,
      {
        action: 'ai_transform',
        estimatedInputChars: transformPrompt.length + 500,
        estimatedOutputTokens: 1800,
      },
      (model) =>
        generateContentWithRetry(
          ai,
          {
            model,
            contents: transformPrompt,
            config: {
              systemInstruction:
                'You are DataClean AI, an enterprise spreadsheet transformation assistant. Apply the requested transformation accurately across all rows (adding, splitting, reformatting, categorizing, or filtering columns as requested). Return strictly valid JSON.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  columns: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  rows: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  summary: {
                    type: Type.STRING,
                  },
                  modifiedCells: {
                    type: Type.INTEGER,
                  },
                },
                required: ['columns', 'rows', 'summary', 'modifiedCells'],
              },
            },
          },
          { maxRetries: getServerRetryBudget(req), routeLabel: '/api/ai/transform' }
        )
    );

    const parsed = parseJsonSafely<{
      columns: string[];
      rows: string[][];
      summary: string;
      modifiedCells: number;
    }>(response.text, {
      columns,
      rows: compactRows,
      summary: 'Transformation completed.',
      modifiedCells: 0,
    });

    const outCols = deduplicateColumns(parsed.columns || [], 30);
    const outRows = (parsed.rows || []).slice(0, 200).map((rowArr) => {
      const record: Record<string, string> = {};
      outCols.forEach((col, idx) => {
        const rawCell = rowArr[idx] !== undefined && rowArr[idx] !== null ? String(rowArr[idx]) : '';
        record[col] = replaceMissingInCell(rawCell);
      });
      return record;
    });

    res.json({
      columns: outCols,
      rows: outRows,
      summary: replaceMissingInText(parsed.summary || 'Transformation applied.'),
      modifiedCells: parsed.modifiedCells || 0,
    });
  } catch (err) {
    handleRouteError(res, err, '/api/ai/transform');
  }
});

// ============================================================================
// POST /api/ai/analyze-custom-instructions — Custom Data Cleaning Instructions
// Analyzes uploaded file/dataset + user instructions in English, Hindi, or Bengali
// Returns a non-destructive Preview of Proposed Changes before user applies them
// ============================================================================
app.post(
  '/api/ai/analyze-custom-instructions',
  requireFirebaseAuth,
  rateLimitByUid,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const {
        instructions,
        language,
        fileName,
        fileType,
        rawText,
        currentColumns,
        currentRows,
      } = req.body as {
        instructions?: string;
        language?: 'en' | 'hi' | 'bn';
        fileName?: string;
        fileType?: string;
        rawText?: string;
        currentColumns?: string[];
        currentRows?: Record<string, string>[];
      };

      const cleanInstructions =
        typeof instructions === 'string' ? instructions.trim().slice(0, 4000) : '';
      if (!cleanInstructions) {
        res.status(400).json({
          error: 'Please write what changes you want in the "Tell AI What Changes You Want" box.',
        });
        return;
      }

      const hasTable =
        Array.isArray(currentColumns) &&
        currentColumns.length > 0 &&
        Array.isArray(currentRows) &&
        currentRows.length > 0;
      const hasRawText = typeof rawText === 'string' && rawText.trim().length > 0;

      if (!hasTable && !hasRawText) {
        res.status(400).json({
          error: 'Please upload a file (PDF, DOC, DOCX, XLSX, CSV, TXT, ZIP) or load data first.',
        });
        return;
      }

      const lang: 'en' | 'hi' | 'bn' =
        language === 'hi' || language === 'bn' ? language : 'en';
      const langRule =
        lang === 'hi'
          ? 'Write understoodInstructions, summary, and all change reasons in clear Hindi (हिन्दी, Devanagari script). Keep actual dataset values/column names exactly as instructed by the user.'
          : lang === 'bn'
            ? 'Write understoodInstructions, summary, and all change reasons in clear Bengali (বাংলা, Bengali script). Keep actual dataset values/column names exactly as instructed by the user.'
            : 'Write understoodInstructions, summary, and all change reasons in clear, concise English.';

      const originalCols = hasTable ? currentColumns!.slice(0, 30) : [];
      const originalRowsSample = hasTable ? currentRows!.slice(0, 150) : [];
      const compactOriginal2D = hasTable
        ? originalRowsSample.map((r) => originalCols.map((c) => String(r[c] ?? '')))
        : [];

      const sourceBlock = hasTable
        ? [
            `Source File: ${fileName || 'Workspace Dataset'} (${fileType || 'table'})`,
            `Original Columns (${originalCols.length}): ${JSON.stringify(originalCols)}`,
            `Original Rows (${compactOriginal2D.length} rows, 2D string array aligned with Original Columns):`,
            JSON.stringify(compactOriginal2D).slice(0, 35000),
          ].join('\n')
        : [
            `Source File: ${fileName || 'Uploaded Document'} (${fileType || 'document'})`,
            'Extracted Document Content:',
            rawText!.slice(0, 35000),
          ].join('\n');

      const ai = getGeminiClient();
      const customPrompt = [
        `User Language Preference for Explanations: ${langRule}`,
        '',
        'User Custom Instructions ("Tell AI What Changes You Want"):',
        cleanInstructions,
        '',
        sourceBlock,
      ].join('\n');
      const response = await executeGuardedGeminiCall(
        req,
        {
          action: 'ai_custom_instructions',
          fileName: typeof fileName === 'string' ? fileName : undefined,
          estimatedInputChars: customPrompt.length + 1200,
          estimatedOutputTokens: 2400,
        },
        (model) =>
          generateContentWithRetry(
            ai,
            {
              model,
              contents: customPrompt,
              config: {
          systemInstruction: [
            'You are DataClean AI, a precision multilingual data cleaning and transformation engine.',
            'You fluently understand instructions written in English, Hindi (हिन्दी), Bengali (বাংলা), Hinglish, and Benglish.',
            'Follow EVERY custom instruction from the user faithfully:',
            '- Remove duplicate rows when requested.',
            '- Replace missing, blank, null, N/A, or MISSING values with the EXACT text requested by the user (do not override the user\'s chosen replacement string).',
            '- Correct spelling mistakes cleanly when requested.',
            '- Rename columns exactly as requested and log each renamed column in columnChanges.',
            '- Remove unwanted columns when requested and log each removed column in columnChanges.',
            '- Split or derive new columns accurately when requested—including shorthand or Hinglish/Hindi/Bengali requests like "City alag, pin code alag" or "split city and PIN code" (extract the exact city into a dedicated "City" column, exact 6-digit Indian PIN / postal code into a dedicated "PIN Code" column with no stray hyphens or "PIN -" prefixes, and "State" if requested; keep the remaining street/locality cleanly in the Address column without duplicating extracted fields, and log every newly created column in columnChanges with action: "added").',
            '- Reformat dates into the exact format requested (e.g., DD/MM/YYYY, YYYY-MM-DD, MM-DD-YYYY).',
            '- Sort/organize rows alphabetically (or numerically) when requested.',
            '- If the source is unstructured document text (PDF/DOC/DOCX/TXT/ZIP), first extract the structured table cleanly and then apply all user instructions.',
            '- Never invent fictional rows. Do NOT alter cells or columns the user did not ask to change unless needed to fix clear structural issues.',
            '- Return strictly valid JSON conforming to the responseSchema. Every row in rows must have the exact same length as columns.',
          ].join('\n'),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              understoodInstructions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Clear checklist of each user instruction understood by AI.',
              },
              summary: {
                type: Type.STRING,
                description: 'Concise 2-3 sentence summary of all proposed changes.',
              },
              columns: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Proposed updated column names after renaming/removing columns.',
              },
              rows: {
                type: Type.ARRAY,
                items: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                description: '2D array of proposed cleaned row values aligned positionally with columns.',
              },
              columnChanges: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    action: {
                      type: Type.STRING,
                      enum: ['renamed', 'removed', 'added', 'kept'],
                    },
                    originalName: { type: Type.STRING },
                    newName: { type: Type.STRING },
                    reason: { type: Type.STRING },
                  },
                  required: ['action', 'originalName', 'newName', 'reason'],
                },
                description: 'List of column renames, removals, or additions.',
              },
              changes: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    rowIndex: { type: Type.INTEGER },
                    column: { type: Type.STRING },
                    before: { type: Type.STRING },
                    after: { type: Type.STRING },
                    reason: { type: Type.STRING },
                  },
                  required: ['rowIndex', 'column', 'before', 'after', 'reason'],
                },
                description: 'Up to 40 representative cell/row changes showing before -> after.',
              },
              stats: {
                type: Type.OBJECT,
                properties: {
                  originalRows: { type: Type.INTEGER },
                  proposedRows: { type: Type.INTEGER },
                  duplicatesRemoved: { type: Type.INTEGER },
                  cellsModified: { type: Type.INTEGER },
                  columnsAdded: { type: Type.INTEGER },
                  columnsRemoved: { type: Type.INTEGER },
                  columnsRenamed: { type: Type.INTEGER },
                  spellingFixed: { type: Type.INTEGER },
                  sortedAlphabetically: { type: Type.BOOLEAN },
                },
                required: [
                  'originalRows',
                  'proposedRows',
                  'duplicatesRemoved',
                  'cellsModified',
                  'columnsAdded',
                  'columnsRemoved',
                  'columnsRenamed',
                  'spellingFixed',
                  'sortedAlphabetically',
                ],
              },
            },
            required: [
              'understoodInstructions',
              'summary',
              'columns',
              'rows',
              'columnChanges',
              'changes',
              'stats',
            ],
          },
        },
      }, { maxRetries: getServerRetryBudget(req), routeLabel: '/api/ai/analyze-custom-instructions' })
      );

      const parsed = parseJsonSafely<{
        understoodInstructions: string[];
        summary: string;
        columns: string[];
        rows: string[][];
        columnChanges: Array<{
          action: 'renamed' | 'removed' | 'added' | 'kept';
          originalName: string;
          newName: string;
          reason: string;
        }>;
        changes: Array<{
          rowIndex: number;
          column: string;
          before: string;
          after: string;
          reason: string;
        }>;
        stats: {
          originalRows: number;
          proposedRows: number;
          duplicatesRemoved: number;
          cellsModified: number;
          columnsAdded: number;
          columnsRemoved: number;
          columnsRenamed: number;
          spellingFixed: number;
          sortedAlphabetically: boolean;
        };
      }>(response.text, {
        understoodInstructions: [],
        summary: 'Unable to analyze custom instructions for this dataset.',
        columns: originalCols,
        rows: compactOriginal2D,
        columnChanges: [],
        changes: [],
        stats: {
          originalRows: originalRowsSample.length,
          proposedRows: originalRowsSample.length,
          duplicatesRemoved: 0,
          cellsModified: 0,
          columnsAdded: 0,
          columnsRemoved: 0,
          columnsRenamed: 0,
          spellingFixed: 0,
          sortedAlphabetically: false,
        },
      });

      const proposedCols = deduplicateColumns(parsed.columns || [], 30);
      const proposedRows = (parsed.rows || []).slice(0, 200).map((rowArr) => {
        const rec: Record<string, string> = {};
        proposedCols.forEach((col, idx) => {
          rec[col] = rowArr[idx] !== undefined && rowArr[idx] !== null ? String(rowArr[idx]) : '';
        });
        return rec;
      });

      const validColChanges = (parsed.columnChanges || [])
        .filter((c) => c && (c.originalName || c.newName))
        .slice(0, 30)
        .map((c) => ({
          action: (['renamed', 'removed', 'added', 'kept'].includes(c.action)
            ? c.action
            : 'kept') as 'renamed' | 'removed' | 'added' | 'kept',
          originalName: String(c.originalName || '').trim().slice(0, 80),
          newName: String(c.newName || '').trim().slice(0, 80),
          reason: String(c.reason || '').trim().slice(0, 240),
        }));

      const validChanges = (parsed.changes || [])
        .filter((c) => c && typeof c.column === 'string')
        .slice(0, 40)
        .map((c) => ({
          rowIndex: Number.isFinite(c.rowIndex) ? c.rowIndex : 1,
          column: String(c.column || '').trim().slice(0, 80),
          before: String(c.before ?? '').slice(0, 240),
          after: String(c.after ?? '').slice(0, 240),
          reason: String(c.reason || '').trim().slice(0, 240),
        }));

      res.json({
        understoodInstructions: (parsed.understoodInstructions || [])
          .filter((s) => typeof s === 'string' && s.trim())
          .slice(0, 12)
          .map((s) => s.trim().slice(0, 240)),
        summary: String(parsed.summary || 'Analysis complete. Review proposed changes before applying.').slice(0, 2000),
        columns: proposedCols,
        rows: proposedRows,
        columnChanges: validColChanges,
        changes: validChanges,
        stats: {
          originalRows: parsed.stats?.originalRows ?? originalRowsSample.length,
          proposedRows: proposedRows.length,
          duplicatesRemoved: Math.max(0, Number(parsed.stats?.duplicatesRemoved || 0)),
          cellsModified: Math.max(0, Number(parsed.stats?.cellsModified || validChanges.length)),
          columnsAdded: Math.max(
            0,
            Number(
              parsed.stats?.columnsAdded ??
                validColChanges.filter((c) => c.action === 'added').length
            )
          ),
          columnsRemoved: Math.max(0, Number(parsed.stats?.columnsRemoved || 0)),
          columnsRenamed: Math.max(0, Number(parsed.stats?.columnsRenamed || 0)),
          spellingFixed: Math.max(0, Number(parsed.stats?.spellingFixed || 0)),
          sortedAlphabetically: Boolean(parsed.stats?.sortedAlphabetically),
        },
        originalColumns: originalCols,
        originalRows: originalRowsSample,
      });
    } catch (err) {
      handleRouteError(res, err, '/api/ai/analyze-custom-instructions');
    }
  }
);

// ============================================================================
// POST /api/support/chat — AI Smart Help, Error Screenshot Analyzer & Diagrams
// Supports English (en), Hindi (hi), and Bengali (bn)
// ============================================================================
app.post(
  '/api/support/chat',
  requireFirebaseAuth,
  rateLimitByUid,
  async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      message,
      language,
      history,
      screenshotBase64,
      screenshotMimeType,
      appContext,
      activeDataset,
    } = req.body as {
      message?: string;
      language?: 'en' | 'hi' | 'bn';
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      screenshotBase64?: string;
      screenshotMimeType?: string;
      appContext?: {
        currentView?: string;
        credits?: number;
        projectCount?: number;
        plan?: string;
        recentError?: string;
        activeProjectName?: string;
        activeDatasetRowCount?: number;
        activeDatasetColumns?: string[];
      };
      activeDataset?: {
        projectId?: string;
        projectName?: string;
        columns?: string[];
        rows?: Record<string, string>[];
        isArchived?: boolean;
      } | null;
    };

    const userText = typeof message === 'string' ? message.trim().slice(0, 6000) : '';
    const hasScreenshot =
      typeof screenshotBase64 === 'string' && screenshotBase64.trim().length > 20;

    if (!userText && !hasScreenshot) {
      res.status(400).json({ error: 'Please type a question or upload an error screenshot.' });
      return;
    }

    const lang: 'en' | 'hi' | 'bn' =
      language === 'hi' || language === 'bn' ? language : 'en';
    const langInstruction =
      lang === 'hi'
        ? 'Respond strictly in clear, natural Hindi (हिन्दी, Devanagari script). Keep technical product terms (PDF, CSV, XLSX, DOCX, Firestore, DataClean AI) readable.'
        : lang === 'bn'
          ? 'Respond strictly in clear, natural Bengali (বাংলা, Bengali script). Keep technical product terms (PDF, CSV, XLSX, DOCX, Firestore, DataClean AI) readable.'
          : 'Respond in clear, concise, professional English.';

    const contextSummary = [
      `Active View: ${appContext?.currentView || 'dashboard'}`,
      `User Credits: ${typeof appContext?.credits === 'number' ? appContext.credits : 'unknown'}`,
      `Plan Tier: ${appContext?.plan || 'free'}`,
      `Project Count: ${typeof appContext?.projectCount === 'number' ? appContext.projectCount : 'unknown'}`,
      appContext?.activeProjectName ? `Open Project: ${appContext.activeProjectName}` : '',
      appContext?.recentError ? `Recent App Error Detected: ${appContext.recentError.slice(0, 800)}` : '',
    ]
      .filter(Boolean)
      .join(' | ');

    const recentHistoryText = Array.isArray(history) && history.length > 0
      ? history
          .slice(-8)
          .map((h) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${String(h.text || '').slice(0, 600)}`)
          .join('\n')
      : 'None';

    const promptParts: Array<
      { text: string } | { inlineData: { mimeType: string; data: string } }
    > = [];

    if (hasScreenshot) {
      const mimeType =
        typeof screenshotMimeType === 'string' && screenshotMimeType.startsWith('image/')
          ? screenshotMimeType
          : 'image/png';
      promptParts.push({
        inlineData: {
          mimeType,
          data: screenshotBase64!.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, ''),
        },
      });
    }

    promptParts.push({
      text: [
        `Language Requirement: ${langInstruction}`,
        `Current User App Context: ${contextSummary}`,
        '',
        'Recent Conversation History:',
        recentHistoryText,
        '',
        hasScreenshot
          ? 'An error screenshot is attached above. Carefully read ALL text, error codes, red banners, modals, credit balances, file errors, or UI states visible in the screenshot, diagnose the root cause, provide step-by-step troubleshooting instructions, and generate a clear solution flowchart diagram.'
          : 'Analyze the user question or reported error carefully. If it involves troubleshooting, a workflow, or fixing an error, provide step-by-step instructions and a clean visual flowchart diagram.',
        '',
        `User Message: ${userText || 'Please analyze the attached error screenshot, identify the problem, and give step-by-step solutions with a diagram.'}`,
      ].join('\n'),
    });

    const hasActiveData =
      !hasScreenshot &&
      Boolean(
        activeDataset &&
          !activeDataset.isArchived &&
          Array.isArray(activeDataset.columns) &&
          activeDataset.columns.length > 0 &&
          Array.isArray(activeDataset.rows) &&
          activeDataset.rows.length > 0
      );

    // Detect if the user issued a natural-language data-cleaning command targeting the open dataset
    const CLEANING_COMMAND_REGEX =
      /\b(remove\s+(dup|empty|blank|row|col)|deduplicat|drop\s+(dup|empty|blank|row|col)|delete\s+(dup|empty|blank|row|col)|duplicate|missing|fill\s+empty|replace\s+.*with|replace\s+missing|blank|split\s+.*(city|pin|state|address|name|column)|city\s+alag|pin\s*code\s+alag|alag\s+karo|alag\s+koro|saaf\s+karo|hatao|thik\s+karo|badal\s+do|sajao|create\s+.*column|add\s+.*column|rename\s+.*column|merge\s+.*column|filter\s+(rows|by|out|only)|keep\s+only|extract\s+(email|phone|pin|city|name)|sort\s+(by|a-z|z-a|alphabet|asc|desc)|standardiz|normaliz|validat(e|ing)\s*(pin|city|phone|address|email)|check\s+(pin|city|phone|dup|missing)|format\s+(phone|name|address|date|pin|email)|fix\s+(spell|date|case|casing|format|phone|email|name|address|pin)|trim\s+(space|whitespace)|capitaliz|uppercase|lowercase|title\s*case|clean\s+(this|my|the|all|phone|address|name|data|table|file|dataset))\b|डुप्लिकेट|डुपलीकेट|खाली|मिसिंग|शहर|पिन\s*कोड|कॉलम|नाम|फ़ोन|फोन|पता|सही\s*करो|साफ\s*करो|हटाओ|अलग\s*करो|সাজাও|ডুপ্লিকেট|ফাঁকা|মিসিং|কলাম|শহর|পিন|নাম|ফোন|ঠিকানা|ঠিক\s*করো|আলাদা\s*করো|মুছে\s*ফেলো/i;
    const isLikelyCleaningCommand =
      hasActiveData &&
      userText.length > 0 &&
      CLEANING_COMMAND_REGEX.test(userText) &&
      !/\b(error|failed|why|how\s+do\s+i|credit|permission|bug|screenshot|admin)\b/i.test(userText);

    if (isLikelyCleaningCommand && activeDataset) {
      const srcCols = deduplicateColumns(activeDataset.columns || [], 30);
      const srcRows = (activeDataset.rows || []).slice(0, 200).map((r) => {
        const clean: Record<string, string> = {};
        srcCols.forEach((c) => {
          clean[c] = String(r?.[c] ?? '');
        });
        return clean;
      });

      const ai = getGeminiClient();
      const chatCleanPrompt = [
        `Language Requirement: ${langInstruction}`,
        `Active Project: ${activeDataset.projectName || 'Current Project'}`,
        `User Natural-Language Data Cleaning Command: ${userText}`,
        '',
        `Current Columns (${srcCols.length}): ${JSON.stringify(srcCols)}`,
        `Current Rows (${srcRows.length}):`,
        JSON.stringify(srcRows.slice(0, 200)),
      ].join('\n');
      const cleanResp = await executeGuardedGeminiCall(
        req,
        {
          action: 'ai_chat_clean',
          fileName: activeDataset.projectName,
          estimatedInputChars: chatCleanPrompt.length + 800,
          estimatedOutputTokens: 2000,
        },
        (model) =>
          generateContentWithRetry(
            ai,
            {
              model,
              contents: chatCleanPrompt,
              config: {
          systemInstruction: [
            'You are DataClean AI\'s action-capable data cleaning engine inside the Smart Assistant.',
            'Execute the user\'s exact natural-language data-cleaning command on the provided dataset (columns + rows).',
            'Support commands in English, Hindi, Bengali, and Hinglish (e.g., remove duplicates, fill/replace missing values with NA, standardize names to Title Case, format 10-digit phone numbers as "+91 XXXXX XXXXX", clean addresses, validate 6-digit Indian PIN codes and city consistency, split City/State/PIN Code into separate columns, rename/remove/add columns, fix spelling/casing, standardize dates to YYYY-MM-DD, sort alphabetically).',
            'CRITICAL: Never drop valid rows unless deduplicating or filtering as requested. Never hallucinate fake people/records. Preserve all untouched columns and values faithfully.',
            'Return strictly valid JSON conforming to the responseSchema.',
          ].join('\n'),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              reply: {
                type: Type.STRING,
                description: 'Concise, friendly confirmation in the user language explaining what was cleaned and inviting them to review Before vs After and click Apply to Workspace.',
              },
              summary: {
                type: Type.STRING,
                description: 'Short technical summary of the cleaning operation performed.',
              },
              columns: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              rows: {
                type: Type.ARRAY,
                items: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                description: '2D string array aligned with columns.',
              },
              duplicatesRemoved: { type: Type.INTEGER },
              cellsModified: { type: Type.INTEGER },
              changes: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    rowIndex: { type: Type.INTEGER },
                    column: { type: Type.STRING },
                    before: { type: Type.STRING },
                    after: { type: Type.STRING },
                    reason: { type: Type.STRING },
                  },
                  required: ['rowIndex', 'column', 'before', 'after', 'reason'],
                },
              },
            },
            required: ['reply', 'summary', 'columns', 'rows', 'duplicatesRemoved', 'cellsModified', 'changes'],
          },
        },
      }, { maxRetries: getServerRetryBudget(req), routeLabel: '/api/support/chat:clean' })
      );

      const cleanParsed = parseJsonSafely<{
        reply: string;
        summary: string;
        columns: string[];
        rows: string[][];
        duplicatesRemoved: number;
        cellsModified: number;
        changes: Array<{
          rowIndex: number;
          column: string;
          before: string;
          after: string;
          reason: string;
        }>;
      }>(cleanResp.text, {
        reply: 'I prepared the cleaned data preview for your command.',
        summary: 'Applied requested data-cleaning operation.',
        columns: srcCols,
        rows: srcRows.map((r) => srcCols.map((c) => r[c] ?? '')),
        duplicatesRemoved: 0,
        cellsModified: 0,
        changes: [],
      });

      const afterColumns = deduplicateColumns(
        cleanParsed.columns && cleanParsed.columns.length > 0 ? cleanParsed.columns : srcCols,
        30
      );
      const afterRows = (cleanParsed.rows || []).slice(0, 200).map((rowArr) => {
        const rec: Record<string, string> = {};
        afterColumns.forEach((col, idx) => {
          rec[col] = replaceMissingInCell(rowArr[idx] !== undefined && rowArr[idx] !== null ? String(rowArr[idx]) : '');
        });
        return rec;
      });

      const validChanges = (cleanParsed.changes || []).slice(0, 80).map((chg) => ({
        rowIndex: Number.isFinite(chg.rowIndex) ? chg.rowIndex : 0,
        column: String(chg.column || '').slice(0, 80),
        before: String(chg.before ?? '').slice(0, 200),
        after: String(chg.after ?? '').slice(0, 200),
        reason: String(chg.reason || '').slice(0, 200),
      }));

      res.json({
        reply: (cleanParsed.reply || cleanParsed.summary || 'Cleaned data preview is ready.').trim(),
        detectedError: '',
        rootCause: '',
        severity: 'info',
        steps: [],
        flowchart: null,
        suggestedActions: [
          {
            label:
              lang === 'hi'
                ? 'और बदलाव करें: A–Z क्रम में सजाएँ'
                : lang === 'bn'
                  ? 'আরও পরিবর্তন: A–Z সাজান'
                  : 'Also sort rows A–Z',
            prompt: 'Sort the table alphabetically A to Z by the first text column.',
            actionType: 'followup',
          },
          {
            label:
              lang === 'hi'
                ? 'मिसिंग वैल्यू को NA से बदलें'
                : lang === 'bn'
                  ? 'মিসিং মান NA দিয়ে বদলান'
                  : 'Fill remaining missing cells with NA',
            prompt: 'Replace all missing or blank values with NA.',
            actionType: 'followup',
          },
        ],
        needsAdminEscalation: false,
        cleaningProposal: {
          command: userText.slice(0, 300),
          summary: (cleanParsed.summary || 'Data cleaning completed.').slice(0, 500),
          beforeColumns: srcCols,
          beforeRows: srcRows,
          afterColumns,
          afterRows,
          duplicatesRemoved: Math.max(0, Number(cleanParsed.duplicatesRemoved || 0)),
          cellsModified: Math.max(0, Number(cleanParsed.cellsModified || validChanges.length)),
          changes: validChanges,
        },
      });
      return;
    }

    const ai = getGeminiClient();
    const response = await executeGuardedGeminiCall(
      req,
      {
        action: 'ai_support_chat',
        estimatedInputChars: userText.length + recentHistoryText.length + (hasScreenshot ? 3500 : 0) + 1200,
        estimatedOutputTokens: 1200,
      },
      (model) =>
        generateContentWithRetry(
          ai,
          {
            model,
            contents: { parts: promptParts },
            config: {
        systemInstruction: [
          'You are the DataClean AI Smart Help & Support Assistant.',
          'You know every feature of DataClean AI:',
          '- Authentication: Google Sign-In via Firebase Auth; popup blockers or unverified emails can block login.',
          '- Credits & Project Limits: New users receive 2 free project credits. Creating a project deducts 1 credit atomically. Users with 0 credits cannot create new projects (enforced by Firestore rules), though existing projects remain editable/exportable. Completed and archived projects can be reopened by the verified project owner (or an admin) using the "Reopen Project" button on the Projects dashboard, Project History, or inside the archived workspace banner. Archived projects stay strictly read-only until explicitly reopened.',
          '- Referrals: Users can share their referral code/link from the Referrals tab. Every verified referral awards +2 credits to the referrer, and all credit transactions are recorded in the Credit & Referral Audit Ledger. Self-referrals and duplicate redemptions are blocked on the backend.',
          '- File Uploads: Supports PDF (text & tables), DOC, DOCX (text & tables), TXT, CSV, XLSX, XLS, JSON, and ZIP archives up to 10 MB max per file. Original uploaded files are never modified.',
          '- Natural-Language Cleaning Commands: When a user has a project open with data, they can type cleaning commands directly into this AI Chatbot (such as "remove duplicates", "replace missing values with NA", "standardize names, phone numbers & addresses", "validate PIN codes", "split city and PIN code", "sort A-Z") and review a Before vs After preview before applying to the workspace with full Undo/Redo support.',
          '- AI Data Cleaning & AI Data Entry: Deduplicates records, detects missing values, standardizes names/phones/addresses, validates Indian PIN codes & city consistency, fixes formatting, normalizes dates/emails, splits address City/State/PIN Code columns, and extracts tables from unstructured text/PDFs/images.',
          '- Downloads & Preview: Supports Preview before download and dedicated PDF, Word (.docx), Excel (.xlsx), CSV, JSON, and ZIP bundle downloads on Android & Web.',
          '- Privacy & Security: Strict Firestore owner-only isolation; permission errors can occur if signed out, editing an archived project before reopening it, violating size limits, or self-referring.',
          '- Contact Admin: If an issue involves account permissions, lost credits, restoring an archived project, server outage, or an unresolved bug, set needsAdminEscalation=true and include a contact_admin suggested action.',
          'Always return strictly valid JSON conforming to the responseSchema. Keep flowchart concise (4 to 7 nodes, clear short labels <= 45 chars each, valid edge references using node IDs n1..n7). Always include 2 to 4 helpful suggestedActions.',
        ].join('\n'),
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            reply: {
              type: Type.STRING,
              description: 'Helpful, clear conversational response in the requested language.',
            },
            detectedError: {
              type: Type.STRING,
              description: 'Short error title or code detected from the screenshot/message (or empty string if general question).',
            },
            rootCause: {
              type: Type.STRING,
              description: 'Clear explanation of why the error or problem is happening (or empty string if not an error).',
            },
            severity: {
              type: Type.STRING,
              enum: ['info', 'warning', 'critical'],
              description: 'Severity of the detected issue.',
            },
            steps: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  detail: { type: Type.STRING },
                },
                required: ['title', 'detail'],
              },
              description: 'Ordered step-by-step actionable solution steps (0 to 6 steps).',
            },
            includeFlowchart: {
              type: Type.BOOLEAN,
              description: 'True whenever a visual flowchart/diagram helps explain the fix or workflow.',
            },
            flowchartTitle: {
              type: Type.STRING,
              description: 'Short title for the flowchart diagram.',
            },
            flowchartNodes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  label: { type: Type.STRING },
                  kind: {
                    type: Type.STRING,
                    enum: ['start', 'step', 'decision', 'error', 'success'],
                  },
                },
                required: ['id', 'label', 'kind'],
              },
            },
            flowchartEdges: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  from: { type: Type.STRING },
                  to: { type: Type.STRING },
                  label: { type: Type.STRING },
                },
                required: ['from', 'to'],
              },
            },
            suggestedActions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  label: { type: Type.STRING },
                  prompt: { type: Type.STRING },
                  actionType: {
                    type: Type.STRING,
                    enum: [
                      'followup',
                      'navigate_dashboard',
                      'navigate_referrals',
                      'navigate_pricing',
                      'upload_screenshot',
                      'contact_admin',
                    ],
                  },
                },
                required: ['label', 'actionType'],
              },
              description: '2 to 4 clickable suggested solution buttons in the requested language.',
            },
            needsAdminEscalation: {
              type: Type.BOOLEAN,
              description: 'True if the user should contact an administrator.',
            },
          },
          required: [
            'reply',
            'detectedError',
            'rootCause',
            'severity',
            'steps',
            'includeFlowchart',
            'flowchartTitle',
            'flowchartNodes',
            'flowchartEdges',
            'suggestedActions',
            'needsAdminEscalation',
          ],
        },
      },
    }, { maxRetries: getServerRetryBudget(req), routeLabel: '/api/support/chat:support' })
    );

    const parsed = parseJsonSafely<{
      reply: string;
      detectedError: string;
      rootCause: string;
      severity: 'info' | 'warning' | 'critical';
      steps: Array<{ title: string; detail: string }>;
      includeFlowchart: boolean;
      flowchartTitle: string;
      flowchartNodes: Array<{
        id: string;
        label: string;
        kind: 'start' | 'step' | 'decision' | 'error' | 'success';
      }>;
      flowchartEdges: Array<{ from: string; to: string; label?: string }>;
      suggestedActions: Array<{
        label: string;
        prompt?: string;
        actionType:
          | 'followup'
          | 'navigate_dashboard'
          | 'navigate_referrals'
          | 'navigate_pricing'
          | 'upload_screenshot'
          | 'contact_admin';
      }>;
      needsAdminEscalation: boolean;
    }>(response.text, {
      reply:
        lang === 'hi'
          ? 'क्षमा करें, मैं अभी पूरा विश्लेषण नहीं कर सका। कृपया त्रुटि का स्क्रीनशॉट अपलोड करें या एडमिन से संपर्क करें।'
          : lang === 'bn'
            ? 'দুঃখিত, আমি এই মুহূর্তে সম্পূর্ণ বিশ্লেষণ করতে পারিনি। অনুগ্রহ করে এরর স্ক্রিনশট আপলোড করুন অথবা অ্যাডমিনের সাথে যোগাযোগ করুন।'
            : 'I could not fully parse the issue right now. Please try uploading a clearer screenshot or contact an admin.',
      detectedError: '',
      rootCause: '',
      severity: 'info',
      steps: [],
      includeFlowchart: false,
      flowchartTitle: '',
      flowchartNodes: [],
      flowchartEdges: [],
      suggestedActions: [
        {
          label:
            lang === 'hi'
              ? 'एडमिन से संपर्क करें'
              : lang === 'bn'
                ? 'অ্যাডমিনের সাথে যোগাযোগ করুন'
                : 'Contact Admin',
          actionType: 'contact_admin',
        },
      ],
      needsAdminEscalation: true,
    });

    const validNodes = (parsed.flowchartNodes || [])
      .filter((n) => n && typeof n.id === 'string' && typeof n.label === 'string' && n.id.trim() && n.label.trim())
      .slice(0, 8)
      .map((n) => ({
        id: n.id.trim().slice(0, 24),
        label: n.label.trim().slice(0, 80),
        kind: (['start', 'step', 'decision', 'error', 'success'].includes(n.kind)
          ? n.kind
          : 'step') as 'start' | 'step' | 'decision' | 'error' | 'success',
      }));
    const validNodeIds = new Set(validNodes.map((n) => n.id));
    const validEdges = (parsed.flowchartEdges || [])
      .filter((e) => e && validNodeIds.has(e.from) && validNodeIds.has(e.to) && e.from !== e.to)
      .slice(0, 12)
      .map((e) => ({
        from: e.from,
        to: e.to,
        label: e.label ? String(e.label).trim().slice(0, 32) : undefined,
      }));

    const flowchart =
      parsed.includeFlowchart && validNodes.length >= 2
        ? {
            title: (parsed.flowchartTitle || 'Solution Flowchart').trim().slice(0, 100),
            nodes: validNodes,
            edges: validEdges,
          }
        : null;

    const validActions = (parsed.suggestedActions || [])
      .filter((a) => a && typeof a.label === 'string' && a.label.trim())
      .slice(0, 5)
      .map((a) => ({
        label: a.label.trim().slice(0, 70),
        prompt: a.prompt ? String(a.prompt).trim().slice(0, 300) : undefined,
        actionType: ([
          'followup',
          'navigate_dashboard',
          'navigate_referrals',
          'navigate_pricing',
          'upload_screenshot',
          'contact_admin',
        ].includes(a.actionType)
          ? a.actionType
          : 'followup') as
          | 'followup'
          | 'navigate_dashboard'
          | 'navigate_referrals'
          | 'navigate_pricing'
          | 'upload_screenshot'
          | 'contact_admin',
      }));

    res.json({
      reply: (parsed.reply || '').trim(),
      detectedError: (parsed.detectedError || '').trim().slice(0, 500),
      rootCause: (parsed.rootCause || '').trim().slice(0, 2000),
      severity: ['info', 'warning', 'critical'].includes(parsed.severity)
        ? parsed.severity
        : 'info',
      steps: (parsed.steps || [])
        .filter((s) => s && (s.title || s.detail))
        .slice(0, 8)
        .map((s) => ({
          title: String(s.title || '').trim().slice(0, 140),
          detail: String(s.detail || '').trim().slice(0, 600),
        })),
      flowchart,
      suggestedActions: validActions,
      needsAdminEscalation: Boolean(parsed.needsAdminEscalation),
      cleaningProposal: null,
    });
  } catch (err) {
    handleRouteError(res, err, '/api/support/chat');
  }
});

// ============================================================================
// Explicit JSON 404 & Error Handlers for /api/* (never fall through to HTML 200)
// ============================================================================
app.all('/api/*', (req: Request, res: Response) => {
  res.status(404).json({
    error: `API endpoint not found: ${req.method} ${req.originalUrl}`,
    code: 'NOT_FOUND',
    retryable: false,
  });
});

app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (!req.path.startsWith('/api/')) {
    next(err);
    return;
  }
  const statusCandidate =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : 500;
  const status =
    Number.isInteger(statusCandidate) && statusCandidate >= 400 && statusCandidate < 600
      ? statusCandidate
      : 500;
  const message =
    err instanceof Error && err.message
      ? err.message
      : 'Unexpected server error while processing API request.';
  res.status(status).json({
    error: message,
    code: status === 400 ? 'BAD_REQUEST' : 'INTERNAL_ERROR',
    retryable: status >= 500,
  });
});

// ============================================================================
// Vite Dev Middleware / Production Static Asset Serving
// ============================================================================
async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({
          error: `API endpoint not found: ${req.method} ${req.originalUrl}`,
          code: 'NOT_FOUND',
          retryable: false,
        });
        return;
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DataClean AI server running on http://0.0.0.0:${PORT}`);
  });
}

export { app };
export default app;

const isServerlessRuntime = Boolean(
  process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME
);
const isTestRuntime = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);

if (!isServerlessRuntime && !isTestRuntime) {
  startServer().catch((err) => {
    console.error('Failed to start DataClean AI server:', err);
    process.exit(1);
  });
}
