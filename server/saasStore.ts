import crypto from 'node:crypto';
import fs from 'node:fs';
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
  isPaidPlan,
  normalizePlanId,
  PLAN_ORDER,
  type AdminAuditRecord,
  type AdminBudgetAlert,
  type AdminDashboardSnapshot,
  type AdminPaymentRecord,
  type AdminPlanConfig,
  type AdminPlanCostSummary,
  type AdminSubscriptionRecord,
  type AdminUserRecord,
  type BudgetAlertLevel,
  type PublicPaymentRecord,
  type PublicPlanConfig,
  type PublicUsageRecord,
  type SaasPlanId,
  type SubscriptionStatus,
  type UserBillingSnapshot,
} from '../src/shared/saasPlans.ts';

const BOOTSTRAPPED_ADMIN_EMAIL = 'bipashhansda91@gmail.com';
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
    version: 1,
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
        if (parsed.plans) {
          for (const planId of PLAN_ORDER) {
            if (parsed.plans[planId]) {
              mergedPlans[planId] = {
                ...mergedPlans[planId],
                ...parsed.plans[planId],
                id: planId,
              };
            }
          }
        }
        return {
          ...defaults,
          ...parsed,
          plans: mergedPlans,
          users: parsed.users || {},
          subscriptions: parsed.subscriptions || {},
          payments: Array.isArray(parsed.payments) ? parsed.payments : [],
          usageRecords: Array.isArray(parsed.usageRecords) ? parsed.usageRecords : [],
          alerts: Array.isArray(parsed.alerts) ? parsed.alerts : [],
          auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
          processedWebhookEvents: parsed.processedWebhookEvents || {},
          processedFileRequestKeys: parsed.processedFileRequestKeys || {},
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

    // 2. Free plan monthly file counter reset on month rollover
    if (existing.monthlyFilesMonthKey !== monthIst) {
      existing.monthlyFilesMonthKey = monthIst;
      existing.monthlyFilesUsed = 0;
      dirty = true;
    }

    // 3. Billing cycle reset & subscription expiration enforcement
    const cycleEndMs = Date.parse(existing.billingCycleEnd);
    if (Number.isFinite(cycleEndMs) && now.getTime() >= cycleEndMs) {
      if (isPaidPlan(existing.planId) && (existing.cancelAtPeriodEnd || existing.subscriptionStatus === 'canceled' || existing.subscriptionStatus === 'past_due')) {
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
          `PDF and Word (DOCX) exports require an active Medium, Long, or Very Long subscription. Your current plan (${plan.name}) supports Excel, CSV, and JSON exports.`,
          403,
          'EXPORT_PLAN_REQUIRED',
          {
            format,
            currentPlanId: user.planId,
            requiredPlans: ['medium', 'long', 'very_long'],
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
   */
  getPublicPlans(): PublicPlanConfig[] {
    return PLAN_ORDER.map((id) => toPublicPlanConfig(this.db.plans[id]));
  }

  getPlan(planId: SaasPlanId): AdminPlanConfig {
    return this.db.plans[planId] || this.db.plans.free;
  }

  isPaymentProviderConfigured(): boolean {
    return Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET);
  }

  async getUserBillingSnapshot(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean },
    now: Date = new Date()
  ): Promise<UserBillingSnapshot> {
    return this.withLock(() => {
      const user = this.ensureUserRecordInternal(authUser, now);
      const plan = this.db.plans[user.planId];
      const paid = isPaidPlan(user.planId);

      const inputRemaining = Math.max(0, plan.monthlyInputTokens - user.monthlyInputTokensUsed);
      const outputRemaining = Math.max(0, plan.monthlyOutputTokens - user.monthlyOutputTokensUsed);

      const dailyLimit = paid ? (plan.dailyFileLimit ?? 2) : null;
      const dailyRemaining =
        dailyLimit !== null ? Math.max(0, dailyLimit - user.dailyFilesUsed) : null;

      const monthlyFilesLimit = paid ? null : (plan.monthlyFileLimit ?? 3);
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
          createdAt: p.createdAt,
        }));

      return {
        uid: user.uid,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        suspended: user.suspended,
        planId: user.planId,
        planName: plan.name,
        monthlyPriceUsd: plan.monthlyPriceUsd,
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
        paymentProviderConfigured: this.isPaymentProviderConfigured(),
        aiGloballyPaused: this.db.aiProcessingGloballyPaused || plan.aiProcessingPaused,
        recentUsage,
        recentPayments,
      };
    });
  }

  /**
   * Authoritative backend pre-flight verification + atomic file credit consumption.
   * Enforces:
   *  1. Active non-suspended account
   *  2. Active subscription
   *  3. Paid daily file limit (2/day resetting 12:00 AM Asia/Kolkata) OR Free monthly limit (3/month)
   *  4. Monthly input token balance > 0
   *  5. Monthly output token balance > 0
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
  ): Promise<{ usageId: string; planId: SaasPlanId }> {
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

      // Verify file limit (Paid: 2/day IST; Free: 3/month)
      if (paid) {
        const dailyLimit = plan.dailyFileLimit ?? 2;
        if (user.dailyFilesUsed >= dailyLimit) {
          const nextReset = getNextKolkataMidnightIso(now);
          throw new SaasEnforcementError(
            `Daily file limit reached (${user.dailyFilesUsed}/${dailyLimit} files used today). Your 2 daily file credits will reset at 12:00 AM Asia/Kolkata.`,
            429,
            'DAILY_FILE_LIMIT_REACHED',
            {
              dailyFilesUsed: user.dailyFilesUsed,
              dailyFilesLimit: dailyLimit,
              nextDailyResetAt: nextReset,
              timezone: 'Asia/Kolkata',
            }
          );
        }
      } else {
        const monthlyLimit = plan.monthlyFileLimit ?? 3;
        if (user.monthlyFilesUsed >= monthlyLimit) {
          throw new SaasEnforcementError(
            `Free Plan monthly file limit reached (${user.monthlyFilesUsed}/${monthlyLimit} files this month). Upgrade to a paid plan for 2 files every day.`,
            429,
            'MONTHLY_FILE_LIMIT_REACHED',
            {
              monthlyFilesUsed: user.monthlyFilesUsed,
              monthlyFilesLimit: monthlyLimit,
            }
          );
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
      if (paid) {
        user.dailyFilesUsed += 1;
      } else {
        user.monthlyFilesUsed += 1;
      }
      user.totalFilesProcessed += 1;
      user.updatedAt = now.toISOString();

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
        model: 'parser',
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        createdAt: now.toISOString(),
      });
      if (this.db.usageRecords.length > 500) {
        this.db.usageRecords.length = 500;
      }

      this.persistToDisk();
      return { usageId, planId: user.planId };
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
    params: { planId: SaasPlanId; appBaseUrl: string }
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

    const envPriceKey = `STRIPE_PRICE_${planId.toUpperCase()}`;
    const configuredPriceId = process.env[envPriceKey]?.trim();

    const baseUrl = params.appBaseUrl.replace(/\/+$/, '');
    const form = new URLSearchParams();
    form.set('mode', 'subscription');
    form.set('success_url', `${baseUrl}/?checkout=success&plan=${planId}&session_id={CHECKOUT_SESSION_ID}`);
    form.set('cancel_url', `${baseUrl}/?checkout=canceled&plan=${planId}`);
    form.set('client_reference_id', user.uid);
    if (user.email) {
      form.set('customer_email', user.email);
    }
    form.set('metadata[uid]', user.uid);
    form.set('metadata[planId]', planId);
    form.set('subscription_data[metadata][uid]', user.uid);
    form.set('subscription_data[metadata][planId]', planId);

    if (configuredPriceId) {
      form.set('line_items[0][price]', configuredPriceId);
      form.set('line_items[0][quantity]', '1');
    } else {
      form.set('line_items[0][price_data][currency]', 'usd');
      form.set('line_items[0][price_data][unit_amount]', String(Math.round(plan.monthlyPriceUsd * 100)));
      form.set('line_items[0][price_data][recurring][interval]', 'month');
      form.set('line_items[0][price_data][product_data][name]', `Data Clean AI — ${plan.name} Plan`);
      form.set(
        'line_items[0][price_data][product_data][description]',
        `${plan.monthlyInputTokens.toLocaleString()} Input Tokens · ${plan.monthlyOutputTokens.toLocaleString()} Output Tokens · ${plan.dailyFileLimit} files/day`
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
        planName: plan.name,
        amountUsd: plan.monthlyPriceUsd,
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
        if (event.type === 'checkout.session.completed') {
          const paymentStatus = String(obj.payment_status || '');
          const planId = normalizePlanId(metadata.planId);
          if (paymentStatus === 'paid' && isPaidPlan(planId)) {
            const plan = this.db.plans[planId];
            const amountUsd =
              typeof obj.amount_total === 'number'
                ? Number((obj.amount_total / 100).toFixed(2))
                : plan.monthlyPriceUsd;
            const periodEnd = new Date(now.getTime() + THIRTY_DAYS_MS).toISOString();

            targetUser.planId = planId;
            targetUser.subscriptionStatus = 'active';
            targetUser.cancelAtPeriodEnd = false;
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

            this.db.subscriptions[targetUser.uid] = {
              id: this.db.subscriptions[targetUser.uid]?.id || makeId('sub'),
              uid: targetUser.uid,
              email: targetUser.email,
              planId,
              status: 'active',
              monthlyPriceUsd: plan.monthlyPriceUsd,
              provider: 'stripe',
              providerCustomerId: customerId || targetUser.stripeCustomerId,
              providerSubscriptionId: subscriptionId || targetUser.stripeSubscriptionId,
              currentPeriodStart: nowIso,
              currentPeriodEnd: periodEnd,
              cancelAtPeriodEnd: false,
              createdAt: this.db.subscriptions[targetUser.uid]?.createdAt || nowIso,
              updatedAt: nowIso,
            };

            this.db.payments.unshift({
              id: makeId('pay'),
              uid: targetUser.uid,
              email: targetUser.email,
              planId,
              planName: plan.name,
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

  async cancelUserSubscription(
    authUser: { uid: string; email?: string; displayName?: string; emailVerified?: boolean }
  ): Promise<{ status: SubscriptionStatus; cancelAtPeriodEnd: boolean; renewalDate: string }> {
    return this.withLock(async () => {
      const user = this.ensureUserRecordInternal(authUser);
      if (!isPaidPlan(user.planId)) {
        throw new SaasEnforcementError(
          'You are currently on the Free plan and have no active paid subscription to cancel.',
          400,
          'NO_PAID_SUBSCRIPTION'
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

  async getAdminDashboardSnapshot(now: Date = new Date()): Promise<AdminDashboardSnapshot> {
    return this.withLock(() => {
      // Refresh daily/cycle resets for all stored users before computing stats
      for (const u of Object.values(this.db.users)) {
        this.ensureUserRecordInternal({ uid: u.uid, email: u.email, displayName: u.displayName }, now);
      }

      const users = Object.values(this.db.users);
      const totalRegisteredUsers = users.length;
      const freeUsers = users.filter((u) => u.planId === 'free').length;
      const activeSubscriptions = users.filter(
        (u) => isPaidPlan(u.planId) && u.subscriptionStatus === 'active'
      ).length;

      const monthlyRevenueUsd = Number(
        users
          .filter((u) => isPaidPlan(u.planId) && u.subscriptionStatus === 'active')
          .reduce((sum, u) => sum + (this.db.plans[u.planId]?.monthlyPriceUsd || 0), 0)
          .toFixed(2)
      );

      const successfulPayments = this.db.payments.filter((p) => p.status === 'succeeded').length;
      const failedPayments = this.db.payments.filter((p) => p.status === 'failed').length;

      const totalFilesProcessed = users.reduce((sum, u) => sum + u.totalFilesProcessed, 0);
      const totalInputTokens = users.reduce((sum, u) => sum + u.monthlyInputTokensUsed, 0);
      const totalOutputTokens = users.reduce((sum, u) => sum + u.monthlyOutputTokensUsed, 0);
      const actualAiApiExpensesUsd = Number(
        users.reduce((sum, u) => sum + u.monthlyAiCostUsd, 0).toFixed(4)
      );
      const estimatedProfitUsd = Number((monthlyRevenueUsd - actualAiApiExpensesUsd).toFixed(2));

      const planCostBreakdown: AdminPlanCostSummary[] = PLAN_ORDER.map((planId) => {
        const plan = this.db.plans[planId];
        const planUsers = users.filter((u) => u.planId === planId);
        const activeCount = planUsers.filter((u) => u.subscriptionStatus === 'active').length;
        const planRev = Number((isPaidPlan(planId) ? activeCount * plan.monthlyPriceUsd : 0).toFixed(2));
        const actualCost = Number(
          planUsers.reduce((s, u) => s + u.monthlyAiCostUsd, 0).toFixed(4)
        );
        const filesCount = planUsers.reduce((s, u) => s + u.totalFilesProcessed, 0);
        const inTokens = planUsers.reduce((s, u) => s + u.monthlyInputTokensUsed, 0);
        const outTokens = planUsers.reduce((s, u) => s + u.monthlyOutputTokensUsed, 0);

        const totalPlanBudgetUsd =
          plan.aiCostBudgetUsd !== null
            ? Number((plan.aiCostBudgetUsd * Math.max(1, activeCount)).toFixed(2))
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
          subscriptionPriceUsd: plan.monthlyPriceUsd,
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
          aiProcessingPaused: plan.aiProcessingPaused,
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
          suspended: u.suspended,
          planId: u.planId,
          subscriptionStatus: u.subscriptionStatus,
          renewalDate: u.billingCycleEnd,
          dailyFilesUsed: u.dailyFilesUsed,
          monthlyFilesUsed: u.monthlyFilesUsed,
          monthlyInputTokensUsed: u.monthlyInputTokensUsed,
          monthlyOutputTokensUsed: u.monthlyOutputTokensUsed,
          totalFilesProcessed: u.totalFilesProcessed,
          monthlyAiCostUsd: u.monthlyAiCostUsd,
          totalAiCostUsd: u.totalAiCostUsd,
          createdAt: u.createdAt,
          updatedAt: u.updatedAt,
        }))
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

      return {
        generatedAt: now.toISOString(),
        aiProcessingGloballyPaused: this.db.aiProcessingGloballyPaused,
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
        plans: PLAN_ORDER.map((id) => ({ ...this.db.plans[id] })),
        planCostBreakdown,
        alerts: this.db.alerts.slice(0, 50),
        users: adminUsers,
        subscriptions: Object.values(this.db.subscriptions).sort(
          (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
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
      if (typeof patch.monthlyPriceUsd === 'number' && Number.isFinite(patch.monthlyPriceUsd) && patch.monthlyPriceUsd >= 0 && patch.monthlyPriceUsd <= 100_000) {
        plan.monthlyPriceUsd = Math.round(patch.monthlyPriceUsd * 100) / 100;
        changes.push(`price=$${plan.monthlyPriceUsd}`);
      }
      if (typeof patch.monthlyInputTokens === 'number' && Number.isInteger(patch.monthlyInputTokens) && patch.monthlyInputTokens >= 1000 && patch.monthlyInputTokens <= 100_000_000) {
        plan.monthlyInputTokens = patch.monthlyInputTokens;
        changes.push(`inputTokens=${plan.monthlyInputTokens}`);
      }
      if (typeof patch.monthlyOutputTokens === 'number' && Number.isInteger(patch.monthlyOutputTokens) && patch.monthlyOutputTokens >= 500 && patch.monthlyOutputTokens <= 50_000_000) {
        plan.monthlyOutputTokens = patch.monthlyOutputTokens;
        changes.push(`outputTokens=${plan.monthlyOutputTokens}`);
      }
      if (patch.dailyFileLimit !== undefined && isPaidPlan(planId)) {
        if (typeof patch.dailyFileLimit === 'number' && Number.isInteger(patch.dailyFileLimit) && patch.dailyFileLimit >= 1 && patch.dailyFileLimit <= 1000) {
          plan.dailyFileLimit = patch.dailyFileLimit;
          changes.push(`dailyFiles=${plan.dailyFileLimit}`);
        }
      }
      if (patch.monthlyFileLimit !== undefined && !isPaidPlan(planId)) {
        if (typeof patch.monthlyFileLimit === 'number' && Number.isInteger(patch.monthlyFileLimit) && patch.monthlyFileLimit >= 1 && patch.monthlyFileLimit <= 1000) {
          plan.monthlyFileLimit = patch.monthlyFileLimit;
          changes.push(`monthlyFiles=${plan.monthlyFileLimit}`);
        }
      }
      if (patch.aiCostBudgetUsd !== undefined) {
        if (patch.aiCostBudgetUsd === null) {
          plan.aiCostBudgetUsd = null;
          changes.push('aiCostBudget=not_configured');
        } else if (typeof patch.aiCostBudgetUsd === 'number' && Number.isFinite(patch.aiCostBudgetUsd) && patch.aiCostBudgetUsd >= 0 && patch.aiCostBudgetUsd <= 100_000) {
          plan.aiCostBudgetUsd = Number(patch.aiCostBudgetUsd.toFixed(2));
          changes.push(`aiCostBudget=$${plan.aiCostBudgetUsd}`);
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
        this.db.plans[planId].aiProcessingPaused = Boolean(params.paused);
        this.recordAdminAuditInternal(
          actor,
          params.paused ? 'admin_pause_ai_plan' : 'admin_resume_ai_plan',
          planId,
          `${params.paused ? 'Paused' : 'Resumed'} AI processing for ${this.db.plans[planId].name} plan`
        );
      }
      this.persistToDisk();
      return { aiProcessingGloballyPaused: this.db.aiProcessingGloballyPaused };
    });
  }

  async adminSetUserSuspension(
    actor: { uid: string; email?: string },
    targetUid: string,
    suspended: boolean,
    reason?: string
  ): Promise<AdminUserRecord> {
    return this.withLock(() => {
      const target = this.db.users[targetUid];
      if (!target) {
        throw new SaasEnforcementError('Target user not found.', 404, 'USER_NOT_FOUND');
      }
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
        targetUid,
        `${suspended ? 'Suspended' : 'Restored'} user ${target.email}${reason ? ` (${reason})` : ''}`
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
    },
    now: Date = new Date()
  ): Promise<AdminSubscriptionRecord> {
    return this.withLock(() => {
      const target = this.db.users[targetUid];
      if (!target) {
        throw new SaasEnforcementError('Target user not found.', 404, 'USER_NOT_FOUND');
      }
      const planId = normalizePlanId(params.planId);
      const plan = this.db.plans[planId];
      const status: SubscriptionStatus = params.status || 'active';
      const nowIso = now.toISOString();
      const periodEnd = new Date(now.getTime() + THIRTY_DAYS_MS).toISOString();

      target.planId = planId;
      target.subscriptionStatus = status;
      target.cancelAtPeriodEnd = status === 'canceled';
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
        id: this.db.subscriptions[targetUid]?.id || makeId('sub'),
        uid: targetUid,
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
        createdAt: this.db.subscriptions[targetUid]?.createdAt || nowIso,
        updatedAt: nowIso,
      };
      this.db.subscriptions[targetUid] = sub;

      this.recordAdminAuditInternal(
        actor,
        'admin_manage_subscription',
        targetUid,
        `Assigned ${plan.name} (${status}) to ${target.email}${params.resetUsage ? ', usage reset' : ''}${params.resetAiBudget ? ', AI budget reset' : ''}`
      );
      this.persistToDisk();
      return sub;
    });
  }

  async adminAcknowledgeAlert(
    actor: { uid: string; email?: string },
    alertId: string
  ): Promise<void> {
    await this.withLock(() => {
      const alert = this.db.alerts.find((a) => a.id === alertId);
      if (alert) {
        alert.acknowledged = true;
        this.recordAdminAuditInternal(
          actor,
          'admin_acknowledge_alert',
          alertId,
          `Acknowledged budget alert: ${alert.message}`
        );
        this.persistToDisk();
      }
    });
  }
}

export const saasStore = new SaasStore(path.resolve(process.cwd(), 'data', 'saas-store.json'));
