import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import app from '../server.ts';
import vercelHandler from '../api/index.ts';

describe('Backend API routing & Vercel serverless compatibility (HTTP 404 regression suite)', () => {
  let server: http.Server;
  let baseUrl = '';
  let vercelServer: http.Server;
  let vercelBaseUrl = '';

  beforeAll(async () => {
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    vercelServer = http.createServer((req, res) => {
      vercelHandler(req as never, res as never);
    });
    await new Promise<void>((resolve) => {
      vercelServer.listen(0, '127.0.0.1', () => resolve());
    });
    const vAddr = vercelServer.address() as AddressInfo;
    vercelBaseUrl = `http://127.0.0.1:${vAddr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => vercelServer.close(() => resolve()));
  });

  it('serves GET /api/health with 200 JSON and confirms Firebase Auth is configured', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = (await res.json()) as {
      ok: boolean;
      status: string;
      authConfigured: boolean;
    };
    expect(body.ok).toBe(true);
    expect(body.status).toBe('healthy');
    expect(body.authConfigured).toBe(true);
  });

  it('serves GET /api/public/plans with 200 JSON, all 6 plans, regional $6 India Special Offer ($20 original) hidden outside India, and $15 Global 1-file PDF access', async () => {
    const inRes = await fetch(`${baseUrl}/api/public/plans`, {
      headers: { 'x-vercel-ip-country': 'IN' },
    });
    expect(inRes.status).toBe(200);
    const inBody = (await inRes.json()) as {
      plans: Array<{ id: string; monthlyPriceUsd: number; allowPdfDocxExport?: boolean }>;
      detectedRegion?: string;
      detectedCountryCode?: string | null;
      payPerFileOffer?: {
        region: string;
        priceUsd: number;
        originalPriceUsd: number | null;
        singleFileOnly: boolean;
        pdfSupported: boolean;
      };
      specialOffer?: unknown;
    };
    expect(Array.isArray(inBody.plans)).toBe(true);
    expect(inBody.plans).toHaveLength(6);
    expect(inBody.specialOffer).toBeUndefined();
    const inDayPass = inBody.plans.find((p) => p.id === 'day_pass');
    expect(inDayPass?.monthlyPriceUsd).toBe(6);
    expect(inDayPass?.allowPdfDocxExport).toBe(true);
    expect(inBody.detectedCountryCode).toBe('IN');
    expect(inBody.detectedRegion).toBe('IN');
    expect(inBody.payPerFileOffer).toMatchObject({
      region: 'IN',
      priceUsd: 6,
      originalPriceUsd: 20,
      fileAccessCount: 1,
      pdfSupported: true,
    });

    // Outside India: ONLY $15 1-file plan is shown; $6 / $20 India special offer MUST NOT appear
    const usRes = await fetch(`${baseUrl}/api/public/plans`, {
      headers: { 'x-vercel-ip-country': 'US' },
    });
    expect(usRes.status).toBe(200);
    const usText = await usRes.text();
    const usBody = JSON.parse(usText) as typeof inBody;
    const usDayPass = usBody.plans.find((p) => p.id === 'day_pass');
    expect(usDayPass?.monthlyPriceUsd).toBe(15);
    expect(usDayPass?.allowPdfDocxExport).toBe(true);
    expect(usBody.detectedCountryCode).toBe('US');
    expect(usBody.detectedRegion).toBe('GLOBAL');
    expect(usBody.payPerFileOffer).toMatchObject({
      region: 'GLOBAL',
      priceUsd: 15,
      originalPriceUsd: null,
      fileAccessCount: 1,
      pdfSupported: true,
    });
    expect(usText).not.toContain('$6');
    expect(usText).not.toContain('$20');
    expect(usText).not.toContain('"originalPriceUsd":20');
  });

  it('returns structured JSON 404 (never HTML) for unknown /api/* routes', async () => {
    const res = await fetch(`${baseUrl}/api/does-not-exist-route`);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe('NOT_FOUND');
    expect(body.error).toContain('/api/does-not-exist-route');
  });

  it('registers EVERY authenticated frontend API endpoint (returns 401 JSON without token, NEVER 404)', async () => {
    const endpoints: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/billing/me' },
      { method: 'POST', path: '/api/billing/checkout' },
      { method: 'POST', path: '/api/billing/authorize-export' },
      { method: 'POST', path: '/api/billing/subscription/cancel' },
      { method: 'POST', path: '/api/billing/referral/link' },
      { method: 'GET', path: '/api/pay-per-file/jobs' },
      { method: 'POST', path: '/api/pay-per-file/jobs' },
      { method: 'GET', path: '/api/pay-per-file/jobs/test-job' },
      { method: 'POST', path: '/api/pay-per-file/jobs/test-job/checkout' },
      { method: 'POST', path: '/api/pay-per-file/jobs/test-job/verify' },
      { method: 'POST', path: '/api/pay-per-file/jobs/test-job/process' },
      { method: 'GET', path: '/api/pay-per-file/jobs/test-job/download?format=csv' },
      { method: 'GET', path: '/api/pay-per-file/jobs/test-job/download?format=pdf' },
      { method: 'POST', path: '/api/pay-per-file/jobs/test-job/link-project' },
      { method: 'POST', path: '/api/files/parse' },
      { method: 'POST', path: '/api/ai/clean' },
      { method: 'POST', path: '/api/ai/extract' },
      { method: 'POST', path: '/api/ai/transform' },
      { method: 'POST', path: '/api/ai/analyze-custom-instructions' },
      { method: 'POST', path: '/api/support/chat' },
      { method: 'GET', path: '/api/admin/health' },
      { method: 'GET', path: '/api/admin/overview' },
      { method: 'PATCH', path: '/api/admin/plans/free' },
      { method: 'POST', path: '/api/admin/ai-control' },
      { method: 'POST', path: '/api/admin/users/test-uid/suspend' },
      { method: 'POST', path: '/api/admin/users/test-uid/restore' },
      { method: 'POST', path: '/api/admin/users/test-uid/role' },
      { method: 'POST', path: '/api/admin/subscriptions/test-uid' },
      { method: 'POST', path: '/api/admin/alerts/test-alert/ack' },
    ];

    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: { 'Content-Type': 'application/json' },
        body: ep.method === 'GET' ? undefined : JSON.stringify({}),
      });
      expect(res.status, `${ep.method} ${ep.path} must return 401 (never 404)`).toBe(401);
      expect(res.headers.get('content-type')).toContain('application/json');
      if (ep.path.startsWith('/api/admin/')) {
        expect(res.headers.get('cache-control') || '').toContain('no-store');
      }
      const body = (await res.json()) as { error?: string };
      expect(typeof body.error).toBe('string');
      expect(body.error!.length).toBeGreaterThan(0);
    }
  });

  it('routes /api/* requests cleanly through the Vercel serverless entry point (api/index.ts)', async () => {
    // Standard Vercel rewrite preserves original /api/* path
    const healthRes = await fetch(`${vercelBaseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { ok: boolean };
    expect(healthJson.ok).toBe(true);

    // Defensive rewrite where req.url is /api/index with x-vercel-original-url header
    const plansRes = await fetch(`${vercelBaseUrl}/api/index`, {
      headers: { 'x-vercel-original-url': '/api/public/plans' },
    });
    expect(plansRes.status).toBe(200);
    const plansJson = (await plansRes.json()) as { plans: unknown[] };
    expect(Array.isArray(plansJson.plans)).toBe(true);
    expect(plansJson.plans.length).toBe(6);
  });

  it('defines valid vercel.json with /api/* -> /api/index rewrite and bundled firebase-applet-config.json', () => {
    const vercelConfigPath = path.resolve(process.cwd(), 'vercel.json');
    expect(fs.existsSync(vercelConfigPath)).toBe(true);
    const cfg = JSON.parse(fs.readFileSync(vercelConfigPath, 'utf-8')) as {
      functions?: Record<string, { includeFiles?: string }>;
      rewrites?: Array<{ source: string; destination: string }>;
    };
    expect(cfg.functions?.['api/index.ts']?.includeFiles).toContain('firebase-applet-config.json');
    expect(
      cfg.rewrites?.some((r) => r.source === '/api/(.*)' && r.destination === '/api/index')
    ).toBe(true);
  });
});
