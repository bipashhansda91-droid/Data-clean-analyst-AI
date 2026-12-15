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

describe('Data Clean AI — Full 6-Plan SaaS Engine, $5 Day Pass, Referral Bonus Files, Daily IST Reset, Token Accounting, Stripe Webhooks & AI Cost Budget Protection', () => {
  it('defines all six plans with exact prices, token limits, file limits, and private AI Cost Budgets', () => {
    const store = new SaasStore(null);
    const publicPlans = store.getPublicPlans();

    expect(publicPlans.map((p) => p.id)).toEqual([
      'free',
      'day_pass',
      'small',
      'medium',
      'long',
      'very_long',
    ]);
    expect(publicPlans.map((p) => p.monthlyPriceUsd)).toEqual([0, 5, 99, 299, 599, 999]);
    expect(publicPlans.map((p) => p.billingInterval)).toEqual([
      'free',
      'day',
      'month',
      'month',
      'month',
      'month',
    ]);
    expect(publicPlans.map((p) => p.monthlyInputTokens)).toEqual([
      10_000,
      10_000,
      10_000,
      100_000,
      500_000,
      1_000_000,
    ]);
    expect(publicPlans.map((p) => p.monthlyOutputTokens)).toEqual([
      2_000,
      2_000,
      2_000,
      10_000,
      50_000,
      100_000,
    ]);

    // Free plan = 1 file total; Day Pass ($5/day) = 1 file/day; Monthly paid plans = 2 files/day
    expect(publicPlans[0].monthlyFileLimit).toBe(1);
    expect(publicPlans[0].dailyFileLimit).toBeNull();
    expect(publicPlans[1].dailyFileLimit).toBe(1);
    expect(publicPlans[1].monthlyFileLimit).toBeNull();
    for (const monthlyPaidPlan of publicPlans.slice(2)) {
      expect(monthlyPaidPlan.dailyFileLimit).toBe(2);
      expect(monthlyPaidPlan.monthlyFileLimit).toBeNull();
    }

    // Public plan payload must NEVER contain private aiCostBudgetUsd
    for (const plan of publicPlans) {
      expect('aiCostBudgetUsd' in plan).toBe(false);
    }

    // Admin-only AI Cost Budgets match exact spec
    expect(DEFAULT_ADMIN_PLANS.free.aiCostBudgetUsd).toBeNull();
    expect(DEFAULT_ADMIN_PLANS.day_pass.aiCostBudgetUsd).toBe(1);
    expect(DEFAULT_ADMIN_PLANS.small.aiCostBudgetUsd).toBe(10);
    expect(DEFAULT_ADMIN_PLANS.medium.aiCostBudgetUsd).toBe(40);
    expect(DEFAULT_ADMIN_PLANS.long.aiCostBudgetUsd).toBe(100);
    expect(DEFAULT_ADMIN_PLANS.very_long.aiCostBudgetUsd).toBe(300);
  });

  it('enforces Free Plan 1 file total limit (not per month) and does not reset on month rollover', async () => {
    const store = new SaasStore(null);
    const user = { uid: 'u_free', email: 'free@example.com', displayName: 'Free Tester' };
    const now = new Date('2026-11-26T10:00:00Z');
    const nextMonth = new Date('2026-12-15T10:00:00Z');

    await store.verifyAndConsumeFileAllowance(user, { fileName: 'f1.csv', fileType: 'csv' }, now);

    const snap = await store.getUserBillingSnapshot(user, now);
    expect(snap.monthlyFilesUsed).toBe(1);
    expect(snap.monthlyFilesLimit).toBe(1);
    expect(snap.monthlyFilesRemaining).toBe(0);
    expect(snap.dailyFilesLimit).toBeNull();

    await expect(
      store.verifyAndConsumeFileAllowance(user, { fileName: 'f2.csv', fileType: 'csv' }, now)
    ).rejects.toMatchObject({
      status: 429,
      code: 'FREE_FILE_LIMIT_REACHED',
    });

    // Next month: Free plan MUST NOT reset its 1-file total limit
    const nextMonthSnap = await store.getUserBillingSnapshot(user, nextMonth);
    expect(nextMonthSnap.monthlyFilesUsed).toBe(1);
    expect(nextMonthSnap.monthlyFilesRemaining).toBe(0);

    await expect(
      store.verifyAndConsumeFileAllowance(user, { fileName: 'f2_next_month.csv', fileType: 'csv' }, nextMonth)
    ).rejects.toMatchObject({
      status: 429,
      code: 'FREE_FILE_LIMIT_REACHED',
    });
  });

  it('activates $5 Day Pass (1 file per-day buy option) via verified webhook, enforces 1 file limit, and auto-expires to Free after 24 hours', async () => {
    const store = new SaasStore(null);
    const user = { uid: 'u_day_pass', email: 'daypass@example.com' };
    const purchaseTime = new Date('2026-11-26T10:00:00Z');
    const after25Hours = new Date('2026-11-27T11:00:00Z');

    await store.getUserBillingSnapshot(user, purchaseTime);

    // Verified one-time Stripe Checkout session for $5 Day Pass
    const webhookResult = await store.processVerifiedStripeEvent(
      {
        id: 'evt_day_pass_1',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_day_pass_1',
            payment_status: 'paid',
            amount_total: 500,
            currency: 'usd',
            metadata: { uid: user.uid, planId: 'day_pass' },
          },
        },
      },
      purchaseTime
    );
    expect(webhookResult.processed).toBe(true);
    expect(webhookResult.action).toBe('activated_day_pass');

    const activeSnap = await store.getUserBillingSnapshot(user, purchaseTime);
    expect(activeSnap.planId).toBe('day_pass');
    expect(activeSnap.monthlyPriceUsd).toBe(5);
    expect(activeSnap.billingInterval).toBe('day');
    expect(activeSnap.dailyFilesLimit).toBe(1);
    expect(activeSnap.dailyFilesRemaining).toBe(1);

    // 1st file succeeds on Day Pass
    await store.verifyAndConsumeFileAllowance(
      user,
      { fileName: 'day_file_1.csv', fileType: 'csv' },
      purchaseTime
    );

    // 2nd file blocked (1 file limit on $5 Day Pass)
    await expect(
      store.verifyAndConsumeFileAllowance(
        user,
        { fileName: 'day_file_2.csv', fileType: 'csv' },
        purchaseTime
      )
    ).rejects.toMatchObject({
      status: 429,
      code: 'DAILY_FILE_LIMIT_REACHED',
    });

    // Non-recurring Day Pass cannot be canceled as a recurring subscription
    await expect(store.cancelUserSubscription(user, purchaseTime)).rejects.toMatchObject({
      status: 400,
      code: 'DAY_PASS_NON_RECURRING',
    });

    // After 24 hours, Day Pass automatically transitions cleanly back to Free plan
    const expiredSnap = await store.getUserBillingSnapshot(user, after25Hours);
    expect(expiredSnap.planId).toBe('free');
    expect(expiredSnap.subscriptionStatus).toBe('active');
    expect(expiredSnap.billingInterval).toBe('free');
  });

  it('awards referrer +1 bonus file (one-time) once a referred friend processes 2 files, and lets the referrer consume it after their Free limit', async () => {
    const store = new SaasStore(null);
    const referrer = { uid: 'u_referrer', email: 'referrer@example.com' };
    const friend = { uid: 'u_friend', email: 'friend@example.com' };
    const now = new Date('2026-11-26T10:00:00Z');

    // Referrer uses their 1 free file -> now blocked
    await store.verifyAndConsumeFileAllowance(referrer, { fileName: 'ref_1.csv', fileType: 'csv' }, now);
    await expect(
      store.verifyAndConsumeFileAllowance(referrer, { fileName: 'ref_2.csv', fileType: 'csv' }, now)
    ).rejects.toMatchObject({ status: 429, code: 'FREE_FILE_LIMIT_REACHED' });

    // Self-referral is strictly rejected
    await expect(store.linkReferral(referrer, referrer.uid, now)).rejects.toMatchObject({
      status: 400,
      code: 'SELF_REFERRAL_BLOCKED',
    });

    // Friend links referral to referrer
    const linkRes = await store.linkReferral(friend, referrer.uid, now);
    expect(linkRes.linked).toBe(true);
    expect(linkRes.rewardGranted).toBe(false);
    expect(linkRes.filesProgress).toBe(0);

    // Friend uses 1st file (Free plan) -> referrer still has 0 bonus files
    await store.verifyAndConsumeFileAllowance(friend, { fileName: 'friend_1.csv', fileType: 'csv' }, now);
    let referrerSnap = await store.getUserBillingSnapshot(referrer, now);
    expect(referrerSnap.bonusFilesRemaining).toBe(0);
    expect(referrerSnap.referralBonusFilesEarned).toBe(0);
    expect(referrerSnap.qualifiedReferralsCount).toBe(0);

    // Friend buys $5 Day Pass and processes their 2nd file -> referrer IMMEDIATELY receives +1 bonus file
    await store.processVerifiedStripeEvent(
      {
        id: 'evt_friend_day_pass',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_friend_day_pass',
            payment_status: 'paid',
            amount_total: 500,
            currency: 'usd',
            metadata: { uid: friend.uid, planId: 'day_pass' },
          },
        },
      },
      now
    );
    await store.verifyAndConsumeFileAllowance(friend, { fileName: 'friend_2.csv', fileType: 'csv' }, now);

    referrerSnap = await store.getUserBillingSnapshot(referrer, now);
    expect(referrerSnap.bonusFilesRemaining).toBe(1);
    expect(referrerSnap.referralBonusFilesEarned).toBe(1);
    expect(referrerSnap.qualifiedReferralsCount).toBe(1);

    const friendSnap = await store.getUserBillingSnapshot(friend, now);
    expect(friendSnap.referralFilesProgress).toBe(2);
    expect(friendSnap.referralRewardGranted).toBe(true);

    // Friend buys another pass and processes 3rd file -> referrer MUST NOT receive a second reward from the same friend
    await store.processVerifiedStripeEvent(
      {
        id: 'evt_friend_day_pass_2',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_friend_day_pass_2',
            payment_status: 'paid',
            amount_total: 500,
            currency: 'usd',
            metadata: { uid: friend.uid, planId: 'day_pass' },
          },
        },
      },
      now
    );
    await store.verifyAndConsumeFileAllowance(friend, { fileName: 'friend_3.csv', fileType: 'csv' }, now);

    referrerSnap = await store.getUserBillingSnapshot(referrer, now);
    expect(referrerSnap.bonusFilesRemaining).toBe(1);
    expect(referrerSnap.referralBonusFilesEarned).toBe(1);

    // Referrer (still on Free plan with 1/1 used) can now process 1 extra file using their +1 bonus file
    const bonusUse = await store.verifyAndConsumeFileAllowance(
      referrer,
      { fileName: 'ref_bonus_file.csv', fileType: 'csv' },
      now
    );
    expect(bonusUse.usedBonusFile).toBe(true);

    referrerSnap = await store.getUserBillingSnapshot(referrer, now);
    expect(referrerSnap.bonusFilesRemaining).toBe(0);
    expect(referrerSnap.monthlyFilesUsed).toBe(1);

    // Next file is blocked again once the one-time bonus file is consumed
    await expect(
      store.verifyAndConsumeFileAllowance(referrer, { fileName: 'ref_blocked_again.csv', fileType: 'csv' }, now)
    ).rejects.toMatchObject({ status: 429, code: 'FREE_FILE_LIMIT_REACHED' });
  });

  it('enforces 2 files/day on ALL 4 monthly paid plans and resets at 12:00 AM Asia/Kolkata without carry-forward', async () => {
    const store = new SaasStore(null);
    const admin = { uid: 'admin_1', email: 'bipashhansda91@gmail.com', emailVerified: true };
    const monthlyPaidPlanIds = PLAN_ORDER.filter((id) => id !== 'free' && id !== 'day_pass');

    // 23:50 IST on 2026-11-26 -> 18:20 UTC
    const beforeMidnightIst = new Date('2026-11-26T18:20:00.000Z');
    // 00:05 IST on 2026-11-27 -> 18:35 UTC
    const afterMidnightIst = new Date('2026-11-26T18:35:00.000Z');
    expect(getKolkataDateKey(beforeMidnightIst)).toBe('2026-11-26');
    expect(getKolkataDateKey(afterMidnightIst)).toBe('2026-11-27');

    for (const planId of monthlyPaidPlanIds) {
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

  it('enforces $5 One-Time Payment Per File: 1 payment = 1 file, server webhook unlock, duplicate & unauthorized access protection', async () => {
    const store = new SaasStore(null);
    const owner = { uid: 'u_ppf_owner', email: 'buyer@example.com', emailVerified: true };
    const attacker = { uid: 'u_ppf_other', email: 'other@example.com', emailVerified: true };
    const now = new Date('2026-12-13T10:00:00Z');

    // 1. Uploading a CSV stages a locked, unpaid $5 job
    const job1 = await store.createPayPerFileJob(
      owner,
      {
        fileName: 'customers_messy.csv',
        fileType: 'csv',
        fileSize: 1024,
        columns: ['Name', 'Email'],
        rows: [
          { Name: 'alice ', Email: 'ALICE@EXAMPLE.COM' },
          { Name: 'alice ', Email: 'ALICE@EXAMPLE.COM' },
        ],
        rawCsvText: 'Name,Email\nalice ,ALICE@EXAMPLE.COM\nalice ,ALICE@EXAMPLE.COM',
        qualityScoreBefore: 58,
      },
      now
    );
    expect(job1.priceUsd).toBe(5);
    expect(job1.paymentStatus).toBe('unpaid');
    expect(job1.processingStatus).toBe('locked');

    // 2. Unpaid file CANNOT be processed or downloaded (402 Payment Required)
    await expect(store.claimPayPerFileJobForProcessing(owner, job1.id, now)).rejects.toMatchObject({
      status: 402,
      code: 'PAYMENT_REQUIRED',
    });
    await expect(store.getAuthorizedPayPerFileDownload(owner, job1.id)).rejects.toMatchObject({
      status: 402,
      code: 'PAYMENT_REQUIRED',
    });

    // 3. Unauthorized other user CANNOT inspect, process, or download job1 (403 Forbidden)
    await expect(store.getUserPayPerFileJob(attacker, job1.id)).rejects.toMatchObject({
      status: 403,
      code: 'JOB_FORBIDDEN',
    });
    await expect(store.claimPayPerFileJobForProcessing(attacker, job1.id, now)).rejects.toMatchObject({
      status: 403,
      code: 'JOB_FORBIDDEN',
    });
    await expect(store.getAuthorizedPayPerFileDownload(attacker, job1.id)).rejects.toMatchObject({
      status: 403,
      code: 'DOWNLOAD_FORBIDDEN',
    });

    // 4. Missing Stripe keys fails honestly with 503 (never fakes payment!)
    const prevKey = process.env.STRIPE_SECRET_KEY;
    const prevWh = process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    try {
      await expect(
        store.createPayPerFileCheckoutSession(owner, {
          jobId: job1.id,
          appBaseUrl: 'https://dataclean.example.com',
        })
      ).rejects.toMatchObject({
        status: 503,
        code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
      });
    } finally {
      if (prevKey !== undefined) process.env.STRIPE_SECRET_KEY = prevKey;
      if (prevWh !== undefined) process.env.STRIPE_WEBHOOK_SECRET = prevWh;
    }

    // 5. Failed payment webhook keeps file locked and logs failed payment
    await store.processVerifiedStripeEvent(
      {
        id: 'evt_ppf_fail_01',
        type: 'payment_intent.payment_failed',
        data: {
          object: {
            id: 'pi_fail_01',
            currency: 'usd',
            metadata: {
              uid: owner.uid,
              paymentType: 'pay_per_file',
              jobId: job1.id,
              planId: 'day_pass',
            },
          },
        },
      },
      now
    );
    const afterFail = await store.getUserPayPerFileJob(owner, job1.id);
    expect(afterFail.paymentStatus).toBe('failed');
    expect(afterFail.processingStatus).toBe('locked');
    await expect(store.claimPayPerFileJobForProcessing(owner, job1.id, now)).rejects.toMatchObject({
      status: 402,
      code: 'PAYMENT_REQUIRED',
    });

    // 6. Verified $5 Stripe checkout.session.completed unlocks ONLY job1
    const unlockRes = await store.processVerifiedStripeEvent(
      {
        id: 'evt_ppf_paid_01',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_ppf_01',
            payment_status: 'paid',
            amount_total: 500,
            currency: 'usd',
            payment_intent: 'pi_ppf_01',
            metadata: {
              uid: owner.uid,
              paymentType: 'pay_per_file',
              jobId: job1.id,
              planId: 'day_pass',
            },
          },
        },
      },
      now
    );
    expect(unlockRes.processed).toBe(true);

    // Replaying the same webhook event ID is deduplicated (no duplicate payment!)
    const dupWebhook = await store.processVerifiedStripeEvent(
      {
        id: 'evt_ppf_paid_01',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_ppf_01',
            payment_status: 'paid',
            amount_total: 500,
            currency: 'usd',
            metadata: {
              uid: owner.uid,
              paymentType: 'pay_per_file',
              jobId: job1.id,
              planId: 'day_pass',
            },
          },
        },
      },
      now
    );
    expect(dupWebhook.duplicate).toBe(true);

    // Second different webhook event for same already-paid job does NOT duplicate payment
    const secondWebhookSameJob = await store.processVerifiedStripeEvent(
      {
        id: 'evt_ppf_paid_01_retry',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_ppf_01',
            payment_status: 'paid',
            amount_total: 500,
            currency: 'usd',
            metadata: {
              uid: owner.uid,
              paymentType: 'pay_per_file',
              jobId: job1.id,
              planId: 'day_pass',
            },
          },
        },
      },
      now
    );
    expect(secondWebhookSameJob.action).toBe(`duplicate_pay_per_file_${job1.id}`);

    const billingSnap = await store.getUserBillingSnapshot(owner, now);
    const succeededForJob1 = billingSnap.recentPayments.filter(
      (p) => p.status === 'succeeded' && p.jobId === job1.id
    );
    expect(succeededForJob1).toHaveLength(1);
    expect(succeededForJob1[0].amountUsd).toBe(5);
    expect(succeededForJob1[0].fileName).toBe('customers_messy.csv');

    // 7. Claiming & completing job1 succeeds once; re-claiming returns alreadyCompleted (never consumes extra credit)
    const claim1 = await store.claimPayPerFileJobForProcessing(owner, job1.id, now);
    expect(claim1.alreadyCompleted).toBe(false);

    const completedJob1 = await store.completePayPerFileJob(
      owner,
      job1.id,
      {
        cleanedColumns: ['Name', 'Email'],
        cleanedRows: [{ Name: 'Alice', Email: 'alice@example.com' }],
        cleaningSummary: 'Removed 1 duplicate row and normalized casing.',
        analysisInsights: ['Dataset contains 1 unique customer record.'],
        changes: [
          {
            rowIndex: 0,
            column: 'Name',
            before: 'alice ',
            after: 'Alice',
            reason: 'Standardized casing & whitespace',
          },
        ],
        stats: {
          originalRows: 2,
          cleanedRows: 1,
          duplicatesRemoved: 1,
          fieldsNormalized: 2,
          missingFlagged: 0,
        },
        qualityScoreBefore: 58,
        qualityScoreAfter: 98,
      },
      now
    );
    expect(completedJob1.processingStatus).toBe('completed');
    expect(completedJob1.qualityScoreAfter).toBe(98);

    const reClaim = await store.claimPayPerFileJobForProcessing(owner, job1.id, now);
    expect(reClaim.alreadyCompleted).toBe(true);

    // 8. Owner CAN download completed paid job1; attacker STILL gets 403 Forbidden
    const dl = await store.getAuthorizedPayPerFileDownload(owner, job1.id);
    expect(dl.fileName).toBe('customers_messy.csv');
    expect(dl.cleanedRows).toHaveLength(1);
    await expect(store.getAuthorizedPayPerFileDownload(attacker, job1.id)).rejects.toMatchObject({
      status: 403,
      code: 'DOWNLOAD_FORBIDDEN',
    });

    // 9. Uploading a second file requires a NEW $5 payment (never auto-unlocked!)
    const job2 = await store.createPayPerFileJob(
      owner,
      {
        fileName: 'orders_next.xlsx',
        fileType: 'xlsx',
        fileSize: 2048,
        columns: ['OrderId', 'Total'],
        rows: [{ OrderId: '101', Total: '50' }],
        rawCsvText: 'OrderId,Total\n101,50',
        qualityScoreBefore: 80,
      },
      now
    );
    expect(job2.paymentStatus).toBe('unpaid');
    expect(job2.processingStatus).toBe('locked');
    await expect(store.claimPayPerFileJobForProcessing(owner, job2.id, now)).rejects.toMatchObject({
      status: 402,
      code: 'PAYMENT_REQUIRED',
    });
  });

  it('Admin Console: hydrates Firestore users (no HTTP 404), syncs RBAC roles, computes Revenue/Expenses/Profit accurately, and rejects invalid plan configs with 400', async () => {
    const store = new SaasStore(null);
    const admin = {
      uid: 'admin_root',
      email: 'bipashhansda91@gmail.com',
      displayName: 'Bipash Admin',
      emailVerified: true,
    };
    const now = new Date('2026-12-14T10:00:00Z');

    // 1. Managing a Firestore user NOT yet cached in saasStore must hydrate instead of throwing HTTP 404
    const updatedSub = await store.adminManageUserSubscription(
      admin,
      'firestore_only_uid_1',
      {
        planId: 'small',
        status: 'active',
        email: 'firestore-user@example.com',
        displayName: 'Firestore User',
      },
      now
    );
    expect(updatedSub.uid).toBe('firestore_only_uid_1');
    expect(updatedSub.planId).toBe('small');
    expect(updatedSub.email).toBe('firestore-user@example.com');

    // 2. Suspending & restoring another uncached Firestore user hydrates cleanly (no 404)
    const suspended = await store.adminSetUserSuspension(
      admin,
      'firestore_only_uid_2',
      true,
      'Abuse check',
      { email: 'second@example.com', displayName: 'Second User' }
    );
    expect(suspended.suspended).toBe(true);
    const restored = await store.adminSetUserSuspension(
      admin,
      'firestore_only_uid_2',
      false,
      'Cleared',
      { email: 'second@example.com', displayName: 'Second User' }
    );
    expect(restored.suspended).toBe(false);

    // 3. Promoting & revoking secondary admin syncs RBAC immediately
    const secondary = {
      uid: 'secondary_admin_uid',
      email: 'ops-admin@example.com',
      displayName: 'Ops Admin',
      emailVerified: true,
    };
    expect(store.isAdminUser(secondary)).toBe(false);
    await store.adminSetUserRole(admin, secondary.uid, 'admin', {
      email: secondary.email,
      displayName: secondary.displayName,
    });
    expect(store.isAdminUser(secondary)).toBe(true);
    await store.adminSetUserRole(admin, secondary.uid, 'user', {
      email: secondary.email,
      displayName: secondary.displayName,
    });
    expect(store.isAdminUser(secondary)).toBe(false);

    // 4. Verified $5 Pay Per File payment is included in Monthly Revenue & Estimated Profit
    const buyer = { uid: 'u_ppf_rev', email: 'ppf-buyer@example.com', emailVerified: true };
    const ppfJob = await store.createPayPerFileJob(
      buyer,
      {
        fileName: 'sales.csv',
        fileType: 'csv',
        fileSize: 512,
        columns: ['Item', 'Amount'],
        rows: [{ Item: 'A', Amount: '10' }],
        rawCsvText: 'Item,Amount\nA,10',
        qualityScoreBefore: 70,
      },
      now
    );
    await store.processVerifiedStripeEvent(
      {
        id: 'evt_admin_rev_ppf_1',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_admin_rev_ppf_1',
            payment_status: 'paid',
            amount_total: 500,
            currency: 'usd',
            metadata: {
              uid: buyer.uid,
              paymentType: 'pay_per_file',
              jobId: ppfJob.id,
              planId: 'day_pass',
            },
          },
        },
      },
      now
    );

    // Record real AI API expense so profit = revenue - actual expense
    const res = await store.reserveAiExecution(
      { uid: 'firestore_only_uid_1', email: 'firestore-user@example.com' },
      { model: 'gemini-4-hydrogen' },
      now
    );
    await store.settleAiExecution(
      { uid: 'firestore_only_uid_1', email: 'firestore-user@example.com' },
      {
        reservationId: res.reservationId,
        action: 'ai_clean',
        fileName: 'data.csv',
        model: 'gemini-4-hydrogen',
        inputTokens: 2000,
        outputTokens: 1000,
      },
      now
    );

    const snapshot = await store.getAdminDashboardSnapshot(now, admin);
    // Small ($99) + 1 verified $5 Pay Per File payment = $104
    expect(snapshot.kpis.monthlyRevenueUsd).toBe(104);
    expect(snapshot.kpis.actualAiApiExpensesUsd).toBeGreaterThan(0);
    expect(snapshot.kpis.estimatedProfitUsd).toBeCloseTo(
      snapshot.kpis.monthlyRevenueUsd - snapshot.kpis.actualAiApiExpensesUsd,
      4
    );
    expect(snapshot.kpis.successfulPayments).toBe(1);
    expect(snapshot.plans).toHaveLength(6);

    // 5. Invalid plan configuration values throw HTTP 400 (never 500 or NaN corruption)
    await expect(
      store.adminUpdatePlanConfig(admin, 'small', { monthlyPriceUsd: Number.NaN })
    ).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_PLAN_CONFIG',
    });
    await expect(
      store.adminUpdatePlanConfig(admin, 'small', { monthlyInputTokens: 100 })
    ).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_PLAN_CONFIG',
    });
    await expect(
      store.adminUpdatePlanConfig(admin, 'small', { aiCostBudgetUsd: -5 })
    ).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_PLAN_CONFIG',
    });
  });
});

