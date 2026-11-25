import React, { useState } from 'react';
import { Check, CheckCircle2, Crown, Info, ShieldCheck, Sparkles } from 'lucide-react';
import type { PlanTier, UserProfile } from '../types';

interface PricingViewProps {
  user: UserProfile;
  onGoToReferrals: () => void;
  onContactSupport?: (planName: string) => void;
}

interface PlanDefinition {
  id: PlanTier;
  name: string;
  audience: string;
  monthlyPrice: number;
  annualPrice: number;
  creditsLimit: string;
  rowsLimit: string;
  aiSpeed: string;
  highlights: string[];
}

const PLANS: PlanDefinition[] = [
  {
    id: 'free',
    name: 'Free Plan',
    audience: 'Try our core cleaning features',
    monthlyPrice: 0,
    annualPrice: 0,
    creditsLimit: '2 free credits (+2 per referral)',
    rowsLimit: 'Up to 200 rows / project',
    aiSpeed: 'Standard AI cleaning & entry',
    highlights: [
      '2 free project credits upon registration',
      '+2 bonus credits per verified referral',
      'Duplicate detection, missing value & format fixes',
      'CSV, Excel, JSON, PDF, DOCX & ZIP processing',
      'Excel (.xlsx), CSV, PDF, Word & ZIP exports',
    ],
  },
  {
    id: 'pro',
    name: 'Pro Plan',
    audience: 'For professionals & operations teams',
    monthlyPrice: 29,
    annualPrice: 24,
    creditsLimit: '50 project credits / month',
    rowsLimit: 'Up to 10,000 rows / project',
    aiSpeed: 'Priority AI batch processing',
    highlights: [
      '50 monthly project credits with rollover',
      'Advanced AI analysis & transformation templates',
      'Multi-page invoice & PDF batch extraction',
      'Full cell-by-cell audit history export',
      'Priority support & faster queue throughput',
    ],
  },
  {
    id: 'enterprise',
    name: 'Enterprise Plan',
    audience: 'For businesses & scaling pipelines',
    monthlyPrice: 119,
    annualPrice: 99,
    creditsLimit: 'Unlimited project credits',
    rowsLimit: 'Up to 250,000 rows / project',
    aiSpeed: 'Dedicated throughput & SLA',
    highlights: [
      'All Pro Plan features with unlimited workspaces',
      'Custom rulesets, compliance & retention controls',
      'Direct API & webhook export integrations',
      'Dedicated onboarding & data engineering SLA',
      'Admin audit exports & role-based controls',
    ],
  },
];

export function PricingView({ user, onGoToReferrals, onContactSupport }: PricingViewProps) {
  const [billing, setBilling] = useState<'monthly' | 'annual'>('annual');
  const [requestedPlan, setRequestedPlan] = useState<PlanTier | null>(null);

  const hasVerifiedPaidPlan = user.plan === 'pro' || user.plan === 'enterprise';

  return (
    <div className="space-y-7">
      {/* Blue-Purple Gradient Hero Banner */}
      <div className="rounded-2xl bg-gradient-to-r from-[#1d39a8] via-[#4f46e5] to-[#7c3aed] p-6 sm:p-8 text-white shadow-lg shadow-indigo-900/15 relative overflow-hidden">
        <div
          aria-hidden="true"
          className="absolute -right-14 -top-14 w-56 h-56 rounded-full bg-white/10 blur-2xl pointer-events-none"
        />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="flex items-start gap-4 max-w-2xl">
            <div className="w-12 h-12 rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
              <Crown className="w-6 h-6 text-amber-300" />
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
                Premium Plans
              </h1>
              <p className="mt-1 text-sm text-indigo-100">
                Unlock the full power of Smart DataClean AI with higher dataset capacity, priority processing, and expanded project credits.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs font-medium text-blue-100">
                <span className="inline-flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5 text-sky-300" /> More Credits
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5 text-sky-300" /> Advanced Features
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5 text-sky-300" /> Priority Support
                </span>
              </div>
            </div>
          </div>

          {/* Monthly / Yearly Toggle */}
          <div className="inline-flex items-center gap-1 p-1 bg-white/15 border border-white/20 rounded-xl self-start lg:self-center shrink-0">
            <button
              type="button"
              onClick={() => setBilling('monthly')}
              className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                billing === 'monthly'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-white/90 hover:bg-white/10'
              }`}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setBilling('annual')}
              className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                billing === 'annual'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-white/90 hover:bg-white/10'
              }`}
            >
              Yearly (Save 17%)
            </button>
          </div>
        </div>
      </div>

      {/* Verified Backend Subscription Confirmation (ONLY when Firestore confirms active paid plan) */}
      {hasVerifiedPaidPlan ? (
        <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-base font-bold text-emerald-950">
                Subscription Confirmed: {user.plan.toUpperCase()} Plan Active
              </h2>
              <p className="mt-0.5 text-xs sm:text-sm text-emerald-800">
                Verified from your Firestore account profile ({user.email}). Available balance:{' '}
                <strong className="font-mono tabular-nums">{user.credits} credits</strong>.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 bg-white border border-emerald-200 px-3 py-1.5 rounded-xl shrink-0 self-start sm:self-center">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            Backend Verified
          </span>
        </div>
      ) : (
        /* Honest Early-Access Notice (No fake payment checkout) */
        <div className="bg-white border border-indigo-100 rounded-2xl p-4 sm:p-5 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Info className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
            <div className="text-sm text-slate-700">
              <span className="font-semibold text-slate-900">Transparent Billing Status:</span>{' '}
              Automated online card checkout is not yet enabled—you will never be charged or shown a simulated payment receipt. Request an upgrade via our team or earn{' '}
              <strong>+2 verified credits</strong> per referral today.
            </div>
          </div>
          <button
            type="button"
            onClick={onGoToReferrals}
            className="min-h-[40px] px-4 py-2 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-xl transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto cursor-pointer"
          >
            Earn +2 Free Credits
          </button>
        </div>
      )}

      {/* Plan Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
        {PLANS.map((plan) => {
          const isCurrent = user.plan === plan.id;
          const isRecommended = plan.id === 'pro';
          const price = billing === 'annual' ? plan.annualPrice : plan.monthlyPrice;

          return (
            <div
              key={plan.id}
              className={`bg-white rounded-2xl p-6 flex flex-col justify-between transition-shadow ${
                isRecommended
                  ? 'border-2 border-violet-600 shadow-lg shadow-violet-600/10'
                  : 'border border-indigo-100 shadow-2xs'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-slate-500">{plan.audience}</p>
                  {isRecommended && (
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-violet-700">
                      <Sparkles className="w-3.5 h-3.5" />
                      Most Popular
                    </span>
                  )}
                </div>
                <h2 className="mt-2 text-xl font-extrabold text-slate-900">{plan.name}</h2>

                <div className="mt-4 flex items-baseline gap-1">
                  <span className="text-3xl font-extrabold font-mono tabular-nums text-slate-900">
                    ${price}
                  </span>
                  <span className="text-sm text-slate-500">
                    / month{billing === 'annual' && price > 0 ? ', billed yearly' : ''}
                  </span>
                </div>

                <p className="mt-2 text-xs font-mono text-indigo-700 font-medium">
                  {plan.creditsLimit}
                </p>

                <ul className="mt-6 pt-5 border-t border-slate-100 space-y-3">
                  {plan.highlights.map((item) => (
                    <li key={item} className="flex items-start gap-2.5 text-sm text-slate-700">
                      <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-8">
                {isCurrent ? (
                  <button
                    type="button"
                    disabled
                    className="w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-xl cursor-default"
                  >
                    Current Active Plan
                  </button>
                ) : requestedPlan === plan.id ? (
                  <div className="space-y-2">
                    <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-900 text-center font-medium">
                      Payment gateway not yet active. Message our admin team to authorize {plan.name}.
                    </div>
                    {onContactSupport && (
                      <button
                        type="button"
                        onClick={() => onContactSupport(plan.name)}
                        className="w-full min-h-[40px] px-3 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Message Admin for {plan.name}
                      </button>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setRequestedPlan(plan.id)}
                    className={`w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold rounded-xl transition-all whitespace-nowrap cursor-pointer ${
                      isRecommended
                        ? 'bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 text-white shadow-md shadow-indigo-600/20'
                        : 'bg-[#0a1e4f] hover:bg-indigo-900 text-white'
                    }`}
                  >
                    {plan.id === 'enterprise' ? 'Contact Sales' : `Request ${plan.name}`}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Concrete Limits Comparison Matrix */}
      <div className="bg-white border border-indigo-100 rounded-2xl shadow-2xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-base font-bold text-slate-900">Plan Limits &amp; Capabilities</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-indigo-50/40 text-xs font-semibold text-slate-600">
                <th className="py-3 px-6">Capability</th>
                <th className="py-3 px-4">Free Plan</th>
                <th className="py-3 px-4 text-indigo-700">Pro Plan</th>
                <th className="py-3 px-6">Enterprise</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <td className="py-3.5 px-6 font-medium text-slate-900">Project Credit Allocation</td>
                <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-slate-700">2 free + referrals</td>
                <td className="py-3.5 px-4 font-mono text-xs tabular-nums font-semibold text-indigo-700">50 / month</td>
                <td className="py-3.5 px-6 font-mono text-xs tabular-nums text-slate-700">Unlimited</td>
              </tr>
              <tr>
                <td className="py-3.5 px-6 font-medium text-slate-900">Row Capacity per Project</td>
                <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-slate-700">200 rows</td>
                <td className="py-3.5 px-4 font-mono text-xs tabular-nums font-semibold text-indigo-700">10,000 rows</td>
                <td className="py-3.5 px-6 font-mono text-xs tabular-nums text-slate-700">250,000 rows</td>
              </tr>
              <tr>
                <td className="py-3.5 px-6 font-medium text-slate-900">AI Data Cleaning &amp; Diffs</td>
                <td className="py-3.5 px-4 text-slate-700">Included</td>
                <td className="py-3.5 px-4 text-slate-900 font-medium">Included + Templates</td>
                <td className="py-3.5 px-6 text-slate-700">Custom Rulesets</td>
              </tr>
              <tr>
                <td className="py-3.5 px-6 font-medium text-slate-900">AI Image / Document Entry</td>
                <td className="py-3.5 px-4 text-slate-700">Single Document</td>
                <td className="py-3.5 px-4 text-slate-900 font-medium">Multi-Document Batch</td>
                <td className="py-3.5 px-6 text-slate-700">API &amp; Webhook Ingestion</td>
              </tr>
              <tr>
                <td className="py-3.5 px-6 font-medium text-slate-900">Export Formats</td>
                <td className="py-3.5 px-4 text-slate-700">PDF, DOCX, XLSX, CSV, JSON, ZIP</td>
                <td className="py-3.5 px-4 text-slate-900 font-medium">All + Audit Log</td>
                <td className="py-3.5 px-6 text-slate-700">All + Direct Warehouse</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
