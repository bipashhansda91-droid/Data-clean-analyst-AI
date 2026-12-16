import { auth } from '../firebase';
import { apiClient, interceptHttpError, resolveApiUrl } from '../api/client';
import {
  DEFAULT_PUBLIC_PLANS,
  getPayPerFileOfferForRegion,
  PAY_PER_FILE_GLOBAL_PRICE_USD,
  PAY_PER_FILE_INDIA_ORIGINAL_PRICE_USD,
  PAY_PER_FILE_INDIA_PRICE_USD,
  PLAN_ORDER,
  type AdminDashboardSnapshot,
  type AdminPlanConfig,
  type PayPerFileJobDetail,
  type PayPerFileJobSummary,
  type PublicPlanConfig,
  type RegionalPayPerFileOffer,
  type SaasPlanId,
  type SpecialOfferRegion,
  type UserBillingSnapshot,
} from '../shared/saasPlans';

export interface PublicPlansResponse {
  plans: PublicPlanConfig[];
  resetTimezone: string;
  detectedCountryCode?: string | null;
  detectedRegion?: SpecialOfferRegion;
  payPerFileOffer?: RegionalPayPerFileOffer;
}

export interface CheckoutSessionResponse {
  checkoutUrl: string;
  sessionId: string;
  planId: SaasPlanId;
}

export interface ExportAuthorizationResponse {
  allowed: boolean;
  format: string;
  planId: SaasPlanId;
  planName: string;
  allowPdfDocxExport: boolean;
}

export function detectBrowserRegionHint(): SpecialOfferRegion {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (/^Asia\/(Kolkata|Calcutta)$/i.test(tz)) {
      return 'IN';
    }
    const lang = typeof navigator !== 'undefined' ? navigator.language || '' : '';
    if (/-IN$/i.test(lang)) {
      return 'IN';
    }
  } catch {
    // ignore environment without Intl/navigator
  }
  return 'GLOBAL';
}

export function getFallbackPublicPlans(
  region: SpecialOfferRegion = detectBrowserRegionHint()
): PublicPlanConfig[] {
  return PLAN_ORDER.map((id) => {
    const base: PublicPlanConfig = {
      ...DEFAULT_PUBLIC_PLANS[id],
      features: [...DEFAULT_PUBLIC_PLANS[id].features],
    };
    if (id === 'day_pass') {
      if (region === 'IN') {
        base.monthlyPriceUsd = PAY_PER_FILE_INDIA_PRICE_USD;
        base.tagline = `India Special Offer — Pay $${PAY_PER_FILE_INDIA_PRICE_USD} once (Original $${PAY_PER_FILE_INDIA_ORIGINAL_PRICE_USD}) for 1 CSV, Excel, or PDF file.`;
        base.features = [
          `SPECIAL OFFER: Original $${PAY_PER_FILE_INDIA_ORIGINAL_PRICE_USD} → Offer $${PAY_PER_FILE_INDIA_PRICE_USD}`,
          'Only 1 File Access Per Payment (No Auto-Renewal)',
          'PDF Upload & PDF Download Available',
          'AI Cleaning, Analysis & Before/After Preview',
          'CSV and Excel Upload & Secure Download',
        ];
      } else {
        base.monthlyPriceUsd = PAY_PER_FILE_GLOBAL_PRICE_USD;
        base.tagline = `Pay $${PAY_PER_FILE_GLOBAL_PRICE_USD} once for 1 file access (PDF, CSV & Excel supported).`;
        base.features = [
          `$${PAY_PER_FILE_GLOBAL_PRICE_USD} One-Time Payment — Only 1 File Access`,
          'No Subscription — Never Auto-Renewed',
          'PDF Upload & PDF Download Available',
          'AI Cleaning, Analysis & Before/After Preview',
          'CSV and Excel Upload & Secure Download',
        ];
      }
    }
    return base;
  });
}

/**
 * Fetches customer-safe public pricing plans (works unauthenticated and authenticated).
 * Never exposes internal AI cost budgets or API expenses.
 */
export async function fetchPublicPlans(): Promise<PublicPlansResponse> {
  const hint = detectBrowserRegionHint();
  try {
    const response = await fetch(resolveApiUrl(`/api/public/plans?region=${encodeURIComponent(hint)}`), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return {
        plans: getFallbackPublicPlans(hint),
        resetTimezone: 'Asia/Kolkata',
        detectedRegion: hint,
        payPerFileOffer: getPayPerFileOfferForRegion(hint),
      };
    }
    const data = (await response.json()) as Partial<PublicPlansResponse>;
    const effectiveRegion = data.detectedRegion ?? hint;
    if (!Array.isArray(data.plans) || data.plans.length === 0) {
      return {
        plans: getFallbackPublicPlans(effectiveRegion),
        resetTimezone: 'Asia/Kolkata',
        detectedRegion: effectiveRegion,
        payPerFileOffer: data.payPerFileOffer ?? getPayPerFileOfferForRegion(effectiveRegion),
      };
    }
    return {
      plans: data.plans,
      resetTimezone: data.resetTimezone || 'Asia/Kolkata',
      detectedCountryCode: data.detectedCountryCode ?? null,
      detectedRegion: effectiveRegion,
      payPerFileOffer: data.payPerFileOffer ?? getPayPerFileOfferForRegion(effectiveRegion),
    };
  } catch {
    return {
      plans: getFallbackPublicPlans(hint),
      resetTimezone: 'Asia/Kolkata',
      detectedRegion: hint,
      payPerFileOffer: getPayPerFileOfferForRegion(hint),
    };
  }
}

/**
 * Fetches authenticated user's live subscription status, separate monthly Input/Output token
 * balances, IST daily (or Free monthly) file allowance, renewal date, and usage/payment history.
 */
export async function fetchUserBillingSnapshot(): Promise<UserBillingSnapshot> {
  const hint = detectBrowserRegionHint();
  return apiClient.get<UserBillingSnapshot>(
    `/api/billing/me?region=${encodeURIComponent(hint)}`,
    { maxRetries: 1 }
  );
}

/**
 * Creates a real server-verified Stripe Checkout session for a paid plan.
 * Subscriptions are ONLY activated after cryptographically verified Stripe webhooks.
 */
export async function createPlanCheckoutSession(
  planId: SaasPlanId
): Promise<CheckoutSessionResponse> {
  return apiClient.post<CheckoutSessionResponse>(
    '/api/billing/checkout',
    { planId, regionHint: detectBrowserRegionHint() },
    { maxRetries: 0, dedupeKey: `/api/billing/checkout:${planId}` }
  );
}

/**
 * Schedules cancellation of the user's active paid subscription at period end.
 */
export async function cancelActiveSubscription(): Promise<UserBillingSnapshot> {
  return apiClient.post<UserBillingSnapshot>(
    '/api/billing/subscription/cancel',
    {},
    { maxRetries: 0 }
  );
}

export interface LinkReferralResponse {
  linked: boolean;
  alreadyLinked: boolean;
  rewardGranted: boolean;
  filesProgress: number;
  requiredFiles: number;
}

/**
 * Verifies export format entitlements authoritatively on the server (e.g. paid-only PDF/DOCX).
 */
export async function authorizeExportFormat(
  format: 'pdf' | 'docx' | 'xlsx' | 'csv' | 'json' | 'zip'
): Promise<ExportAuthorizationResponse> {
  return apiClient.post<ExportAuthorizationResponse>(
    '/api/billing/authorize-export',
    { format },
    { maxRetries: 0 }
  );
}

/**
 * Links a verified user's referrer UID on the backend so that when the referred friend
 * uses 2 files, the referrer receives +1 bonus file (one-time per referred friend).
 */
export async function linkReferralOnServer(
  referrerUid: string
): Promise<LinkReferralResponse> {
  return apiClient.post<LinkReferralResponse>(
    '/api/billing/referral/link',
    { referrerUid },
    { maxRetries: 1, dedupeKey: `/api/billing/referral/link:${referrerUid}` }
  );
}

// ============================================================================
// ONE-TIME PAYMENT PER FILE CLIENT API (Server-Verified Payment + Authorized Download)
// India Special Offer: $6 (Original $20) | Other Countries: $15 (1 file access)
// ============================================================================

export interface PayPerFileJobsResponse {
  jobs: PayPerFileJobSummary[];
  paymentProviderConfigured: boolean;
}

export interface PayPerFileJobDetailResponse {
  job: PayPerFileJobDetail;
  paymentProviderConfigured: boolean;
}

export interface PayPerFileCheckoutResponse {
  checkoutUrl: string;
  sessionId: string;
  jobId: string;
  priceUsd?: number;
  region?: SpecialOfferRegion;
}

export async function fetchPayPerFileJobs(): Promise<PayPerFileJobsResponse> {
  return apiClient.get<PayPerFileJobsResponse>('/api/pay-per-file/jobs', { maxRetries: 1 });
}

export async function uploadPayPerFileJob(file: File): Promise<PayPerFileJobDetailResponse> {
  const user = auth.currentUser;
  if (!user) {
    throw interceptHttpError(
      401,
      { error: 'Please sign in to upload a file.' },
      { endpoint: '/api/pay-per-file/jobs', attempts: 0 }
    );
  }

  const regionHint = detectBrowserRegionHint();
  const endpoint = '/api/pay-per-file/jobs';
  const runUpload = async (forceRefresh: boolean) => {
    const token = await user.getIdToken(forceRefresh);
    const formData = new FormData();
    formData.append('file', file);
    formData.append('regionHint', regionHint);
    return fetch(resolveApiUrl(endpoint), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      body: formData,
    });
  };

  let response = await runUpload(false);
  if (response.status === 401) {
    response = await runUpload(true);
  }

  const payload = (await response.json().catch(() => ({}))) as Partial<PayPerFileJobDetailResponse> & {
    error?: string;
    code?: string;
    retryable?: boolean;
  };
  if (!response.ok || !payload.job) {
    throw interceptHttpError(response.status, payload, {
      endpoint,
      attempts: 1,
    });
  }
  return {
    job: payload.job,
    paymentProviderConfigured: Boolean(payload.paymentProviderConfigured),
  };
}

export async function fetchPayPerFileJobDetail(jobId: string): Promise<PayPerFileJobDetailResponse> {
  return apiClient.get<PayPerFileJobDetailResponse>(
    `/api/pay-per-file/jobs/${encodeURIComponent(jobId)}`,
    { maxRetries: 1 }
  );
}

export async function createPayPerFileCheckout(jobId: string): Promise<PayPerFileCheckoutResponse> {
  return apiClient.post<PayPerFileCheckoutResponse>(
    `/api/pay-per-file/jobs/${encodeURIComponent(jobId)}/checkout`,
    { regionHint: detectBrowserRegionHint() },
    { maxRetries: 0, dedupeKey: `/api/pay-per-file/jobs/${jobId}/checkout` }
  );
}

export async function verifyPayPerFilePayment(jobId: string): Promise<PayPerFileJobDetailResponse> {
  return apiClient.post<PayPerFileJobDetailResponse>(
    `/api/pay-per-file/jobs/${encodeURIComponent(jobId)}/verify`,
    {},
    { maxRetries: 1, dedupeKey: `/api/pay-per-file/jobs/${jobId}/verify` }
  );
}

export async function processPayPerFileJob(jobId: string): Promise<{ job: PayPerFileJobDetail }> {
  return apiClient.post<{ job: PayPerFileJobDetail }>(
    `/api/pay-per-file/jobs/${encodeURIComponent(jobId)}/process`,
    {},
    { maxRetries: 0, dedupeKey: `/api/pay-per-file/jobs/${jobId}/process` }
  );
}

export async function linkPayPerFileJobToProject(
  jobId: string,
  projectId: string
): Promise<{ job: PayPerFileJobSummary }> {
  return apiClient.post<{ job: PayPerFileJobSummary }>(
    `/api/pay-per-file/jobs/${encodeURIComponent(jobId)}/link-project`,
    { projectId },
    { maxRetries: 0 }
  );
}

/**
 * Downloads a processed file strictly using an authenticated Firebase Bearer token.
 * Never exposes public unauthenticated file URLs.
 */
export async function downloadPayPerFileResult(
  jobId: string,
  format: 'csv' | 'xlsx' | 'pdf',
  fallbackFileName?: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user) {
    throw interceptHttpError(
      401,
      { error: 'Please sign in to download your processed file.' },
      { endpoint: `/api/pay-per-file/jobs/${encodeURIComponent(jobId)}/download`, attempts: 0 }
    );
  }
  const endpoint = `/api/pay-per-file/jobs/${encodeURIComponent(jobId)}/download?format=${encodeURIComponent(format)}`;
  const runDownload = async (forceRefresh: boolean) => {
    const token = await user.getIdToken(forceRefresh);
    return fetch(resolveApiUrl(endpoint), {
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  };

  let response = await runDownload(false);
  if (response.status === 401) {
    response = await runDownload(true);
  }

  if (!response.ok) {
    const errPayload = (await response.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
      retryable?: boolean;
    };
    throw interceptHttpError(response.status, errPayload, {
      endpoint: `/api/pay-per-file/jobs/${encodeURIComponent(jobId)}/download`,
      attempts: 1,
    });
  }

  const blob = await response.blob();
  const contentDisposition = response.headers.get('Content-Disposition') || '';
  const match = contentDisposition.match(/filename="([^"]+)"/i);
  const safeBase = (fallbackFileName || 'dataset')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_');
  const fileName = match?.[1] || `cleaned_${safeBase || 'dataset'}.${format}`;

  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

// ============================================================================
// PRIVATE ADMIN-ONLY API CLIENT (Server verifies requireAdminAuth on every route)
// ============================================================================

export interface AdminHealthResponse {
  ok: boolean;
  service: string;
  adminEmail: string;
  timestamp: string;
  trackedUsers: number;
  trackedPayments: number;
  aiProcessingGloballyPaused: boolean;
}

export async function fetchAdminHealth(): Promise<AdminHealthResponse> {
  return apiClient.get<AdminHealthResponse>(`/api/admin/health?_t=${Date.now()}`, {
    maxRetries: 1,
    headers: {
      'Cache-Control': 'no-cache',
      Pragma: 'no-cache',
    },
  });
}

export async function fetchAdminOverview(): Promise<AdminDashboardSnapshot> {
  return apiClient.get<AdminDashboardSnapshot>(`/api/admin/overview?_t=${Date.now()}`, {
    maxRetries: 1,
    headers: {
      'Cache-Control': 'no-cache',
      Pragma: 'no-cache',
    },
  });
}

export async function adminUpdatePlanConfig(
  planId: SaasPlanId,
  patch: {
    monthlyPriceUsd?: number;
    monthlyInputTokens?: number;
    monthlyOutputTokens?: number;
    dailyFileLimit?: number | null;
    monthlyFileLimit?: number | null;
    aiCostBudgetUsd?: number | null;
  }
): Promise<{ plan: AdminPlanConfig }> {
  return apiClient.patch<{ plan: AdminPlanConfig }>(
    `/api/admin/plans/${encodeURIComponent(planId)}`,
    patch,
    { maxRetries: 0, dedupeKey: `/api/admin/plans/${planId}` }
  );
}

export async function adminSetAiControl(params: {
  scope: 'global' | SaasPlanId;
  paused: boolean;
  reason?: string;
}): Promise<{ aiControl: { aiProcessingGloballyPaused: boolean } }> {
  return apiClient.post<{ aiControl: { aiProcessingGloballyPaused: boolean } }>(
    '/api/admin/ai-control',
    params,
    { maxRetries: 0, dedupeKey: `/api/admin/ai-control:${params.scope}` }
  );
}

export async function adminSuspendUser(
  uid: string,
  reason?: string,
  targetProfile?: { email?: string; displayName?: string }
): Promise<void> {
  await apiClient.post(
    `/api/admin/users/${encodeURIComponent(uid)}/suspend`,
    {
      reason,
      email: targetProfile?.email,
      displayName: targetProfile?.displayName,
    },
    { maxRetries: 0, dedupeKey: `/api/admin/users/${uid}/suspend` }
  );
}

export async function adminRestoreUser(
  uid: string,
  reason?: string,
  targetProfile?: { email?: string; displayName?: string }
): Promise<void> {
  await apiClient.post(
    `/api/admin/users/${encodeURIComponent(uid)}/restore`,
    {
      reason,
      email: targetProfile?.email,
      displayName: targetProfile?.displayName,
    },
    { maxRetries: 0, dedupeKey: `/api/admin/users/${uid}/restore` }
  );
}

export async function adminSyncUserRole(
  uid: string,
  params: {
    role: 'user' | 'admin';
    email?: string;
    displayName?: string;
  }
): Promise<void> {
  await apiClient.post(
    `/api/admin/users/${encodeURIComponent(uid)}/role`,
    params,
    { maxRetries: 0, dedupeKey: `/api/admin/users/${uid}/role` }
  );
}

export async function adminUpdateUserSubscription(
  uid: string,
  params: {
    planId: SaasPlanId;
    status?: 'active' | 'past_due' | 'canceled' | 'expired';
    resetMonthlyUsage?: boolean;
    resetAiCost?: boolean;
    reason?: string;
    email?: string;
    displayName?: string;
  }
): Promise<void> {
  await apiClient.post(
    `/api/admin/subscriptions/${encodeURIComponent(uid)}`,
    params,
    { maxRetries: 0, dedupeKey: `/api/admin/subscriptions/${uid}` }
  );
}

export async function adminAcknowledgeAlert(alertId: string): Promise<void> {
  await apiClient.post(
    `/api/admin/alerts/${encodeURIComponent(alertId)}/ack`,
    {},
    { maxRetries: 0, dedupeKey: `/api/admin/alerts/${alertId}/ack` }
  );
}
