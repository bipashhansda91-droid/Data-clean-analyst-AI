export type SaasPlanId = 'free' | 'day_pass' | 'small' | 'medium' | 'long' | 'very_long';

export type BillingInterval = 'free' | 'day' | 'month';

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
  billingInterval: BillingInterval;
  monthlyInputTokens: number;
  monthlyOutputTokens: number;
  /** Paid plans use dailyFileLimit (Day Pass: 1/day; Monthly plans: 2/day, no monthly file limit). Free plan uses null here and total free limit = 1. */
  dailyFileLimit: number | null;
  /** Only Free plan uses this field as a total one-time file limit (1 file total, not per month). Paid plans have null. */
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

export const PLAN_ORDER: SaasPlanId[] = [
  'free',
  'day_pass',
  'small',
  'medium',
  'long',
  'very_long',
];

export type SpecialOfferRegion = 'IN' | 'GLOBAL';

export interface RegionalPayPerFileOffer {
  region: SpecialOfferRegion;
  priceUsd: number;
  originalPriceUsd: number | null;
  badge: string;
  limitedTimeText: string | null;
  fileAccessCount: 1;
  pdfSupported: true;
}

export const PAY_PER_FILE_INDIA_ORIGINAL_PRICE_USD = 20;
export const PAY_PER_FILE_INDIA_PRICE_USD = 6;
export const PAY_PER_FILE_GLOBAL_PRICE_USD = 15;
/** Default fallback constant when region is unspecified (India Special Offer = $6) */
export const PAY_PER_FILE_PRICE_USD = PAY_PER_FILE_INDIA_PRICE_USD;

export function getPayPerFileOfferForRegion(region: SpecialOfferRegion): RegionalPayPerFileOffer {
  if (region === 'IN') {
    return {
      region: 'IN',
      priceUsd: PAY_PER_FILE_INDIA_PRICE_USD,
      originalPriceUsd: PAY_PER_FILE_INDIA_ORIGINAL_PRICE_USD,
      badge: 'SPECIAL OFFER',
      limitedTimeText: 'Limited Time Offer!',
      fileAccessCount: 1,
      pdfSupported: true,
    };
  }
  return {
    region: 'GLOBAL',
    priceUsd: PAY_PER_FILE_GLOBAL_PRICE_USD,
    originalPriceUsd: null,
    badge: '1 File Access Only',
    limitedTimeText: null,
    fileAccessCount: 1,
    pdfSupported: true,
  };
}

export const REFERRAL_REQUIRED_FRIEND_FILES = 2;
export const REFERRAL_ONE_TIME_BONUS_FILES = 1;

export const DEFAULT_PUBLIC_PLANS: Record<SaasPlanId, PublicPlanConfig> = {
  free: {
    id: 'free',
    name: 'Free',
    tagline: 'Try AI data cleaning with 1 free file',
    monthlyPriceUsd: 0,
    billingInterval: 'free',
    monthlyInputTokens: 10_000,
    monthlyOutputTokens: 2_000,
    dailyFileLimit: null,
    monthlyFileLimit: 1,
    isPopular: false,
    allowPdfDocxExport: false,
    maxFileSizeMb: 10,
    features: [
      '1 File Total (One-Time Allowance)',
      'Refer a Friend (2 Files Used) → +1 Bonus File',
      'Basic Data Cleaning & Analysis',
      'Duplicate Detection',
      'CSV and Excel Upload',
    ],
  },
  day_pass: {
    id: 'day_pass',
    name: 'Pay Per File',
    tagline: 'Pay once, process one file. Pay again for your next file.',
    monthlyPriceUsd: PAY_PER_FILE_GLOBAL_PRICE_USD,
    billingInterval: 'day',
    monthlyInputTokens: 10_000,
    monthlyOutputTokens: 2_000,
    dailyFileLimit: 1,
    monthlyFileLimit: null,
    isPopular: false,
    allowPdfDocxExport: true,
    maxFileSizeMb: 10,
    features: [
      'Only 1 File Access Per One-Time Payment',
      'No Subscription — Never Auto-Renewed',
      'PDF Upload & PDF Download Available',
      'AI Cleaning, Analysis & Before/After Preview',
      'CSV and Excel Upload & Secure Download',
    ],
  },
  small: {
    id: 'small',
    name: 'Small',
    tagline: 'Daily data cleaning for solo analysts',
    monthlyPriceUsd: 99,
    billingInterval: 'month',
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
    billingInterval: 'month',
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
    billingInterval: 'month',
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
    billingInterval: 'month',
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
  if (
    val === 'free' ||
    val === 'day_pass' ||
    val === 'small' ||
    val === 'medium' ||
    val === 'long' ||
    val === 'very_long'
  ) {
    return val;
  }
  if (val === 'daypass' || val === 'daily' || val === 'day' || val === 'per_day' || val === 'perday') {
    return 'day_pass';
  }
  if (val === 'pro') return 'medium';
  if (val === 'enterprise') return 'very_long';
  return 'free';
}

export function isPaidPlan(planId: SaasPlanId): boolean {
  return planId !== 'free';
}

export function isDayPassPlan(planId: SaasPlanId): boolean {
  return planId === 'day_pass';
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
  billingInterval: BillingInterval;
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
  /** Paid users: daily allowance (Day Pass: 1/day; Monthly: 2/day, resets 12:00 AM Asia/Kolkata). Free users: null. */
  dailyFilesLimit: number | null;
  dailyFilesUsed: number;
  dailyFilesRemaining: number | null;
  dailyResetTimezone: 'Asia/Kolkata';
  nextDailyResetAt: string;
  /** Free users: total one-time file allowance (1 file total, does not reset monthly). Paid users: null. */
  monthlyFilesLimit: number | null;
  monthlyFilesUsed: number;
  monthlyFilesRemaining: number | null;
  /** Bonus file credits earned via referral (+1 one-time when a referred friend uses 2 files). */
  bonusFilesRemaining: number;
  referralBonusFilesEarned: number;
  qualifiedReferralsCount: number;
  referredByLinked: boolean;
  referralFilesProgress: number;
  referralRewardGranted: boolean;
  paymentProviderConfigured: boolean;
  aiGloballyPaused: boolean;
  detectedRegion?: SpecialOfferRegion;
  payPerFileOffer?: RegionalPayPerFileOffer;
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
  jobId?: string;
  fileName?: string;
  createdAt: string;
}

export type PayPerFilePaymentStatus = 'unpaid' | 'pending' | 'paid' | 'failed';

export type PayPerFileProcessingStatus =
  | 'locked'
  | 'unlocked'
  | 'processing'
  | 'completed'
  | 'failed';

export interface PayPerFileChangeItem {
  rowIndex: number;
  column: string;
  before: string;
  after: string;
  reason: string;
}

export interface PayPerFileJobSummary {
  id: string;
  uid: string;
  fileName: string;
  fileType: 'csv' | 'xlsx' | 'pdf';
  fileSize: number;
  priceUsd: number;
  region?: SpecialOfferRegion;
  currency: string;
  paymentStatus: PayPerFilePaymentStatus;
  processingStatus: PayPerFileProcessingStatus;
  originalRowCount: number;
  originalColumnCount: number;
  cleanedRowCount: number;
  issuesFixed: number;
  qualityScoreBefore: number;
  qualityScoreAfter: number;
  cleaningSummary: string;
  linkedProjectId: string;
  paidAt: string | null;
  processedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PayPerFileJobDetail extends PayPerFileJobSummary {
  originalColumns: string[];
  originalRows: Record<string, string>[];
  cleanedColumns: string[];
  cleanedRows: Record<string, string>[];
  analysisInsights: string[];
  changes: PayPerFileChangeItem[];
  stats: {
    originalRows: number;
    cleanedRows: number;
    duplicatesRemoved: number;
    fieldsNormalized: number;
    missingFlagged: number;
  };
  lastError: string;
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
