import { apiClient } from '../api/client';
import {
  DEFAULT_PUBLIC_PLANS,
  PLAN_ORDER,
  type AdminDashboardSnapshot,
  type AdminPlanConfig,
  type PublicPlanConfig,
  type SaasPlanId,
  type UserBillingSnapshot,
} from '../shared/saasPlans';

export interface PublicPlansResponse {
  plans: PublicPlanConfig[];
  resetTimezone: string;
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

export function getFallbackPublicPlans(): PublicPlanConfig[] {
  return PLAN_ORDER.map((id) => ({
    ...DEFAULT_PUBLIC_PLANS[id],
    features: [...DEFAULT_PUBLIC_PLANS[id].features],
  }));
}

/**
 * Fetches customer-safe public pricing plans (works unauthenticated and authenticated).
 * Never exposes internal AI cost budgets or API expenses.
 */
export async function fetchPublicPlans(): Promise<PublicPlansResponse> {
  try {
    const response = await fetch('/api/public/plans', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return { plans: getFallbackPublicPlans(), resetTimezone: 'Asia/Kolkata' };
    }
    const data = (await response.json()) as Partial<PublicPlansResponse>;
    if (!Array.isArray(data.plans) || data.plans.length === 0) {
      return { plans: getFallbackPublicPlans(), resetTimezone: 'Asia/Kolkata' };
    }
    return {
      plans: data.plans,
      resetTimezone: data.resetTimezone || 'Asia/Kolkata',
    };
  } catch {
    return { plans: getFallbackPublicPlans(), resetTimezone: 'Asia/Kolkata' };
  }
}

/**
 * Fetches authenticated user's live subscription status, separate monthly Input/Output token
 * balances, IST daily (or Free monthly) file allowance, renewal date, and usage/payment history.
 */
export async function fetchUserBillingSnapshot(): Promise<UserBillingSnapshot> {
  return apiClient.get<UserBillingSnapshot>('/api/billing/me', { maxRetries: 1 });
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
    { planId },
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

// ============================================================================
// PRIVATE ADMIN-ONLY API CLIENT (Server verifies requireAdminAuth on every route)
// ============================================================================

export async function fetchAdminOverview(): Promise<AdminDashboardSnapshot> {
  return apiClient.get<AdminDashboardSnapshot>('/api/admin/overview', { maxRetries: 1 });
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

export async function adminSuspendUser(uid: string, reason?: string): Promise<void> {
  await apiClient.post(
    `/api/admin/users/${encodeURIComponent(uid)}/suspend`,
    { reason },
    { maxRetries: 0, dedupeKey: `/api/admin/users/${uid}/suspend` }
  );
}

export async function adminRestoreUser(uid: string, reason?: string): Promise<void> {
  await apiClient.post(
    `/api/admin/users/${encodeURIComponent(uid)}/restore`,
    { reason },
    { maxRetries: 0, dedupeKey: `/api/admin/users/${uid}/restore` }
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
