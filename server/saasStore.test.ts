import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SaasEnforcementError, SaasStore } from './saasStore.ts';
import { DEFAULT_ADMIN_PLANS } from './adminPlanDefaults.ts';
import {
  getKolkataDateKey,
  PLAN_ORDER,
} from '../src/shared/saasPlans.ts';

function signStripePayload(rawBody: string, secret: string, timestampSec: number): string {
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${timestampSec}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${timestampSec},v1=${sig}`;
}

describe('Data Clean AI — Full 5-Plan SaaS Engine, Daily IST Reset, Token Accounting, Stripe Webhooks & AI Cost Budget Protection', () => {
  it('defines all five plans with exact prices, token limits, file limits, and private AI Cost Budgets', () => {
    const store = new SaasStore(null);
    const publicPlans = store.getPublicPlans();

    expect(publicPlans.map((p) => p.id)).toEqual(['free', 'small', 'medium', 'long', 'very_long']);
    expect(publicPlans.map((p) => p.monthlyPriceUsd)).toEqual([0, 99, 299, 599, 999]);
    expect(publicPlans.map((p) => p.monthlyInputTokens)).toEqual([
      10_000,
      10_000,
      100_000,
      500_000,
      1_000_000,
    ]);
    expect(publicPlans.map((p) => p.monthlyOutputTokens)).toEqual([
      2_000,
      2_000,
      10_000,
      50_000,
      100_000,
    ]);

    // Free plan retains 3 files/month; all paid plans have 2 files/day and NO monthly file limit
    expect(publicPlans[0].monthlyFileLimit).toBe(3);
    expect(publicPlans[0].dailyFileLimit).toBeNull();
    for (const paidPlan of publicPlans.slice(1)) {
      expect(paidPlan.dailyFileLimit).toBe(2);
      expect(paidPlan.monthlyFileLimit).toBeNull();
    }

    // Public plan payload must NEVER contain private aiCostBudgetUsd
    for (const plan of publicPlans) {
      expect('aiCostBudgetUsd' in plan).toBe(false);
    }

    // Admin-only AI Cost Budgets match exact spec
    expect(DEFAULT_ADMIN_PLANS.free.aiCostBudgetUsd).toBeNull();
    expect(DEFAULT_ADMIN_PLANS.small.aiCostBudgetUsd).toBe(10);
    expect(DEFAULT_ADMIN_PLANS.medium.aiCostBudgetUsd).toBe(40);
    expect(DEFAULT_ADMIN_PLANS.long.aiCostBudgetUsd).toBe(100);
    expect(DEFAULT_ADMIN_PLANS.very_long.aiCostBudgetUsd).toBe(300);
  });

  it('enforces Free Plan 3 files total limit (not per month) and does not reset on month rollover', async () => {
    const store = new SaasStore(null);
    const user = { uid: 'u_free', email: 'free@example.com', displayName: 'Free Tester' };
    const now = new Date('2026-11-26T10:00:00Z');
    const nextMonth = new Date('2026-12-15T10:00:00Z');

    await store.verifyAndConsumeFileAllowance(user, { fileName: 'f1.csv', fileType: 'csv' }, now);
    await store.verifyAndConsumeFileAllowance(user, { fileName: 'f2.xlsx', fileType: 'xlsx' }, now);
    await store.verifyAndConsumeFileAllowance(user, { fileName: 'f3.xls', fileType: 'xlsx' }, now);

    const snap = await store.getUserBillingSnapshot(user, now);
    expect(snap.monthlyFilesUsed).toBe(3);
    expect(snap.monthlyFilesRemaining).toBe(0);
    expect(snap.dailyFilesLimit).toBeNull();

    await expect(
      store.verifyAndConsumeFileAllowance(user, { fileName: 'f4.csv', fileType: 'csv' }, now)
    ).rejects.toMatchObject({
      status: 429,
      code: 'FREE_FILE_LIMIT_REACHED',
    });

    // Next month: Free plan MUST NOT reset its 3-file total limit
    const nextMonthSnap = await store.getUserBillingSnapshot(user, nextMonth);
    expect(nextMonthSnap.monthlyFilesUsed).toBe(3);
    expect(nextMonthSnap.monthlyFilesRemaining).toBe(0);

    await expect(
      store.verifyAndConsumeFileAllowance(user, { fileName: 'f4_next_month.csv', fileType: 'csv' }, nextMonth)
    ).rejects.toMatchObject({
      status: 429,
      code: 'FREE_FILE_LIMIT_REACHED',
    });
  });

  it('enforces 2 files/day on ALL 4 paid plans and resets at 12:00 AM Asia/Kolkata without carry-forward', async () => {
    const store = new SaasStore(null);
    const admin = { uid: 'admin_1', email: 'bipashhansda91@gmail.com', emailVerified: true };
    const paidPlanIds = PLAN_ORDER.filter((id) => id !== 'free');

    // 23:50 IST on 2026-11-26 -> 18:20 UTC
    const beforeMidnightIst = new Date('2026-11-26T18:20:00.000Z');
    // 00:05 IST on 2026-11-27 -> 18:35 UTC
    const afterMidnightIst = new Date('2026-11-26T18:35:00.000Z');
    expect(getKolkataDateKey(beforeMidnightIst)).toBe('2026-11-26');
    expect(getKolkataDateKey(afterMidnightIst)).toBe('2026-11-27');

    for (const planId of paidPlanIds) {
      const user = { uid: `u_${planId}`, email: `${planId}@example.com` };
      await store.getUserBillingSnapshot(user, beforeMidnightIst);
      await store.adminManageUserSubscription(
        admin,
        user.uid,
        { planId, status: 'active' },
        beforeMidnightIst
      );

      // Process 2 files before IST midnight -> succeeds
      await store.verifyAndConsumeFileAllowance(
        user,
        { fileName: 'day1_a.csv', fileType: 'csv' },
        beforeMidnightIst
      );
      await store.verifyAndConsumeFileAllowance(
        user,
        { fileName: 'day1_b.xlsx', fileType: 'xlsx' },
        beforeMidnightIst
      );

      // 3rd file before IST midnight -> blocked (HTTP 429)
      await expect(
        store.verifyAndConsumeFileAllowance(
          user,
          { fileName: 'day1_c.csv', fileType: 'csv' },
          beforeMidnightIst
        )
      ).rejects.toMatchObject({ status: 429, code: 'DAILY_FILE_LIMIT_REACHED' });

      // After 12:00 AM Asia/Kolkata -> exactly 2 fresh credits restored (no carry-forward)
      const afterResetSnap = await store.getUserBillingSnapshot(user, afterMidnightIst);
      expect(afterResetSnap.dailyFilesUsed).toBe(0);
      expect(afterResetSnap.dailyFilesLimit).toBe(2);
      expect(afterResetSnap.dailyFilesRemaining).toBe(2);
      expect(afterResetSnap.monthlyFilesLimit).toBeNull();

      await store.verifyAndConsumeFileAllowance(
        user,
        { fileName: 'day2_a.csv', fileType: 'csv' },
        afterMidnightIst
      );
      const afterOneMore = await store.getUserBillingSnapshot(user, afterMidnightIst);
      expect(afterOneMore.dailyFilesUsed).toBe(1);
      expect(afterOneMore.dailyFilesRemaining).toBe(1);
    }
  });

  it('prevents concurrent file processing requests from bypassing the 2-file daily limit', async () => {
    const store = new SaasStore(null);
    const admin = { uid: 'admin_1', email: 'bipashhansda91@gmail.com', emailVerified: true };
    const user = { uid: 'u_race', email: 'race@example.com' };
    const now = new Date('2026-11-26T10:00:00Z');

    await store.getUserBillingSnapshot(user, now);
    await store.adminManageUserSubscription(admin, user.uid, { planId: 'small', status: 'active' }, now);

    // Fire 5 simultaneous file processing requests concurrently
    const results = await Promise.allSettled(
      [1, 2, 3, 4, 5].map((i) =>
        store.verifyAndConsumeFileAllowance(user, { fileName: `f${i}.csv`, fileType: 'csv' }, now)
      )
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled.length).toBe(2);
    expect(rejected.length).toBe(3);
  });

  it('tracks monthly Input and Output tokens separately, prevents negative balances, and stops when either hits 0', async () => {
    const store = new SaasStore(null);
    const user = { uid: 'u_tok', email: 'tokens@example.com' };
    const now = new Date('2026-11-26T10:00:00Z');

    const res1 = await store.reserveAiExecution(user, { model: 'gemini-4-hydrogen' }, now);
    await store.settleAiExecution(
      user,
      {
        reservationId: res1.reservationId,
        action: 'ai_clean',
        fileName: 'orders.csv',
        model: 'gemini-4-hydrogen',
        inputTokens: 4_000,
        outputTokens: 2_500, // exceeds 2,000 free output cap -> must clamp cleanly without negative remaining
      },
      now
    );

    const snap = await store.getUserBillingSnapshot(user, now);
    expect(snap.monthlyInputTokensUsed).toBe(4_000);
    expect(snap.monthlyInputTokensRemaining).toBe(6_000);
    expect(snap.monthlyOutputTokensUsed).toBe(2_000);
    expect(snap.monthlyOutputTokensRemaining).toBe(0);

    // Next AI execution MUST be blocked because Output Token limit is exhausted
    await expect(
      store.reserveAiExecution(user, { model: 'gemini-4-hydrogen' }, now)
    ).rejects.toMatchObject({ status: 429, code: 'OUTPUT_TOKEN_LIMIT_REACHED' });
  });

  it('verifies Stripe HMAC webhook signatures, deduplicates events, and handles full subscription lifecycle', async () => {
    const store = new SaasStore(null);
    const secret = 'whsec_test_secret_12345';
    const ts = Math.floor(Date.now() / 1000);
    const user = { uid: 'u_pay', email: 'buyer@example.com' };
    await store.getUserBillingSnapshot(user);

    const checkoutPayload = JSON.stringify({
      id: 'evt_checkout_001',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_1',
          payment_status: 'paid',
          amount_total: 29900,
          currency: 'usd',
          customer: 'cus_123',
          subscription: 'sub_123',
          client_reference_id: 'u_pay',
          metadata: { uid: 'u_pay', planId: 'medium' },
        },
      },
    });

    const validHeader = signStripePayload(checkoutPayload, secret, ts);
    expect(store.verifyStripeWebhookSignature(checkoutPayload, validHeader, secret, ts)).toBe(true);
    expect(store.verifyStripeWebhookSignature(checkoutPayload, 't=123,v1=deadbeef', secret, ts)).toBe(false);

    // 1. Payment success activates Medium ($299/mo) subscription
    const r1 = await store.processVerifiedStripeEvent(JSON.parse(checkoutPayload));
    expect(r1.processed).toBe(true);
    expect(r1.duplicate).toBeUndefined();

    // 2. Replaying same webhook event ID is safely deduplicated (no duplicate payment!)
    const rDup = await store.processVerifiedStripeEvent(JSON.parse(checkoutPayload));
    expect(rDup.duplicate).toBe(true);

    let snap = await store.getUserBillingSnapshot(user);
    expect(snap.planId).toBe('medium');
    expect(snap.subscriptionStatus).toBe('active');
    expect(snap.monthlyInputTokensLimit).toBe(100_000);
    expect(snap.monthlyOutputTokensLimit).toBe(10_000);
    expect(snap.recentPayments.filter((p) => p.status === 'succeeded')).toHaveLength(1);

    // 3. Failed renewal payment marks subscription past_due and logs failed payment
    await store.processVerifiedStripeEvent({
      id: 'evt_fail_002',
      type: 'invoice.payment_failed',
      data: {
        object: {
          customer: 'cus_123',
          subscription: 'sub_123',
          amount_due: 29900,
          currency: 'usd',
          metadata: { uid: 'u_pay', planId: 'medium' },
        },
      },
    });
    snap = await store.getUserBillingSnapshot(user);
    expect(snap.subscriptionStatus).toBe('past_due');

    // 4. Successful renewal restores active status and resets monthly token balances
    await store.processVerifiedStripeEvent({
      id: 'evt_renew_003',
      type: 'invoice.payment_succeeded',
      data: {
        object: {
          customer: 'cus_123',
          subscription: 'sub_123',
          amount_paid: 29900,
          currency: 'usd',
          metadata: { uid: 'u_pay', planId: 'medium' },
        },
      },
    });
    snap = await store.getUserBillingSnapshot(user);
    expect(snap.subscriptionStatus).toBe('active');

    // 5. Subscription deleted/expired transitions cleanly back to Free plan
    await store.processVerifiedStripeEvent({
      id: 'evt_del_004',
      type: 'customer.subscription.deleted',
      data: {
        object: {
          id: 'sub_123',
          customer: 'cus_123',
          metadata: { uid: 'u_pay' },
        },
      },
    });
    snap = await store.getUserBillingSnapshot(user);
    expect(snap.planId).toBe('free');
    expect(snap.subscriptionStatus).toBe('expired');
  });

  it('triggers 80% warning, 95% critical, and 100% hard-stop AI Cost Budget Protection while keeping costs Admin-only', async () => {
    const store = new SaasStore(null);
    const admin = { uid: 'admin_1', email: 'bipashhansda91@gmail.com', emailVerified: true };
    const user = { uid: 'u_budget', email: 'smalluser@example.com' };
    const now = new Date('2026-11-26T10:00:00Z');

    await store.getUserBillingSnapshot(user, now);
    await store.adminManageUserSubscription(admin, user.uid, { planId: 'small', status: 'active' }, now);
    // Small plan has $10 private AI cost budget; temporarily raise token cap in test to test cost ceiling directly
    await store.adminUpdatePlanConfig(admin, 'small', {
      monthlyInputTokens: 50_000_000,
      monthlyOutputTokens: 10_000_000,
    });

    // Using gemini-4-carbon ($2.50/1M in, $15/1M out): 550,000 output tokens = $8.25 (82.5% -> 80% warning!)
    const r1 = await store.reserveAiExecution(user, { model: 'gemini-4-carbon', estimatedOutputTokens: 1000 }, now);
    await store.settleAiExecution(
      user,
      {
        reservationId: r1.reservationId,
        action: 'ai_analysis',
        fileName: 'big.xlsx',
        model: 'gemini-4-carbon',
        inputTokens: 0,
        outputTokens: 550_000,
      },
      now
    );

    let adminSnap = await store.getAdminDashboardSnapshot(now);
    expect(adminSnap.alerts.some((a) => a.level === 'warning_80')).toBe(true);

    // Add 90,000 output tokens = +$1.35 -> total $9.60 (96% -> 95% critical!)
    const r2 = await store.reserveAiExecution(user, { model: 'gemini-4-carbon', estimatedOutputTokens: 1000 }, now);
    await store.settleAiExecution(
      user,
      {
        reservationId: r2.reservationId,
        action: 'ai_analysis',
        fileName: 'big2.xlsx',
        model: 'gemini-4-carbon',
        inputTokens: 0,
        outputTokens: 90_000,
      },
      now
    );
    adminSnap = await store.getAdminDashboardSnapshot(now);
    expect(adminSnap.alerts.some((a) => a.level === 'critical_95')).toBe(true);

    // Add 30,000 output tokens = +$0.45 -> total $10.05 (>= 100% -> hard stop!)
    const r3 = await store.reserveAiExecution(user, { model: 'gemini-4-carbon', estimatedOutputTokens: 1000 }, now);
    await store.settleAiExecution(
      user,
      {
        reservationId: r3.reservationId,
        action: 'ai_analysis',
        fileName: 'big3.xlsx',
        model: 'gemini-4-carbon',
        inputTokens: 0,
        outputTokens: 30_000,
      },
      now
    );

    // Subsequent AI request MUST be stopped automatically, AND error must NEVER leak dollar budget to customer
    try {
      await store.reserveAiExecution(user, { model: 'gemini-4-hydrogen' }, now);
      expect.unreachable('Should have thrown budget protection error');
    } catch (err) {
      expect(err).toBeInstanceOf(SaasEnforcementError);
      const saasErr = err as SaasEnforcementError;
      expect(saasErr.status).toBe(503);
      expect(saasErr.message).not.toContain('$10');
      expect(saasErr.message.toLowerCase()).not.toContain('budget');
    }

    // Verify user snapshot NEVER contains any cost or budget fields
    const userSnap = await store.getUserBillingSnapshot(user, now);
    expect('monthlyAiCostUsd' in userSnap).toBe(false);
    expect('aiCostBudgetUsd' in userSnap).toBe(false);

    // Admin can pause/resume AI processing and suspend/restore users with audit logs
    await store.adminSetAiProcessingControl(admin, { paused: true, planId: 'global', reason: 'Maintenance' });
    adminSnap = await store.getAdminDashboardSnapshot(now);
    expect(adminSnap.aiProcessingGloballyPaused).toBe(true);
    expect(adminSnap.auditLogs.length).toBeGreaterThan(0);

    await store.adminSetUserSuspension(admin, user.uid, true, 'Policy check');
    await expect(
      store.verifyAndConsumeFileAllowance(user, { fileName: 'blocked.csv', fileType: 'csv' }, now)
    ).rejects.toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' });

    await store.adminSetUserSuspension(admin, user.uid, false, 'Cleared');
    await store.adminSetAiProcessingControl(admin, { paused: false, planId: 'global' });
    await store.adminManageUserSubscription(
      admin,
      user.uid,
      { planId: 'small', status: 'active', resetAiBudget: true, resetUsage: true },
      now
    );

    const resumedRes = await store.reserveAiExecution(user, { model: 'gemini-4-hydrogen' }, now);
    expect(resumedRes.planId).toBe('small');
    store.releaseAiReservation(resumedRes.reservationId);
  });

  it('requires verified email for admin privileges and auto-bootstrap (Audit Fix 3.3)', async () => {
    const store = new SaasStore(null);
    const unverifiedAdmin = {
      uid: 'admin_unverified',
      email: 'bipashhansda91@gmail.com',
      emailVerified: false,
    };
    const omittedFlagAdmin = {
      uid: 'admin_omitted',
      email: 'bipashhansda91@gmail.com',
    };
    const verifiedAdmin = {
      uid: 'admin_verified',
      email: 'bipashhansda91@gmail.com',
      emailVerified: true,
    };

    expect(store.isAdminUser(unverifiedAdmin)).toBe(false);
    expect(store.isAdminUser(omittedFlagAdmin)).toBe(false);
    expect(store.isAdminUser(verifiedAdmin)).toBe(true);

    const unverifiedSnap = await store.getUserBillingSnapshot(unverifiedAdmin);
    expect(unverifiedSnap.role).toBe('user');
    expect(store.isAdminUser(unverifiedAdmin)).toBe(false);

    const verifiedSnap = await store.getUserBillingSnapshot(verifiedAdmin);
    expect(verifiedSnap.role).toBe('admin');
    expect(store.isAdminUser(verifiedAdmin)).toBe(true);
  });

  it('enforces paid-only PDF and DOCX exports on the server across plans (Audit Fix 3.4)', async () => {
    const store = new SaasStore(null);
    const admin = { uid: 'admin_1', email: 'bipashhansda91@gmail.com', emailVerified: true };
    const freeUser = { uid: 'u_exp_free', email: 'free@example.com', emailVerified: true };
    const smallUser = { uid: 'u_exp_small', email: 'small@example.com', emailVerified: true };
    const mediumUser = { uid: 'u_exp_medium', email: 'medium@example.com', emailVerified: true };
    const now = new Date('2026-11-26T10:00:00Z');

    await store.getUserBillingSnapshot(freeUser, now);
    await store.getUserBillingSnapshot(smallUser, now);
    await store.getUserBillingSnapshot(mediumUser, now);
    await store.adminManageUserSubscription(admin, smallUser.uid, { planId: 'small', status: 'active' }, now);
    await store.adminManageUserSubscription(admin, mediumUser.uid, { planId: 'medium', status: 'active' }, now);

    // Free user: PDF & DOCX blocked, CSV/XLSX/JSON allowed, ZIP strips PDF/DOCX
    await expect(store.authorizeExportFormat(freeUser, 'pdf', now)).rejects.toMatchObject({
      status: 403,
      code: 'EXPORT_PLAN_REQUIRED',
    });
    await expect(store.authorizeExportFormat(freeUser, 'docx', now)).rejects.toMatchObject({
      status: 403,
      code: 'EXPORT_PLAN_REQUIRED',
    });
    expect((await store.authorizeExportFormat(freeUser, 'csv', now)).allowed).toBe(true);
    expect((await store.authorizeExportFormat(freeUser, 'xlsx', now)).allowed).toBe(true);
    const freeZip = await store.authorizeExportFormat(freeUser, 'zip', now);
    expect(freeZip.allowed).toBe(true);
    expect(freeZip.allowPdfDocxExport).toBe(false);

    // Small user ($99/mo): PDF & DOCX still blocked (plan allowPdfDocxExport is false)
    await expect(store.authorizeExportFormat(smallUser, 'pdf', now)).rejects.toMatchObject({
      status: 403,
      code: 'EXPORT_PLAN_REQUIRED',
    });

    // Medium user ($299/mo active): PDF, DOCX, and full ZIP allowed
    const medPdf = await store.authorizeExportFormat(mediumUser, 'pdf', now);
    expect(medPdf.allowed).toBe(true);
    expect(medPdf.allowPdfDocxExport).toBe(true);
    const medDocx = await store.authorizeExportFormat(mediumUser, 'docx', now);
    expect(medDocx.allowed).toBe(true);

    // Past-due Medium user: PDF blocked until billing is active
    await store.adminManageUserSubscription(admin, mediumUser.uid, { planId: 'medium', status: 'past_due' }, now);
    await expect(store.authorizeExportFormat(mediumUser, 'pdf', now)).rejects.toMatchObject({
      status: 403,
      code: 'EXPORT_PLAN_REQUIRED',
    });

    // Verified Admin: PDF & DOCX allowed
    const adminPdf = await store.authorizeExportFormat(admin, 'pdf', now);
    expect(adminPdf.allowed).toBe(true);
    expect(adminPdf.allowPdfDocxExport).toBe(true);
  });
});
