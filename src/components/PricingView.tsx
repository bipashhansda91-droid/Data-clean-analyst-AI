import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  Crown,
  ExternalLink,
  FileSpreadsheet,
  Info,
  Loader2,
  ShieldCheck,
  Sparkles,
  Tag,
  XCircle,
} from 'lucide-react';
import type { UserProfile } from '../types';
import {
  getPayPerFileOfferForRegion,
  normalizePlanId,
  type PublicPlanConfig,
  type RegionalPayPerFileOffer,
  type SaasPlanId,
  type SpecialOfferRegion,
  type UserBillingSnapshot,
} from '../shared/saasPlans';
import {
  cancelActiveSubscription,
  createPlanCheckoutSession,
  detectBrowserRegionHint,
  fetchPublicPlans,
  getFallbackPublicPlans,
} from '../services/saasService';

interface PricingViewProps {
  user?: UserProfile | null;
  billing?: UserBillingSnapshot | null;
  onBillingUpdated?: () => Promise<void> | void;
  onOpenPayPerFile?: () => void;
  onGoToReferrals?: () => void;
  onContactSupport?: (planName: string) => void;
  onSelectPlanUnauthenticated?: (planId: SaasPlanId) => void;
  variant?: 'dashboard' | 'public';
}

function formatNumber(n: number): string {
  return Number.isFinite(n) ? n.toLocaleString('en-US') : '0';
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatCurrencyUsd(amount: number, currency = 'usd'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: safe % 1 === 0 ? 0 : 2,
    }).format(safe);
  } catch {
    return `$${safe.toFixed(2)}`;
  }
}

export function PricingView({
  user = null,
  billing = null,
  onBillingUpdated,
  onOpenPayPerFile,
  onGoToReferrals,
  onContactSupport,
  onSelectPlanUnauthenticated,
  variant = 'dashboard',
}: PricingViewProps) {
  const initialRegion = billing?.detectedRegion ?? detectBrowserRegionHint();
  const [plans, setPlans] = useState<PublicPlanConfig[]>(() =>
    getFallbackPublicPlans(initialRegion)
  );
  const [detectedRegion, setDetectedRegion] = useState<SpecialOfferRegion>(initialRegion);
  const [payPerFileOffer, setPayPerFileOffer] = useState<RegionalPayPerFileOffer>(() =>
    billing?.payPerFileOffer ?? getPayPerFileOfferForRegion(initialRegion)
  );
  const [loadingPlans, setLoadingPlans] = useState(true);
  const [busyPlanId, setBusyPlanId] = useState<SaasPlanId | null>(null);
  const [isCanceling, setIsCanceling] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'info' | 'success' | 'error';
    title: string;
    message: string;
    showSupportAction?: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    void fetchPublicPlans()
      .then((res) => {
        if (!active) return;
        if (res.plans.length > 0) {
          setPlans(res.plans);
        }
        if (res.detectedRegion) {
          setDetectedRegion(res.detectedRegion);
        }
        if (res.payPerFileOffer) {
          setPayPerFileOffer(res.payPerFileOffer);
        }
      })
      .finally(() => {
        if (active) setLoadingPlans(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const currentPlanId: SaasPlanId | null = billing
    ? billing.planId
    : user
      ? normalizePlanId(user.plan)
      : null;

  const isPublicMode = variant === 'public' || !user;

  const effectiveRegion = billing?.detectedRegion ?? detectedRegion;
  const effectiveOffer = billing?.payPerFileOffer ?? payPerFileOffer;
  const singleFilePriceUsd = effectiveOffer.priceUsd;
  const isIndiaOffer = effectiveRegion === 'IN';

  const handleChoosePlan = async (plan: PublicPlanConfig) => {
    setFeedback(null);

    if (isPublicMode) {
      onSelectPlanUnauthenticated?.(plan.id);
      return;
    }

    if (plan.id === 'day_pass' && onOpenPayPerFile) {
      onOpenPayPerFile();
      return;
    }

    const canRepurchaseDayPass =
      plan.id === 'day_pass' &&
      currentPlanId === 'day_pass' &&
      (billing?.dailyFilesRemaining ?? 1) === 0;

    if (plan.id === currentPlanId && !canRepurchaseDayPass) {
      return;
    }

    if (plan.id === 'free') {
      setFeedback({
        type: 'info',
        title: 'Switch to Free Plan',
        message: `To move from a monthly paid subscription back to the Free Plan, cancel your active subscription below. If you used the $${singleFilePriceUsd} Pay Per File pass, it expires after 1 file with zero recurring billing.`,
      });
      return;
    }

    setBusyPlanId(plan.id);
    try {
      const result = await createPlanCheckoutSession(plan.id);
      if (result.checkoutUrl && /^https:\/\//i.test(result.checkoutUrl)) {
        window.location.assign(result.checkoutUrl);
        return;
      }
      setFeedback({
        type: 'error',
        title: 'Checkout Redirect Unavailable',
        message: 'The payment session did not return a valid checkout URL. Please try again.',
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Unable to start checkout session right now.';
      const isNotConfigured =
        message.toLowerCase().includes('not yet configured') ||
        message.toLowerCase().includes('stripe');
      setFeedback({
        type: isNotConfigured ? 'info' : 'error',
        title: isNotConfigured ? 'Stripe Checkout Setup Required' : 'Checkout Error',
        message,
        showSupportAction: plan.name,
      });
    } finally {
      setBusyPlanId(null);
    }
  };

  const handleCancelSubscription = async () => {
    setIsCanceling(true);
    setFeedback(null);
    try {
      await cancelActiveSubscription();
      setConfirmCancel(false);
      setFeedback({
        type: 'success',
        title: 'Subscription Cancellation Scheduled',
        message:
          'Your paid subscription has been marked to cancel at the end of the current billing cycle. No future renewals will be billed.',
      });
      await onBillingUpdated?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        title: 'Could Not Cancel Subscription',
        message: err instanceof Error ? err.message : 'Unable to cancel subscription right now.',
      });
    } finally {
      setIsCanceling(false);
    }
  };

  return (
    <div className="space-y-7">
      {/* Header Banner */}
      <div className="rounded-2xl bg-gradient-to-r from-[#0f2460] via-[#3730a3] to-[#6d28d9] p-6 sm:p-8 text-white shadow-lg shadow-indigo-950/20 relative overflow-hidden">
        <div
          aria-hidden="true"
          className="absolute -right-14 -top-14 w-60 h-60 rounded-full bg-cyan-400/15 blur-3xl pointer-events-none"
        />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="flex items-start gap-4 max-w-3xl">
            <div className="w-12 h-12 rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
              <Crown className="w-6 h-6 text-amber-300" />
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
                Data Clean AI Pricing Plans
              </h1>
              <p className="mt-1.5 text-sm text-indigo-100 leading-relaxed">
                Start with <strong>1 free file</strong>, process <strong>1 PDF, CSV, or Excel file for ${singleFilePriceUsd}</strong> (<em>Pay once, process one file. Pay again for your next file.</em>), or subscribe monthly for <strong>2 files/day</strong> resetting at 12:00 AM Asia/Kolkata.
              </p>
              <div className="mt-3.5 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-xs font-medium text-blue-100">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-cyan-300" />
                  Webhook-Verified Payments
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-cyan-300" />
                  ${singleFilePriceUsd} Single-File Pass (PDF, CSV &amp; Excel)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <FileSpreadsheet className="w-3.5 h-3.5 text-cyan-300" />
                  Refer Friend (2 Files) → +1 Bonus File
                </span>
              </div>
            </div>
          </div>

          {!isPublicMode && billing && (
            <div className="rounded-xl bg-white/12 border border-white/20 px-4 py-3 text-xs shrink-0 space-y-1">
              <div className="text-indigo-200 uppercase tracking-wider text-[10px] font-semibold">
                Your Active Tier
              </div>
              <div className="text-base font-bold text-white flex items-center gap-2">
                <span>{billing.planName}</span>
                <span className="text-xs font-mono font-semibold text-cyan-200">
                  {billing.billingInterval === 'day'
                    ? `$${billing.monthlyPriceUsd}/day`
                    : billing.billingInterval === 'free'
                      ? '$0'
                      : `$${billing.monthlyPriceUsd}/mo`}
                </span>
              </div>
              <div className="text-indigo-100 font-mono tabular-nums">
                {billing.isPaidPlan
                  ? `Daily Files: ${billing.dailyFilesUsed}/${billing.dailyFilesLimit ?? (billing.planId === 'day_pass' ? 1 : 2)}`
                  : `Free Files: ${billing.monthlyFilesUsed}/${billing.monthlyFilesLimit ?? 1} total`}
                {billing.bonusFilesRemaining > 0 && (
                  <span className="text-emerald-300"> (+{billing.bonusFilesRemaining} bonus)</span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`rounded-2xl p-4 sm:p-5 border flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
            feedback.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-900'
              : feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : 'bg-indigo-50 border-indigo-200 text-indigo-950'
          }`}
        >
          <div className="flex items-start gap-3">
            {feedback.type === 'error' ? (
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            ) : feedback.type === 'success' ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <Info className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
            )}
            <div className="text-sm">
              <p className="font-bold">{feedback.title}</p>
              <p className="mt-0.5 text-xs sm:text-sm opacity-90">{feedback.message}</p>
            </div>
          </div>

          {feedback.showSupportAction && onContactSupport && (
            <button
              type="button"
              onClick={() => onContactSupport(feedback.showSupportAction!)}
              className="min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer"
            >
              Contact Admin Support
            </button>
          )}
        </div>
      )}

      {/* Six Subscription & Single-File Plan Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5 items-stretch">
        {plans.map((plan) => {
          const isCurrent = !isPublicMode && currentPlanId === plan.id;
          const isDayPass = plan.id === 'day_pass' || plan.billingInterval === 'day';
          const effectiveCardPriceUsd = isDayPass ? singleFilePriceUsd : plan.monthlyPriceUsd;
          const showIndiaSpecialBadge = isDayPass && isIndiaOffer && effectiveOffer.originalPriceUsd !== null;
          const canRepurchaseDayPass =
            isCurrent && isDayPass && (billing?.dailyFilesRemaining ?? 1) === 0;
          const isPopular = Boolean(plan.isPopular);
          const isBusy = busyPlanId === plan.id;
          const isPaid = effectiveCardPriceUsd > 0;
          const priceSuffix =
            plan.billingInterval === 'day'
              ? 'per file (1 file access)'
              : plan.billingInterval === 'free'
                ? 'one-time'
                : '/month';
          const tokenSuffix = isDayPass ? '/file' : '/mo';
          const fileLimitLabel =
            isDayPass
              ? `1 file only ($${effectiveCardPriceUsd})`
              : plan.dailyFileLimit !== null
                ? `${plan.dailyFileLimit} ${plan.dailyFileLimit === 1 ? 'file' : 'files'}/day`
                : `${plan.monthlyFileLimit ?? 1} ${(plan.monthlyFileLimit ?? 1) === 1 ? 'file' : 'files'} total`;

          return (
            <div
              key={plan.id}
              className={`rounded-2xl p-5 flex flex-col justify-between transition-all ${
                isPublicMode
                  ? isPopular
                    ? 'bg-[#0f1d45] border-2 border-cyan-400 shadow-xl shadow-cyan-500/15 text-white'
                    : isDayPass
                      ? 'bg-[#0e1b42] border border-emerald-400/50 text-white'
                      : 'bg-[#0b1536]/95 border border-white/12 text-white'
                  : isPopular
                    ? 'bg-white border-2 border-indigo-600 shadow-lg shadow-indigo-600/12 text-slate-900'
                    : isDayPass
                      ? 'bg-white border-2 border-emerald-500/70 shadow-sm text-slate-900'
                      : 'bg-white border border-slate-200 shadow-2xs text-slate-900'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2 min-h-[24px]">
                  <span
                    className={`text-[11px] font-bold uppercase tracking-wider ${
                      isPublicMode ? 'text-cyan-300' : 'text-indigo-700'
                    }`}
                  >
                    {plan.name}
                  </span>
                  {isPopular && (
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-md ${
                        isPublicMode
                          ? 'bg-cyan-400/20 text-cyan-200 border border-cyan-400/40'
                          : 'bg-indigo-600 text-white'
                      }`}
                    >
                      <Sparkles className="w-3 h-3" />
                      Most Popular
                    </span>
                  )}
                  {isDayPass && !isPopular && (
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-md ${
                        showIndiaSpecialBadge
                          ? isPublicMode
                            ? 'bg-amber-400/20 text-amber-200 border border-amber-400/40'
                            : 'bg-amber-500 text-slate-950'
                          : isPublicMode
                            ? 'bg-emerald-400/20 text-emerald-200 border border-emerald-400/40'
                            : 'bg-emerald-600 text-white'
                      }`}
                    >
                      {showIndiaSpecialBadge ? (
                        <>
                          <Tag className="w-3 h-3" />
                          <span>SPECIAL OFFER</span>
                        </>
                      ) : (
                        <span>1 File Access Only</span>
                      )}
                    </span>
                  )}
                </div>

                <h2
                  className={`mt-2 text-lg font-extrabold tracking-tight ${
                    isPublicMode ? 'text-white' : 'text-slate-900'
                  }`}
                >
                  {showIndiaSpecialBadge ? 'India Special Offer' : plan.name}
                </h2>
                <p
                  className={`mt-1 text-xs leading-relaxed ${
                    isPublicMode ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  {plan.tagline}
                </p>

                {/* Price */}
                {showIndiaSpecialBadge ? (
                  <div className="mt-4 space-y-1">
                    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                      <div>
                        <span
                          className={`block text-[10px] font-semibold uppercase tracking-wide ${
                            isPublicMode ? 'text-slate-400' : 'text-slate-500'
                          }`}
                        >
                          Original Price
                        </span>
                        <span className="text-lg font-bold font-mono tabular-nums line-through text-slate-400">
                          ${effectiveOffer.originalPriceUsd}
                        </span>
                      </div>
                      <div>
                        <span
                          className={`block text-[10px] font-bold uppercase tracking-wide ${
                            isPublicMode ? 'text-emerald-300' : 'text-emerald-700'
                          }`}
                        >
                          Offer Price
                        </span>
                        <div className="flex items-baseline gap-1.5">
                          <span
                            className={`text-3xl font-extrabold font-mono tabular-nums ${
                              isPublicMode ? 'text-white' : 'text-slate-900'
                            }`}
                          >
                            ${effectiveCardPriceUsd}
                          </span>
                          <span
                            className={`text-xs font-medium ${
                              isPublicMode ? 'text-slate-300' : 'text-slate-500'
                            }`}
                          >
                            {priceSuffix}
                          </span>
                        </div>
                      </div>
                    </div>
                    <p
                      className={`text-[11px] font-semibold ${
                        isPublicMode ? 'text-amber-300' : 'text-amber-700'
                      }`}
                    >
                      Limited Time Offer · PDF upload &amp; download available
                    </p>
                  </div>
                ) : (
                  <div className="mt-4 flex items-baseline gap-1.5">
                    <span
                      className={`text-3xl font-extrabold font-mono tabular-nums ${
                        isPublicMode ? 'text-white' : 'text-slate-900'
                      }`}
                    >
                      ${effectiveCardPriceUsd}
                    </span>
                    <span
                      className={`text-xs font-medium ${
                        isPublicMode ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {priceSuffix}
                    </span>
                  </div>
                )}

                {/* Exact Quotas Block (Input Tokens, Output Tokens, Daily/Total File Limit) */}
                <div
                  className={`mt-4 rounded-xl p-3 space-y-2 text-xs border ${
                    isPublicMode
                      ? 'bg-white/5 border-white/10'
                      : 'bg-slate-50 border-slate-200/80'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={isPublicMode ? 'text-slate-300' : 'text-slate-600'}>
                      Input Tokens
                    </span>
                    <span
                      className={`font-mono font-bold tabular-nums ${
                        isPublicMode ? 'text-cyan-200' : 'text-slate-900'
                      }`}
                    >
                      {formatNumber(plan.monthlyInputTokens)}{tokenSuffix}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className={isPublicMode ? 'text-slate-300' : 'text-slate-600'}>
                      Output Tokens
                    </span>
                    <span
                      className={`font-mono font-bold tabular-nums ${
                        isPublicMode ? 'text-cyan-200' : 'text-slate-900'
                      }`}
                    >
                      {formatNumber(plan.monthlyOutputTokens)}{tokenSuffix}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-current/10">
                    <span className={isPublicMode ? 'text-slate-300' : 'text-slate-600'}>
                      {isDayPass ? 'Per-Day Limit' : isPaid ? 'Daily File Limit' : 'Total File Limit'}
                    </span>
                    <span
                      className={`font-mono font-bold tabular-nums ${
                        isPublicMode ? 'text-emerald-300' : 'text-indigo-700'
                      }`}
                    >
                      {fileLimitLabel}
                    </span>
                  </div>
                </div>

                {/* Included Features */}
                <ul className="mt-5 space-y-2.5">
                  {plan.features.map((feature) => (
                    <li
                      key={feature}
                      className={`flex items-start gap-2 text-xs leading-snug ${
                        isPublicMode ? 'text-slate-200' : 'text-slate-700'
                      }`}
                    >
                      <Check
                        className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                          isPublicMode ? 'text-cyan-300' : 'text-emerald-600'
                        }`}
                      />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Action Button */}
              <div className="mt-6 pt-4 border-t border-current/10">
                {isCurrent && !isDayPass ? (
                  <button
                    type="button"
                    disabled
                    className={`w-full min-h-[42px] px-3 py-2 text-xs font-bold rounded-xl cursor-default ${
                      isPublicMode
                        ? 'bg-white/10 text-cyan-200 border border-cyan-400/30'
                        : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                    }`}
                  >
                    Current Active Plan
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(busyPlanId) || loadingPlans}
                    onClick={() => void handleChoosePlan(plan)}
                    className={`w-full min-h-[42px] px-3 py-2 text-xs font-bold rounded-xl transition-all inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 ${
                      isPopular
                        ? 'bg-gradient-to-r from-cyan-500 via-blue-600 to-violet-600 hover:from-cyan-400 hover:via-blue-500 hover:to-violet-500 text-white shadow-md shadow-indigo-600/25'
                        : isDayPass
                          ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs'
                          : isPublicMode
                            ? 'bg-white/12 hover:bg-white/20 text-white border border-white/15'
                            : 'bg-[#0f172a] hover:bg-indigo-900 text-white'
                    }`}
                  >
                    {isBusy ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Starting Checkout...</span>
                      </>
                    ) : (
                      <>
                        <span>
                          {isDayPass
                            ? `Pay $${effectiveCardPriceUsd} & Process One File`
                            : isPublicMode
                              ? `Choose ${plan.name}`
                              : isPaid
                                ? `Choose ${plan.name}`
                                : 'Choose Free'}
                        </span>
                        {!isPublicMode && isPaid && !isDayPass && <ExternalLink className="w-3.5 h-3.5" />}
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Paid Daily Reset & Free Monthly Policy Note */}
      <div
        className={`rounded-2xl p-4 sm:p-5 border text-xs sm:text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
          isPublicMode
            ? 'bg-[#0b1536]/80 border-white/10 text-slate-300'
            : 'bg-slate-50 border-slate-200 text-slate-600'
        }`}
      >
        <div className="space-y-1">
          <p className={`font-semibold ${isPublicMode ? 'text-white' : 'text-slate-900'}`}>
            File Allowance, Single-File Access &amp; Referral Bonus Rules
          </p>
          <p className="text-xs leading-relaxed">
            The <strong>Free ($0)</strong> plan includes <strong>1 file total</strong> (one-time allowance, not per month). Need just one file? Choose the{' '}
            <strong>
              ${singleFilePriceUsd} Pay Per File
              {isIndiaOffer && effectiveOffer.originalPriceUsd
                ? ` (India Special Offer, Original $${effectiveOffer.originalPriceUsd})`
                : ''}
            </strong>{' '}
            option for <strong>only 1 file access</strong> (PDF, CSV &amp; Excel upload/download supported, no recurring fee). Monthly plans (Small, Medium, Long, Very Long) allow <strong>2 files/day</strong> resetting at <strong>12:00 AM Asia/Kolkata</strong>. Plus, when a friend you refer uses <strong>2 files</strong>, you receive <strong>+1 bonus file</strong> (one-time per friend).
          </p>
        </div>
        {!isPublicMode && onGoToReferrals && (
          <button
            type="button"
            onClick={onGoToReferrals}
            className="min-h-[38px] px-4 py-2 text-xs font-semibold text-indigo-700 bg-white border border-indigo-200 hover:bg-indigo-50 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Refer a Friend for +1 Bonus File
          </button>
        )}
      </div>

      {/* Authenticated Subscription Management & Payment History */}
      {!isPublicMode && billing && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Subscription Status Card */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-6 space-y-5 shadow-2xs">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center">
                  <CreditCard className="w-4 h-4 text-indigo-600" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Subscription Management</h3>
                  <p className="text-xs text-slate-500">Backend-verified billing status</p>
                </div>
              </div>
              <span
                className={`text-xs font-bold px-2.5 py-1 rounded-lg capitalize ${
                  billing.subscriptionStatus === 'active'
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : billing.subscriptionStatus === 'canceled'
                      ? 'bg-amber-50 text-amber-800 border border-amber-200'
                      : 'bg-rose-50 text-rose-700 border border-rose-200'
                }`}
              >
                {billing.subscriptionStatus.replace('_', ' ')}
              </span>
            </div>

            <div className="divide-y divide-slate-100 text-sm">
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-500">Current Plan</span>
                <span className="font-bold text-slate-900">
                  {billing.planName} (
                  {billing.billingInterval === 'day'
                    ? `$${billing.monthlyPriceUsd}/day`
                    : billing.billingInterval === 'free'
                      ? '$0'
                      : `$${billing.monthlyPriceUsd}/mo`}
                  )
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-500 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-slate-400" />
                  {billing.planId === 'day_pass' ? 'Pass Expires' : 'Renewal / Cycle End'}
                </span>
                <span className="font-mono text-xs font-semibold text-slate-900">
                  {formatDate(billing.renewalDate)}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-500">Input Tokens Remaining</span>
                <span className="font-mono text-xs font-bold tabular-nums text-slate-900">
                  {formatNumber(billing.monthlyInputTokensRemaining)} / {formatNumber(billing.monthlyInputTokensLimit)}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-500">Output Tokens Remaining</span>
                <span className="font-mono text-xs font-bold tabular-nums text-slate-900">
                  {formatNumber(billing.monthlyOutputTokensRemaining)} / {formatNumber(billing.monthlyOutputTokensLimit)}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-500">
                  {billing.isPaidPlan ? 'Daily Files Remaining' : 'Free Files Remaining'}
                </span>
                <span className="font-mono text-xs font-bold tabular-nums text-indigo-700">
                  {billing.isPaidPlan
                    ? `${billing.dailyFilesRemaining ?? 0} / ${billing.dailyFilesLimit ?? (billing.planId === 'day_pass' ? 1 : 2)}`
                    : `${billing.monthlyFilesRemaining ?? 0} / ${billing.monthlyFilesLimit ?? 1} total`}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-500">Referral Bonus Files</span>
                <span className="font-mono text-xs font-bold tabular-nums text-emerald-700">
                  {billing.bonusFilesRemaining} available ({billing.referralBonusFilesEarned} earned)
                </span>
              </div>
            </div>

            {billing.planId === 'day_pass' && billing.subscriptionStatus === 'active' && (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                Your <strong>${billing.monthlyPriceUsd} Single-File Pass</strong> unlocks <strong>only 1 file access</strong> (with PDF, CSV &amp; Excel upload/download) and never auto-renews.
              </div>
            )}

            {billing.planId !== 'free' &&
              billing.planId !== 'day_pass' &&
              billing.subscriptionStatus === 'active' &&
              !billing.cancelAtPeriodEnd && (
                <div className="pt-2">
                  {!confirmCancel ? (
                    <button
                      type="button"
                      onClick={() => setConfirmCancel(true)}
                      className="w-full min-h-[40px] px-4 py-2 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl transition-colors cursor-pointer"
                    >
                      Cancel Subscription at Period End
                    </button>
                  ) : (
                    <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 space-y-2.5">
                      <p className="text-xs text-rose-900 font-medium">
                        Confirm cancellation? Your subscription stays active until{' '}
                        <strong>{formatDate(billing.renewalDate)}</strong>, then moves to the Free plan.
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isCanceling}
                          onClick={() => void handleCancelSubscription()}
                          className="flex-1 min-h-[36px] px-3 py-1.5 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg cursor-pointer disabled:opacity-60 inline-flex items-center justify-center gap-1.5"
                        >
                          {isCanceling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          Confirm Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isCanceling}
                          onClick={() => setConfirmCancel(false)}
                          className="flex-1 min-h-[36px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                        >
                          Keep Plan
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
          </div>

          {/* Payment History Table */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">Payment History</h3>
                <p className="text-xs text-slate-500">
                  Verified billing events synced via server webhooks
                </p>
              </div>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {billing.recentPayments.length} record{billing.recentPayments.length === 1 ? '' : 's'}
              </span>
            </div>

            {billing.recentPayments.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500 flex-1 flex flex-col items-center justify-center">
                <CreditCard className="w-7 h-7 text-slate-300 mb-2" />
                <p className="font-medium text-slate-700">No verified payments yet</p>
                <p className="text-xs text-slate-500 mt-1">
                  Completed subscriptions, renewals, and failed billing attempts will appear here automatically.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs sm:text-sm">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4">Plan</th>
                      <th className="py-3 px-4">Amount</th>
                      <th className="py-3 px-4">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {billing.recentPayments.map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono text-xs text-slate-600 whitespace-nowrap">
                          {formatDate(p.createdAt)}
                        </td>
                        <td className="py-3 px-4 font-semibold text-slate-900">
                          <span className="capitalize">
                            {p.planName || p.planId.replace('_', ' ')}
                          </span>
                          {p.fileName && (
                            <span className="block text-[11px] font-normal text-slate-500 truncate max-w-[220px]">
                              File: {p.fileName}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono font-semibold tabular-nums text-slate-900">
                          {formatCurrencyUsd(p.amountUsd, p.currency)}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-flex items-center gap-1 text-xs font-semibold ${
                              p.status === 'succeeded'
                                ? 'text-emerald-700'
                                : p.status === 'failed'
                                  ? 'text-rose-700'
                                  : 'text-amber-700'
                            }`}
                          >
                            {p.status === 'succeeded' ? (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            ) : p.status === 'failed' ? (
                              <XCircle className="w-3.5 h-3.5" />
                            ) : (
                              <Clock className="w-3.5 h-3.5" />
                            )}
                            <span className="capitalize">{p.status}</span>
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
