import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  calculateAiCostUsd,
  DEFAULT_ADMIN_PLANS,
  toPublicPlanConfig,
} from './adminPlanDefaults.ts';
import {
  getKolkataDateKey,
  getKolkataMonthKey,
  getNextKolkataMidnightIso,
  getPayPerFileOfferForRegion,
  isDayPassPlan,
  isPaidPlan,
  normalizePlanId,
  PAY_PER_FILE_GLOBAL_PRICE_USD,
  PAY_PER_FILE_INDIA_ORIGINAL_PRICE_USD,
  PAY_PER_FILE_INDIA_PRICE_USD,
  PLAN_ORDER,
  REFERRAL_ONE_TIME_BONUS_FILES,
  REFERRAL_REQUIRED_FRIEND_FILES,
  type AdminAuditRecord,
  type AdminBudgetAlert,
  type AdminDashboardSnapshot,
  type AdminPaymentRecord,
  type AdminPlanConfig,
  type AdminPlanCostSummary,
  type AdminSubscriptionRecord,
  type AdminUserRecord,
  type BudgetAlertLevel,
  type PayPerFileChangeItem,
  type PayPerFileJobDetail,
  type PayPerFileJobSummary,
  type PayPerFilePaymentStatus,
  type PayPerFileProcessingStatus,
  type PublicPaymentRecord,
  type PublicPlanConfig,
  type PublicUsageRecord,
  type SaasPlanId,
  type SpecialOfferRegion,
  type SubscriptionStatus,
  type UserBillingSnapshot,
} from '../src/shared/saasPlans.ts';

const BOOTSTRAPPED_ADMIN_EMAIL = 'bipashhansda91@gmail.com';
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

interface StoredUser {
  uid: string;
  email: string;
  displayName: string;
  role: 'user' | 'admin';
  suspended: boolean;
  planId: SaasPlanId;
  subscriptionStatus: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
  billingCycleStart: string;
  billingCycleEnd: string;
  monthlyInputTokensUsed: number;
  monthlyOutputTokensUsed: number;
  dailyUsageDateKey: string;
  dailyFilesUsed: number;
  monthlyFilesMonthKey: string;
  monthlyFilesUsed: number;
  totalFilesProcessed: number;
  monthlyAiCostUsd: number;
  totalAiCostUsd: number;
  /** Referral tracking & one-time +1 bonus file reward when referred friend uses 2 files */
  referredByUid: string;
  referralRewardGranted: boolean;
  bonusFilesRemaining: number;
  bonusFilesUsed: number;
  referralBonusFilesEarned: number;
  qualifiedReferralsCount: number;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
  createdAt: string;
  updatedAt: string;
}

interface StoredUsageRecord {
  id: string;
  uid: string;
  email: string;
  planId: SaasPlanId;
  action: PublicUsageRecord['action'];
  fileName: string;
  fileType: string;
  status: PublicUsageRecord['status'];
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  createdAt: string;
}

interface StoredPayPerFileJob {
  id: string;
  uid: string;
  email: string;
  fileName: string;
  fileType: 'csv' | 'xlsx' | 'pdf';
  fileSize: number;
  priceUsd: number;
  region?: SpecialOfferRegion;
  currency: string;
  paymentStatus: PayPerFilePaymentStatus;
  processingStatus: PayPerFileProcessingStatus;
  creditConsumed: boolean;
  stripeSessionId: string;
  stripePaymentIntentId: string;
  webhookEventId: string;
  rawCsvText: string;
  originalColumns: string[];
  originalRows: Record<string, string>[];
  cleanedColumns: string[];
  cleanedRows: Record<string, string>[];
  cleaningSummary: string;
  analysisInsights: string[];
  changes: PayPerFileChangeItem[];
  stats: {
    originalRows: number;
    cleanedRows: number;
    duplicatesRemoved: number;
    fieldsNormalized: number;
    missingFlagged: number;
  };
  qualityScoreBefore: number;
  qualityScoreAfter: number;
  linkedProjectId: string;
  lastError: string;
  paidAt: string | null;
  processedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface SaasDatabaseSchema {
  version: number;
  aiProcessingGloballyPaused: boolean;
  plans: Record<SaasPlanId, AdminPlanConfig>;
  users: Record<string, StoredUser>;
  subscriptions: Record<string, AdminSubscriptionRecord>;
  payments: AdminPaymentRecord[];
  usageRecords: StoredUsageRecord[];
  alerts: AdminBudgetAlert[];
  auditLogs: AdminAuditRecord[];
  processedWebhookEvents: Record<string, string>;
  processedFileRequestKeys: Record<string, number>;
  payPerFileJobs: Record<string, StoredPayPerFileJob>;
}

export class SaasEnforcementError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    code: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'SaasEnforcementError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function cloneDefaultPlans(): Record<SaasPlanId, AdminPlanConfig> {
  return {
    free: { ...DEFAULT_ADMIN_PLANS.free, features: [...DEFAULT_ADMIN_PLANS.free.features] },
    day_pass: {
      ...DEFAULT_ADMIN_PLANS.day_pass,
      features: [...DEFAULT_ADMIN_PLANS.day_pass.features],
    },
    small: { ...DEFAULT_ADMIN_PLANS.small, features: [...DEFAULT_ADMIN_PLANS.small.features] },
    medium: { ...DEFAULT_ADMIN_PLANS.medium, features: [...DEFAULT_ADMIN_PLANS.medium.features] },
    long: { ...DEFAULT_ADMIN_PLANS.long, features: [...DEFAULT_ADMIN_PLANS.long.features] },
    very_long: {
      ...DEFAULT_ADMIN_PLANS.very_long,
      features: [...DEFAULT_ADMIN_PLANS.very_long.features],
    },
  };
}

function createEmptyDb(): SaasDatabaseSchema {
  return {
    version: 4,
    aiProcessingGloballyPaused: false,
    plans: cloneDefaultPlans(),
    users: {},
    subscriptions: {},
    payments: [],
    usageRecords: [],
    alerts: [],
    auditLogs: [],
    processedWebhookEvents: {},
    processedFileRequestKeys: {},
    payPerFileJobs: {},
  };
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export class SaasStore {
  private readonly filePath: string | null;
  private db: SaasDatabaseSchema;
  private lockTail: Promise<void> = Promise.resolve();
  private inFlightCostReservations: Map<string, number> = new Map();

  constructor(filePath: string | null) {
    this.filePath = filePath;
    this.db = this.loadFromDisk();
  }

  private loadFromDisk(): SaasDatabaseSchema {
    if (!this.filePath) {
      return createEmptyDb();
    }
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<SaasDatabaseSchema>;
        const defaults = createEmptyDb();
        const mergedPlans = cloneDefaultPlans();
        const persistedVersion = Number(parsed.version || 1);

        if (parsed.plans) {
          for (const planId of PLAN_ORDER) {
            if (parsed.plans[planId]) {
              mergedPlans[planId] = {
                ...mergedPlans[planId],
                ...parsed.plans[planId],
                id: planId,
                billingInterval:
                  parsed.plans[planId].billingInterval ||
                  DEFAULT_ADMIN_PLANS[planId].billingInterval,
              };
            }
          }
        }

        // Migrate v1/v2/v3 persisted stores cleanly to v4:
        // - Free plan: 1 file total
        // - Pay Per File (India $6 Special Offer / Global $15, 1 file access, PDF enabled)
        if (persistedVersion < 3) {
          mergedPlans.free = {
            ...mergedPlans.free,
            monthlyFileLimit: DEFAULT_ADMIN_PLANS.free.monthlyFileLimit,
            billingInterval: 'free',
            tagline: DEFAULT_ADMIN_PLANS.free.tagline,
            features: [...DEFAULT_ADMIN_PLANS.free.features],
          };
        }
        if (persistedVersion < 4) {
          mergedPlans.day_pass = {
            ...DEFAULT_ADMIN_PLANS.day_pass,
            features: [...DEFAULT_ADMIN_PLANS.day_pass.features],
          };
        }

        const normalizedUsers: Record<string, StoredUser> = {};
        const fallbackNowIso = new Date().toISOString();
        const fallbackTodayIst = getKolkataDateKey();
        const fallbackMonthIst = getKolkataMonthKey();
        if (parsed.users && typeof parsed.users === 'object') {
          for (const [uid, rawUser] of Object.entries(parsed.users)) {
            if (!uid || !rawUser || typeof rawUser !== 'object') continue;
            const u = rawUser as Partial<StoredUser>;
            const safeNum = (v: unknown, min = 0): number => {
              const n = Number(v);
              return Number.isFinite(n) && n >= min ? n : min;
            };
            const safePlan = normalizePlanId(u.planId);
            const safeStatus: SubscriptionStatus =
              u.subscriptionStatus === 'active' ||
              u.subscriptionStatus === 'past_due' ||
              u.subscriptionStatus === 'canceled' ||
              u.subscriptionStatus === 'expired' ||
              u.subscriptionStatus === 'incomplete'
                ? u.subscriptionStatus
                : 'active';
            normalizedUsers[uid] = {
              uid: typeof u.uid === 'string' && u.uid.trim() ? u.uid.trim() : uid,
              email: typeof u.email === 'string' ? u.email.trim().toLowerCase() : '',
              displayName:
                typeof u.displayName === 'string' && u.displayName.trim()
                  ? u.displayName.trim()
                  : 'Data Clean User',
              role: u.role === 'admin' ? 'admin' : 'user',
              suspended: Boolean(u.suspended),
              planId: safePlan,
              subscriptionStatus: safeStatus,
              cancelAtPeriodEnd: Boolean(u.cancelAtPeriodEnd),
              billingCycleStart:
                typeof u.billingCycleStart === 'string' && u.billingCycleStart
                  ? u.billingCycleStart
                  : fallbackNowIso,
              billingCycleEnd:
                typeof u.billingCycleEnd === 'string' && u.billingCycleEnd
                  ? u.billingCycleEnd
                  : new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
              monthlyInputTokensUsed: safeNum(u.monthlyInputTokensUsed),
              monthlyOutputTokensUsed: safeNum(u.monthlyOutputTokensUsed),
              dailyUsageDateKey:
                typeof u.dailyUsageDateKey === 'string' && u.dailyUsageDateKey
                  ? u.dailyUsageDateKey
                  : fallbackTodayIst,
              dailyFilesUsed: safeNum(u.dailyFilesUsed),
              monthlyFilesMonthKey:
                typeof u.monthlyFilesMonthKey === 'string' && u.monthlyFilesMonthKey
                  ? u.monthlyFilesMonthKey
                  : fallbackMonthIst,
              monthlyFilesUsed: safeNum(u.monthlyFilesUsed),
              totalFilesProcessed: safeNum(u.totalFilesProcessed),
              monthlyAiCostUsd: safeNum(u.monthlyAiCostUsd),
              totalAiCostUsd: safeNum(u.totalAiCostUsd),
              referredByUid: typeof u.referredByUid === 'string' ? u.referredByUid : '',
              referralRewardGranted: Boolean(u.referralRewardGranted),
              bonusFilesRemaining: safeNum(u.bonusFilesRemaining),
              bonusFilesUsed: safeNum(u.bonusFilesUsed),
              referralBonusFilesEarned: safeNum(u.referralBonusFilesEarned),
              qualifiedReferralsCount: safeNum(u.qualifiedReferralsCount),
              stripeCustomerId: typeof u.stripeCustomerId === 'string' ? u.stripeCustomerId : '',
              stripeSubscriptionId:
                typeof u.stripeSubscriptionId === 'string' ? u.stripeSubscriptionId : '',
              createdAt:
                typeof u.createdAt === 'string' && u.createdAt ? u.createdAt : fallbackNowIso,
              updatedAt:
                typeof u.updatedAt === 'string' && u.updatedAt ? u.updatedAt : fallbackNowIso,
            };
          }
        }

        const safePayments = Array.isArray(parsed.payments)
          ? parsed.payments.filter((p): p is AdminPaymentRecord => Boolean(p && typeof p === 'object' && p.id))
          : [];
        const safeUsageRecords = Array.isArray(parsed.usageRecords)
          ? parsed.usageRecords.filter((r): r is StoredUsageRecord => Boolean(r && typeof r === 'object' && r.id))
          : [];
        const safeAlerts = Array.isArray(parsed.alerts)
          ? parsed.alerts.filter((a): a is AdminBudgetAlert => Boolean(a && typeof a === 'object' && a.id))
          : [];
        const safeAuditLogs = Array.isArray(parsed.auditLogs)
          ? parsed.auditLogs.filter((l): l is AdminAuditRecord => Boolean(l && typeof l === 'object' && l.id))
          : [];

        return {
          ...defaults,
          ...parsed,
          version: 4,
          aiProcessingGloballyPaused: Boolean(parsed.aiProcessingGloballyPaused),
          plans: mergedPlans,
          users: normalizedUsers,
          subscriptions:
            parsed.subscriptions && typeof parsed.subscriptions === 'object'
              ? parsed.subscriptions
              : {},
          payments: safePayments,
          usageRecords: safeUsageRecords,
          alerts: safeAlerts,
          auditLogs: safeAuditLogs,
          processedWebhookEvents:
            parsed.processedWebhookEvents && typeof parsed.processedWebhookEvents === 'object'
              ? parsed.processedWebhookEvents
              : {},
          processedFileRequestKeys:
            parsed.processedFileRequestKeys && typeof parsed.processedFileRequestKeys === 'object'
              ? parsed.processedFileRequestKeys
              : {},
          payPerFileJobs:
            parsed.payPerFileJobs && typeof parsed.payPerFileJobs === 'object'
              ? parsed.payPerFileJobs
              : {},
        };
      }
    } catch (err) {
      console.error('[saasStore] Failed loading persisted store, initializing fresh state:', err);
    }
    return createEmptyDb();
  }

  private persistToDisk(): void {
    if (!this.filePath) return;
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tempPath = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(this.db, null, 2), 'utf-8');
      fs.renameSync(tempPath, this.filePath);
    } catch (err) {
      console.error('[saasStore] Failed persisting store:', err);
    }
  }

  /**
   * Serializes mutations to guarantee concurrency safety across simultaneous API requests
   * (prevents daily file bypass, token overdraft, and AI cost budget overrun).
   */
  async withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const nextGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.lockTail;
    this.lockTail = prev.then(() => nextGate);

    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private ensureUserRecordInternal(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    now: Date = new Date()
  ): StoredUser {
    const existing = this.db.users[authUser.uid];
    const normalizedEmail = String(authUser.email || existing?.email || '').trim().toLowerCase();
    const isVerifiedAdminEmail =
      authUser.emailVerified === true && normalizedEmail === BOOTSTRAPPED_ADMIN_EMAIL;
    const nowIso = now.toISOString();
    const todayIst = getKolkataDateKey(now);
    const monthIst = getKolkataMonthKey(now);

    if (!existing) {
      const cycleEnd = new Date(now.getTime() + THIRTY_DAYS_MS).toISOString();
      const created: StoredUser = {
        uid: authUser.uid,
        email: normalizedEmail,
        displayName:
          authUser.displayName?.trim() ||
          (normalizedEmail ? normalizedEmail.split('@')[0] : 'Data Clean User'),
        role: isVerifiedAdminEmail ? 'admin' : 'user',
        suspended: false,
        planId: 'free',
        subscriptionStatus: 'active',
        cancelAtPeriodEnd: false,
        billingCycleStart: nowIso,
        billingCycleEnd: cycleEnd,
        monthlyInputTokensUsed: 0,
        monthlyOutputTokensUsed: 0,
        dailyUsageDateKey: todayIst,
        dailyFilesUsed: 0,
        monthlyFilesMonthKey: monthIst,
        monthlyFilesUsed: 0,
        totalFilesProcessed: 0,
        monthlyAiCostUsd: 0,
        totalAiCostUsd: 0,
        referredByUid: '',
        referralRewardGranted: false,
        bonusFilesRemaining: 0,
        bonusFilesUsed: 0,
        referralBonusFilesEarned: 0,
        qualifiedReferralsCount: 0,
        stripeCustomerId: '',
        stripeSubscriptionId: '',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.db.users[authUser.uid] = created;
      this.db.subscriptions[authUser.uid] = {
        id: makeId('sub'),
        uid: authUser.uid,
        email: normalizedEmail,
        planId: 'free',
        status: 'active',
        monthlyPriceUsd: 0,
        provider: 'free_tier',
        providerCustomerId: '',
        providerSubscriptionId: '',
        currentPeriodStart: nowIso,
        currentPeriodEnd: cycleEnd,
        cancelAtPeriodEnd: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.persistToDisk();
      return created;
    }

    let dirty = false;
    const normalizedPlan = normalizePlanId(existing.planId);
    if (existing.planId !== normalizedPlan) {
      existing.planId = normalizedPlan;
      dirty = true;
    }
    if (!Number.isFinite(existing.monthlyInputTokensUsed) || existing.monthlyInputTokensUsed < 0) {
      existing.monthlyInputTokensUsed = 0;
      dirty = true;
    }
    if (!Number.isFinite(existing.monthlyOutputTokensUsed) || existing.monthlyOutputTokensUsed < 0) {
      existing.monthlyOutputTokensUsed = 0;
      dirty = true;
    }
    if (!Number.isFinite(existing.dailyFilesUsed) || existing.dailyFilesUsed < 0) {
      existing.dailyFilesUsed = 0;
      dirty = true;
    }
    if (!Number.isFinite(existing.monthlyFilesUsed) || existing.monthlyFilesUsed < 0) {
      existing.monthlyFilesUsed = 0;
      dirty = true;
    }
    if (!Number.isFinite(existing.totalFilesProcessed) || existing.totalFilesProcessed < 0) {
      existing.totalFilesProcessed = 0;
      dirty = true;
    }
    if (!Number.isFinite(existing.monthlyAiCostUsd) || existing.monthlyAiCostUsd < 0) {
      existing.monthlyAiCostUsd = 0;
      dirty = true;
    }
    if (!Number.isFinite(existing.totalAiCostUsd) || existing.totalAiCostUsd < 0) {
      existing.totalAiCostUsd = 0;
      dirty = true;
    }
    if (typeof existing.referredByUid !== 'string') {
      existing.referredByUid = '';
      dirty = true;
    }
    if (typeof existing.referralRewardGranted !== 'boolean') {
      existing.referralRewardGranted = false;
      dirty = true;
    }
    if (!Number.isFinite(existing.bonusFilesRemaining)) {
      existing.bonusFilesRemaining = 0;
      dirty = true;
    }
    if (!Number.isFinite(existing.bonusFilesUsed)) {
      existing.bonusFilesUsed = 0;
      dirty = true;
    }
    if (!Number.isFinite(existing.referralBonusFilesEarned)) {
      existing.referralBonusFilesEarned = 0;
      dirty = true;
    }
    if (!Number.isFinite(existing.qualifiedReferralsCount)) {
      existing.qualifiedReferralsCount = 0;
      dirty = true;
    }
    if (normalizedEmail && existing.email !== normalizedEmail) {
      existing.email = normalizedEmail;
      dirty = true;
    }
    if (isVerifiedAdminEmail && existing.role !== 'admin') {
      existing.role = 'admin';
      dirty = true;
    }
    if (authUser.displayName && authUser.displayName.trim() && existing.displayName !== authUser.displayName.trim()) {
      existing.displayName = authUser.displayName.trim();
      dirty = true;
    }

    // 1. Daily file reset at 12:00 AM Asia/Kolkata (unused daily credits NEVER carry forward)
    if (existing.dailyUsageDateKey !== todayIst) {
      existing.dailyUsageDateKey = todayIst;
      existing.dailyFilesUsed = 0;
      dirty = true;
    }

    // 2. Free plan file allowance is a one-time total limit (1 file total — never resets monthly)

    // 3. Billing cycle reset & subscription / Day Pass expiration enforcement
    const cycleEndMs = Date.parse(existing.billingCycleEnd);
    if (Number.isFinite(cycleEndMs) && now.getTime() >= cycleEndMs) {
      if (isDayPassPlan(existing.planId)) {
        // Pay Per File / Day Pass is a one-time 24-hour pass -> cleanly transition back to Free plan on expiry
        existing.planId = 'free';
        existing.subscriptionStatus = 'active';
        existing.cancelAtPeriodEnd = false;
        existing.dailyFilesUsed = 0;
        const sub = this.db.subscriptions[existing.uid];
        if (sub) {
          sub.planId = 'free';
          sub.status = 'expired';
          sub.monthlyPriceUsd = 0;
          sub.cancelAtPeriodEnd = false;
          sub.updatedAt = nowIso;
        }
      } else if (
        isPaidPlan(existing.planId) &&
        (existing.cancelAtPeriodEnd ||
          existing.subscriptionStatus === 'canceled' ||
          existing.subscriptionStatus === 'past_due')
      ) {
        // Subscription expired at period end -> transition cleanly to Free plan
        existing.planId = 'free';
        existing.subscriptionStatus = 'expired';
        existing.cancelAtPeriodEnd = false;
        const sub = this.db.subscriptions[existing.uid];
        if (sub) {
          sub.planId = 'free';
          sub.status = 'expired';
          sub.cancelAtPeriodEnd = false;
          sub.updatedAt = nowIso;
        }
      }
      // Start fresh monthly billing cycle: reset monthly Input/Output token counters and monthly AI cost
      existing.billingCycleStart = nowIso;
      existing.billingCycleEnd = new Date(now.getTime() + THIRTY_DAYS_MS).toISOString();
      existing.monthlyInputTokensUsed = 0;
      existing.monthlyOutputTokensUsed = 0;
      existing.monthlyAiCostUsd = 0;
      existing.updatedAt = nowIso;
      dirty = true;
    }

    if (dirty) {
      existing.updatedAt = nowIso;
      this.persistToDisk();
    }
    return existing;
  }

  isAdminUser(authUser: { uid: string; email?: string; emailVerified?: boolean }): boolean {
    if (authUser.emailVerified !== true) return false;
    const email = String(authUser.email || '').trim().toLowerCase();
    const stored = this.db.users[authUser.uid];
    if (email === BOOTSTRAPPED_ADMIN_EMAIL) {
      return !stored?.suspended;
    }
    return stored?.role === 'admin' && !stored.suspended;
  }

  /**
   * Authoritative server-side export format authorization.
   * Enforces paid-only PDF and DOCX exports on Medium, Long, and Very Long plans (or verified admins).
   */
  async authorizeExportFormat(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    format: 'pdf' | 'docx' | 'xlsx' | 'csv' | 'json' | 'zip',
    now: Date = new Date()
  ): Promise<{
    allowed: boolean;
    format: 'pdf' | 'docx' | 'xlsx' | 'csv' | 'json' | 'zip';
    planId: SaasPlanId;
    planName: string;
    allowPdfDocxExport: boolean;
  }> {
    return this.withLock(() => {
      const user = this.ensureUserRecordInternal(authUser, now);

      if (user.suspended) {
        throw new SaasEnforcementError(
          'Your account has been suspended by an administrator. Please contact support.',
          403,
          'ACCOUNT_SUSPENDED'
        );
      }

      const plan = this.db.plans[user.planId];
      const isAdmin = this.isAdminUser(authUser);
      const hasPaidPdfDocxEntitlement =
        isAdmin ||
        (plan.allowPdfDocxExport && (!isPaidPlan(user.planId) || user.subscriptionStatus === 'active'));

      if ((format === 'pdf' || format === 'docx') && !hasPaidPdfDocxEntitlement) {
        throw new SaasEnforcementError(
          `PDF and Word (DOCX) exports require Pay Per File, Medium, Long, or Very Long plan access. Your current plan (${plan.name}) supports Excel, CSV, and JSON exports.`,
          403,
          'EXPORT_PLAN_REQUIRED',
          {
            format,
            currentPlanId: user.planId,
            requiredPlans: ['day_pass', 'medium', 'long', 'very_long'],
          }
        );
      }

      return {
        allowed: true,
        format,
        planId: user.planId,
        planName: plan.name,
        allowPdfDocxExport: hasPaidPdfDocxEntitlement,
      };
    });
  }

  /**
   * Public plan catalog — strictly strips aiCostBudgetUsd and internal operational fields.
   * Projects Pay Per File pricing by region:
   * - India ('IN'): $6 Special Offer (Original Price: $20), 1 file access, PDF upload & download.
   * - Other Countries ('GLOBAL'): $15, 1 file access only, PDF upload & download (never shows $6 or $20).
   */
  getPublicPlans(region: SpecialOfferRegion = 'GLOBAL'): PublicPlanConfig[] {
    return PLAN_ORDER.map((id) => {
      const base = toPublicPlanConfig(this.db.plans[id]);
      if (id === 'day_pass') {
        if (region === 'IN') {
          base.monthlyPriceUsd = this.db.plans.day_pass.monthlyPriceUsd || PAY_PER_FILE_INDIA_PRICE_USD;
          base.tagline = `India Special Offer — Pay $${base.monthlyPriceUsd} once (Original $${PAY_PER_FILE_INDIA_ORIGINAL_PRICE_USD}) for 1 CSV, Excel, or PDF file.`;
          base.features = [
            `SPECIAL OFFER: Original $${PAY_PER_FILE_INDIA_ORIGINAL_PRICE_USD} → Offer $${base.monthlyPriceUsd}`,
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

  getPlan(planId: SaasPlanId): AdminPlanConfig {
    return this.db.plans[planId] || this.db.plans.free;
  }

  isPaymentProviderConfigured(): boolean {
    return Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET);
  }

  async getUserBillingSnapshot(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    now: Date = new Date(),
    regionContext?: { trustedCountryCode?: string | null; regionHint?: string | null }
  ): Promise<UserBillingSnapshot> {
    const resolvedOffer = regionContext
      ? this.resolveSpecialOfferRegion(regionContext)
      : this.resolveSpecialOfferRegion({ regionHint: 'GLOBAL' });
    return this.withLock(() => {
      const user = this.ensureUserRecordInternal(authUser, now);
      const plan = this.db.plans[user.planId];
      const paid = isPaidPlan(user.planId);

      const inputRemaining = Math.max(0, plan.monthlyInputTokens - user.monthlyInputTokensUsed);
      const outputRemaining = Math.max(0, plan.monthlyOutputTokens - user.monthlyOutputTokensUsed);

      const dailyLimit = paid
        ? (plan.dailyFileLimit ?? (isDayPassPlan(user.planId) ? 1 : 2))
        : null;
      const dailyRemaining =
        dailyLimit !== null ? Math.max(0, dailyLimit - user.dailyFilesUsed) : null;

      const monthlyFilesLimit = paid ? null : (plan.monthlyFileLimit ?? 1);
      const monthlyFilesRemaining =
        monthlyFilesLimit !== null
          ? Math.max(0, monthlyFilesLimit - user.monthlyFilesUsed)
          : null;

      const recentUsage: PublicUsageRecord[] = this.db.usageRecords
        .filter((r) => r.uid === user.uid)
        .slice(0, 30)
        .map((r) => ({
          id: r.id,
          action: r.action,
          fileName: r.fileName,
          fileType: r.fileType,
          status: r.status,
          inputTokens: r.inputTokens,
          outputTokens: r.outputTokens,
          createdAt: r.createdAt,
        }));

      const recentPayments: PublicPaymentRecord[] = this.db.payments
        .filter((p) => p.uid === user.uid)
        .slice(0, 20)
        .map((p) => ({
          id: p.id,
          planId: p.planId,
          planName: p.planName,
          amountUsd: p.amountUsd,
          currency: p.currency,
          status: p.status,
          eventType: p.eventType,
          ...(p.jobId ? { jobId: p.jobId } : {}),
          ...(p.fileName ? { fileName: p.fileName } : {}),
          createdAt: p.createdAt,
        }));

      const activeSub = this.db.subscriptions[user.uid];
      const effectiveMonthlyPriceUsd =
        activeSub &&
        activeSub.planId === user.planId &&
        activeSub.status === 'active' &&
        Number.isFinite(activeSub.monthlyPriceUsd)
          ? activeSub.monthlyPriceUsd
          : plan.monthlyPriceUsd;

      return {
        uid: user.uid,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        suspended: user.suspended,
        planId: user.planId,
        planName: plan.name,
        monthlyPriceUsd: effectiveMonthlyPriceUsd,
        billingInterval: plan.billingInterval,
        subscriptionStatus: user.subscriptionStatus,
        cancelAtPeriodEnd: user.cancelAtPeriodEnd,
        billingCycleStart: user.billingCycleStart,
        renewalDate: user.billingCycleEnd,
        monthlyInputTokensLimit: plan.monthlyInputTokens,
        monthlyInputTokensUsed: user.monthlyInputTokensUsed,
        monthlyInputTokensRemaining: inputRemaining,
        monthlyOutputTokensLimit: plan.monthlyOutputTokens,
        monthlyOutputTokensUsed: user.monthlyOutputTokensUsed,
        monthlyOutputTokensRemaining: outputRemaining,
        isPaidPlan: paid,
        dailyFilesLimit: dailyLimit,
        dailyFilesUsed: user.dailyFilesUsed,
        dailyFilesRemaining: dailyRemaining,
        dailyResetTimezone: 'Asia/Kolkata',
        nextDailyResetAt: getNextKolkataMidnightIso(now),
        monthlyFilesLimit,
        monthlyFilesUsed: user.monthlyFilesUsed,
        monthlyFilesRemaining,
        bonusFilesRemaining: user.bonusFilesRemaining,
        referralBonusFilesEarned: user.referralBonusFilesEarned,
        qualifiedReferralsCount: user.qualifiedReferralsCount,
        referredByLinked: Boolean(user.referredByUid),
        referralFilesProgress: Math.min(REFERRAL_REQUIRED_FRIEND_FILES, user.totalFilesProcessed),
        referralRewardGranted: user.referralRewardGranted,
        paymentProviderConfigured: this.isPaymentProviderConfigured(),
        aiGloballyPaused: this.db.aiProcessingGloballyPaused || plan.aiProcessingPaused,
        detectedRegion: resolvedOffer.region,
        payPerFileOffer: getPayPerFileOfferForRegion(resolvedOffer.region),
        recentUsage,
        recentPayments,
      };
    });
  }

  /**
   * Awards +1 one-time bonus file to the referrer once their referred friend
   * has processed at least 2 files. Strictly idempotent (never awards twice per friend).
   */
  private maybeGrantReferralBonusInternal(referee: StoredUser, now: Date): boolean {
    if (
      !referee.referredByUid ||
      referee.referredByUid === referee.uid ||
      referee.referralRewardGranted ||
      referee.totalFilesProcessed < REFERRAL_REQUIRED_FRIEND_FILES
    ) {
      return false;
    }

    const referrer = this.ensureUserRecordInternal({ uid: referee.referredByUid }, now);
    referee.referralRewardGranted = true;
    referrer.bonusFilesRemaining += REFERRAL_ONE_TIME_BONUS_FILES;
    referrer.referralBonusFilesEarned += REFERRAL_ONE_TIME_BONUS_FILES;
    referrer.qualifiedReferralsCount += 1;
    referrer.updatedAt = now.toISOString();

    this.recordAdminAuditInternal(
      { uid: referee.uid, email: referee.email || 'referee' },
      'referral_bonus_granted',
      referrer.uid,
      `Granted +${REFERRAL_ONE_TIME_BONUS_FILES} one-time bonus file to ${referrer.email || referrer.uid} after referred friend used ${referee.totalFilesProcessed} files`
    );
    return true;
  }

  /**
   * Links a verified user to their referrer UID on the backend so that once
   * the referred friend uses 2 files, the referrer automatically receives +1 bonus file (one-time).
   */
  async linkReferral(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    referrerUidRaw: string,
    now: Date = new Date()
  ): Promise<{
    linked: boolean;
    alreadyLinked: boolean;
    rewardGranted: boolean;
    filesProgress: number;
    requiredFiles: number;
  }> {
    return this.withLock(() => {
      const referrerUid = String(referrerUidRaw || '').trim();
      if (!referrerUid || referrerUid.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(referrerUid)) {
        throw new SaasEnforcementError(
          'Invalid referrer identifier.',
          400,
          'INVALID_REFERRER_UID'
        );
      }
      if (referrerUid === authUser.uid) {
        throw new SaasEnforcementError(
          'Self-referrals are not permitted.',
          400,
          'SELF_REFERRAL_BLOCKED'
        );
      }

      const user = this.ensureUserRecordInternal(authUser, now);

      if (user.referredByUid) {
        if (user.referredByUid === referrerUid) {
          const grantedNow = this.maybeGrantReferralBonusInternal(user, now);
          if (grantedNow) {
            this.persistToDisk();
          }
          return {
            linked: true,
            alreadyLinked: true,
            rewardGranted: user.referralRewardGranted,
            filesProgress: Math.min(REFERRAL_REQUIRED_FRIEND_FILES, user.totalFilesProcessed),
            requiredFiles: REFERRAL_REQUIRED_FRIEND_FILES,
          };
        }
        throw new SaasEnforcementError(
          'A referral has already been linked to this account.',
          409,
          'REFERRAL_ALREADY_LINKED'
        );
      }

      user.referredByUid = referrerUid;
      user.updatedAt = now.toISOString();
      this.maybeGrantReferralBonusInternal(user, now);
      this.persistToDisk();

      return {
        linked: true,
        alreadyLinked: false,
        rewardGranted: user.referralRewardGranted,
        filesProgress: Math.min(REFERRAL_REQUIRED_FRIEND_FILES, user.totalFilesProcessed),
        requiredFiles: REFERRAL_REQUIRED_FRIEND_FILES,
      };
    });
  }

  /**
   * Authoritative backend pre-flight verification + atomic file credit consumption.
   * Enforces:
   *  1. Active non-suspended account
   *  2. Active subscription
   *  3. Free plan = 1 file total (not per month), Pay Per File = 1 file access, Monthly Paid = 2 files/day (resets 12:00 AM IST)
   *  4. Automatic fallback to earned Referral Bonus Files (+1 one-time when referred friend uses 2 files)
   *  5. Monthly input & output token balances > 0
   *  6. Duplicate rapid request prevention
   */
  async verifyAndConsumeFileAllowance(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    params: {
      fileName: string;
      fileType: string;
      requestIdempotencyKey?: string;
    },
    now: Date = new Date()
  ): Promise<{ usageId: string; planId: SaasPlanId; usedBonusFile: boolean }> {
    return this.withLock(() => {
      const user = this.ensureUserRecordInternal(authUser, now);

      if (user.suspended) {
        throw new SaasEnforcementError(
          'Your account has been suspended by an administrator. Please contact support.',
          403,
          'ACCOUNT_SUSPENDED'
        );
      }

      const plan = this.db.plans[user.planId];
      const paid = isPaidPlan(user.planId);

      if (paid && user.subscriptionStatus !== 'active') {
        throw new SaasEnforcementError(
          `Your ${plan.name} subscription is currently ${user.subscriptionStatus}. Please update billing to process files.`,
          402,
          'SUBSCRIPTION_INACTIVE'
        );
      }

      // Deduplicate identical rapid submission keys within 15 seconds (anti-bypass)
      const nowMs = now.getTime();
      for (const [key, ts] of Object.entries(this.db.processedFileRequestKeys)) {
        if (nowMs - ts > 60_000) {
          delete this.db.processedFileRequestKeys[key];
        }
      }
      if (params.requestIdempotencyKey) {
        const scopedKey = `${user.uid}:${params.requestIdempotencyKey}`;
        if (this.db.processedFileRequestKeys[scopedKey]) {
          throw new SaasEnforcementError(
            'A duplicate file processing request is already in progress. Please wait for it to finish.',
            429,
            'DUPLICATE_REQUEST'
          );
        }
        this.db.processedFileRequestKeys[scopedKey] = nowMs;
      }

      // Verify file limit (Free: 1 total; Day Pass: 1/day; Monthly Paid: 2/day IST; fallback to earned Referral Bonus Files)
      let useBonusFile = false;
      if (paid) {
        const dailyLimit = plan.dailyFileLimit ?? (isDayPassPlan(user.planId) ? 1 : 2);
        if (user.dailyFilesUsed >= dailyLimit) {
          if (user.bonusFilesRemaining > 0) {
            useBonusFile = true;
          } else {
            const nextReset = getNextKolkataMidnightIso(now);
            const resetMsg = isDayPassPlan(user.planId)
              ? `Pay Per File limit reached (${user.dailyFilesUsed}/${dailyLimit} file used). Purchase another Pay Per File pass or upgrade to a monthly plan for 2 files/day.`
              : `Daily file limit reached (${user.dailyFilesUsed}/${dailyLimit} files used today). Your ${dailyLimit} daily file credits will reset at 12:00 AM Asia/Kolkata.`;
            throw new SaasEnforcementError(
              resetMsg,
              429,
              'DAILY_FILE_LIMIT_REACHED',
              {
                dailyFilesUsed: user.dailyFilesUsed,
                dailyFilesLimit: dailyLimit,
                bonusFilesRemaining: user.bonusFilesRemaining,
                nextDailyResetAt: nextReset,
                timezone: 'Asia/Kolkata',
              }
            );
          }
        }
      } else {
        const totalFreeLimit = plan.monthlyFileLimit ?? 1;
        if (user.monthlyFilesUsed >= totalFreeLimit) {
          if (user.bonusFilesRemaining > 0) {
            useBonusFile = true;
          } else {
            throw new SaasEnforcementError(
              `Free Plan file limit reached (${user.monthlyFilesUsed}/${totalFreeLimit} file total). Choose Pay Per File for 1 file access, upgrade to a monthly plan for 2 files/day, or refer a friend (when they use 2 files, you receive +1 bonus file).`,
              429,
              'FREE_FILE_LIMIT_REACHED',
              {
                monthlyFilesUsed: user.monthlyFilesUsed,
                monthlyFilesLimit: totalFreeLimit,
                bonusFilesRemaining: user.bonusFilesRemaining,
              }
            );
          }
        }
      }

      // Verify monthly Input & Output token balances are available
      if (user.monthlyInputTokensUsed >= plan.monthlyInputTokens) {
        throw new SaasEnforcementError(
          `Monthly Input Token limit reached (${user.monthlyInputTokensUsed.toLocaleString()}/${plan.monthlyInputTokens.toLocaleString()}). Upgrade your plan or wait for your next billing cycle.`,
          429,
          'INPUT_TOKEN_LIMIT_REACHED'
        );
      }

      if (user.monthlyOutputTokensUsed >= plan.monthlyOutputTokens) {
        throw new SaasEnforcementError(
          `Monthly Output Token limit reached (${user.monthlyOutputTokensUsed.toLocaleString()}/${plan.monthlyOutputTokens.toLocaleString()}). Upgrade your plan or wait for your next billing cycle.`,
          429,
          'OUTPUT_TOKEN_LIMIT_REACHED'
        );
      }

      // Atomically count file when processing successfully starts
      if (useBonusFile) {
        user.bonusFilesRemaining = Math.max(0, user.bonusFilesRemaining - 1);
        user.bonusFilesUsed += 1;
      } else if (paid) {
        user.dailyFilesUsed += 1;
      } else {
        user.monthlyFilesUsed += 1;
      }
      user.totalFilesProcessed += 1;
      user.updatedAt = now.toISOString();

      // Check referral qualification: when a referred friend uses 2 files, award +1 bonus file to referrer (one-time)
      this.maybeGrantReferralBonusInternal(user, now);

      const usageId = makeId('usg');
      this.db.usageRecords.unshift({
        id: usageId,
        uid: user.uid,
        email: user.email,
        planId: user.planId,
        action: 'file_upload',
        fileName: params.fileName.slice(0, 200),
        fileType: params.fileType.slice(0, 32),
        status: 'started',
        model: useBonusFile ? 'parser_bonus_file' : 'parser',
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        createdAt: now.toISOString(),
      });
      if (this.db.usageRecords.length > 500) {
        this.db.usageRecords.length = 500;
      }

      this.persistToDisk();
      return { usageId, planId: user.planId, usedBonusFile: useBonusFile };
    });
  }

  async markFileUsageStatus(usageId: string, status: 'completed' | 'failed'): Promise<void> {
    await this.withLock(() => {
      const rec = this.db.usageRecords.find((r) => r.id === usageId);
      if (rec) {
        rec.status = status;
        this.persistToDisk();
      }
    });
  }

  /**
   * Pre-flight verification BEFORE invoking Gemini AI:
   *  - Account not suspended
   *  - Active subscription
   *  - Separate Monthly Input & Output token balances > 0
   *  - Automatic Backend AI Cost Budget Protection (global pause, plan pause, or >= 100% budget including in-flight reservations)
   *
   * Never exposes internal cost numbers or budget amounts in user-facing error messages!
   */
  async reserveAiExecution(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    params: {
      estimatedInputTokens?: number;
      estimatedOutputTokens?: number;
      model?: string;
    } = {},
    now: Date = new Date()
  ): Promise<{ reservationId: string; planId: SaasPlanId }> {
    return this.withLock(() => {
      const user = this.ensureUserRecordInternal(authUser, now);

      if (user.suspended) {
        throw new SaasEnforcementError(
          'Your account has been suspended by an administrator. Please contact support.',
          403,
          'ACCOUNT_SUSPENDED'
        );
      }

      const plan = this.db.plans[user.planId];
      if (isPaidPlan(user.planId) && user.subscriptionStatus !== 'active') {
        throw new SaasEnforcementError(
          `Your ${plan.name} subscription is ${user.subscriptionStatus}. Please renew your subscription to continue AI processing.`,
          402,
          'SUBSCRIPTION_INACTIVE'
        );
      }

      if (this.db.aiProcessingGloballyPaused || plan.aiProcessingPaused) {
        throw new SaasEnforcementError(
          'AI processing is temporarily paused by system administration. Please try again shortly.',
          503,
          'AI_PROCESSING_PAUSED'
        );
      }

      // Separate Monthly Input & Output token limits
      if (user.monthlyInputTokensUsed >= plan.monthlyInputTokens) {
        throw new SaasEnforcementError(
          `Monthly Input Token limit reached (${user.monthlyInputTokensUsed.toLocaleString()}/${plan.monthlyInputTokens.toLocaleString()}). Please upgrade your plan or wait for your billing cycle reset.`,
          429,
          'INPUT_TOKEN_LIMIT_REACHED'
        );
      }

      if (user.monthlyOutputTokensUsed >= plan.monthlyOutputTokens) {
        throw new SaasEnforcementError(
          `Monthly Output Token limit reached (${user.monthlyOutputTokensUsed.toLocaleString()}/${plan.monthlyOutputTokens.toLocaleString()}). Please upgrade your plan or wait for your billing cycle reset.`,
          429,
          'OUTPUT_TOKEN_LIMIT_REACHED'
        );
      }

      // Private Admin-Only AI Cost Budget Protection (concurrency-safe reservation!)
      const estimatedCost = calculateAiCostUsd(
        params.model || 'gemini-4-hydrogen',
        params.estimatedInputTokens ?? 1000,
        params.estimatedOutputTokens ?? 500
      );

      if (plan.aiCostBudgetUsd !== null) {
        const inFlightForUser = this.getInFlightReservationForUser(user.uid);
        const projectedUserCost = user.monthlyAiCostUsd + inFlightForUser + estimatedCost;

        if (user.monthlyAiCostUsd + inFlightForUser >= plan.aiCostBudgetUsd || projectedUserCost > plan.aiCostBudgetUsd) {
          this.triggerBudgetAlertInternal({
            level: 'limit_100',
            scope: 'user',
            planId: user.planId,
            targetUid: user.uid,
            targetEmail: user.email,
            budgetUsd: plan.aiCostBudgetUsd,
            actualCostUsd: user.monthlyAiCostUsd,
            now,
          });
          this.persistToDisk();
          // Intentionally neutral message: NEVER reveal internal AI cost budget to customer
          throw new SaasEnforcementError(
            'AI processing is temporarily unavailable for your account right now. Please try again later or contact support.',
            503,
            'AI_PROCESSING_TEMPORARILY_PAUSED'
          );
        }
      }

      const reservationId = `${user.uid}:${makeId('res')}`;
      this.inFlightCostReservations.set(reservationId, estimatedCost);
      return { reservationId, planId: user.planId };
    });
  }

  private getInFlightReservationForUser(uid: string): number {
    let total = 0;
    const prefix = `${uid}:`;
    for (const [key, amount] of this.inFlightCostReservations.entries()) {
      if (key.startsWith(prefix)) {
        total += amount;
      }
    }
    return total;
  }

  releaseAiReservation(reservationId: string): void {
    this.inFlightCostReservations.delete(reservationId);
  }

  /**
   * Settles actual Gemini API token usage & calculates actual USD AI cost after a call completes.
   * - Deducts separate Input and Output tokens (clamped so remaining balance is never negative)
   * - Evaluates 80% warning, 95% critical, and 100% hard-stop AI Cost Budget thresholds
   */
  async settleAiExecution(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    params: {
      reservationId: string;
      action: PublicUsageRecord['action'];
      fileName: string;
      fileType?: string;
      model: string;
      inputTokens: number;
      outputTokens: number;
    },
    now: Date = new Date()
  ): Promise<{ inputTokensUsed: number; outputTokensUsed: number }> {
    this.inFlightCostReservations.delete(params.reservationId);

    return this.withLock(() => {
      const user = this.ensureUserRecordInternal(authUser, now);
      const plan = this.db.plans[user.planId];

      const actualIn = Math.max(0, Math.floor(params.inputTokens || 0));
      const actualOut = Math.max(0, Math.floor(params.outputTokens || 0));

      // Never allow negative remaining token balances (cap recorded used at plan limit when settling)
      user.monthlyInputTokensUsed = Math.min(
        plan.monthlyInputTokens,
        user.monthlyInputTokensUsed + actualIn
      );
      user.monthlyOutputTokensUsed = Math.min(
        plan.monthlyOutputTokens,
        user.monthlyOutputTokensUsed + actualOut
      );

      const actualCostUsd = calculateAiCostUsd(params.model, actualIn, actualOut);
      user.monthlyAiCostUsd = Number((user.monthlyAiCostUsd + actualCostUsd).toFixed(6));
      user.totalAiCostUsd = Number((user.totalAiCostUsd + actualCostUsd).toFixed(6));
      user.updatedAt = now.toISOString();

      this.db.usageRecords.unshift({
        id: makeId('usg'),
        uid: user.uid,
        email: user.email,
        planId: user.planId,
        action: params.action,
        fileName: params.fileName.slice(0, 200),
        fileType: (params.fileType || 'dataset').slice(0, 32),
        status: 'completed',
        model: params.model,
        inputTokens: actualIn,
        outputTokens: actualOut,
        costUsd: actualCostUsd,
        createdAt: now.toISOString(),
      });
      if (this.db.usageRecords.length > 500) {
        this.db.usageRecords.length = 500;
      }

      // Evaluate automatic Admin-only AI Cost Budget Protection thresholds (80% / 95% / 100%)
      if (plan.aiCostBudgetUsd !== null && plan.aiCostBudgetUsd > 0) {
        const pct = (user.monthlyAiCostUsd / plan.aiCostBudgetUsd) * 100;
        if (pct >= 100) {
          this.triggerBudgetAlertInternal({
            level: 'limit_100',
            scope: 'user',
            planId: user.planId,
            targetUid: user.uid,
            targetEmail: user.email,
            budgetUsd: plan.aiCostBudgetUsd,
            actualCostUsd: user.monthlyAiCostUsd,
            now,
          });
        } else if (pct >= 95) {
          this.triggerBudgetAlertInternal({
            level: 'critical_95',
            scope: 'user',
            planId: user.planId,
            targetUid: user.uid,
            targetEmail: user.email,
            budgetUsd: plan.aiCostBudgetUsd,
            actualCostUsd: user.monthlyAiCostUsd,
            now,
          });
        } else if (pct >= 80) {
          this.triggerBudgetAlertInternal({
            level: 'warning_80',
            scope: 'user',
            planId: user.planId,
            targetUid: user.uid,
            targetEmail: user.email,
            budgetUsd: plan.aiCostBudgetUsd,
            actualCostUsd: user.monthlyAiCostUsd,
            now,
          });
        }
      }

      this.persistToDisk();
      return {
        inputTokensUsed: user.monthlyInputTokensUsed,
        outputTokensUsed: user.monthlyOutputTokensUsed,
      };
    });
  }

  private triggerBudgetAlertInternal(params: {
    level: BudgetAlertLevel;
    scope: 'plan' | 'user' | 'global';
    planId: SaasPlanId;
    targetUid?: string;
    targetEmail?: string;
    budgetUsd: number;
    actualCostUsd: number;
    now: Date;
  }): void {
    const existingUnack = this.db.alerts.find(
      (a) =>
        !a.acknowledged &&
        a.level === params.level &&
        a.planId === params.planId &&
        a.targetUid === params.targetUid
    );
    const usagePercent =
      params.budgetUsd > 0
        ? Number(((params.actualCostUsd / params.budgetUsd) * 100).toFixed(1))
        : 0;
    const planName = this.db.plans[params.planId]?.name || params.planId;
    const label =
      params.level === 'limit_100'
        ? `100% Budget Reached — AI processing stopped for ${params.targetEmail || planName} ($${params.actualCostUsd.toFixed(2)} / $${params.budgetUsd.toFixed(2)})`
        : params.level === 'critical_95'
          ? `CRITICAL (95%+) AI Budget Alert — ${params.targetEmail || planName} at ${usagePercent}% ($${params.actualCostUsd.toFixed(2)} / $${params.budgetUsd.toFixed(2)})`
          : `80% AI Budget Warning — ${params.targetEmail || planName} at ${usagePercent}% ($${params.actualCostUsd.toFixed(2)} / $${params.budgetUsd.toFixed(2)})`;

    if (existingUnack) {
      existingUnack.actualCostUsd = params.actualCostUsd;
      existingUnack.usagePercent = usagePercent;
      existingUnack.message = label;
      return;
    }

    this.db.alerts.unshift({
      id: makeId('alrt'),
      level: params.level,
      scope: params.scope,
      planId: params.planId,
      targetUid: params.targetUid,
      targetEmail: params.targetEmail,
      budgetUsd: params.budgetUsd,
      actualCostUsd: params.actualCostUsd,
      usagePercent,
      message: label,
      acknowledged: false,
      createdAt: params.now.toISOString(),
    });
    if (this.db.alerts.length > 200) {
      this.db.alerts.length = 200;
    }
  }

  // ============================================================================
  // Stripe Payment & Webhook Verification (Server-Side Authoritative)
  // ============================================================================

  /**
   * Verifies Stripe-Signature HMAC-SHA256 header using constant-time comparison
   * and a 5-minute replay tolerance window.
   */
  verifyStripeWebhookSignature(
    rawBody: Buffer | string,
    signatureHeader: string | undefined,
    webhookSecret: string,
    nowEpochSec: number = Math.floor(Date.now() / 1000)
  ): boolean {
    if (!signatureHeader || !webhookSecret) return false;

    const parts = signatureHeader.split(',').map((p) => p.trim());
    let timestampStr = '';
    const v1Signatures: string[] = [];

    for (const part of parts) {
      const [key, val] = part.split('=');
      if (key === 't' && val) timestampStr = val;
      if (key === 'v1' && val) v1Signatures.push(val);
    }

    const timestamp = Number(timestampStr);
    if (!Number.isFinite(timestamp) || v1Signatures.length === 0) return false;
    if (Math.abs(nowEpochSec - timestamp) > 300) return false;

    const payloadText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
    const signedPayload = `${timestampStr}.${payloadText}`;
    const expectedSig = crypto
      .createHmac('sha256', webhookSecret)
      .update(signedPayload, 'utf8')
      .digest('hex');

    const expectedBuf = Buffer.from(expectedSig, 'hex');
    for (const sig of v1Signatures) {
      try {
        const sigBuf = Buffer.from(sig, 'hex');
        if (sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf)) {
          return true;
        }
      } catch {
        continue;
      }
    }
    return false;
  }

  /**
   * Creates a real Stripe Checkout Session on the backend.
   * Never fakes a checkout or activates a subscription without verified webhook confirmation.
   */
  async createCheckoutSession(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    params: {
      planId: SaasPlanId;
      appBaseUrl: string;
      trustedCountryCode?: string | null;
      regionHint?: string | null;
    }
  ): Promise<{ checkoutUrl: string; sessionId: string }> {
    const planId = normalizePlanId(params.planId);
    if (!isPaidPlan(planId)) {
      throw new SaasEnforcementError(
        'Free plan does not require payment checkout.',
        400,
        'INVALID_CHECKOUT_PLAN'
      );
    }

    const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim();
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!stripeSecretKey || !webhookSecret) {
      throw new SaasEnforcementError(
        'Online payment checkout requires STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET to be configured in server environment secrets. Subscriptions are never activated without verified backend payment webhooks.',
        503,
        'PAYMENT_PROVIDER_NOT_CONFIGURED'
      );
    }

    const plan = this.db.plans[planId];
    const user = await this.withLock(() => this.ensureUserRecordInternal(authUser));
    if (user.suspended) {
      throw new SaasEnforcementError('Suspended accounts cannot purchase subscriptions.', 403, 'ACCOUNT_SUSPENDED');
    }

    const dayPass = isDayPassPlan(planId);
    const regionalOffer = dayPass
      ? this.resolveSpecialOfferRegion({
          trustedCountryCode: params.trustedCountryCode,
          regionHint: params.regionHint,
        })
      : null;
    const effectivePriceUsd = regionalOffer ? regionalOffer.priceUsd : plan.monthlyPriceUsd;

    const envPriceKey = dayPass && regionalOffer
      ? `STRIPE_PRICE_DAY_PASS_${regionalOffer.region}`
      : `STRIPE_PRICE_${planId.toUpperCase()}`;
    const configuredPriceId =
      process.env[envPriceKey]?.trim() ||
      (dayPass ? process.env.STRIPE_PRICE_DAY_PASS?.trim() : undefined);

    const baseUrl = params.appBaseUrl.replace(/\/+$/, '');
    const form = new URLSearchParams();
    form.set('mode', dayPass ? 'payment' : 'subscription');
    form.set('success_url', `${baseUrl}/?checkout=success&plan=${planId}&session_id={CHECKOUT_SESSION_ID}`);
    form.set('cancel_url', `${baseUrl}/?checkout=canceled&plan=${planId}`);
    form.set('client_reference_id', user.uid);
    if (user.email) {
      form.set('customer_email', user.email);
    }
    form.set('metadata[uid]', user.uid);
    form.set('metadata[planId]', planId);
    if (dayPass && regionalOffer) {
      form.set('metadata[offerRegion]', regionalOffer.region);
      form.set('metadata[expectedPriceUsd]', String(effectivePriceUsd));
      form.set('payment_intent_data[metadata][uid]', user.uid);
      form.set('payment_intent_data[metadata][planId]', planId);
      form.set('payment_intent_data[metadata][offerRegion]', regionalOffer.region);
    } else {
      form.set('subscription_data[metadata][uid]', user.uid);
      form.set('subscription_data[metadata][planId]', planId);
    }

    if (configuredPriceId) {
      form.set('line_items[0][price]', configuredPriceId);
      form.set('line_items[0][quantity]', '1');
    } else {
      form.set('line_items[0][price_data][currency]', 'usd');
      form.set('line_items[0][price_data][unit_amount]', String(Math.round(effectivePriceUsd * 100)));
      if (!dayPass) {
        form.set('line_items[0][price_data][recurring][interval]', 'month');
      }
      form.set(
        'line_items[0][price_data][product_data][name]',
        dayPass && regionalOffer
          ? regionalOffer.region === 'IN'
            ? `Data Clean AI — India Special Offer ($${effectivePriceUsd}, Original $${PAY_PER_FILE_INDIA_ORIGINAL_PRICE_USD})`
            : `Data Clean AI — Pay Per File ($${effectivePriceUsd} · 1 File Access)`
          : `Data Clean AI — ${plan.name} Plan`
      );
      form.set(
        'line_items[0][price_data][product_data][description]',
        dayPass
          ? `Only 1 File Access (CSV, Excel & PDF Upload/Download) · ${plan.monthlyInputTokens.toLocaleString()} Input / ${plan.monthlyOutputTokens.toLocaleString()} Output Tokens`
          : `${plan.monthlyInputTokens.toLocaleString()} Input Tokens · ${plan.monthlyOutputTokens.toLocaleString()} Output Tokens · ${plan.dailyFileLimit} files/day`
      );
      form.set('line_items[0][quantity]', '1');
    }

    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeSecretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });

    const payload = (await response.json()) as {
      id?: string;
      url?: string;
      error?: { message?: string };
    };

    if (!response.ok || !payload.id || !payload.url) {
      throw new SaasEnforcementError(
        payload.error?.message || 'Unable to create Stripe Checkout session.',
        502,
        'PAYMENT_PROVIDER_ERROR'
      );
    }

    // Record pending payment attempt — subscription stays inactive until webhook confirms!
    await this.withLock(() => {
      this.db.payments.unshift({
        id: makeId('pay'),
        uid: user.uid,
        email: user.email,
        planId,
        planName: dayPass ? `Pay Per File ($${effectivePriceUsd}/file)` : plan.name,
        amountUsd: effectivePriceUsd,
        currency: 'USD',
        status: 'pending',
        eventType: 'checkout.session.created',
        provider: 'stripe',
        providerSessionId: payload.id || '',
        providerPaymentIntentId: '',
        webhookEventId: '',
        failureReason: '',
        createdAt: new Date().toISOString(),
      });
      this.persistToDisk();
    });

    return { checkoutUrl: payload.url, sessionId: payload.id };
  }

  /**
   * Resolves the authoritative regional pricing for single-file Pay Per File access (`IN` vs `GLOBAL`).
   * Trusted edge/CDN country headers always override client hints so users outside India
   * cannot spoof the India-only $6 Special Offer (Original $20). Non-India countries pay $15 (1 file access).
   */
  resolveSpecialOfferRegion(params: {
    trustedCountryCode?: string | null;
    regionHint?: string | null;
  }): {
    region: SpecialOfferRegion;
    priceUsd: number;
    originalPriceUsd: number | null;
    countryCode: string | null;
  } {
    const trusted = (params.trustedCountryCode || '').trim().toUpperCase();
    if (trusted && /^[A-Z]{2}$/.test(trusted) && trusted !== 'XX' && trusted !== 'T1') {
      const isIndia = trusted === 'IN';
      return {
        region: isIndia ? 'IN' : 'GLOBAL',
        priceUsd: isIndia ? PAY_PER_FILE_INDIA_PRICE_USD : PAY_PER_FILE_GLOBAL_PRICE_USD,
        originalPriceUsd: isIndia ? PAY_PER_FILE_INDIA_ORIGINAL_PRICE_USD : null,
        countryCode: trusted,
      };
    }

    const hint = (params.regionHint || '').trim().toUpperCase();
    const isIndia = hint === 'IN' || hint === 'INDIA';
    return {
      region: isIndia ? 'IN' : 'GLOBAL',
      priceUsd: isIndia ? PAY_PER_FILE_INDIA_PRICE_USD : PAY_PER_FILE_GLOBAL_PRICE_USD,
      originalPriceUsd: isIndia ? PAY_PER_FILE_INDIA_ORIGINAL_PRICE_USD : null,
      countryCode: isIndia ? 'IN' : null,
    };
  }

  /**
   * Processes a cryptographically verified Stripe webhook event with idempotency protection.
   * Handles: Payment Success, Payment Failed, Subscription Renewal, Cancellation, Expiration, Upgrade/Downgrade.
   */
  async processVerifiedStripeEvent(
    event: {
      id: string;
      type: string;
      data?: { object?: Record<string, unknown> };
    },
    now: Date = new Date()
  ): Promise<{ processed: boolean; duplicate?: boolean; action?: string }> {
    return this.withLock(() => {
      if (!event?.id || !event?.type) {
        throw new SaasEnforcementError('Invalid webhook event payload.', 400, 'INVALID_WEBHOOK');
      }

      // Prevent duplicate webhook processing
      if (this.db.processedWebhookEvents[event.id]) {
        return { processed: true, duplicate: true };
      }

      const obj = (event.data?.object || {}) as Record<string, unknown>;
      const metadata = ((obj.metadata as Record<string, string> | undefined) || {}) as Record<
        string,
        string
      >;
      const subscriptionDetailsMeta =
        ((obj.subscription_details as { metadata?: Record<string, string> } | undefined)
          ?.metadata) || {};

      const nowIso = now.toISOString();
      const customerId = typeof obj.customer === 'string' ? obj.customer : '';
      const subscriptionId =
        typeof obj.subscription === 'string'
          ? obj.subscription
          : typeof obj.id === 'string' && event.type.startsWith('customer.subscription.')
            ? obj.id
            : '';

      const resolveTargetUser = (): StoredUser | null => {
        const uidCandidate =
          metadata.uid ||
          subscriptionDetailsMeta.uid ||
          (typeof obj.client_reference_id === 'string' ? obj.client_reference_id : '');
        if (uidCandidate && this.db.users[uidCandidate]) {
          return this.db.users[uidCandidate];
        }
        if (subscriptionId) {
          const bySub = Object.values(this.db.users).find(
            (u) => u.stripeSubscriptionId === subscriptionId
          );
          if (bySub) return bySub;
        }
        if (customerId) {
          const byCust = Object.values(this.db.users).find((u) => u.stripeCustomerId === customerId);
          if (byCust) return byCust;
        }
        const emailCandidate =
          typeof obj.customer_email === 'string'
            ? obj.customer_email
            : typeof (obj.customer_details as { email?: string } | undefined)?.email === 'string'
              ? (obj.customer_details as { email?: string }).email
              : '';
        if (emailCandidate) {
          const norm = emailCandidate.trim().toLowerCase();
          const byEmail = Object.values(this.db.users).find((u) => u.email === norm);
          if (byEmail) return byEmail;
        }
        if (uidCandidate) {
          return this.ensureUserRecordInternal({
            uid: uidCandidate,
            email: emailCandidate || undefined,
          }, now);
        }
        return null;
      };

      const targetUser = resolveTargetUser();
      let actionSummary = 'ignored';

      if (targetUser) {
        const isPayPerFileWebhook =
          metadata.paymentType === 'pay_per_file' && typeof metadata.jobId === 'string' && metadata.jobId.trim().length > 0;

        if (isPayPerFileWebhook) {
          const job = this.db.payPerFileJobs[metadata.jobId.trim()];
          if (job && job.uid === targetUser.uid) {
            const expectedPriceUsd =
              job.priceUsd ||
              (metadata.offerRegion === 'IN' ? PAY_PER_FILE_INDIA_PRICE_USD : PAY_PER_FILE_GLOBAL_PRICE_USD);
            if (event.type === 'checkout.session.completed') {
              const paymentStatus = String(obj.payment_status || '');
              const amountTotalCents =
                typeof obj.amount_total === 'number' ? obj.amount_total : expectedPriceUsd * 100;
              const amountUsd = Number((amountTotalCents / 100).toFixed(2));
              if (paymentStatus === 'paid' && amountTotalCents >= expectedPriceUsd * 100) {
                if (job.paymentStatus === 'paid') {
                  actionSummary = `duplicate_pay_per_file_${job.id}`;
                } else {
                  job.paymentStatus = 'paid';
                  if (job.processingStatus === 'locked' || job.processingStatus === 'failed') {
                    job.processingStatus = 'unlocked';
                  }
                  job.paidAt = nowIso;
                  job.webhookEventId = event.id;
                  if (typeof obj.id === 'string' && obj.id) {
                    job.stripeSessionId = obj.id;
                  }
                  if (typeof obj.payment_intent === 'string' && obj.payment_intent) {
                    job.stripePaymentIntentId = obj.payment_intent;
                  }
                  job.lastError = '';
                  job.updatedAt = nowIso;

                  this.db.payments.unshift({
                    id: makeId('pay'),
                    uid: targetUser.uid,
                    email: targetUser.email,
                    planId: 'day_pass',
                    planName: `Pay Per File ($${expectedPriceUsd}/file)`,
                    amountUsd,
                    currency: String(obj.currency || 'usd').toUpperCase(),
                    status: 'succeeded',
                    eventType: event.type,
                    jobId: job.id,
                    fileName: job.fileName,
                    provider: 'stripe',
                    providerSessionId: typeof obj.id === 'string' ? obj.id : job.stripeSessionId,
                    providerPaymentIntentId:
                      typeof obj.payment_intent === 'string' ? obj.payment_intent : '',
                    webhookEventId: event.id,
                    failureReason: '',
                    createdAt: nowIso,
                  });
                  actionSummary = `unlocked_pay_per_file_${job.id}`;
                }
              }
            } else if (
              event.type === 'checkout.session.expired' ||
              event.type === 'payment_intent.payment_failed'
            ) {
              if (job.paymentStatus !== 'paid') {
                job.paymentStatus = 'failed';
                job.processingStatus = 'locked';
                job.lastError = 'Payment did not complete. File processing remains locked.';
                job.updatedAt = nowIso;
                this.db.payments.unshift({
                  id: makeId('pay'),
                  uid: targetUser.uid,
                  email: targetUser.email,
                  planId: 'day_pass',
                  planName: `Pay Per File ($${expectedPriceUsd}/file)`,
                  amountUsd: expectedPriceUsd,
                  currency: String(obj.currency || 'usd').toUpperCase(),
                  status: 'failed',
                  eventType: event.type,
                  jobId: job.id,
                  fileName: job.fileName,
                  provider: 'stripe',
                  providerSessionId: typeof obj.id === 'string' ? obj.id : job.stripeSessionId,
                  providerPaymentIntentId:
                    typeof obj.payment_intent === 'string' ? obj.payment_intent : '',
                  webhookEventId: event.id,
                  failureReason: `One-time $${expectedPriceUsd} payment failed or expired.`,
                  createdAt: nowIso,
                });
                actionSummary = `failed_pay_per_file_${job.id}`;
              }
            }
          }
        } else if (event.type === 'checkout.session.completed') {
          const paymentStatus = String(obj.payment_status || '');
          const planId = normalizePlanId(metadata.planId);
          const dayPass = isDayPassPlan(planId);
          const offerRegion: SpecialOfferRegion | null =
            metadata.offerRegion === 'IN' ? 'IN' : metadata.offerRegion === 'GLOBAL' ? 'GLOBAL' : null;
          const expectedPlanPriceUsd =
            dayPass && offerRegion
              ? offerRegion === 'IN'
                ? PAY_PER_FILE_INDIA_PRICE_USD
                : PAY_PER_FILE_GLOBAL_PRICE_USD
              : this.db.plans[planId].monthlyPriceUsd;
          const amountTotalCents =
            typeof obj.amount_total === 'number'
              ? obj.amount_total
              : expectedPlanPriceUsd * 100;
          const hasValidAmount = amountTotalCents >= expectedPlanPriceUsd * 100;

          if (paymentStatus === 'paid' && isPaidPlan(planId) && hasValidAmount) {
            const plan = this.db.plans[planId];
            const amountUsd = Number((amountTotalCents / 100).toFixed(2));
            const periodEnd = new Date(
              now.getTime() + (dayPass ? ONE_DAY_MS : THIRTY_DAYS_MS)
            ).toISOString();

            targetUser.planId = planId;
            targetUser.subscriptionStatus = 'active';
            targetUser.cancelAtPeriodEnd = dayPass;
            targetUser.billingCycleStart = nowIso;
            targetUser.billingCycleEnd = periodEnd;
            targetUser.monthlyInputTokensUsed = 0;
            targetUser.monthlyOutputTokensUsed = 0;
            targetUser.monthlyAiCostUsd = 0;
            targetUser.dailyUsageDateKey = getKolkataDateKey(now);
            targetUser.dailyFilesUsed = 0;
            if (customerId) targetUser.stripeCustomerId = customerId;
            if (subscriptionId) targetUser.stripeSubscriptionId = subscriptionId;
            targetUser.updatedAt = nowIso;

            const recordedPlanPriceUsd = dayPass ? amountUsd : plan.monthlyPriceUsd;
            const recordedPlanName = dayPass
              ? `Pay Per File ($${recordedPlanPriceUsd}/file)`
              : plan.name;

            this.db.subscriptions[targetUser.uid] = {
              id: this.db.subscriptions[targetUser.uid]?.id || makeId('sub'),
              uid: targetUser.uid,
              email: targetUser.email,
              planId,
              status: 'active',
              monthlyPriceUsd: recordedPlanPriceUsd,
              provider: 'stripe',
              providerCustomerId: customerId || targetUser.stripeCustomerId,
              providerSubscriptionId: subscriptionId || targetUser.stripeSubscriptionId,
              currentPeriodStart: nowIso,
              currentPeriodEnd: periodEnd,
              cancelAtPeriodEnd: dayPass,
              createdAt: this.db.subscriptions[targetUser.uid]?.createdAt || nowIso,
              updatedAt: nowIso,
            };

            this.db.payments.unshift({
              id: makeId('pay'),
              uid: targetUser.uid,
              email: targetUser.email,
              planId,
              planName: recordedPlanName,
              amountUsd,
              currency: String(obj.currency || 'usd').toUpperCase(),
              status: 'succeeded',
              eventType: event.type,
              provider: 'stripe',
              providerSessionId: typeof obj.id === 'string' ? obj.id : '',
              providerPaymentIntentId:
                typeof obj.payment_intent === 'string' ? obj.payment_intent : '',
              webhookEventId: event.id,
              failureReason: '',
              createdAt: nowIso,
            });
            actionSummary = `activated_${planId}`;
          }
        } else if (event.type === 'invoice.payment_succeeded') {
          const planId = normalizePlanId(
            metadata.planId || subscriptionDetailsMeta.planId || targetUser.planId
          );
          const plan = this.db.plans[planId];
          const amountPaid =
            typeof obj.amount_paid === 'number'
              ? Number((obj.amount_paid / 100).toFixed(2))
              : plan.monthlyPriceUsd;
          const periodEndUnix =
            typeof obj.period_end === 'number' ? obj.period_end * 1000 : now.getTime() + THIRTY_DAYS_MS;
          const periodEnd = new Date(
            periodEndUnix > now.getTime() ? periodEndUnix : now.getTime() + THIRTY_DAYS_MS
          ).toISOString();

          targetUser.planId = planId;
          targetUser.subscriptionStatus = 'active';
          targetUser.billingCycleStart = nowIso;
          targetUser.billingCycleEnd = periodEnd;
          targetUser.monthlyInputTokensUsed = 0;
          targetUser.monthlyOutputTokensUsed = 0;
          targetUser.monthlyAiCostUsd = 0;
          targetUser.updatedAt = nowIso;

          const sub = this.db.subscriptions[targetUser.uid];
          if (sub) {
            sub.planId = planId;
            sub.status = 'active';
            sub.currentPeriodStart = nowIso;
            sub.currentPeriodEnd = periodEnd;
            sub.updatedAt = nowIso;
          }

          this.db.payments.unshift({
            id: makeId('pay'),
            uid: targetUser.uid,
            email: targetUser.email,
            planId,
            planName: plan.name,
            amountUsd: amountPaid,
            currency: String(obj.currency || 'usd').toUpperCase(),
            status: 'succeeded',
            eventType: event.type,
            provider: 'stripe',
            providerSessionId: '',
            providerPaymentIntentId:
              typeof obj.payment_intent === 'string' ? obj.payment_intent : '',
            webhookEventId: event.id,
            failureReason: '',
            createdAt: nowIso,
          });
          actionSummary = `renewed_${planId}`;
        } else if (event.type === 'invoice.payment_failed') {
          const planId = normalizePlanId(
            metadata.planId || subscriptionDetailsMeta.planId || targetUser.planId
          );
          const plan = this.db.plans[planId];
          const amountDue =
            typeof obj.amount_due === 'number'
              ? Number((obj.amount_due / 100).toFixed(2))
              : plan.monthlyPriceUsd;

          targetUser.subscriptionStatus = 'past_due';
          targetUser.updatedAt = nowIso;

          const sub = this.db.subscriptions[targetUser.uid];
          if (sub) {
            sub.status = 'past_due';
            sub.updatedAt = nowIso;
          }

          this.db.payments.unshift({
            id: makeId('pay'),
            uid: targetUser.uid,
            email: targetUser.email,
            planId,
            planName: plan.name,
            amountUsd: amountDue,
            currency: String(obj.currency || 'usd').toUpperCase(),
            status: 'failed',
            eventType: event.type,
            provider: 'stripe',
            providerSessionId: '',
            providerPaymentIntentId:
              typeof obj.payment_intent === 'string' ? obj.payment_intent : '',
            webhookEventId: event.id,
            failureReason:
              typeof obj.last_finalization_error === 'string'
                ? obj.last_finalization_error
                : 'Payment charge failed during billing cycle.',
            createdAt: nowIso,
          });
          actionSummary = 'payment_failed';
        } else if (event.type === 'customer.subscription.updated') {
          const nextPlanId = normalizePlanId(metadata.planId || targetUser.planId);
          const rawStatus = String(obj.status || 'active');
          const mappedStatus: SubscriptionStatus =
            rawStatus === 'active' || rawStatus === 'trialing'
              ? 'active'
              : rawStatus === 'past_due' || rawStatus === 'unpaid'
                ? 'past_due'
                : rawStatus === 'canceled'
                  ? 'canceled'
                  : 'incomplete';
          const cancelAtPeriodEnd = Boolean(obj.cancel_at_period_end);

          targetUser.planId = nextPlanId;
          targetUser.subscriptionStatus = mappedStatus;
          targetUser.cancelAtPeriodEnd = cancelAtPeriodEnd;
          if (typeof obj.current_period_end === 'number') {
            targetUser.billingCycleEnd = new Date(obj.current_period_end * 1000).toISOString();
          }
          targetUser.updatedAt = nowIso;

          const sub = this.db.subscriptions[targetUser.uid];
          if (sub) {
            sub.planId = nextPlanId;
            sub.status = mappedStatus;
            sub.monthlyPriceUsd = this.db.plans[nextPlanId].monthlyPriceUsd;
            sub.cancelAtPeriodEnd = cancelAtPeriodEnd;
            sub.currentPeriodEnd = targetUser.billingCycleEnd;
            sub.updatedAt = nowIso;
          }
          actionSummary = `subscription_updated_${nextPlanId}_${mappedStatus}`;
        } else if (event.type === 'customer.subscription.deleted') {
          targetUser.planId = 'free';
          targetUser.subscriptionStatus = 'expired';
          targetUser.cancelAtPeriodEnd = false;
          targetUser.stripeSubscriptionId = '';
          targetUser.updatedAt = nowIso;

          const sub = this.db.subscriptions[targetUser.uid];
          if (sub) {
            sub.planId = 'free';
            sub.status = 'expired';
            sub.monthlyPriceUsd = 0;
            sub.cancelAtPeriodEnd = false;
            sub.updatedAt = nowIso;
          }
          actionSummary = 'subscription_expired_downgraded_free';
        }
      }

      this.db.processedWebhookEvents[event.id] = nowIso;
      if (this.db.payments.length > 500) {
        this.db.payments.length = 500;
      }
      this.persistToDisk();

      return { processed: true, action: actionSummary };
    });
  }

  // ============================================================================
  // ONE-TIME PAYMENT PER FILE & SINGLE-JOB PROCESSING ENGINE
  // India Special Offer: $6 (Original $20) | Other Countries: $15 (1 file access)
  // Strictly server-verified: 1 successful payment = 1 specific file job.
  // Never auto-renews; never trusts client success without server/webhook proof.
  // ============================================================================

  private toPayPerFileSummaryInternal(job: StoredPayPerFileJob): PayPerFileJobSummary {
    return {
      id: job.id,
      uid: job.uid,
      fileName: job.fileName,
      fileType: job.fileType,
      fileSize: job.fileSize,
      priceUsd: job.priceUsd,
      region: job.region,
      currency: job.currency,
      paymentStatus: job.paymentStatus,
      processingStatus: job.processingStatus,
      originalRowCount: job.originalRows.length,
      originalColumnCount: job.originalColumns.length,
      cleanedRowCount: job.cleanedRows.length,
      issuesFixed:
        job.stats.duplicatesRemoved + job.stats.fieldsNormalized + job.stats.missingFlagged,
      qualityScoreBefore: job.qualityScoreBefore,
      qualityScoreAfter: job.qualityScoreAfter,
      cleaningSummary: job.cleaningSummary,
      linkedProjectId: job.linkedProjectId,
      paidAt: job.paidAt,
      processedAt: job.processedAt,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }

  private toPayPerFileDetailInternal(job: StoredPayPerFileJob): PayPerFileJobDetail {
    return {
      ...this.toPayPerFileSummaryInternal(job),
      originalColumns: [...job.originalColumns],
      originalRows: job.originalRows.map((r) => ({ ...r })),
      cleanedColumns: [...job.cleanedColumns],
      cleanedRows: job.cleanedRows.map((r) => ({ ...r })),
      analysisInsights: [...job.analysisInsights],
      changes: job.changes.map((c) => ({ ...c })),
      stats: { ...job.stats },
      lastError: job.lastError,
    };
  }

  async createPayPerFileJob(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    input: {
      fileName: string;
      fileType: 'csv' | 'xlsx' | 'pdf';
      fileSize: number;
      columns: string[];
      rows: Record<string, string>[];
      rawCsvText: string;
      qualityScoreBefore: number;
      trustedCountryCode?: string | null;
      regionHint?: string | null;
    },
    now: Date = new Date()
  ): Promise<PayPerFileJobDetail> {
    return this.withLock(() => {
      const user = this.ensureUserRecordInternal(authUser, now);
      if (user.suspended) {
        throw new SaasEnforcementError(
          'Your account has been suspended by an administrator. Please contact support.',
          403,
          'ACCOUNT_SUSPENDED'
        );
      }

      if (!input.columns.length || !input.rows.length) {
        throw new SaasEnforcementError(
          'The uploaded file does not contain readable tabular rows. Please upload a valid PDF, CSV, or Excel spreadsheet.',
          400,
          'EMPTY_SPREADSHEET'
        );
      }

      const resolvedOffer = this.resolveSpecialOfferRegion({
        trustedCountryCode: input.trustedCountryCode,
        regionHint: input.regionHint,
      });

      const nowIso = now.toISOString();
      const job: StoredPayPerFileJob = {
        id: makeId('ppf'),
        uid: user.uid,
        email: user.email,
        fileName: input.fileName.slice(0, 200),
        fileType: input.fileType,
        fileSize: Math.max(0, Math.floor(input.fileSize)),
        priceUsd: resolvedOffer.priceUsd,
        region: resolvedOffer.region,
        currency: 'USD',
        paymentStatus: 'unpaid',
        processingStatus: 'locked',
        creditConsumed: false,
        stripeSessionId: '',
        stripePaymentIntentId: '',
        webhookEventId: '',
        rawCsvText: input.rawCsvText.slice(0, 180_000),
        originalColumns: input.columns.slice(0, 40),
        originalRows: input.rows.slice(0, 300),
        cleanedColumns: [],
        cleanedRows: [],
        cleaningSummary: '',
        analysisInsights: [],
        changes: [],
        stats: {
          originalRows: input.rows.length,
          cleanedRows: 0,
          duplicatesRemoved: 0,
          fieldsNormalized: 0,
          missingFlagged: 0,
        },
        qualityScoreBefore: Math.max(0, Math.min(100, Math.round(input.qualityScoreBefore))),
        qualityScoreAfter: 0,
        linkedProjectId: '',
        lastError: '',
        paidAt: null,
        processedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      this.db.payPerFileJobs[job.id] = job;

      // Cap total stored jobs at 300 oldest-evicted for bounded memory & disk safety
      const allJobs = Object.values(this.db.payPerFileJobs);
      if (allJobs.length > 300) {
        allJobs
          .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
          .slice(0, allJobs.length - 300)
          .forEach((oldJob) => {
            delete this.db.payPerFileJobs[oldJob.id];
          });
      }

      this.persistToDisk();
      return this.toPayPerFileDetailInternal(job);
    });
  }

  async listUserPayPerFileJobs(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean }
  ): Promise<PayPerFileJobSummary[]> {
    return this.withLock(() => {
      return Object.values(this.db.payPerFileJobs)
        .filter((j) => j.uid === authUser.uid)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, 50)
        .map((j) => this.toPayPerFileSummaryInternal(j));
    });
  }

  async getUserPayPerFileJob(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    jobId: string
  ): Promise<PayPerFileJobDetail> {
    return this.withLock(() => {
      const job = this.db.payPerFileJobs[jobId];
      if (!job) {
        throw new SaasEnforcementError('File processing job not found.', 404, 'JOB_NOT_FOUND');
      }
      if (job.uid !== authUser.uid) {
        throw new SaasEnforcementError(
          'You are not authorized to access this file job.',
          403,
          'JOB_FORBIDDEN'
        );
      }
      return this.toPayPerFileDetailInternal(job);
    });
  }

  /**
   * Creates a one-time Stripe Checkout Session strictly bound to one user + one file job
   * ($6 India Special Offer / $15 Other Countries — only 1 file access).
   * Never recurring; never auto-charges; never fakes payment when Stripe secrets are missing.
   */
  async createPayPerFileCheckoutSession(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    params: {
      jobId: string;
      appBaseUrl: string;
      trustedCountryCode?: string | null;
      regionHint?: string | null;
    }
  ): Promise<{ checkoutUrl: string; sessionId: string; jobId: string; priceUsd: number; region: SpecialOfferRegion }> {
    const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim();
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!stripeSecretKey || !webhookSecret) {
      throw new SaasEnforcementError(
        'Stripe payment gateway is not configured yet. Please add STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in server environment secrets so one-time per-file payments can be securely verified via Stripe Checkout and webhooks.',
        503,
        'PAYMENT_PROVIDER_NOT_CONFIGURED'
      );
    }

    const { user, job, effectivePriceUsd, effectiveRegion } = await this.withLock(() => {
      const u = this.ensureUserRecordInternal(authUser);
      if (u.suspended) {
        throw new SaasEnforcementError(
          'Suspended accounts cannot purchase file processing.',
          403,
          'ACCOUNT_SUSPENDED'
        );
      }
      const j = this.db.payPerFileJobs[params.jobId];
      if (!j) {
        throw new SaasEnforcementError('Uploaded file job not found.', 404, 'JOB_NOT_FOUND');
      }
      if (j.uid !== u.uid) {
        throw new SaasEnforcementError(
          'You are not authorized to pay for this file job.',
          403,
          'JOB_FORBIDDEN'
        );
      }
      if (j.paymentStatus === 'paid') {
        throw new SaasEnforcementError(
          'This file has already been paid for. Duplicate payment is prevented.',
          409,
          'JOB_ALREADY_PAID'
        );
      }

      const resolvedAtCheckout = this.resolveSpecialOfferRegion({
        trustedCountryCode: params.trustedCountryCode,
        regionHint: params.regionHint ?? j.region ?? 'GLOBAL',
      });
      const priceUsd = params.trustedCountryCode
        ? resolvedAtCheckout.priceUsd
        : (j.priceUsd || resolvedAtCheckout.priceUsd);
      const region: SpecialOfferRegion = params.trustedCountryCode
        ? resolvedAtCheckout.region
        : (j.region || resolvedAtCheckout.region);
      j.priceUsd = priceUsd;
      j.region = region;
      this.persistToDisk();

      return { user: u, job: j, effectivePriceUsd: priceUsd, effectiveRegion: region };
    });

    const baseUrl = params.appBaseUrl.replace(/\/+$/, '');
    const form = new URLSearchParams();
    form.set('mode', 'payment');
    form.set(
      'success_url',
      `${baseUrl}/?checkout=success&pay_per_file_job=${encodeURIComponent(job.id)}&session_id={CHECKOUT_SESSION_ID}`
    );
    form.set(
      'cancel_url',
      `${baseUrl}/?checkout=canceled&pay_per_file_job=${encodeURIComponent(job.id)}`
    );
    form.set('client_reference_id', user.uid);
    if (user.email) {
      form.set('customer_email', user.email);
    }
    form.set('metadata[uid]', user.uid);
    form.set('metadata[paymentType]', 'pay_per_file');
    form.set('metadata[jobId]', job.id);
    form.set('metadata[planId]', 'day_pass');
    form.set('metadata[offerRegion]', effectiveRegion);
    form.set('metadata[expectedPriceUsd]', String(effectivePriceUsd));
    form.set('payment_intent_data[metadata][uid]', user.uid);
    form.set('payment_intent_data[metadata][paymentType]', 'pay_per_file');
    form.set('payment_intent_data[metadata][jobId]', job.id);
    form.set('payment_intent_data[metadata][offerRegion]', effectiveRegion);

    form.set('line_items[0][price_data][currency]', 'usd');
    form.set('line_items[0][price_data][unit_amount]', String(effectivePriceUsd * 100));
    form.set(
      'line_items[0][price_data][product_data][name]',
      effectiveRegion === 'IN'
        ? `DataClean AI — India Special Offer One-Time File ($${effectivePriceUsd}, Original $${PAY_PER_FILE_INDIA_ORIGINAL_PRICE_USD})`
        : `DataClean AI — One-Time Single File Processing ($${effectivePriceUsd})`
    );
    form.set(
      'line_items[0][price_data][product_data][description]',
      `Pay once, process 1 file only (${job.fileName.slice(0, 80)}). CSV, Excel & PDF download supported.`
    );
    form.set('line_items[0][quantity]', '1');

    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeSecretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });

    const payload = (await response.json()) as {
      id?: string;
      url?: string;
      error?: { message?: string };
    };

    if (!response.ok || !payload.id || !payload.url) {
      throw new SaasEnforcementError(
        payload.error?.message || `Unable to start $${effectivePriceUsd} Stripe Checkout session.`,
        502,
        'PAYMENT_PROVIDER_ERROR'
      );
    }

    await this.withLock(() => {
      const liveJob = this.db.payPerFileJobs[job.id];
      if (liveJob && liveJob.paymentStatus !== 'paid') {
        liveJob.stripeSessionId = payload.id || '';
        liveJob.paymentStatus = 'pending';
        liveJob.lastError = '';
        liveJob.updatedAt = new Date().toISOString();
      }
      this.db.payments.unshift({
        id: makeId('pay'),
        uid: user.uid,
        email: user.email,
        planId: 'day_pass',
        planName: `Pay Per File ($${effectivePriceUsd}/file)`,
        amountUsd: effectivePriceUsd,
        currency: 'USD',
        status: 'pending',
        eventType: 'checkout.session.created',
        jobId: job.id,
        fileName: job.fileName,
        provider: 'stripe',
        providerSessionId: payload.id || '',
        providerPaymentIntentId: '',
        webhookEventId: '',
        failureReason: '',
        createdAt: new Date().toISOString(),
      });
      this.persistToDisk();
    });

    return {
      checkoutUrl: payload.url,
      sessionId: payload.id,
      jobId: job.id,
      priceUsd: effectivePriceUsd,
      region: effectiveRegion,
    };
  }

  /**
   * Server-side verification of a Pay-Per-File Checkout session.
   * NEVER trusts frontend query parameters alone — checks persisted webhook state
   * or queries Stripe API directly using the server's STRIPE_SECRET_KEY.
   */
  async verifyPayPerFilePaymentOnServer(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    jobId: string,
    now: Date = new Date()
  ): Promise<PayPerFileJobDetail> {
    const jobSnapshot = await this.getUserPayPerFileJob(authUser, jobId);
    if (jobSnapshot.paymentStatus === 'paid') {
      return jobSnapshot;
    }

    const storedJob = await this.withLock(() => this.db.payPerFileJobs[jobId]);
    const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim();
    if (!storedJob || !storedJob.stripeSessionId || !stripeSecretKey) {
      return jobSnapshot;
    }

    const resp = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(storedJob.stripeSessionId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${stripeSecretKey}`,
        },
      }
    );

    if (!resp.ok) {
      return jobSnapshot;
    }

    const session = (await resp.json()) as {
      id?: string;
      mode?: string;
      status?: string;
      payment_status?: string;
      amount_total?: number;
      currency?: string;
      payment_intent?: string;
      metadata?: Record<string, string>;
    };

    const metaUid = session.metadata?.uid;
    const metaJobId = session.metadata?.jobId;
    const metaType = session.metadata?.paymentType;
    const expectedPriceUsd = storedJob.priceUsd || PAY_PER_FILE_INDIA_PRICE_USD;

    if (
      session.mode === 'payment' &&
      session.payment_status === 'paid' &&
      (session.amount_total ?? 0) >= expectedPriceUsd * 100 &&
      metaType === 'pay_per_file' &&
      metaUid === authUser.uid &&
      metaJobId === jobId
    ) {
      await this.processVerifiedStripeEvent(
        {
          id: `verify_session_${session.id || storedJob.stripeSessionId}`,
          type: 'checkout.session.completed',
          data: {
            object: {
              id: session.id || storedJob.stripeSessionId,
              payment_status: 'paid',
              amount_total: session.amount_total ?? expectedPriceUsd * 100,
              currency: session.currency || 'usd',
              payment_intent: session.payment_intent || '',
              metadata: {
                uid: authUser.uid,
                jobId,
                paymentType: 'pay_per_file',
                planId: 'day_pass',
                offerRegion: storedJob.region || 'GLOBAL',
              },
            },
          },
        },
        now
      );
    } else if (session.status === 'expired') {
      await this.processVerifiedStripeEvent(
        {
          id: `verify_expired_${session.id || storedJob.stripeSessionId}`,
          type: 'checkout.session.expired',
          data: {
            object: {
              id: session.id || storedJob.stripeSessionId,
              currency: session.currency || 'usd',
              metadata: {
                uid: authUser.uid,
                jobId,
                paymentType: 'pay_per_file',
                planId: 'day_pass',
                offerRegion: storedJob.region || 'GLOBAL',
              },
            },
          },
        },
        now
      );
    }

    return this.getUserPayPerFileJob(authUser, jobId);
  }

  /**
   * Atomically claims a PAID one-time file job for its single processing execution.
   * Strictly blocks unpaid/failed jobs (402) and unauthorized callers (403).
   * Prevents a single file from consuming multiple payment credits.
   */
  async claimPayPerFileJobForProcessing(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    jobId: string,
    now: Date = new Date()
  ): Promise<{
    alreadyCompleted: boolean;
    job: PayPerFileJobDetail;
    rawCsvText: string;
  }> {
    return this.withLock(() => {
      const user = this.ensureUserRecordInternal(authUser, now);
      if (user.suspended) {
        throw new SaasEnforcementError(
          'Your account has been suspended by an administrator. Please contact support.',
          403,
          'ACCOUNT_SUSPENDED'
        );
      }

      const job = this.db.payPerFileJobs[jobId];
      if (!job) {
        throw new SaasEnforcementError('File processing job not found.', 404, 'JOB_NOT_FOUND');
      }
      if (job.uid !== user.uid) {
        throw new SaasEnforcementError(
          'You are not authorized to process this file job.',
          403,
          'JOB_FORBIDDEN'
        );
      }
      if (job.paymentStatus !== 'paid') {
        throw new SaasEnforcementError(
          `Payment verification is required ($${job.priceUsd} USD one-time) before processing this file.`,
          402,
          'PAYMENT_REQUIRED'
        );
      }
      if (job.processingStatus === 'completed') {
        return {
          alreadyCompleted: true,
          job: this.toPayPerFileDetailInternal(job),
          rawCsvText: job.rawCsvText,
        };
      }
      if (job.processingStatus === 'processing') {
        throw new SaasEnforcementError(
          'This file is already being processed. Please wait a moment.',
          409,
          'JOB_ALREADY_PROCESSING'
        );
      }
      if (job.processingStatus !== 'unlocked' || job.creditConsumed) {
        throw new SaasEnforcementError(
          `This one-time payment credit has already been used. Pay $${job.priceUsd} again to process a new file.`,
          402,
          'PAYMENT_CREDIT_CONSUMED'
        );
      }

      job.processingStatus = 'processing';
      job.creditConsumed = true;
      job.lastError = '';
      job.updatedAt = now.toISOString();
      this.persistToDisk();

      return {
        alreadyCompleted: false,
        job: this.toPayPerFileDetailInternal(job),
        rawCsvText: job.rawCsvText,
      };
    });
  }

  async completePayPerFileJob(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    jobId: string,
    result: {
      cleanedColumns: string[];
      cleanedRows: Record<string, string>[];
      cleaningSummary: string;
      analysisInsights: string[];
      changes: PayPerFileChangeItem[];
      stats: {
        originalRows: number;
        cleanedRows: number;
        duplicatesRemoved: number;
        fieldsNormalized: number;
        missingFlagged: number;
      };
      qualityScoreBefore: number;
      qualityScoreAfter: number;
    },
    now: Date = new Date()
  ): Promise<PayPerFileJobDetail> {
    return this.withLock(() => {
      const user = this.ensureUserRecordInternal(authUser, now);
      const job = this.db.payPerFileJobs[jobId];
      if (!job || job.uid !== user.uid) {
        throw new SaasEnforcementError('File processing job not found.', 404, 'JOB_NOT_FOUND');
      }

      const nowIso = now.toISOString();
      job.cleanedColumns = result.cleanedColumns.slice(0, 40);
      job.cleanedRows = result.cleanedRows.slice(0, 300);
      job.cleaningSummary = result.cleaningSummary.slice(0, 1500);
      job.analysisInsights = result.analysisInsights.slice(0, 10);
      job.changes = result.changes.slice(0, 40);
      job.stats = { ...result.stats };
      job.qualityScoreBefore = Math.max(0, Math.min(100, Math.round(result.qualityScoreBefore)));
      job.qualityScoreAfter = Math.max(0, Math.min(100, Math.round(result.qualityScoreAfter)));
      job.processingStatus = 'completed';
      job.processedAt = nowIso;
      job.lastError = '';
      job.updatedAt = nowIso;

      // Count processed file toward user stats & referral 2-file qualification
      user.totalFilesProcessed += 1;
      user.updatedAt = nowIso;
      this.maybeGrantReferralBonusInternal(user, now);

      this.db.usageRecords.unshift({
        id: makeId('usg'),
        uid: user.uid,
        email: user.email,
        planId: 'day_pass',
        action: 'ai_clean',
        fileName: job.fileName,
        fileType: job.fileType,
        status: 'completed',
        model: 'pay_per_file_cleaner',
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        createdAt: nowIso,
      });
      if (this.db.usageRecords.length > 500) {
        this.db.usageRecords.length = 500;
      }

      this.persistToDisk();
      return this.toPayPerFileDetailInternal(job);
    });
  }

  async failPayPerFileJob(
    authUser: { uid: string },
    jobId: string,
    errorMessage: string
  ): Promise<void> {
    await this.withLock(() => {
      const job = this.db.payPerFileJobs[jobId];
      if (job && job.uid === authUser.uid && job.processingStatus === 'processing') {
        // Restore unlock so a paid customer can retry after a transient server error
        job.processingStatus = 'unlocked';
        job.creditConsumed = false;
        job.lastError = errorMessage.slice(0, 300);
        job.updatedAt = new Date().toISOString();
        this.persistToDisk();
      }
    });
  }

  /**
   * Authorizes processed file download ONLY for the authenticated owner of a paid, completed job.
   */
  async getAuthorizedPayPerFileDownload(
    authUser: { uid: string },
    jobId: string
  ): Promise<{
    fileName: string;
    fileType: 'csv' | 'xlsx' | 'pdf';
    cleaningSummary: string;
    analysisInsights: string[];
    qualityScoreBefore: number;
    qualityScoreAfter: number;
    stats: StoredPayPerFileJob['stats'];
    cleanedColumns: string[];
    cleanedRows: Record<string, string>[];
  }> {
    return this.withLock(() => {
      const job = this.db.payPerFileJobs[jobId];
      if (!job) {
        throw new SaasEnforcementError('File processing job not found.', 404, 'JOB_NOT_FOUND');
      }
      if (job.uid !== authUser.uid) {
        throw new SaasEnforcementError(
          'Unauthorized download blocked. You can only download your own processed files.',
          403,
          'DOWNLOAD_FORBIDDEN'
        );
      }
      if (job.paymentStatus !== 'paid') {
        throw new SaasEnforcementError(
          `Download locked. Complete the $${job.priceUsd} one-time payment first.`,
          402,
          'PAYMENT_REQUIRED'
        );
      }
      if (job.processingStatus !== 'completed' || job.cleanedColumns.length === 0) {
        throw new SaasEnforcementError(
          'This file has not finished processing yet.',
          409,
          'JOB_NOT_COMPLETED'
        );
      }
      return {
        fileName: job.fileName,
        fileType: job.fileType,
        cleaningSummary: job.cleaningSummary,
        analysisInsights: [...job.analysisInsights],
        qualityScoreBefore: job.qualityScoreBefore,
        qualityScoreAfter: job.qualityScoreAfter,
        stats: { ...job.stats },
        cleanedColumns: [...job.cleanedColumns],
        cleanedRows: job.cleanedRows.map((r) => ({ ...r })),
      };
    });
  }

  async linkPayPerFileJobProject(
    authUser: { uid: string },
    jobId: string,
    projectId: string
  ): Promise<PayPerFileJobSummary> {
    return this.withLock(() => {
      const job = this.db.payPerFileJobs[jobId];
      if (!job) {
        throw new SaasEnforcementError('File processing job not found.', 404, 'JOB_NOT_FOUND');
      }
      if (job.uid !== authUser.uid) {
        throw new SaasEnforcementError(
          'You are not authorized to update this file job.',
          403,
          'JOB_FORBIDDEN'
        );
      }
      job.linkedProjectId = String(projectId || '').trim().slice(0, 128);
      job.updatedAt = new Date().toISOString();
      this.persistToDisk();
      return this.toPayPerFileSummaryInternal(job);
    });
  }

  async cancelUserSubscription(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    now: Date = new Date()
  ): Promise<{ status: SubscriptionStatus; cancelAtPeriodEnd: boolean; renewalDate: string }> {
    return this.withLock(async () => {
      const user = this.ensureUserRecordInternal(authUser, now);
      if (!isPaidPlan(user.planId)) {
        throw new SaasEnforcementError(
          'You are currently on the Free plan and have no active paid subscription to cancel.',
          400,
          'NO_PAID_SUBSCRIPTION'
        );
      }
      if (isDayPassPlan(user.planId)) {
        throw new SaasEnforcementError(
          'Your Pay Per File pass is a one-time single-file purchase and does not auto-renew. It will end automatically after 24 hours.',
          400,
          'DAY_PASS_NON_RECURRING'
        );
      }

      // If connected to a real Stripe subscription, mark cancel_at_period_end on Stripe too
      const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim();
      if (stripeSecretKey && user.stripeSubscriptionId) {
        const body = new URLSearchParams();
        body.set('cancel_at_period_end', 'true');
        const resp = await fetch(
          `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(user.stripeSubscriptionId)}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${stripeSecretKey}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: body.toString(),
          }
        );
        if (!resp.ok) {
          throw new SaasEnforcementError(
            'Unable to cancel subscription with payment provider. Please retry.',
            502,
            'PAYMENT_PROVIDER_ERROR'
          );
        }
      }

      user.cancelAtPeriodEnd = true;
      user.updatedAt = new Date().toISOString();
      const sub = this.db.subscriptions[user.uid];
      if (sub) {
        sub.cancelAtPeriodEnd = true;
        sub.updatedAt = user.updatedAt;
      }
      this.persistToDisk();

      return {
        status: user.subscriptionStatus,
        cancelAtPeriodEnd: true,
        renewalDate: user.billingCycleEnd,
      };
    });
  }

  // ============================================================================
  // Private Admin Dashboard & Controls (All Actions Logged!)
  // ============================================================================

  private recordAdminAuditInternal(
    actor: { uid: string; email?: string },
    action: string,
    targetId: string,
    details: string
  ): void {
    this.db.auditLogs.unshift({
      id: makeId('aud'),
      actorUid: actor.uid,
      actorEmail: String(actor.email || 'admin'),
      action,
      targetId,
      details: details.slice(0, 300),
      createdAt: new Date().toISOString(),
    });
    if (this.db.auditLogs.length > 500) {
      this.db.auditLogs.length = 500;
    }
  }

  async getAdminDashboardSnapshot(
    now: Date = new Date(),
    actor?: { uid: string; email?: string; displayName?: string; emailVerified?: boolean }
  ): Promise<AdminDashboardSnapshot> {
    return this.withLock(() => {
      // Ensure all default plan configurations exist defensively
      const fallbackPlans = cloneDefaultPlans();
      for (const planId of PLAN_ORDER) {
        if (!this.db.plans[planId]) {
          this.db.plans[planId] = fallbackPlans[planId];
        }
      }

      // Ensure authenticated calling admin is registered in live store
      if (actor?.uid) {
        this.ensureUserRecordInternal(actor, now);
      }

      // Refresh daily/cycle resets for all stored users before computing stats
      for (const u of Object.values(this.db.users)) {
        if (!u || !u.uid) continue;
        this.ensureUserRecordInternal(
          {
            uid: u.uid,
            email: u.email,
            displayName: u.displayName,
            emailVerified: u.email === BOOTSTRAPPED_ADMIN_EMAIL || u.role === 'admin',
          },
          now
        );
      }

      const safeNum = (v: unknown): number => {
        const n = Number(v);
        return Number.isFinite(n) ? n : 0;
      };

      const currentMonthKey = getKolkataMonthKey(now);
      const users = Object.values(this.db.users).filter((u): u is StoredUser => Boolean(u && u.uid));
      const totalRegisteredUsers = users.length;
      const freeUsers = users.filter((u) => u.planId === 'free').length;
      const activeSubscriptions = users.filter(
        (u) => isPaidPlan(u.planId) && u.subscriptionStatus === 'active'
      ).length;

      const getRecurringUserRevenueUsd = (u: StoredUser): number => {
        const sub = this.db.subscriptions[u.uid];
        if (sub && sub.planId === u.planId && sub.status === 'active' && Number.isFinite(sub.monthlyPriceUsd)) {
          return safeNum(sub.monthlyPriceUsd);
        }
        return safeNum(this.db.plans[u.planId]?.monthlyPriceUsd);
      };

      // Recurring subscription MRR (Small, Medium, Long, Very Long) + active regional offers
      const recurringMonthlyRevenueUsd = users
        .filter(
          (u) =>
            isPaidPlan(u.planId) &&
            !isDayPassPlan(u.planId) &&
            u.subscriptionStatus === 'active'
        )
        .reduce((sum, u) => sum + getRecurringUserRevenueUsd(u), 0);

      // Verified one-time Pay-Per-File / Day Pass payments ($6 IN / $15 Global) in the current calendar month
      const currentMonthDayPassPayments = this.db.payments.filter((p) => {
        if (p.status !== 'succeeded' || p.planId !== 'day_pass') return false;
        const createdMs = Date.parse(p.createdAt);
        if (!Number.isFinite(createdMs)) return true;
        return getKolkataMonthKey(new Date(createdMs)) === currentMonthKey;
      });
      const paidDayPassUidsThisMonth = new Set(currentMonthDayPassPayments.map((p) => p.uid));
      const oneTimeDayPassPaymentsUsd = currentMonthDayPassPayments.reduce(
        (sum, p) => sum + safeNum(p.amountUsd),
        0
      );
      // Include active admin-assigned day_pass users without a duplicate payment record
      const adminAssignedDayPassRevenueUsd = users
        .filter(
          (u) =>
            isDayPassPlan(u.planId) &&
            u.subscriptionStatus === 'active' &&
            !paidDayPassUidsThisMonth.has(u.uid)
        )
        .reduce((sum, u) => sum + safeNum(this.db.plans[u.planId]?.monthlyPriceUsd), 0);

      const totalDayPassRevenueUsd = oneTimeDayPassPaymentsUsd + adminAssignedDayPassRevenueUsd;
      const monthlyRevenueUsd = Number(
        (recurringMonthlyRevenueUsd + totalDayPassRevenueUsd).toFixed(2)
      );

      const successfulPayments = this.db.payments.filter((p) => p.status === 'succeeded').length;
      const failedPayments = this.db.payments.filter((p) => p.status === 'failed').length;

      const totalFilesProcessed = users.reduce((sum, u) => sum + safeNum(u.totalFilesProcessed), 0);
      const totalInputTokens = users.reduce((sum, u) => sum + safeNum(u.monthlyInputTokensUsed), 0);
      const totalOutputTokens = users.reduce(
        (sum, u) => sum + safeNum(u.monthlyOutputTokensUsed),
        0
      );
      const actualAiApiExpensesUsd = Number(
        users.reduce((sum, u) => sum + safeNum(u.monthlyAiCostUsd), 0).toFixed(4)
      );
      const estimatedProfitUsd = Number((monthlyRevenueUsd - actualAiApiExpensesUsd).toFixed(4));

      const planCostBreakdown: AdminPlanCostSummary[] = PLAN_ORDER.map((planId) => {
        const plan = this.db.plans[planId] || fallbackPlans[planId];
        const planUsers = users.filter((u) => u.planId === planId);
        const activePlanUsers = planUsers.filter((u) => u.subscriptionStatus === 'active');
        const activeCount = activePlanUsers.length;
        const planRev = Number(
          (
            isDayPassPlan(planId)
              ? totalDayPassRevenueUsd
              : isPaidPlan(planId)
                ? activePlanUsers.reduce((sum, u) => sum + getRecurringUserRevenueUsd(u), 0)
                : 0
          ).toFixed(2)
        );
        const actualCost = Number(
          planUsers.reduce((s, u) => s + safeNum(u.monthlyAiCostUsd), 0).toFixed(4)
        );
        const filesCount = planUsers.reduce((s, u) => s + safeNum(u.totalFilesProcessed), 0);
        const inTokens = planUsers.reduce((s, u) => s + safeNum(u.monthlyInputTokensUsed), 0);
        const outTokens = planUsers.reduce((s, u) => s + safeNum(u.monthlyOutputTokensUsed), 0);

        const totalPlanBudgetUsd =
          plan.aiCostBudgetUsd !== null
            ? Number((safeNum(plan.aiCostBudgetUsd) * Math.max(1, activeCount)).toFixed(2))
            : null;
        const remainingBudgetUsd =
          totalPlanBudgetUsd !== null
            ? Number(Math.max(0, totalPlanBudgetUsd - actualCost).toFixed(4))
            : null;
        const budgetUsagePercent =
          totalPlanBudgetUsd && totalPlanBudgetUsd > 0
            ? Number(((actualCost / totalPlanBudgetUsd) * 100).toFixed(1))
            : 0;

        return {
          planId,
          planName: plan.name,
          subscriptionPriceUsd: safeNum(plan.monthlyPriceUsd),
          activeSubscribers: activeCount,
          monthlyRevenueUsd: planRev,
          aiCostBudgetPerUserUsd: plan.aiCostBudgetUsd,
          totalPlanBudgetUsd,
          actualAiCostUsd: actualCost,
          remainingBudgetUsd,
          budgetUsagePercent,
          filesProcessed: filesCount,
          inputTokens: inTokens,
          outputTokens: outTokens,
          costPerUserUsd:
            planUsers.length > 0 ? Number((actualCost / planUsers.length).toFixed(4)) : 0,
          costPerFileUsd: filesCount > 0 ? Number((actualCost / filesCount).toFixed(4)) : 0,
          aiProcessingPaused: Boolean(plan.aiProcessingPaused),
        };
      });

      const totalAiCostBudgetUsd = Number(
        planCostBreakdown
          .filter((p) => p.totalPlanBudgetUsd !== null && p.activeSubscribers > 0)
          .reduce((sum, p) => sum + (p.totalPlanBudgetUsd || 0), 0)
          .toFixed(2)
      );
      const remainingAiBudgetUsd = Number(
        Math.max(0, totalAiCostBudgetUsd - actualAiApiExpensesUsd).toFixed(4)
      );
      const overallBudgetUsagePercent =
        totalAiCostBudgetUsd > 0
          ? Number(((actualAiApiExpensesUsd / totalAiCostBudgetUsd) * 100).toFixed(1))
          : 0;

      const adminUsers: AdminUserRecord[] = users
        .map((u) => ({
          uid: u.uid,
          email: u.email,
          displayName: u.displayName,
          role: u.role,
          suspended: Boolean(u.suspended),
          planId: u.planId,
          subscriptionStatus: u.subscriptionStatus,
          renewalDate: u.billingCycleEnd,
          dailyFilesUsed: safeNum(u.dailyFilesUsed),
          monthlyFilesUsed: safeNum(u.monthlyFilesUsed),
          monthlyInputTokensUsed: safeNum(u.monthlyInputTokensUsed),
          monthlyOutputTokensUsed: safeNum(u.monthlyOutputTokensUsed),
          totalFilesProcessed: safeNum(u.totalFilesProcessed),
          monthlyAiCostUsd: safeNum(u.monthlyAiCostUsd),
          totalAiCostUsd: safeNum(u.totalAiCostUsd),
          createdAt: u.createdAt,
          updatedAt: u.updatedAt,
        }))
        .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));

      return {
        generatedAt: now.toISOString(),
        aiProcessingGloballyPaused: Boolean(this.db.aiProcessingGloballyPaused),
        paymentProviderConfigured: this.isPaymentProviderConfigured(),
        kpis: {
          totalRegisteredUsers,
          activeSubscriptions,
          freeUsers,
          monthlyRevenueUsd,
          successfulPayments,
          failedPayments,
          totalFilesProcessed,
          totalInputTokens,
          totalOutputTokens,
          actualAiApiExpensesUsd,
          estimatedProfitUsd,
          totalAiCostBudgetUsd,
          remainingAiBudgetUsd,
          overallBudgetUsagePercent,
          averageCostPerUserUsd:
            totalRegisteredUsers > 0
              ? Number((actualAiApiExpensesUsd / totalRegisteredUsers).toFixed(4))
              : 0,
          averageCostPerFileUsd:
            totalFilesProcessed > 0
              ? Number((actualAiApiExpensesUsd / totalFilesProcessed).toFixed(4))
              : 0,
        },
        plans: PLAN_ORDER.map((id) => ({ ...(this.db.plans[id] || fallbackPlans[id]) })),
        planCostBreakdown,
        alerts: this.db.alerts.slice(0, 50),
        users: adminUsers,
        subscriptions: Object.values(this.db.subscriptions).sort(
          (a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)
        ),
        payments: this.db.payments.slice(0, 100),
        recentUsage: this.db.usageRecords.slice(0, 100),
        auditLogs: this.db.auditLogs.slice(0, 150),
      };
    });
  }

  async adminUpdatePlanConfig(
    actor: { uid: string; email?: string },
    planIdRaw: string,
    patch: {
      monthlyPriceUsd?: number;
      monthlyInputTokens?: number;
      monthlyOutputTokens?: number;
      dailyFileLimit?: number | null;
      monthlyFileLimit?: number | null;
      aiCostBudgetUsd?: number | null;
      aiProcessingPaused?: boolean;
    }
  ): Promise<AdminPlanConfig> {
    return this.withLock(() => {
      const planId = normalizePlanId(planIdRaw);
      const plan = this.db.plans[planId];
      if (!plan) {
        throw new SaasEnforcementError('Invalid plan ID.', 400, 'INVALID_PLAN');
      }

      const changes: string[] = [];
      if (patch.monthlyPriceUsd !== undefined) {
        if (
          typeof patch.monthlyPriceUsd !== 'number' ||
          !Number.isFinite(patch.monthlyPriceUsd) ||
          patch.monthlyPriceUsd < 0 ||
          patch.monthlyPriceUsd > 100_000
        ) {
          throw new SaasEnforcementError(
            'Plan price must be a valid non-negative number up to $100,000.',
            400,
            'INVALID_PLAN_CONFIG'
          );
        }
        plan.monthlyPriceUsd = Math.round(patch.monthlyPriceUsd * 100) / 100;
        changes.push(`price=$${plan.monthlyPriceUsd}`);
      }
      if (patch.monthlyInputTokens !== undefined) {
        if (
          typeof patch.monthlyInputTokens !== 'number' ||
          !Number.isInteger(patch.monthlyInputTokens) ||
          patch.monthlyInputTokens < 1000 ||
          patch.monthlyInputTokens > 100_000_000
        ) {
          throw new SaasEnforcementError(
            'Monthly input token limit must be a whole number between 1,000 and 100,000,000.',
            400,
            'INVALID_PLAN_CONFIG'
          );
        }
        plan.monthlyInputTokens = patch.monthlyInputTokens;
        changes.push(`inputTokens=${plan.monthlyInputTokens}`);
      }
      if (patch.monthlyOutputTokens !== undefined) {
        if (
          typeof patch.monthlyOutputTokens !== 'number' ||
          !Number.isInteger(patch.monthlyOutputTokens) ||
          patch.monthlyOutputTokens < 500 ||
          patch.monthlyOutputTokens > 50_000_000
        ) {
          throw new SaasEnforcementError(
            'Monthly output token limit must be a whole number between 500 and 50,000,000.',
            400,
            'INVALID_PLAN_CONFIG'
          );
        }
        plan.monthlyOutputTokens = patch.monthlyOutputTokens;
        changes.push(`outputTokens=${plan.monthlyOutputTokens}`);
      }
      if (patch.dailyFileLimit !== undefined && isPaidPlan(planId)) {
        if (patch.dailyFileLimit !== null) {
          if (
            typeof patch.dailyFileLimit !== 'number' ||
            !Number.isInteger(patch.dailyFileLimit) ||
            patch.dailyFileLimit < 1 ||
            patch.dailyFileLimit > 1000
          ) {
            throw new SaasEnforcementError(
              'Daily file limit must be a whole number between 1 and 1,000.',
              400,
              'INVALID_PLAN_CONFIG'
            );
          }
          plan.dailyFileLimit = patch.dailyFileLimit;
          changes.push(`dailyFiles=${plan.dailyFileLimit}`);
        }
      }
      if (patch.monthlyFileLimit !== undefined && !isPaidPlan(planId)) {
        if (patch.monthlyFileLimit !== null) {
          if (
            typeof patch.monthlyFileLimit !== 'number' ||
            !Number.isInteger(patch.monthlyFileLimit) ||
            patch.monthlyFileLimit < 1 ||
            patch.monthlyFileLimit > 1000
          ) {
            throw new SaasEnforcementError(
              'Free plan file limit must be a whole number between 1 and 1,000.',
              400,
              'INVALID_PLAN_CONFIG'
            );
          }
          plan.monthlyFileLimit = patch.monthlyFileLimit;
          changes.push(`monthlyFiles=${plan.monthlyFileLimit}`);
        }
      }
      if (patch.aiCostBudgetUsd !== undefined) {
        if (patch.aiCostBudgetUsd === null) {
          plan.aiCostBudgetUsd = null;
          changes.push('aiCostBudget=not_configured');
        } else if (
          typeof patch.aiCostBudgetUsd === 'number' &&
          Number.isFinite(patch.aiCostBudgetUsd) &&
          patch.aiCostBudgetUsd >= 0 &&
          patch.aiCostBudgetUsd <= 100_000
        ) {
          plan.aiCostBudgetUsd = Number(patch.aiCostBudgetUsd.toFixed(2));
          changes.push(`aiCostBudget=$${plan.aiCostBudgetUsd}`);
        } else {
          throw new SaasEnforcementError(
            'AI Cost Budget must be empty or a valid non-negative dollar amount up to $100,000.',
            400,
            'INVALID_PLAN_CONFIG'
          );
        }
      }
      if (typeof patch.aiProcessingPaused === 'boolean') {
        plan.aiProcessingPaused = patch.aiProcessingPaused;
        changes.push(`aiPaused=${plan.aiProcessingPaused}`);
      }

      this.recordAdminAuditInternal(
        actor,
        'admin_update_plan',
        planId,
        `Updated ${plan.name} plan (${changes.join(', ') || 'no-op'})`
      );
      this.persistToDisk();
      return { ...plan };
    });
  }

  async adminSetAiProcessingControl(
    actor: { uid: string; email?: string },
    params: { paused: boolean; planId?: SaasPlanId | 'global'; reason?: string }
  ): Promise<{ aiProcessingGloballyPaused: boolean }> {
    return this.withLock(() => {
      if (!params.planId || params.planId === 'global') {
        this.db.aiProcessingGloballyPaused = Boolean(params.paused);
        this.recordAdminAuditInternal(
          actor,
          params.paused ? 'admin_pause_ai_global' : 'admin_resume_ai_global',
          'global',
          `${params.paused ? 'Paused' : 'Resumed'} global AI processing${params.reason ? `: ${params.reason}` : ''}`
        );
      } else {
        const planId = normalizePlanId(params.planId);
        const targetPlan = this.db.plans[planId];
        if (!targetPlan) {
          throw new SaasEnforcementError('Invalid plan ID for AI control.', 400, 'INVALID_PLAN');
        }
        targetPlan.aiProcessingPaused = Boolean(params.paused);
        this.recordAdminAuditInternal(
          actor,
          params.paused ? 'admin_pause_ai_plan' : 'admin_resume_ai_plan',
          planId,
          `${params.paused ? 'Paused' : 'Resumed'} AI processing for ${targetPlan.name} plan`
        );
      }
      this.persistToDisk();
      return { aiProcessingGloballyPaused: this.db.aiProcessingGloballyPaused };
    });
  }

  private resolveOrHydrateTargetUserInternal(
    targetUid: string,
    targetProfile?: { email?: string; displayName?: string; role?: 'user' | 'admin' },
    now: Date = new Date()
  ): StoredUser {
    const cleanUid = String(targetUid || '').trim();
    if (!cleanUid || cleanUid.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(cleanUid)) {
      throw new SaasEnforcementError('Invalid target user ID.', 400, 'INVALID_USER_ID');
    }
    const existing = this.db.users[cleanUid];
    if (existing) {
      if (targetProfile?.email && !existing.email) {
        existing.email = targetProfile.email.trim().toLowerCase();
      }
      if (targetProfile?.displayName && existing.displayName === 'Data Clean User') {
        existing.displayName = targetProfile.displayName.trim();
      }
      return existing;
    }
    // Hydrate Firestore user seamlessly when managed from verified Admin Console
    return this.ensureUserRecordInternal(
      {
        uid: cleanUid,
        email: targetProfile?.email,
        displayName: targetProfile?.displayName,
        emailVerified: targetProfile?.role === 'admin',
      },
      now
    );
  }

  async adminSetUserSuspension(
    actor: { uid: string; email?: string },
    targetUid: string,
    suspended: boolean,
    reason?: string,
    targetProfile?: { email?: string; displayName?: string }
  ): Promise<AdminUserRecord> {
    return this.withLock(() => {
      const target = this.resolveOrHydrateTargetUserInternal(targetUid, targetProfile);
      if (target.email === BOOTSTRAPPED_ADMIN_EMAIL && suspended) {
        throw new SaasEnforcementError(
          'Primary platform administrator cannot be suspended.',
          400,
          'CANNOT_SUSPEND_PRIMARY_ADMIN'
        );
      }
      target.suspended = suspended;
      target.updatedAt = new Date().toISOString();

      this.recordAdminAuditInternal(
        actor,
        suspended ? 'admin_suspend_user' : 'admin_restore_user',
        target.uid,
        `${suspended ? 'Suspended' : 'Restored'} user ${target.email || target.uid}${reason ? ` (${reason})` : ''}`
      );
      this.persistToDisk();

      return {
        uid: target.uid,
        email: target.email,
        displayName: target.displayName,
        role: target.role,
        suspended: target.suspended,
        planId: target.planId,
        subscriptionStatus: target.subscriptionStatus,
        renewalDate: target.billingCycleEnd,
        dailyFilesUsed: target.dailyFilesUsed,
        monthlyFilesUsed: target.monthlyFilesUsed,
        monthlyInputTokensUsed: target.monthlyInputTokensUsed,
        monthlyOutputTokensUsed: target.monthlyOutputTokensUsed,
        totalFilesProcessed: target.totalFilesProcessed,
        monthlyAiCostUsd: target.monthlyAiCostUsd,
        totalAiCostUsd: target.totalAiCostUsd,
        createdAt: target.createdAt,
        updatedAt: target.updatedAt,
      };
    });
  }

  async adminSetUserRole(
    actor: { uid: string; email?: string },
    targetUid: string,
    role: 'user' | 'admin',
    targetProfile?: { email?: string; displayName?: string }
  ): Promise<AdminUserRecord> {
    return this.withLock(() => {
      const target = this.resolveOrHydrateTargetUserInternal(targetUid, targetProfile);
      if (target.email === BOOTSTRAPPED_ADMIN_EMAIL && role !== 'admin') {
        throw new SaasEnforcementError(
          'Primary platform administrator role cannot be revoked.',
          400,
          'CANNOT_DEMOTE_PRIMARY_ADMIN'
        );
      }
      target.role = role === 'admin' ? 'admin' : 'user';
      target.updatedAt = new Date().toISOString();

      this.recordAdminAuditInternal(
        actor,
        'admin_set_user_role',
        target.uid,
        `Updated backend RBAC role for ${target.email || target.uid} to ${target.role}`
      );
      this.persistToDisk();

      return {
        uid: target.uid,
        email: target.email,
        displayName: target.displayName,
        role: target.role,
        suspended: target.suspended,
        planId: target.planId,
        subscriptionStatus: target.subscriptionStatus,
        renewalDate: target.billingCycleEnd,
        dailyFilesUsed: target.dailyFilesUsed,
        monthlyFilesUsed: target.monthlyFilesUsed,
        monthlyInputTokensUsed: target.monthlyInputTokensUsed,
        monthlyOutputTokensUsed: target.monthlyOutputTokensUsed,
        totalFilesProcessed: target.totalFilesProcessed,
        monthlyAiCostUsd: target.monthlyAiCostUsd,
        totalAiCostUsd: target.totalAiCostUsd,
        createdAt: target.createdAt,
        updatedAt: target.updatedAt,
      };
    });
  }

  async adminManageUserSubscription(
    actor: { uid: string; email?: string },
    targetUid: string,
    params: {
      planId: SaasPlanId;
      status?: SubscriptionStatus;
      resetUsage?: boolean;
      resetAiBudget?: boolean;
      email?: string;
      displayName?: string;
    },
    now: Date = new Date()
  ): Promise<AdminSubscriptionRecord> {
    return this.withLock(() => {
      const target = this.resolveOrHydrateTargetUserInternal(
        targetUid,
        { email: params.email, displayName: params.displayName },
        now
      );
      const planId = normalizePlanId(params.planId);
      const plan = this.db.plans[planId] || cloneDefaultPlans()[planId];
      const status: SubscriptionStatus = params.status || 'active';
      const nowIso = now.toISOString();
      const periodEnd = new Date(
        now.getTime() + (isDayPassPlan(planId) ? ONE_DAY_MS : THIRTY_DAYS_MS)
      ).toISOString();

      target.planId = planId;
      target.subscriptionStatus = status;
      target.cancelAtPeriodEnd = status === 'canceled' || isDayPassPlan(planId);
      target.billingCycleStart = nowIso;
      target.billingCycleEnd = periodEnd;
      if (params.resetUsage) {
        target.monthlyInputTokensUsed = 0;
        target.monthlyOutputTokensUsed = 0;
        target.dailyFilesUsed = 0;
        target.monthlyFilesUsed = 0;
      }
      if (params.resetAiBudget) {
        target.monthlyAiCostUsd = 0;
      }
      target.updatedAt = nowIso;

      const sub: AdminSubscriptionRecord = {
        id: this.db.subscriptions[target.uid]?.id || makeId('sub'),
        uid: target.uid,
        email: target.email,
        planId,
        status,
        monthlyPriceUsd: plan.monthlyPriceUsd,
        provider: isPaidPlan(planId) ? 'admin_assigned' : 'free_tier',
        providerCustomerId: target.stripeCustomerId,
        providerSubscriptionId: target.stripeSubscriptionId,
        currentPeriodStart: nowIso,
        currentPeriodEnd: periodEnd,
        cancelAtPeriodEnd: target.cancelAtPeriodEnd,
        createdAt: this.db.subscriptions[target.uid]?.createdAt || nowIso,
        updatedAt: nowIso,
      };
      this.db.subscriptions[target.uid] = sub;

      this.recordAdminAuditInternal(
        actor,
        'admin_manage_subscription',
        target.uid,
        `Assigned ${plan.name} (${status}) to ${target.email || target.uid}${params.resetUsage ? ', usage reset' : ''}${params.resetAiBudget ? ', AI budget reset' : ''}`
      );
      this.persistToDisk();
      return sub;
    });
  }

  async adminAcknowledgeAlert(
    actor: { uid: string; email?: string },
    alertId: string
  ): Promise<{ acknowledged: boolean; alertId: string }> {
    return this.withLock(() => {
      const cleanId = String(alertId || '').trim();
      if (!cleanId) {
        throw new SaasEnforcementError('Alert ID is required.', 400, 'INVALID_ALERT_ID');
      }
      const alert = this.db.alerts.find((a) => a.id === cleanId);
      if (alert) {
        alert.acknowledged = true;
        this.recordAdminAuditInternal(
          actor,
          'admin_acknowledge_alert',
          cleanId,
          `Acknowledged budget alert: ${alert.message}`
        );
        this.persistToDisk();
        return { acknowledged: true, alertId: cleanId };
      }
      return { acknowledged: false, alertId: cleanId };
    });
  }
}

function resolveSaasStoreFilePath(): string {
  if (process.env.SAAS_STORE_PATH?.trim()) {
    return path.resolve(process.env.SAAS_STORE_PATH.trim());
  }
  if (process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    return path.join(os.tmpdir(), 'dataclean-saas-store.json');
  }
  return path.resolve(process.cwd(), 'data', 'saas-store.json');
}

export const saasStore = new SaasStore(resolveSaasStoreFilePath());
