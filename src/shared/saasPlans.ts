export type SaasPlanId = 'free' | 'small' | 'medium' | 'long' | 'very_long';

export type SubscriptionStatus =
  | 'active'
  | 'past_due'
  | 'canceled'
  | 'expired'
  | 'incomplete';

export type PaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refunded';

export type BudgetAlertLevel = 'warning_80' | 'critical_95' | 'limit_100';

export interface PublicPlanConfig {
  id: SaasPlanId;
  name: string;
  tagline: string;
  monthlyPriceUsd: number;
  monthlyInputTokens: number;
  monthlyOutputTokens: number;
  /** Paid plans use dailyFileLimit (2/day, no monthly file limit). Free plan uses null here and total free limit = 3. */
  dailyFileLimit: number | null;
  /** Only Free plan uses this field as a total one-time file limit (3 files total, not per month). Paid plans have null. */
  monthlyFileLimit: number | null;
  isPopular: boolean;
  features: string[];
  allowPdfDocxExport: boolean;
  maxFileSizeMb: number;
}

/**
 * Admin-only plan configuration extending PublicPlanConfig with PRIVATE internal AI Cost Budget.
 * NEVER send this type directly to public or standard user endpoints.
 */
export interface AdminPlanConfig extends PublicPlanConfig {
  /** Private internal monthly AI operating cost budget in USD. null for Free plan ("Not configured"). */
  aiCostBudgetUsd: number | null;
  aiProcessingPaused: boolean;
}

export const PLAN_ORDER: SaasPlanId[] = ['free', 'small', 'medium', 'long', 'very_long'];

export const DEFAULT_PUBLIC_PLANS: Record<SaasPlanId, PublicPlanConfig> = {
  free: {
    id: 'free',
    name: 'Free',
    tagline: 'Essential AI data cleaning to get started',
    monthlyPriceUsd: 0,
    monthlyInputTokens: 10_000,
    monthlyOutputTokens: 2_000,
    dailyFileLimit: null,
    monthlyFileLimit: 3,
    isPopular: false,
    allowPdfDocxExport: false,
    maxFileSizeMb: 10,
    features: [
      'Basic Data Cleaning',
      'Basic Data Analysis',
      'Duplicate Detection',
      'Basic Report Generation',
      'CSV and Excel Upload',
    ],
  },
  small: {
    id: 'small',
    name: 'Small',
    tagline: 'Daily data cleaning for solo analysts',
    monthlyPriceUsd: 99,
    monthlyInputTokens: 10_000,
    monthlyOutputTokens: 2_000,
    dailyFileLimit: 2,
    monthlyFileLimit: null,
    isPopular: false,
    allowPdfDocxExport: false,
    maxFileSizeMb: 10,
    features: [
      'Standard Data Cleaning',
      'Error Detection',
      'Duplicate Detection',
      'Standard Data Analysis',
      'Standard Reports',
      'CSV and Excel Upload',
    ],
  },
  medium: {
    id: 'medium',
    name: 'Medium',
    tagline: 'Advanced cleaning, analysis & PDF/DOCX exports',
    monthlyPriceUsd: 299,
    monthlyInputTokens: 100_000,
    monthlyOutputTokens: 10_000,
    dailyFileLimit: 2,
    monthlyFileLimit: null,
    isPopular: true,
    allowPdfDocxExport: true,
    maxFileSizeMb: 10,
    features: [
      'Advanced Data Cleaning',
      'Missing Data Analysis',
      'Data Transformation',
      'Advanced Data Analysis',
      'Detailed Reports',
      'PDF and DOCX Export',
    ],
  },
  long: {
    id: 'long',
    name: 'Long',
    tagline: 'Deep AI analysis for large operational datasets',
    monthlyPriceUsd: 599,
    monthlyInputTokens: 500_000,
    monthlyOutputTokens: 50_000,
    dailyFileLimit: 2,
    monthlyFileLimit: null,
    isPopular: false,
    allowPdfDocxExport: true,
    maxFileSizeMb: 10,
    features: [
      'Large Dataset Processing',
      'Advanced Data Cleaning',
      'Deep AI Analysis',
      'Data Transformation',
      'Detailed Analytics',
      'Professional Reports',
      'PDF and DOCX Export',
    ],
  },
  very_long: {
    id: 'very_long',
    name: 'Very Long',
    tagline: 'Enterprise-scale datasets & premium batch analytics',
    monthlyPriceUsd: 999,
    monthlyInputTokens: 1_000_000,
    monthlyOutputTokens: 100_000,
    dailyFileLimit: 2,
    monthlyFileLimit: null,
    isPopular: false,
    allowPdfDocxExport: true,
    maxFileSizeMb: 10,
    features: [
      'Very Large Dataset Processing',
      'Advanced Batch Processing',
      'Deep AI Analysis',
      'Advanced Data Transformation',
      'Detailed Data Analytics',
      'Premium Reports',
      'PDF and DOCX Export',
    ],
  },
};

export function normalizePlanId(raw: string | undefined | null): SaasPlanId {
  const val = String(raw || 'free').trim().toLowerCase();
  if (val === 'free' || val === 'small' || val === 'medium' || val === 'long' || val === 'very_long') {
    return val;
  }
  if (val === 'pro') return 'medium';
  if (val === 'enterprise') return 'very_long';
  return 'free';
}

export function isPaidPlan(planId: SaasPlanId): boolean {
  return planId !== 'free';
}

/**
 * Computes the current calendar date string (YYYY-MM-DD) in Asia/Kolkata timezone (IST, UTC+05:30).
 * Paid users' daily file limit resets cleanly at 12:00 AM Asia/Kolkata every day.
 */
export function getKolkataDateKey(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/**
 * Computes the ISO timestamp of the upcoming 12:00 AM Asia/Kolkata reset.
 */
export function getNextKolkataMidnightIso(now: Date = new Date()): string {
  const todayIst = getKolkataDateKey(now);
  const [y, m, d] = todayIst.split('-').map(Number);
  // IST is fixed UTC+05:30 (no DST). Midnight IST on next calendar day = UTC date - 5h30m.
  const nextMidnightUtcMs = Date.UTC(y, m - 1, d + 1, 0, 0, 0) - 5.5 * 60 * 60 * 1000;
  return new Date(nextMidnightUtcMs).toISOString();
}

/**
 * Computes a YYYY-MM billing month key in Asia/Kolkata for free-tier monthly tracking.
 */
export function getKolkataMonthKey(now: Date = new Date()): string {
  return getKolkataDateKey(now).slice(0, 7);
}


export interface UserBillingSnapshot {
  uid: string;
  email: string;
  displayName: string;
  role: 'user' | 'admin';
  suspended: boolean;
  planId: SaasPlanId;
  planName: string;
  monthlyPriceUsd: number;
  subscriptionStatus: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
  billingCycleStart: string;
  renewalDate: string;
  monthlyInputTokensLimit: number;
  monthlyInputTokensUsed: number;
  monthlyInputTokensRemaining: number;
  monthlyOutputTokensLimit: number;
  monthlyOutputTokensUsed: number;
  monthlyOutputTokensRemaining: number;
  isPaidPlan: boolean;
  /** Paid users: daily allowance (2/day, resets 12:00 AM Asia/Kolkata). Free users: null. */
  dailyFilesLimit: number | null;
  dailyFilesUsed: number;
  dailyFilesRemaining: number | null;
  dailyResetTimezone: 'Asia/Kolkata';
  nextDailyResetAt: string;
  /** Free users: total one-time file allowance (3 files total, does not reset monthly). Paid users: null. */
  monthlyFilesLimit: number | null;
  monthlyFilesUsed: number;
  monthlyFilesRemaining: number | null;
  paymentProviderConfigured: boolean;
  aiGloballyPaused: boolean;
  recentUsage: PublicUsageRecord[];
  recentPayments: PublicPaymentRecord[];
}

export interface PublicUsageRecord {
  id: string;
  action: 'file_upload' | 'ai_clean' | 'ai_extract' | 'ai_transform' | 'ai_analysis' | 'ai_support';
  fileName: string;
  fileType: string;
  status: 'started' | 'completed' | 'failed';
  inputTokens: number;
  outputTokens: number;
  createdAt: string;
}

export interface PublicPaymentRecord {
  id: string;
  planId: SaasPlanId;
  planName: string;
  amountUsd: number;
  currency: string;
  status: PaymentStatus;
  eventType: string;
  createdAt: string;
}

export interface AdminUserRecord {
  uid: string;
  email: string;
  displayName: string;
  role: 'user' | 'admin';
  suspended: boolean;
  planId: SaasPlanId;
  subscriptionStatus: SubscriptionStatus;
  renewalDate: string;
  dailyFilesUsed: number;
  monthlyFilesUsed: number;
  monthlyInputTokensUsed: number;
  monthlyOutputTokensUsed: number;
  totalFilesProcessed: number;
  monthlyAiCostUsd: number;
  totalAiCostUsd: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminSubscriptionRecord {
  id: string;
  uid: string;
  email: string;
  planId: SaasPlanId;
  status: SubscriptionStatus;
  monthlyPriceUsd: number;
  provider: 'stripe' | 'admin_assigned' | 'free_tier';
  providerCustomerId: string;
  providerSubscriptionId: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminPaymentRecord extends PublicPaymentRecord {
  uid: string;
  email: string;
  provider: 'stripe' | 'admin_assigned';
  providerSessionId: string;
  providerPaymentIntentId: string;
  webhookEventId: string;
  failureReason: string;
}

export interface AdminBudgetAlert {
  id: string;
  level: BudgetAlertLevel;
  scope: 'plan' | 'user' | 'global';
  planId: SaasPlanId;
  targetUid?: string;
  targetEmail?: string;
  budgetUsd: number;
  actualCostUsd: number;
  usagePercent: number;
  message: string;
  acknowledged: boolean;
  createdAt: string;
}

export interface AdminAuditRecord {
  id: string;
  actorUid: string;
  actorEmail: string;
  action: string;
  targetId: string;
  details: string;
  createdAt: string;
}

export interface AdminPlanCostSummary {
  planId: SaasPlanId;
  planName: string;
  subscriptionPriceUsd: number;
  activeSubscribers: number;
  monthlyRevenueUsd: number;
  aiCostBudgetPerUserUsd: number | null;
  totalPlanBudgetUsd: number | null;
  actualAiCostUsd: number;
  remainingBudgetUsd: number | null;
  budgetUsagePercent: number;
  filesProcessed: number;
  inputTokens: number;
  outputTokens: number;
  costPerUserUsd: number;
  costPerFileUsd: number;
  aiProcessingPaused: boolean;
}

export interface AdminDashboardSnapshot {
  generatedAt: string;
  aiProcessingGloballyPaused: boolean;
  paymentProviderConfigured: boolean;
  kpis: {
    totalRegisteredUsers: number;
    activeSubscriptions: number;
    freeUsers: number;
    monthlyRevenueUsd: number;
    successfulPayments: number;
    failedPayments: number;
    totalFilesProcessed: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    actualAiApiExpensesUsd: number;
    estimatedProfitUsd: number;
    totalAiCostBudgetUsd: number;
    remainingAiBudgetUsd: number;
    overallBudgetUsagePercent: number;
    averageCostPerUserUsd: number;
    averageCostPerFileUsd: number;
  };
  plans: AdminPlanConfig[];
  planCostBreakdown: AdminPlanCostSummary[];
  alerts: AdminBudgetAlert[];
  users: AdminUserRecord[];
  subscriptions: AdminSubscriptionRecord[];
  payments: AdminPaymentRecord[];
  recentUsage: Array<PublicUsageRecord & { uid: string; email: string; planId: SaasPlanId; model: string; costUsd: number }>;
  auditLogs: AdminAuditRecord[];
}
