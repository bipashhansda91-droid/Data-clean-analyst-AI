import type { Request, Response } from 'express';
import app from '../server.ts';

/**
 * Vercel Serverless Function entry point for all /api/* routes.
 * Preserves the original /api/* request URL and delegates directly to the Express app.
 */
function normalizeVercelApiUrl(req: Request): void {
  const currentUrl = req.url || '/';
  if (
    currentUrl === '/api/index' ||
    currentUrl.startsWith('/api/index?') ||
    currentUrl.startsWith('/api/index/')
  ) {
    const headerUrl =
      (typeof req.headers['x-vercel-original-url'] === 'string' &&
        req.headers['x-vercel-original-url']) ||
      (typeof req.headers['x-forwarded-uri'] === 'string' && req.headers['x-forwarded-uri']) ||
      '';
    if (headerUrl.startsWith('/api')) {
      req.url = headerUrl;
    }
  }
}

export default function handler(req: Request, res: Response) {
  normalizeVercelApiUrl(req);
  return app(req, res);
}
