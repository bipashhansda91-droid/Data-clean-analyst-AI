import React, { useRef, useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import {
  ArrowRight,
  BarChart3,
  Bot,
  Check,
  CheckCircle2,
  Download,
  Layers,
  ShieldCheck,
  Table2,
  UploadCloud,
} from 'lucide-react';
import { auth, googleProvider } from '../firebase';
import { BrandLogo } from './BrandLogo';
import { BLUEPRINT_LIMITS } from '../types';
import appIconImg from '../assets/images/smart_dataclean_icon_1795284496928.jpg';

interface AuthScreenProps {
  initialReferralCode: string;
  onAuthComplete: (pendingReferralCode: string) => void;
}

const PREVIEW_ROWS = [
  {
    rawName: '  sarah JENKINS ',
    cleanName: 'Sarah Jenkins',
    rawDate: '03/14/2026',
    cleanDate: '2026-03-14',
    rawEmail: 'Sarah.Jenkins@ACME.COM',
    cleanEmail: 'sarah.jenkins@acme.com',
    status: 'Normalized',
  },
  {
    rawName: 'Sarah Jenkins (dup)',
    cleanName: 'Removed duplicate',
    rawDate: '2026-03-14',
    cleanDate: '—',
    rawEmail: 'sarah.jenkins@acme.com',
    cleanEmail: '—',
    status: 'Deduplicated',
  },
  {
    rawName: 'MARCUS CHEN',
    cleanName: 'Marcus Chen',
    rawDate: 'March 18 2026',
    cleanDate: '2026-03-18',
    rawEmail: 'mchen@northstar.io',
    cleanEmail: 'mchen@northstar.io',
    status: 'Standardized',
  },
  {
    rawName: 'priya patel',
    cleanName: 'Priya Patel',
    rawDate: '19-03-2026',
    cleanDate: '2026-03-19',
    rawEmail: 'priya.patel@veridian.co',
    cleanEmail: 'priya.patel@veridian.co',
    status: 'PIN verified',
  },
];

const FEATURE_HIGHLIGHTS = [
  { icon: UploadCloud, label: 'Upload & Clean Excel, CSV & PDF', color: 'text-blue-600 bg-blue-50' },
  { icon: Bot, label: 'AI-Powered Assistant (EN / HI / BN)', color: 'text-violet-600 bg-violet-50' },
  { icon: BarChart3, label: 'Detect & Review Duplicates Safely', color: 'text-indigo-600 bg-indigo-50' },
  { icon: CheckCircle2, label: 'Fix Missing Data with Before/After Diffs', color: 'text-emerald-600 bg-emerald-50' },
  { icon: Download, label: 'Export Excel, CSV, Word & PDF Reports', color: 'text-amber-600 bg-amber-50' },
];

export function AuthScreen({ initialReferralCode, onAuthComplete }: AuthScreenProps) {
  const [authMode, setAuthMode] = useState<'signup' | 'login'>(
    initialReferralCode ? 'signup' : 'login'
  );
  const [referralInput, setReferralInput] = useState(initialReferralCode);
  const [previewMode, setPreviewMode] = useState<'after' | 'before'>('after');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [iconImgError, setIconImgError] = useState(false);
  const authInFlightRef = useRef(false);

  const handleGoogleAuth = async (modeOverride?: 'signup' | 'login') => {
    if (authInFlightRef.current) return;
    const effectiveMode = modeOverride ?? authMode;
    setErrorMessage(null);
    const trimmedCode = referralInput.trim().toUpperCase();
    if (
      effectiveMode === 'signup' &&
      trimmedCode.length > 0 &&
      !BLUEPRINT_LIMITS.REFERRAL_CODE_REGEX.test(trimmedCode)
    ) {
      setErrorMessage('Referral codes must be 6 to 12 letters and numbers.');
      return;
    }

    authInFlightRef.current = true;
    setIsLoading(true);
    onAuthComplete(effectiveMode === 'signup' ? trimmedCode : '');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      onAuthComplete('');
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user') {
        setErrorMessage('Sign-in window was closed before completing authentication.');
      } else if (code === 'auth/cancelled-popup-request') {
        setErrorMessage('A sign-in window is already open. Please finish signing in there.');
      } else if (code === 'auth/popup-blocked') {
        setErrorMessage('Your browser blocked the sign-in popup. Please allow popups for this site and try again.');
      } else if (code === 'auth/network-request-failed') {
        setErrorMessage('Network error during sign-in. Check your internet connection and retry.');
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : 'Unable to complete Firebase authentication.'
        );
      }
    } finally {
      authInFlightRef.current = false;
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#eef4ff] via-[#f5f6ff] to-[#faf7ff] text-slate-900 flex flex-col">
      {/* Strict 3-Zone Top Bar */}
      <header className="bg-white/90 backdrop-blur-xs border-b border-indigo-100/90 px-4 sm:px-8 h-16 flex items-center justify-between gap-6 sticky top-0 z-20">
        <a href="#top" className="shrink-0">
          <BrandLogo variant="light" size="sm" />
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          <a href="#workflow" className="hover:text-indigo-700 transition-colors whitespace-nowrap shrink-0">
            Smart Cleaner
          </a>
          <a href="#data-entry" className="hover:text-indigo-700 transition-colors whitespace-nowrap shrink-0">
            Data Entry
          </a>
          <a href="#credits" className="hover:text-indigo-700 transition-colors whitespace-nowrap shrink-0">
            Credits &amp; Referrals
          </a>
          <a href="#security" className="hover:text-indigo-700 transition-colors whitespace-nowrap shrink-0">
            Security
          </a>
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            onClick={() => {
              setAuthMode('login');
              void handleGoogleAuth('login');
            }}
            disabled={isLoading}
            className="min-h-[40px] px-4 py-2 text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 rounded-xl shadow-xs shadow-indigo-600/20 transition-all whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
          >
            Sign In
          </button>
        </div>
      </header>

      {/* Main Split Viewport */}
      <main id="top" className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-8 py-8 lg:py-12">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
          {/* Left Column: Smart DataClean AI Brand Hero + Auth Card */}
          <div className="lg:col-span-5 flex flex-col justify-between gap-6">
            <div className="space-y-4">
              <div className="flex items-center gap-3.5">
                {!iconImgError ? (
                  <img
                    src={appIconImg}
                    alt="Smart DataClean AI App Icon"
                    onError={() => setIconImgError(true)}
                    referrerPolicy="no-referrer"
                    className="w-14 h-14 rounded-2xl object-cover shadow-md shadow-indigo-900/20 border border-indigo-200/70 shrink-0"
                  />
                ) : (
                  <BrandLogo variant="light" size="lg" iconOnly />
                )}
                <div className="min-w-0">
                  <p className="font-display font-extrabold text-2xl sm:text-3xl tracking-tight text-slate-900 leading-none">
                    Smart DataClean{' '}
                    <span className="bg-gradient-to-r from-blue-600 to-violet-600 bg-clip-text text-transparent">
                      AI
                    </span>
                  </p>
                  <p className="mt-1 text-xs font-semibold text-indigo-700 tracking-wide">
                    Clean Data · Better Insights · Smarter Decisions
                  </p>
                </div>
              </div>

              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 leading-tight">
                Turn messy spreadsheets &amp; files into clean, export-ready tables.
              </h1>

              <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2 pt-1">
                {FEATURE_HIGHLIGHTS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <li key={item.label} className="flex items-center gap-2.5 text-sm font-medium text-slate-700">
                      <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${item.color}`}>
                        <Icon className="w-4 h-4" />
                      </span>
                      <span>{item.label}</span>
                    </li>
                  );
                })}
              </ul>
            </div>

            {/* Auth Card */}
            <div className="bg-white border border-indigo-100 rounded-2xl p-6 sm:p-7 shadow-md shadow-indigo-950/5">
              <div className="flex items-center gap-1 p-1 bg-indigo-50/70 rounded-xl">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('login');
                    setErrorMessage(null);
                  }}
                  className={`flex-1 py-2.5 px-3 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    authMode === 'login'
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Log In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('signup');
                    setErrorMessage(null);
                  }}
                  className={`flex-1 py-2.5 px-3 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    authMode === 'signup'
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Create Account
                </button>
              </div>

              <div className="mt-5">
                <h2 className="text-base font-bold text-slate-900">
                  {authMode === 'signup'
                    ? 'Start with 2 free project credits'
                    : 'Sign in to Smart DataClean AI'}
                </h2>
                <p className="mt-1 text-xs sm:text-sm text-slate-500">
                  {authMode === 'signup'
                    ? 'Authenticate securely with Firebase to launch your cleaning workspace.'
                    : 'Access your saved projects, cleaning history, credits, and exports.'}
                </p>
              </div>

              {authMode === 'signup' && (
                <div className="mt-4">
                  <label
                    htmlFor="signup-referral-code"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Referral Code (Optional)
                  </label>
                  <input
                    id="signup-referral-code"
                    type="text"
                    value={referralInput}
                    onChange={(e) => setReferralInput(e.target.value.toUpperCase())}
                    maxLength={12}
                    placeholder="e.g. DC7K9M2P"
                    className="mt-1.5 w-full px-3.5 py-2.5 text-sm font-mono uppercase tracking-wider bg-slate-50 border border-slate-300 rounded-xl text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-indigo-600 focus:outline-none"
                  />
                  <p className="mt-1.5 text-xs text-slate-500">
                    When verified, your referrer receives +2 bonus credits. Self-referrals and duplicate claims are blocked.
                  </p>
                </div>
              )}

              {errorMessage && (
                <div
                  role="alert"
                  className="mt-4 p-3 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700"
                >
                  {errorMessage}
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleGoogleAuth()}
                disabled={isLoading}
                className="mt-5 w-full min-h-[46px] px-4 py-3 bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-700 hover:via-indigo-700 hover:to-violet-700 text-white text-sm font-semibold rounded-xl shadow-md shadow-indigo-600/25 transition-all flex items-center justify-center gap-2.5 disabled:opacity-60 cursor-pointer"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.48-1.69 4.34-5.27 4.34-3.17 0-5.76-2.63-5.76-5.87s2.59-5.87 5.76-5.87c1.81 0 3.01.77 3.7 1.43l2.52-2.44C16.77 4.18 14.68 3.2 12.17 3.2 7.12 3.2 3 7.32 3 12.55s4.12 9.35 9.17 9.35c5.29 0 8.8-3.72 8.8-8.95 0-.6-.06-1.06-.15-1.85z"
                  />
                </svg>
                <span className="whitespace-nowrap">
                  {isLoading
                    ? 'Authenticating...'
                    : authMode === 'signup'
                      ? 'Start Cleaning Now with Google'
                      : 'Continue with Google'}
                </span>
                {!isLoading && <ArrowRight className="w-4 h-4 shrink-0" />}
              </button>

              <div className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-2 gap-3 text-xs text-slate-600">
                <div className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>2 free project credits on signup</span>
                </div>
                <div className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>+2 credits per verified referral</span>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Live Mechanism-to-Outcome Interactive Preview */}
          <div
            id="workflow"
            className="lg:col-span-7 bg-white border border-indigo-100 rounded-2xl p-6 sm:p-8 shadow-md shadow-indigo-950/5 flex flex-col justify-between"
          >
            <div>
              <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-slate-200">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Before &amp; After Cleaning Preview
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Customer Leads Sample · 4 source rows · 1 duplicate removed · 3 rows standardized
                  </p>
                </div>

                <div className="flex items-center gap-1 p-1 bg-indigo-50/75 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setPreviewMode('before')}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                      previewMode === 'before'
                        ? 'bg-white text-indigo-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Raw Input
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMode('after')}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                      previewMode === 'after'
                        ? 'bg-white text-indigo-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Cleaned Output
                  </button>
                </div>
              </div>

              <div className="mt-5 overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                      <th className="py-2.5 pr-4">Full Name</th>
                      <th className="py-2.5 pr-4">Email</th>
                      <th className="py-2.5 pr-4">Signup Date</th>
                      <th className="py-2.5 text-right">Audit Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {PREVIEW_ROWS.map((row, idx) => (
                      <tr
                        key={idx}
                        className={
                          previewMode === 'after' && row.status === 'Deduplicated'
                            ? 'bg-rose-50/40 text-slate-400 line-through'
                            : 'hover:bg-indigo-50/30'
                        }
                      >
                        <td className="py-3 pr-4 font-medium whitespace-nowrap">
                          {previewMode === 'before' ? row.rawName : row.cleanName}
                        </td>
                        <td className="py-3 pr-4 font-mono text-xs text-slate-600 whitespace-nowrap">
                          {previewMode === 'before' ? row.rawEmail : row.cleanEmail}
                        </td>
                        <td className="py-3 pr-4 font-mono text-xs tabular-nums whitespace-nowrap">
                          {previewMode === 'before' ? row.rawDate : row.cleanDate}
                        </td>
                        <td className="py-3 text-right text-xs font-semibold whitespace-nowrap">
                          <span
                            className={
                              previewMode === 'before'
                                ? 'text-amber-700'
                                : row.status === 'Deduplicated'
                                  ? 'text-rose-600'
                                  : 'text-emerald-700'
                            }
                          >
                            {previewMode === 'before' ? 'Needs review' : row.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Bottom 3-Column Feature Strip */}
            <div
              id="credits"
              className="mt-8 pt-6 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-6"
            >
              <div>
                <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center">
                  <Table2 className="w-4 h-4" />
                </div>
                <h3 className="mt-3 text-sm font-bold text-slate-900">Smart Data Cleaner</h3>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  Upload CSV, Excel, PDF, DOCX, JSON, or TXT to deduplicate rows, validate PINs, and inspect every cell diff.
                </p>
              </div>
              <div id="data-entry">
                <div className="w-9 h-9 rounded-xl bg-violet-50 text-violet-700 flex items-center justify-center">
                  <Layers className="w-4 h-4" />
                </div>
                <h3 className="mt-3 text-sm font-bold text-slate-900">AI Data Entry</h3>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  Extract structured rows from invoices, notes, or images—and run natural-language commands in English, Hindi, or Bengali.
                </p>
              </div>
              <div id="security">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <h3 className="mt-3 text-sm font-bold text-slate-900">Protected Workspace</h3>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  Original files stay read-only while project credits and referrals are enforced atomically in Cloud Firestore.
                </p>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
