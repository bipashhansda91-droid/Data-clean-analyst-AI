import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CreditCard,
  Database,
  FileText,
  HelpCircle,
  Lock,
  Scale,
  ShieldCheck,
} from 'lucide-react';
import type { PublicPlanConfig } from '../shared/saasPlans';
import {
  detectBrowserRegionHint,
  fetchPublicPlans,
  getFallbackPublicPlans,
} from '../services/saasService';

export type PolicyPageType = 'privacy' | 'terms' | 'subscription-policy';

interface PolicyPagesViewProps {
  policy: PolicyPageType;
  variant?: 'public' | 'dashboard';
  onSwitchPolicy: (next: PolicyPageType) => void;
  onBack: () => void;
  onOpenSupport?: () => void;
  onOpenPricing?: () => void;
}

interface PolicyFooterProps {
  variant?: 'dark' | 'light';
  activePolicy?: PolicyPageType | null;
  onOpenPolicy: (policy: PolicyPageType) => void;
}

const POLICY_TABS: Array<{
  id: PolicyPageType;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'privacy', label: 'Privacy Policy', icon: ShieldCheck },
  { id: 'terms', label: 'Terms & Conditions', icon: Scale },
  { id: 'subscription-policy', label: 'Subscription Policy', icon: CreditCard },
];

function formatNumber(n: number): string {
  return Number.isFinite(n) ? n.toLocaleString('en-US') : '0';
}

export function PolicyFooter({
  variant = 'light',
  activePolicy = null,
  onOpenPolicy,
}: PolicyFooterProps) {
  const isDark = variant === 'dark';

  return (
    <footer
      aria-label="Legal and policy links"
      className={
        isDark
          ? 'relative z-10 border-t border-white/10 bg-[#050b1f]/85 backdrop-blur-md'
          : 'mt-12 pt-6 border-t border-indigo-100/90'
      }
    >
      <div
        className={
          isDark
            ? 'max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs'
            : 'flex flex-col sm:flex-row items-center justify-between gap-3 text-xs pb-2'
        }
      >
        <p className={isDark ? 'text-slate-400 text-center sm:text-left' : 'text-slate-500 text-center sm:text-left'}>
          © {new Date().getFullYear()} DataClean AI. All rights reserved.
        </p>

        <nav
          aria-label="Policy navigation"
          className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2"
        >
          {POLICY_TABS.map((item) => {
            const isActive = activePolicy === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onOpenPolicy(item.id)}
                className={`font-medium transition-colors cursor-pointer ${
                  isDark
                    ? isActive
                      ? 'text-cyan-300 underline underline-offset-4'
                      : 'text-slate-300 hover:text-cyan-200'
                    : isActive
                      ? 'text-indigo-700 font-semibold underline underline-offset-4'
                      : 'text-slate-600 hover:text-indigo-700'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </div>
    </footer>
  );
}

export function PolicyPagesView({
  policy,
  variant = 'dashboard',
  onSwitchPolicy,
  onBack,
  onOpenSupport,
  onOpenPricing,
}: PolicyPagesViewProps) {
  const [plans, setPlans] = useState<PublicPlanConfig[]>(() => getFallbackPublicPlans());
  const [detectedRegion, setDetectedRegion] = useState(() => detectBrowserRegionHint());
  const isDark = variant === 'public';

  useEffect(() => {
    let active = true;
    void fetchPublicPlans().then((res) => {
      if (!active) return;
      if (res.plans.length > 0) {
        setPlans(res.plans);
      }
      if (res.detectedRegion) {
        setDetectedRegion(res.detectedRegion);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const dayPassPlan = plans.find((p) => p.id === 'day_pass');
  const dayPassPriceUsd =
    dayPassPlan?.monthlyPriceUsd ?? (detectedRegion === 'IN' ? 6 : 15);

  const cardClass = isDark
    ? 'rounded-2xl bg-[#0b1536]/95 border border-white/12 p-6 sm:p-8 text-slate-200 shadow-xl shadow-blue-950/30 space-y-6'
    : 'rounded-2xl bg-white border border-indigo-100 p-6 sm:p-8 text-slate-700 shadow-2xs space-y-6';

  const headingClass = isDark
    ? 'text-lg font-bold text-white flex items-center gap-2'
    : 'text-lg font-bold text-slate-900 flex items-center gap-2';

  const subHeadingClass = isDark
    ? 'text-sm font-bold text-cyan-200'
    : 'text-sm font-bold text-slate-900';

  const mutedClass = isDark ? 'text-slate-300' : 'text-slate-600';

  const boxClass = isDark
    ? 'rounded-xl bg-white/[0.04] border border-white/10 p-4 space-y-2'
    : 'rounded-xl bg-slate-50 border border-slate-200/80 p-4 space-y-2';

  const lastUpdated = 'November 28, 2026';

  return (
    <div className="w-full max-w-5xl mx-auto space-y-6">
      {/* Top Bar: Back + Policy Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className={`inline-flex items-center gap-2 text-xs sm:text-sm font-semibold transition-colors cursor-pointer self-start ${
            isDark
              ? 'text-cyan-300 hover:text-cyan-200'
              : 'text-indigo-700 hover:text-indigo-900'
          }`}
        >
          <ArrowLeft className="w-4 h-4" />
          <span>{isDark ? 'Back to Sign In / Create Account' : 'Back to Dashboard'}</span>
        </button>

        <div
          role="tablist"
          aria-label="Legal policies"
          className={`inline-flex flex-wrap items-center gap-1 p-1 rounded-xl ${
            isDark
              ? 'bg-[#07102a] border border-white/12'
              : 'bg-white border border-indigo-100 shadow-2xs'
          }`}
        >
          {POLICY_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = policy === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSwitchPolicy(tab.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-all cursor-pointer ${
                  active
                    ? 'bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 text-white shadow-xs'
                    : isDark
                      ? 'text-slate-300 hover:text-white hover:bg-white/8'
                      : 'text-slate-600 hover:text-indigo-700 hover:bg-indigo-50/70'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Hero Header Banner */}
      <div className="rounded-2xl bg-gradient-to-r from-[#0f2460] via-[#3730a3] to-[#6d28d9] p-6 sm:p-8 text-white shadow-lg shadow-indigo-950/20">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-cyan-200">
              DataClean AI Legal &amp; Compliance
            </p>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
              {policy === 'privacy'
                ? 'Privacy Policy'
                : policy === 'terms'
                  ? 'Terms & Conditions'
                  : 'Subscription Policy'}
            </h1>
            <p className="text-xs sm:text-sm text-indigo-100 max-w-2xl leading-relaxed">
              {policy === 'privacy'
                ? 'How DataClean AI collects, processes with AI, stores, protects, and deletes your account and uploaded dataset information.'
                : policy === 'terms'
                  ? 'Rules for using DataClean AI, user responsibilities for uploaded files, AI accuracy disclaimers, and service limitations under the laws of India.'
                  : 'Exact subscription tiers, monthly token and daily file allowances, Stripe billing terms, cancellation workflow, and refund conditions.'}
            </p>
          </div>
          <div className="text-xs font-mono text-indigo-100 bg-white/10 border border-white/20 rounded-xl px-3.5 py-2 shrink-0 self-start sm:self-center">
            Last Updated: {lastUpdated}
          </div>
        </div>
      </div>

      {/* ==================== 1. PRIVACY POLICY ==================== */}
      {policy === 'privacy' && (
        <article className={cardClass}>
          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <ShieldCheck className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>1. Overview</span>
            </h2>
            <p className={`text-sm leading-relaxed ${mutedClass}`}>
              This Privacy Policy describes how <strong>DataClean AI</strong> collects, uses, processes, and safeguards information when you create an account, upload raw data files, run AI-powered data cleaning or analytics, export processed reports, or subscribe to a paid plan. This policy is governed by the applicable laws of India.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className={headingClass}>
              <Database className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>2. Information We Collect</span>
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
              <div className={boxClass}>
                <h3 className={subHeadingClass}>Account &amp; Authentication Information</h3>
                <p className={`text-xs sm:text-sm leading-relaxed ${mutedClass}`}>
                  When you register or sign in using Email/Password or Google Sign-In via Firebase Authentication, we collect your email address, display name, unique user identifier (UID), email verification status, and (if using Google) your profile photo URL. Passwords are managed securely by Firebase Authentication and are never stored in plain text by DataClean AI.
                </p>
              </div>
              <div className={boxClass}>
                <h3 className={subHeadingClass}>Uploaded Files &amp; Project Workspace Data</h3>
                <p className={`text-xs sm:text-sm leading-relaxed ${mutedClass}`}>
                  When you upload datasets (CSV, Excel, PDF, Word, TXT, JSON, or ZIP files up to 10 MB) and save them inside a project, DataClean AI stores file metadata (file name, file type, MIME type, file size, sheet names), extracted text/table data, raw inputs, cleaned rows/columns, cleaning summaries, and row/issue counts in your private Cloud Firestore project records.
                </p>
              </div>
              <div className={boxClass}>
                <h3 className={subHeadingClass}>Usage, Billing &amp; Support Records</h3>
                <p className={`text-xs sm:text-sm leading-relaxed ${mutedClass}`}>
                  We record your subscription tier, subscription status, billing cycle start and renewal dates, Stripe customer/subscription/payment reference IDs (when Stripe checkout is used), project credits, referral codes, monthly input and output token counts, daily/monthly file processing counts, operation timestamps, audit logs, and any support tickets you submit.
                </p>
              </div>
              <div className={boxClass}>
                <h3 className={subHeadingClass}>Browser Preferences</h3>
                <p className={`text-xs sm:text-sm leading-relaxed ${mutedClass}`}>
                  We store workspace UI preferences locally in your browser&apos;s <code className="font-mono text-xs">localStorage</code> (such as default export format and duplicate confirmation toggles) along with Firebase session persistence when you select &ldquo;Remember Me&rdquo;.
                </p>
              </div>
            </div>
          </section>

          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <FileText className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>3. How Uploaded Files Are Processed by AI &amp; Third-Party Services</span>
            </h2>
            <ul className={`list-disc pl-5 space-y-2 text-sm leading-relaxed ${mutedClass}`}>
              <li>
                <strong>In-Memory Server Upload Handling:</strong> Uploaded files sent to our file-parsing API are received in temporary server memory for signature validation and parsing. Raw binary upload files are not permanently written to server disk.
              </li>
              <li>
                <strong>Third-Party AI Processing (Google Gemini API):</strong> Yes — when you use AI features (including PDF document extraction, AI Data Cleaning, AI Data Entry, AI Data Transformation, Custom AI Instructions, or the AI Chat Assistant with an active dataset), relevant dataset rows, extracted document text, or attached document images/PDFs are transmitted from our backend server to the <strong>Google Gemini API</strong> to generate structured data, cleaning suggestions, and analytical responses.
              </li>
              <li>
                <strong>Third-Party Infrastructure &amp; Payments:</strong> Authentication and database storage are provided by <strong>Google Firebase (Firebase Authentication and Cloud Firestore)</strong>. When live card billing is enabled, subscription checkout and payment processing are handled by <strong>Stripe</strong>. DataClean AI does not collect or store full payment card numbers or CVV codes.
              </li>
            </ul>
          </section>

          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <Lock className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>4. How User Data Is Stored &amp; Protected</span>
            </h2>
            <p className={`text-sm leading-relaxed ${mutedClass}`}>
              Your saved workspace projects, file records, profile details, referrals, and support tickets are stored in <strong>Google Cloud Firestore</strong> protected by owner-scoped security rules so your data is accessible only to your authenticated account (and authorized administrators when required for support, billing, or security administration). Every authenticated backend API call cryptographically verifies your Firebase ID token before parsing files, invoking AI endpoints, or returning account usage details.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <Database className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>5. Data Retention</span>
            </h2>
            <div className={boxClass}>
              <p className={`text-sm leading-relaxed ${mutedClass}`}>
                <strong>No Automatic Scheduled Deletion:</strong> While raw binary file buffers held in server memory during initial file parsing are discarded once parsing completes, DataClean AI does <strong>not</strong> currently run an automated scheduled deletion job for saved Cloud Firestore projects, extracted file records, or cleaned datasets. Saved project data and processed results remain stored in your account until you manually delete them or submit a deletion request. Backend subscription, payment, usage, and audit records are retained as needed to enforce plan quotas, track billing history, and comply with legal or accounting obligations.
              </p>
            </div>
          </section>

          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <HelpCircle className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>6. Your Deletion Rights &amp; Privacy Contact</span>
            </h2>
            <ul className={`list-disc pl-5 space-y-2 text-sm leading-relaxed ${mutedClass}`}>
              <li>
                <strong>Delete Individual Files or Projects Immediately:</strong> Inside any project workspace, you can delete individual uploaded file records. From <strong>My Projects</strong> or your workspace, you can permanently delete any project to remove its saved project document from Cloud Firestore.
              </li>
              <li>
                <strong>Request Full Account or Data Deletion:</strong> Because full self-service account deletion is not automated inside settings, you may request complete deletion of your account profile, projects, and non-mandatory usage records by submitting a request through the in-app <strong>Help &amp; Support → Support Tickets</strong> section.
              </li>
              <li>
                <strong>Privacy Inquiries:</strong> For any questions regarding this Privacy Policy or how your data is handled, please contact DataClean AI support through the in-app <strong>Help &amp; Support</strong> ticket system.
              </li>
            </ul>
            {onOpenSupport && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={onOpenSupport}
                  className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 rounded-xl inline-flex items-center gap-2 cursor-pointer"
                >
                  <HelpCircle className="w-4 h-4" />
                  <span>Open Help &amp; Support Tickets</span>
                </button>
              </div>
            )}
          </section>
        </article>
      )}

      {/* ==================== 2. TERMS & CONDITIONS ==================== */}
      {policy === 'terms' && (
        <article className={cardClass}>
          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <Scale className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>1. Acceptance &amp; Rules for Using DataClean AI</span>
            </h2>
            <p className={`text-sm leading-relaxed ${mutedClass}`}>
              By accessing or using <strong>DataClean AI</strong>, you agree to these Terms &amp; Conditions. You must provide accurate registration information, verify your email address where required, safeguard your account credentials, and use the platform within your active subscription tier&apos;s quotas (including file size limits of up to 10 MB per upload, daily or monthly file allowances, and monthly input/output token limits).
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <FileText className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>2. User Responsibilities When Uploading Files</span>
            </h2>
            <ul className={`list-disc pl-5 space-y-2 text-sm leading-relaxed ${mutedClass}`}>
              <li>
                You retain ownership of all datasets, documents, and files you upload to DataClean AI.
              </li>
              <li>
                You are solely responsible for ensuring you possess all required rights, licenses, and legal consents to upload, store, and process any personal, financial, commercial, or third-party data through DataClean AI and third-party AI processing (Google Gemini API).
              </li>
              <li>
                You should maintain independent backups of your original source files before uploading, editing, or deleting projects.
              </li>
            </ul>
          </section>

          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0" />
              <span>3. AI-Generated Output &amp; Mandatory User Review</span>
            </h2>
            <div className={boxClass}>
              <p className={`text-sm leading-relaxed ${mutedClass}`}>
                <strong>AI Results May Contain Errors:</strong> DataClean AI uses automated parsing and large language model technology (Google Gemini API) to suggest data cleaning edits, extract tables from documents, run transformations, calculate analytics, generate charts, and answer dataset questions. Automated and AI-generated outputs may contain inaccuracies, misclassifications, incomplete extractions, or formatting errors.
              </p>
              <p className={`text-sm leading-relaxed ${mutedClass}`}>
                <strong>Review Before Downloading:</strong> You are responsible for reviewing all Before-vs-After previews, proposed changes, quality flags, statistical calculations, and chart previews before approving changes or downloading exported CSV, Excel, PDF, or DOCX files. Do not rely solely on unverified AI output for legal, medical, tax, financial, or compliance-critical decisions.
              </p>
            </div>
          </section>

          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <ShieldCheck className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>4. Prohibited Uses</span>
            </h2>
            <p className={`text-sm leading-relaxed ${mutedClass}`}>
              You agree not to use DataClean AI to:
            </p>
            <ul className={`list-disc pl-5 space-y-1.5 text-sm leading-relaxed ${mutedClass}`}>
              <li>Upload malware, malicious scripts, corrupted payloads, or unlawful, infringing, or unauthorized personal data.</li>
              <li>Circumvent or attempt to bypass authentication, Firestore security rules, API rate limits, daily file allowances, or monthly token quotas.</li>
              <li>Interfere with platform stability, probe or exploit backend infrastructure, or abuse referral credits or payment webhooks.</li>
              <li>Use the platform in any manner that violates applicable laws of India or other relevant jurisdictions.</li>
            </ul>
            <p className={`text-sm leading-relaxed ${mutedClass}`}>
              DataClean AI administrators reserve the right to suspend or restrict accounts that violate these rules or abuse system resources.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <Lock className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>5. Service Availability, Liability Limitations &amp; Governing Law</span>
            </h2>
            <p className={`text-sm leading-relaxed ${mutedClass}`}>
              DataClean AI is provided on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo; basis. Because file processing, authentication, storage, AI features, and billing rely on cloud infrastructure and third-party services (Google Firebase, Google Gemini API, and Stripe), temporary interruptions, maintenance pauses, or rate limits may occur.
            </p>
            <p className={`text-sm leading-relaxed ${mutedClass}`}>
              To the fullest extent permitted by applicable law, DataClean AI shall not be liable for any indirect, incidental, special, consequential, or business-interruption damages, or for loss of profits or data arising from your use of the service or reliance on unreviewed AI output. Nothing in these Terms excludes or limits any liability or consumer rights that cannot lawfully be excluded under the <strong>laws of India</strong>. Any disputes arising from these Terms shall be governed by the laws of India.
            </p>
          </section>
        </article>
      )}

      {/* ==================== 3. SUBSCRIPTION POLICY ==================== */}
      {policy === 'subscription-policy' && (
        <article className={cardClass}>
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className={headingClass}>
                <CreditCard className="w-5 h-5 text-indigo-500 shrink-0" />
                <span>1. Available Plans, Prices &amp; Included Features</span>
              </h2>
              {onOpenPricing && (
                <button
                  type="button"
                  onClick={onOpenPricing}
                  className="px-3.5 py-1.5 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 rounded-xl cursor-pointer"
                >
                  View Pricing &amp; Manage Plan
                </button>
              )}
            </div>
            <p className={`text-sm leading-relaxed ${mutedClass}`}>
              DataClean AI offers six transparent plans — a $0 Free tier, a ${dayPassPriceUsd} single-file Pay Per File option (PDF, CSV &amp; Excel upload/download), and four monthly subscription tiers — with separate Input and Output token allowances and clear file limits:
            </p>

            {/* Exact 6-Plan Table (Synced live from PublicPlanConfig — NEVER exposes internal budgets) */}
            <div className={`overflow-x-auto rounded-xl border ${isDark ? 'border-white/12' : 'border-slate-200'}`}>
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr
                    className={
                      isDark
                        ? 'bg-white/[0.05] border-b border-white/12 text-slate-200'
                        : 'bg-slate-50 border-b border-slate-200 text-slate-700'
                    }
                  >
                    <th className="py-3 px-4 font-bold">Plan</th>
                    <th className="py-3 px-3 font-bold">Price</th>
                    <th className="py-3 px-3 font-bold">Input Tokens</th>
                    <th className="py-3 px-3 font-bold">Output Tokens</th>
                    <th className="py-3 px-3 font-bold">File Allowance</th>
                    <th className="py-3 px-4 font-bold">Included Features</th>
                  </tr>
                </thead>
                <tbody className={`divide-y ${isDark ? 'divide-white/10' : 'divide-slate-100'}`}>
                  {plans.map((plan) => {
                    const isDayPass = plan.id === 'day_pass' || plan.billingInterval === 'day';
                    const fileAllowance =
                      plan.dailyFileLimit !== null
                        ? `${plan.dailyFileLimit} ${plan.dailyFileLimit === 1 ? 'file' : 'files'}/day`
                        : `${plan.monthlyFileLimit ?? 1} ${(plan.monthlyFileLimit ?? 1) === 1 ? 'file' : 'files'} total`;
                    const priceLabel =
                      plan.billingInterval === 'day'
                        ? `$${plan.monthlyPriceUsd}/day`
                        : plan.billingInterval === 'free'
                          ? '$0 (one-time)'
                          : `$${plan.monthlyPriceUsd}/month`;
                    return (
                      <tr key={plan.id} className={isDark ? 'hover:bg-white/[0.03]' : 'hover:bg-slate-50/70'}>
                        <td className="py-3.5 px-4 font-bold whitespace-nowrap align-top">
                          <span className={isDark ? 'text-white' : 'text-slate-900'}>{plan.name}</span>
                          {plan.isPopular && (
                            <span className="ml-2 inline-block text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-indigo-600 text-white">
                              Popular
                            </span>
                          )}
                          {isDayPass && (
                            <span className="ml-2 inline-block text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-emerald-600 text-white">
                              Per-Day
                            </span>
                          )}
                        </td>
                        <td className={`py-3.5 px-3 font-mono font-bold whitespace-nowrap align-top ${isDark ? 'text-cyan-200' : 'text-indigo-700'}`}>
                          {priceLabel}
                        </td>
                        <td className="py-3.5 px-3 font-mono whitespace-nowrap align-top">
                          {formatNumber(plan.monthlyInputTokens)}/{isDayPass ? 'pass' : 'month'}
                        </td>
                        <td className="py-3.5 px-3 font-mono whitespace-nowrap align-top">
                          {formatNumber(plan.monthlyOutputTokens)}/{isDayPass ? 'pass' : 'month'}
                        </td>
                        <td className="py-3.5 px-3 font-mono font-semibold whitespace-nowrap align-top">
                          {fileAllowance}
                        </td>
                        <td className="py-3.5 px-4 align-top">
                          <ul className="space-y-1">
                            {plan.features.map((feat) => (
                              <li key={feat} className="flex items-start gap-1.5 text-xs">
                                <Check className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${isDark ? 'text-cyan-300' : 'text-emerald-600'}`} />
                                <span>{feat}</span>
                              </li>
                            ))}
                          </ul>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <FileText className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>2. File Allowance, Per-Day Pass &amp; Referral Bonus Rules</span>
            </h2>
            <ul className={`list-disc pl-5 space-y-2 text-sm leading-relaxed ${mutedClass}`}>
              <li>
                <strong>Free ($0) Plan File Limit:</strong> The Free plan allows <strong>1 file total</strong> (one-time allowance, not per month).
              </li>
              <li>
                <strong>
                  Pay Per File (${dayPassPriceUsd}
                  {detectedRegion === 'IN' ? ' India Special Offer, Original $20' : ''}):
                </strong>{' '}
                A one-time purchase granting <strong>only 1 file access</strong> (PDF, CSV, or Excel upload &amp; download supported) with no recurring monthly subscription. Every new single-file job requires a new one-time payment.
              </li>
              <li>
                <strong>Monthly Paid Plan Daily File Limit:</strong> Monthly subscriptions (Small, Medium, Long, Very Long) allow <strong>2 files per day</strong> with no monthly file cap, resetting automatically at <strong>12:00 AM Asia/Kolkata (IST)</strong>. Unused daily files do not carry forward.
              </li>
              <li>
                <strong>Referral Bonus Rule:</strong> When you refer a friend and they process <strong>2 files</strong>, you automatically receive <strong>+1 bonus file</strong> (awarded strictly one time per referred friend).
              </li>
              <li>
                <strong>Separate Input &amp; Output Tokens:</strong> Input Tokens and Output Tokens are tracked separately based on actual AI API usage, reset each billing cycle, and AI processing pauses until renewal or upgrade if either token balance reaches zero.
              </li>
            </ul>
          </section>

          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <ShieldCheck className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>3. Payment Handling, Subscription Duration &amp; Renewals</span>
            </h2>
            <ul className={`list-disc pl-5 space-y-2 text-sm leading-relaxed ${mutedClass}`}>
              <li>
                <strong>Billing Cycle:</strong> The <strong>${dayPassPriceUsd} Pay Per File</strong> option is a one-time single-file purchase with no automatic renewal. Monthly paid subscriptions run on a <strong>monthly recurring billing cycle</strong>.
              </li>
              <li>
                <strong>Payment Processing &amp; Activation:</strong> When live billing is enabled, payments are processed through <strong>Stripe Checkout</strong>. Day Passes and paid subscriptions are activated solely upon cryptographically verified Stripe server webhooks — never from unverified client redirects.
              </li>
              <li>
                <strong>Automatic Renewal:</strong> Unless you cancel before your renewal date, paid subscriptions renew automatically at the start of each new monthly billing cycle and reset your monthly token allowances.
              </li>
              <li>
                <strong>Failed Renewals:</strong> If a recurring payment fails, Stripe notifies our backend and your subscription status updates (such as <code className="font-mono text-xs">past_due</code>). Paid file and AI processing may be restricted until the payment succeeds or your account returns to the Free plan.
              </li>
            </ul>
          </section>

          <section className="space-y-2.5">
            <h2 className={headingClass}>
              <Scale className="w-5 h-5 text-indigo-500 shrink-0" />
              <span>4. Cancellation &amp; Refund Conditions</span>
            </h2>
            <div className="space-y-4">
              <div className={boxClass}>
                <h3 className={subHeadingClass}>How to Cancel Your Subscription</h3>
                <p className={`text-xs sm:text-sm leading-relaxed ${mutedClass}`}>
                  You may cancel an active paid subscription at any time from <strong>Premium Plans → Subscription Management → Cancel Subscription at Period End</strong>. Cancellation stops future automatic renewals immediately while keeping your paid features active until the end of your current billing cycle, after which your account automatically switches to the Free plan.
                </p>
              </div>
              <div className={boxClass}>
                <h3 className={subHeadingClass}>Refund Conditions</h3>
                <p className={`text-xs sm:text-sm leading-relaxed ${mutedClass}`}>
                  All refund requests are evaluated on a case-by-case basis through <strong>Help &amp; Support</strong> and are never automatically approved or rejected solely based on file usage. Refund eligibility follows these rules, subject to applicable laws of India:
                </p>
                <ol className={`list-decimal pl-5 space-y-2 text-xs sm:text-sm leading-relaxed ${mutedClass}`}>
                  <li>
                    <strong>Processed Files (Generally Non-Refundable):</strong> Once you have successfully processed at least one file in a project using a paid subscription, the payment for that project or subscription is generally non-refundable.
                  </li>
                  <li>
                    <strong>Unused Subscriptions:</strong> If you purchase a paid subscription and have not processed any files, you may submit a refund request through <strong>Help &amp; Support</strong> for individual review.
                  </li>
                  <li>
                    <strong>Payment Deducted Without Activation:</strong> If a payment is deducted from your account but your subscription is not activated, DataClean AI will investigate the payment and either activate your subscription or issue an appropriate refund.
                  </li>
                  <li>
                    <strong>Duplicate Charges:</strong> If you are charged twice for the same subscription, DataClean AI will verify the duplicate transaction and refund the extra payment.
                  </li>
                  <li>
                    <strong>Technical Issues or Service Failure:</strong> If a technical issue or service failure prevents you from receiving the purchased service, you may contact <strong>Help &amp; Support</strong> for an individual review.
                  </li>
                  <li>
                    <strong>Subscription Cancellation &amp; Renewals:</strong> You may cancel your subscription at any time to prevent future automatic renewals. Canceling a subscription stops future renewal charges but does not automatically mean that your current billing cycle payment will be refunded.
                  </li>
                </ol>
                <p className={`text-xs leading-relaxed pt-1 ${mutedClass}`}>
                  To request a billing review or refund investigation, submit a ticket through <strong>Help &amp; Support</strong> with your account email and payment details. Any approved refunds processed through Stripe are recorded in your Payment History.
                </p>
              </div>
            </div>
            {onOpenSupport && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={onOpenSupport}
                  className={
                    isDark
                      ? 'min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 rounded-xl inline-flex items-center gap-1.5 cursor-pointer'
                      : 'min-h-[38px] px-4 py-2 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-xl inline-flex items-center gap-1.5 cursor-pointer'
                  }
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                  <span>Contact Billing Support</span>
                </button>
              </div>
            )}
          </section>
        </article>
      )}
    </div>
  );
}
