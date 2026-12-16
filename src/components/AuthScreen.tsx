import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  EyeOff,
  Gift,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Mail,
  MailCheck,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Table2,
  User as UserIcon,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { PricingView } from './PricingView';
import {
  PolicyFooter,
  PolicyPagesView,
  type PolicyPageType,
} from './PolicyPagesView';
import type { SaasPlanId } from '../shared/saasPlans';
import {
  loginWithEmailPassword,
  loginWithGoogle,
  logoutUser,
  mapFirebaseAuthError,
  refreshEmailVerificationStatus,
  registerWithEmailPassword,
  requestPasswordReset,
  resendVerificationEmail,
} from '../services/authService';
import {
  evaluatePasswordStrength,
  validateConfirmPassword,
  validateEmail,
  validateFullName,
  validateLoginPassword,
  validateReferralCodeOptional,
  validateSignupPassword,
} from '../utils/authValidation';

interface AuthScreenProps {
  initialReferralCode: string;
  unverifiedUser?: User | null;
  onAuthComplete: (pendingReferralCode: string, pendingDisplayName?: string) => void;
  onEmailVerified?: () => Promise<void> | void;
}

type AuthMode = 'login' | 'signup' | 'forgot';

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
    status: 'Verified',
  },
];

function GoogleMark() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
      />
    </svg>
  );
}

export function AuthScreen({
  initialReferralCode,
  unverifiedUser = null,
  onAuthComplete,
  onEmailVerified,
}: AuthScreenProps) {
  const [mode, setMode] = useState<AuthMode>(initialReferralCode ? 'signup' : 'login');

  // Shared & Login fields
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);

  // Sign Up fields
  const [fullName, setFullName] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showSignupPassword, setShowSignupPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [referralCode, setReferralCode] = useState(initialReferralCode);
  const [showReferralInput, setShowReferralInput] = useState(Boolean(initialReferralCode));

  // Forgot Password fields
  const [resetEmail, setResetEmail] = useState('');
  const [resetSent, setResetSent] = useState(false);
  const [resetCooldown, setResetCooldown] = useState(0);

  // Verification Gate states
  const [verifyCooldown, setVerifyCooldown] = useState(0);
  const [isCheckingVerify, setIsCheckingVerify] = useState(false);
  const [isResendingVerify, setIsResendingVerify] = useState(false);

  // Submission & Feedback states
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [requiresConsoleHint, setRequiresConsoleHint] = useState(false);

  // Interactive Showcase toggle & Public Pages (Pricing / Policy Pages)
  const [previewTab, setPreviewTab] = useState<'after' | 'before'>('after');
  const [publicView, setPublicView] = useState<'auth' | 'pricing' | PolicyPageType>(() => {
    if (typeof window === 'undefined') return 'auth';
    const params = new URLSearchParams(window.location.search);
    const v = params.get('view');
    if (v === 'pricing' || v === 'privacy' || v === 'terms' || v === 'subscription-policy') {
      return v;
    }
    return 'auth';
  });
  const showPublicPricing = publicView === 'pricing';
  const activePolicy: PolicyPageType | null =
    publicView === 'privacy' || publicView === 'terms' || publicView === 'subscription-policy'
      ? publicView
      : null;

  const submitLockRef = useRef(false);

  const passwordStrength = useMemo(
    () => evaluatePasswordStrength(signupPassword),
    [signupPassword]
  );

  const passwordsMatch =
    confirmPassword.length > 0 && signupPassword.length > 0 && signupPassword === confirmPassword;

  useEffect(() => {
    if (resetCooldown <= 0) return;
    const id = window.setInterval(() => {
      setResetCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [resetCooldown]);

  useEffect(() => {
    if (verifyCooldown <= 0) return;
    const id = window.setInterval(() => {
      setVerifyCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [verifyCooldown]);

  const switchMode = (next: AuthMode) => {
    setPublicView('auth');
    setMode(next);
    setErrorMsg(null);
    setSuccessMsg(null);
    setRequiresConsoleHint(false);
    if (next === 'forgot') {
      setResetSent(false);
      if (loginEmail && !resetEmail) {
        setResetEmail(loginEmail);
      }
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || isSubmitting || isGoogleLoading) return;

    const emailErr = validateEmail(loginEmail);
    if (emailErr) {
      setErrorMsg(emailErr);
      return;
    }
    const pwdErr = validateLoginPassword(loginPassword);
    if (pwdErr) {
      setErrorMsg(pwdErr);
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setRequiresConsoleHint(false);

    try {
      const normalizedRef = referralCode.trim().toUpperCase();
      onAuthComplete(normalizedRef);
      const { emailVerified } = await loginWithEmailPassword({
        email: loginEmail,
        password: loginPassword,
        rememberMe,
      });
      if (!emailVerified) {
        setSuccessMsg(
          'Signed in! Please verify your email address to unlock your Data clean AI workspace.'
        );
      }
    } catch (err) {
      const mapped = mapFirebaseAuthError(err, 'login');
      setErrorMsg(mapped.message);
      setRequiresConsoleHint(Boolean(mapped.requiresConsoleConfig));
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSignupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || isSubmitting || isGoogleLoading) return;

    const nameErr = validateFullName(fullName);
    if (nameErr) {
      setErrorMsg(nameErr);
      return;
    }
    const emailErr = validateEmail(signupEmail);
    if (emailErr) {
      setErrorMsg(emailErr);
      return;
    }
    const pwdErr = validateSignupPassword(signupPassword);
    if (pwdErr) {
      setErrorMsg(pwdErr);
      return;
    }
    const confirmErr = validateConfirmPassword(signupPassword, confirmPassword);
    if (confirmErr) {
      setErrorMsg(confirmErr);
      return;
    }
    const refErr = validateReferralCodeOptional(referralCode);
    if (refErr) {
      setErrorMsg(refErr);
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setRequiresConsoleHint(false);

    try {
      const normalizedRef = referralCode.trim().toUpperCase();
      onAuthComplete(normalizedRef, fullName.trim());
      const { verificationEmailSent } = await registerWithEmailPassword({
        fullName,
        email: signupEmail,
        password: signupPassword,
        rememberMe,
      });
      setVerifyCooldown(60);
      setSuccessMsg(
        verificationEmailSent
          ? 'Account created! A verification link has been sent to your email.'
          : 'Account created! Use the Resend Verification button below to confirm your email.'
      );
    } catch (err) {
      const mapped = mapFirebaseAuthError(err, 'signup');
      setErrorMsg(mapped.message);
      setRequiresConsoleHint(Boolean(mapped.requiresConsoleConfig));
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (submitLockRef.current || isSubmitting || isGoogleLoading) return;

    const refErr = validateReferralCodeOptional(referralCode);
    if (refErr) {
      setErrorMsg(refErr);
      return;
    }

    submitLockRef.current = true;
    setIsGoogleLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setRequiresConsoleHint(false);

    try {
      onAuthComplete(referralCode.trim().toUpperCase());
      await loginWithGoogle({ rememberMe });
    } catch (err) {
      const mapped = mapFirebaseAuthError(err, 'google');
      setErrorMsg(mapped.message);
      setRequiresConsoleHint(Boolean(mapped.requiresConsoleConfig));
    } finally {
      submitLockRef.current = false;
      setIsGoogleLoading(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || isSubmitting || resetCooldown > 0) return;

    const emailErr = validateEmail(resetEmail);
    if (emailErr) {
      setErrorMsg(emailErr);
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      await requestPasswordReset(resetEmail);
      setResetSent(true);
      setResetCooldown(60);
      setSuccessMsg(
        `If an account exists for ${resetEmail.trim().toLowerCase()}, a secure password reset link has been sent. Please check your inbox and spam folder.`
      );
    } catch (err) {
      const mapped = mapFirebaseAuthError(err, 'reset');
      setErrorMsg(mapped.message);
      setRequiresConsoleHint(Boolean(mapped.requiresConsoleConfig));
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleCheckVerification = async () => {
    if (!unverifiedUser || isCheckingVerify) return;
    setIsCheckingVerify(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const verified = await refreshEmailVerificationStatus(unverifiedUser);
      if (verified) {
        setSuccessMsg('Email verified! Opening your Data clean AI workspace...');
        await onEmailVerified?.();
      } else {
        setErrorMsg(
          'Your email is not verified yet. Open the verification link in your inbox, then click "I\'ve Verified My Email" again.'
        );
      }
    } catch (err) {
      setErrorMsg(mapFirebaseAuthError(err, 'verification').message);
    } finally {
      setIsCheckingVerify(false);
    }
  };

  const handleResendVerification = async () => {
    if (!unverifiedUser || isResendingVerify || verifyCooldown > 0) return;
    setIsResendingVerify(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      await resendVerificationEmail(unverifiedUser);
      setVerifyCooldown(60);
      setSuccessMsg(
        `A fresh verification email has been sent to ${unverifiedUser.email || 'your inbox'}.`
      );
    } catch (err) {
      setErrorMsg(mapFirebaseAuthError(err, 'verification').message);
    } finally {
      setIsResendingVerify(false);
    }
  };

  const handleSwitchAccountFromVerify = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    await logoutUser();
  };

  const strengthColorClass =
    passwordStrength.score >= 4
      ? 'bg-emerald-400'
      : passwordStrength.score === 3
        ? 'bg-cyan-400'
        : passwordStrength.score === 2
          ? 'bg-amber-400'
          : 'bg-rose-400';

  const strengthTextClass =
    passwordStrength.score >= 4
      ? 'text-emerald-300'
      : passwordStrength.score === 3
        ? 'text-cyan-300'
        : passwordStrength.score === 2
          ? 'text-amber-300'
          : 'text-rose-300';

  return (
    <div className="min-h-screen bg-[#050b1d] text-white relative overflow-x-clip flex flex-col">
      {/* Ambient Futuristic Blue-Cyan-Purple Gradient Backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden"
      >
        <div className="absolute -top-40 -left-32 w-[540px] h-[540px] rounded-full bg-blue-600/25 blur-[130px]" />
        <div className="absolute top-1/4 -right-28 w-[520px] h-[520px] rounded-full bg-violet-600/25 blur-[135px]" />
        <div className="absolute -bottom-36 left-1/3 w-[480px] h-[480px] rounded-full bg-cyan-500/15 blur-[125px]" />
        <div
          className="absolute inset-0 opacity-[0.06]"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(148,163,184,0.4) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.4) 1px, transparent 1px)',
            backgroundSize: '48px 48px',
          }}
        />
      </div>

      {/* Minimal Top Navigation Bar */}
      <header className="relative z-20 border-b border-white/10 bg-[#071029]/75 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <BrandLogo variant="dark" size="sm" />

          <div className="flex items-center gap-2 sm:gap-3">
            {!unverifiedUser && (
              <>
                <button
                  type="button"
                  onClick={() => setPublicView((prev) => (prev === 'pricing' ? 'auth' : 'pricing'))}
                  className={`min-h-[38px] px-3.5 py-1.5 text-xs sm:text-sm font-semibold rounded-xl transition-all cursor-pointer ${
                    showPublicPricing
                      ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/45'
                      : 'text-slate-300 hover:text-white hover:bg-white/5'
                  }`}
                >
                  Pricing
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className={`min-h-[38px] px-3.5 py-1.5 text-xs sm:text-sm font-semibold rounded-xl transition-all cursor-pointer ${
                    publicView === 'auth' && mode === 'login'
                      ? 'bg-white/12 text-white border border-cyan-400/35'
                      : 'text-slate-300 hover:text-white hover:bg-white/5'
                  }`}
                >
                  Log In
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('signup')}
                  className="min-h-[38px] px-4 py-1.5 text-xs sm:text-sm font-semibold text-white bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-500 hover:via-indigo-500 hover:to-violet-500 rounded-xl shadow-md shadow-indigo-950/50 transition-all cursor-pointer"
                >
                  Create Account
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Main Stage: Public Policy Page OR Public Pricing Page OR Split Auth & Interactive Preview */}
      <main className="relative z-10 flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 lg:py-14 flex items-center">
        {activePolicy ? (
          <PolicyPagesView
            policy={activePolicy}
            variant="public"
            onSwitchPolicy={(next) => {
              setPublicView(next);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onBack={() => {
              setPublicView('auth');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenPricing={
              !unverifiedUser
                ? () => {
                    setPublicView('pricing');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }
                : undefined
            }
          />
        ) : showPublicPricing && !unverifiedUser ? (
          <div className="w-full space-y-6">
            <div className="flex items-center justify-between gap-4">
              <button
                type="button"
                onClick={() => setPublicView('auth')}
                className="inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-cyan-300 hover:text-cyan-200 transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Back to Sign In / Create Account</span>
              </button>
            </div>
            <PricingView
              variant="public"
              onSelectPlanUnauthenticated={(planId) => {
                setPublicView('auth');
                setMode('signup');
                setSuccessMsg(
                  planId === 'free'
                    ? 'Create your free account to get started with 1 free file and 10,000 input tokens.'
                    : planId === 'day_pass'
                      ? 'Create your account or log in to unlock single-file processing (only 1 file access — PDF, CSV & Excel supported).'
                      : `Create your account or log in to subscribe to the ${planId.replace('_', ' ').toUpperCase()} plan.`
                );
              }}
            />
          </div>
        ) : (
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
          {/* LEFT COLUMN: Futuristic Glassmorphism Auth Card */}
          <div className="lg:col-span-5 w-full max-w-lg mx-auto lg:max-w-none">
            <div className="relative rounded-3xl p-[1px] bg-gradient-to-br from-cyan-400/45 via-blue-500/35 to-violet-500/50 shadow-[0_24px_80px_-20px_rgba(37,99,235,0.45)]">
              <div className="rounded-[23px] bg-[#0a1433]/92 backdrop-blur-xl p-6 sm:p-8 space-y-6">
                {/* EMAIL VERIFICATION GATE VIEW */}
                {unverifiedUser ? (
                  <div className="space-y-5 animate-[fadeIn_180ms_ease-out]">
                    <div className="flex items-start gap-3.5">
                      <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-cyan-500/20 via-blue-500/25 to-violet-500/25 border border-cyan-400/30 flex items-center justify-center shrink-0">
                        <MailCheck className="w-5 h-5 text-cyan-300" />
                      </div>
                      <div className="min-w-0">
                        <h1 className="text-xl sm:text-2xl font-display font-bold tracking-tight text-white">
                          Verify your email
                        </h1>
                        <p className="mt-1 text-xs sm:text-sm text-slate-300 leading-relaxed">
                          We sent a confirmation link to{' '}
                          <span className="font-semibold text-cyan-200 break-all">
                            {unverifiedUser.email}
                          </span>
                          . Click the link in your inbox to unlock your 2 free credits and workspace.
                        </p>
                      </div>
                    </div>

                    {errorMsg && (
                      <div
                        role="alert"
                        className="p-3.5 rounded-xl bg-rose-500/12 border border-rose-400/35 text-xs sm:text-sm text-rose-200 flex items-start gap-2.5"
                      >
                        <AlertCircle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
                        <span>{errorMsg}</span>
                      </div>
                    )}

                    {successMsg && (
                      <div
                        role="status"
                        className="p-3.5 rounded-xl bg-emerald-500/12 border border-emerald-400/35 text-xs sm:text-sm text-emerald-200 flex items-start gap-2.5"
                      >
                        <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
                        <span>{successMsg}</span>
                      </div>
                    )}

                    <div className="space-y-3">
                      <button
                        type="button"
                        disabled={isCheckingVerify}
                        onClick={() => void handleCheckVerification()}
                        className="w-full min-h-[46px] px-4 py-3 text-sm font-semibold text-white bg-gradient-to-r from-cyan-500 via-blue-600 to-violet-600 hover:from-cyan-400 hover:via-blue-500 hover:to-violet-500 rounded-xl shadow-lg shadow-blue-950/50 transition-all inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                      >
                        {isCheckingVerify ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Checking verification...</span>
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="w-4 h-4" />
                            <span>I&apos;ve Verified My Email</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={isResendingVerify || verifyCooldown > 0}
                        onClick={() => void handleResendVerification()}
                        className="w-full min-h-[44px] px-4 py-2.5 text-xs sm:text-sm font-semibold text-slate-100 bg-white/8 hover:bg-white/12 border border-white/15 rounded-xl transition-all inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed"
                      >
                        {isResendingVerify ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Sending verification email...</span>
                          </>
                        ) : verifyCooldown > 0 ? (
                          <>
                            <RefreshCw className="w-4 h-4" />
                            <span>Resend Verification Email ({verifyCooldown}s)</span>
                          </>
                        ) : (
                          <>
                            <RefreshCw className="w-4 h-4" />
                            <span>Resend Verification Email</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div className="pt-3 border-t border-white/10 flex items-center justify-between text-xs text-slate-400">
                      <span>Wrong email address?</span>
                      <button
                        type="button"
                        onClick={() => void handleSwitchAccountFromVerify()}
                        className="text-cyan-300 hover:text-cyan-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>Sign Out &amp; Switch</span>
                      </button>
                    </div>
                  </div>
                ) : mode === 'forgot' ? (
                  /* FORGOT PASSWORD VIEW */
                  <div className="space-y-5 animate-[fadeIn_180ms_ease-out]">
                    <button
                      type="button"
                      onClick={() => switchMode('login')}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-300 hover:text-cyan-200 transition-colors cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Back to Login</span>
                    </button>

                    <div>
                      <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-blue-500/20 to-violet-500/25 border border-indigo-400/30 flex items-center justify-center mb-3.5">
                        <KeyRound className="w-5 h-5 text-cyan-300" />
                      </div>
                      <h1 className="text-2xl font-display font-bold tracking-tight text-white">
                        Reset your password
                      </h1>
                      <p className="mt-1.5 text-xs sm:text-sm text-slate-300 leading-relaxed">
                        Enter the email address associated with your Data clean AI account and we&apos;ll send you a secure password reset link.
                      </p>
                    </div>

                    {errorMsg && (
                      <div
                        role="alert"
                        className="p-3.5 rounded-xl bg-rose-500/12 border border-rose-400/35 text-xs sm:text-sm text-rose-200 flex items-start gap-2.5"
                      >
                        <AlertCircle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
                        <span>{errorMsg}</span>
                      </div>
                    )}

                    {successMsg && (
                      <div
                        role="status"
                        className="p-3.5 rounded-xl bg-emerald-500/12 border border-emerald-400/35 text-xs sm:text-sm text-emerald-200 flex items-start gap-2.5"
                      >
                        <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
                        <span>{successMsg}</span>
                      </div>
                    )}

                    <form onSubmit={handleForgotSubmit} className="space-y-4" noValidate>
                      <div className="space-y-1.5">
                        <label
                          htmlFor="auth-reset-email"
                          className="block text-xs font-semibold text-slate-200"
                        >
                          Email Address
                        </label>
                        <div className="relative">
                          <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            id="auth-reset-email"
                            type="email"
                            autoComplete="email"
                            required
                            value={resetEmail}
                            onChange={(e) => {
                              setResetEmail(e.target.value);
                              if (errorMsg) setErrorMsg(null);
                            }}
                            placeholder="you@company.com"
                            className="w-full min-h-[46px] pl-10 pr-4 py-2.5 text-sm text-white placeholder:text-slate-400 bg-white/6 border border-white/15 focus:border-cyan-400 focus:bg-white/10 rounded-xl focus:outline-none transition-colors"
                          />
                        </div>
                      </div>

                      <button
                        type="submit"
                        disabled={isSubmitting || resetCooldown > 0}
                        className="w-full min-h-[46px] px-4 py-3 text-sm font-semibold text-white bg-gradient-to-r from-cyan-500 via-blue-600 to-violet-600 hover:from-cyan-400 hover:via-blue-500 hover:to-violet-500 rounded-xl shadow-lg shadow-blue-950/50 transition-all inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        {isSubmitting ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Sending reset link...</span>
                          </>
                        ) : resetCooldown > 0 ? (
                          <span>Resend link in {resetCooldown}s</span>
                        ) : (
                          <>
                            <span>{resetSent ? 'Send Another Reset Link' : 'Send Reset Link'}</span>
                            <ArrowRight className="w-4 h-4" />
                          </>
                        )}
                      </button>
                    </form>
                  </div>
                ) : (
                  /* LOGIN & SIGN UP VIEW */
                  <div className="space-y-5">
                    {/* Header + Segmented Login / Sign Up Switcher */}
                    <div className="space-y-4">
                      <div>
                        <h1 className="text-2xl sm:text-[26px] font-display font-extrabold tracking-tight text-white">
                          {mode === 'login' ? 'Welcome back' : 'Create your account'}
                        </h1>
                        <p className="mt-1 text-xs sm:text-sm text-slate-300">
                          {mode === 'login'
                            ? 'Sign in to Data clean AI to access your datasets, projects, and reports.'
                            : 'Start with 2 free project credits — clean, analyze, and export with AI.'}
                        </p>
                      </div>

                      <div
                        role="tablist"
                        aria-label="Authentication mode"
                        className="grid grid-cols-2 p-1 rounded-2xl bg-[#060d24] border border-white/10"
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={mode === 'login'}
                          onClick={() => switchMode('login')}
                          className={`min-h-[40px] py-2 text-xs sm:text-sm font-semibold rounded-xl transition-all cursor-pointer ${
                            mode === 'login'
                              ? 'bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-950/60'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          Log In
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={mode === 'signup'}
                          onClick={() => switchMode('signup')}
                          className={`min-h-[40px] py-2 text-xs sm:text-sm font-semibold rounded-xl transition-all cursor-pointer ${
                            mode === 'signup'
                              ? 'bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-950/60'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          Sign Up
                        </button>
                      </div>
                    </div>

                    {/* Error / Success Alerts */}
                    {errorMsg && (
                      <div
                        role="alert"
                        className="p-3.5 rounded-xl bg-rose-500/12 border border-rose-400/35 text-xs sm:text-sm text-rose-200 space-y-2"
                      >
                        <div className="flex items-start gap-2.5">
                          <AlertCircle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
                          <span>{errorMsg}</span>
                        </div>
                        {requiresConsoleHint && (
                          <p className="text-[11px] text-rose-200/85 pl-6">
                            You can continue right now with <strong>Continue with Google</strong> below while Email/Password is being enabled in Firebase Console.
                          </p>
                        )}
                      </div>
                    )}

                    {successMsg && (
                      <div
                        role="status"
                        className="p-3.5 rounded-xl bg-emerald-500/12 border border-emerald-400/35 text-xs sm:text-sm text-emerald-200 flex items-start gap-2.5"
                      >
                        <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
                        <span>{successMsg}</span>
                      </div>
                    )}

                    {/* LOGIN FORM */}
                    {mode === 'login' ? (
                      <form
                        key="login-form"
                        onSubmit={handleLoginSubmit}
                        className="space-y-4 animate-[fadeIn_180ms_ease-out]"
                        noValidate
                      >
                        <div className="space-y-1.5">
                          <label
                            htmlFor="login-email"
                            className="block text-xs font-semibold text-slate-200"
                          >
                            Email Address
                          </label>
                          <div className="relative">
                            <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              id="login-email"
                              type="email"
                              autoComplete="email"
                              required
                              value={loginEmail}
                              onChange={(e) => {
                                setLoginEmail(e.target.value);
                                if (errorMsg) setErrorMsg(null);
                              }}
                              placeholder="name@company.com"
                              className="w-full min-h-[46px] pl-10 pr-4 py-2.5 text-sm text-white placeholder:text-slate-400 bg-white/6 border border-white/15 focus:border-cyan-400 focus:bg-white/10 rounded-xl focus:outline-none transition-colors"
                            />
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <label
                              htmlFor="login-password"
                              className="block text-xs font-semibold text-slate-200"
                            >
                              Password
                            </label>
                            <button
                              type="button"
                              onClick={() => switchMode('forgot')}
                              className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 transition-colors cursor-pointer"
                            >
                              Forgot Password?
                            </button>
                          </div>
                          <div className="relative">
                            <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              id="login-password"
                              type={showLoginPassword ? 'text' : 'password'}
                              autoComplete="current-password"
                              required
                              value={loginPassword}
                              onChange={(e) => {
                                setLoginPassword(e.target.value);
                                if (errorMsg) setErrorMsg(null);
                              }}
                              placeholder="Enter your password"
                              className="w-full min-h-[46px] pl-10 pr-11 py-2.5 text-sm text-white placeholder:text-slate-400 bg-white/6 border border-white/15 focus:border-cyan-400 focus:bg-white/10 rounded-xl focus:outline-none transition-colors"
                            />
                            <button
                              type="button"
                              onClick={() => setShowLoginPassword((prev) => !prev)}
                              aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white rounded-lg transition-colors cursor-pointer"
                            >
                              {showLoginPassword ? (
                                <EyeOff className="w-4 h-4" />
                              ) : (
                                <Eye className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-3 pt-0.5">
                          <label className="inline-flex items-center gap-2.5 text-xs sm:text-sm text-slate-300 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={rememberMe}
                              onChange={(e) => setRememberMe(e.target.checked)}
                              className="w-4 h-4 rounded border-white/25 bg-white/10 text-cyan-400 focus:ring-cyan-400 focus:ring-offset-0 cursor-pointer"
                            />
                            <span>Remember me on this device</span>
                          </label>
                        </div>

                        <button
                          type="submit"
                          disabled={isSubmitting || isGoogleLoading}
                          className="w-full min-h-[48px] px-4 py-3 text-sm font-semibold text-white bg-gradient-to-r from-cyan-500 via-blue-600 to-violet-600 hover:from-cyan-400 hover:via-blue-500 hover:to-violet-500 rounded-xl shadow-lg shadow-blue-950/60 transition-all inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                        >
                          {isSubmitting ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>Logging in...</span>
                            </>
                          ) : (
                            <>
                              <span>Log In</span>
                              <ArrowRight className="w-4 h-4" />
                            </>
                          )}
                        </button>
                      </form>
                    ) : (
                      /* SIGN UP FORM */
                      <form
                        key="signup-form"
                        onSubmit={handleSignupSubmit}
                        className="space-y-3.5 animate-[fadeIn_180ms_ease-out]"
                        noValidate
                      >
                        <div className="space-y-1.5">
                          <label
                            htmlFor="signup-name"
                            className="block text-xs font-semibold text-slate-200"
                          >
                            Full Name
                          </label>
                          <div className="relative">
                            <UserIcon className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              id="signup-name"
                              type="text"
                              autoComplete="name"
                              required
                              value={fullName}
                              onChange={(e) => {
                                setFullName(e.target.value);
                                if (errorMsg) setErrorMsg(null);
                              }}
                              placeholder="Alex Morgan"
                              className="w-full min-h-[44px] pl-10 pr-4 py-2.5 text-sm text-white placeholder:text-slate-400 bg-white/6 border border-white/15 focus:border-cyan-400 focus:bg-white/10 rounded-xl focus:outline-none transition-colors"
                            />
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <label
                            htmlFor="signup-email"
                            className="block text-xs font-semibold text-slate-200"
                          >
                            Email Address
                          </label>
                          <div className="relative">
                            <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              id="signup-email"
                              type="email"
                              autoComplete="email"
                              required
                              value={signupEmail}
                              onChange={(e) => {
                                setSignupEmail(e.target.value);
                                if (errorMsg) setErrorMsg(null);
                              }}
                              placeholder="alex@company.com"
                              className="w-full min-h-[44px] pl-10 pr-4 py-2.5 text-sm text-white placeholder:text-slate-400 bg-white/6 border border-white/15 focus:border-cyan-400 focus:bg-white/10 rounded-xl focus:outline-none transition-colors"
                            />
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <label
                            htmlFor="signup-password"
                            className="block text-xs font-semibold text-slate-200"
                          >
                            Password
                          </label>
                          <div className="relative">
                            <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              id="signup-password"
                              type={showSignupPassword ? 'text' : 'password'}
                              autoComplete="new-password"
                              required
                              value={signupPassword}
                              onChange={(e) => {
                                setSignupPassword(e.target.value);
                                if (errorMsg) setErrorMsg(null);
                              }}
                              placeholder="Create a strong password"
                              className="w-full min-h-[44px] pl-10 pr-11 py-2.5 text-sm text-white placeholder:text-slate-400 bg-white/6 border border-white/15 focus:border-cyan-400 focus:bg-white/10 rounded-xl focus:outline-none transition-colors"
                            />
                            <button
                              type="button"
                              onClick={() => setShowSignupPassword((prev) => !prev)}
                              aria-label={showSignupPassword ? 'Hide password' : 'Show password'}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white rounded-lg transition-colors cursor-pointer"
                            >
                              {showSignupPassword ? (
                                <EyeOff className="w-4 h-4" />
                              ) : (
                                <Eye className="w-4 h-4" />
                              )}
                            </button>
                          </div>

                          {/* Real-time Password Strength Meter & Checklist */}
                          {signupPassword.length > 0 && (
                            <div className="pt-1.5 space-y-2">
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="text-slate-400">Password strength</span>
                                <span className={`font-semibold ${strengthTextClass}`}>
                                  {passwordStrength.label}
                                </span>
                              </div>
                              <div className="grid grid-cols-4 gap-1.5">
                                {[1, 2, 3, 4].map((bar) => (
                                  <div
                                    key={bar}
                                    className={`h-1.5 rounded-full transition-colors ${
                                      passwordStrength.score >= bar
                                        ? strengthColorClass
                                        : 'bg-white/10'
                                    }`}
                                  />
                                ))}
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-[11px]">
                                {passwordStrength.checks.slice(0, 4).map((rule) => (
                                  <span
                                    key={rule.id}
                                    className={`inline-flex items-center gap-1 ${
                                      rule.met ? 'text-emerald-300' : 'text-slate-400'
                                    }`}
                                  >
                                    <Check
                                      className={`w-3 h-3 shrink-0 ${
                                        rule.met ? 'opacity-100' : 'opacity-35'
                                      }`}
                                    />
                                    <span>{rule.label}</span>
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="space-y-1.5">
                          <label
                            htmlFor="signup-confirm-password"
                            className="block text-xs font-semibold text-slate-200"
                          >
                            Confirm Password
                          </label>
                          <div className="relative">
                            <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              id="signup-confirm-password"
                              type={showConfirmPassword ? 'text' : 'password'}
                              autoComplete="new-password"
                              required
                              value={confirmPassword}
                              onChange={(e) => {
                                setConfirmPassword(e.target.value);
                                if (errorMsg) setErrorMsg(null);
                              }}
                              placeholder="Re-enter your password"
                              className={`w-full min-h-[44px] pl-10 pr-11 py-2.5 text-sm text-white placeholder:text-slate-400 bg-white/6 border rounded-xl focus:outline-none transition-colors ${
                                confirmPassword.length > 0
                                  ? passwordsMatch
                                    ? 'border-emerald-400/60 focus:border-emerald-400'
                                    : 'border-rose-400/60 focus:border-rose-400'
                                  : 'border-white/15 focus:border-cyan-400 focus:bg-white/10'
                              }`}
                            />
                            <button
                              type="button"
                              onClick={() => setShowConfirmPassword((prev) => !prev)}
                              aria-label={
                                showConfirmPassword
                                  ? 'Hide confirm password'
                                  : 'Show confirm password'
                              }
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white rounded-lg transition-colors cursor-pointer"
                            >
                              {showConfirmPassword ? (
                                <EyeOff className="w-4 h-4" />
                              ) : (
                                <Eye className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                          {confirmPassword.length > 0 && (
                            <p
                              className={`text-[11px] font-medium ${
                                passwordsMatch ? 'text-emerald-300' : 'text-rose-300'
                              }`}
                            >
                              {passwordsMatch
                                ? 'Passwords match'
                                : 'Passwords do not match yet'}
                            </p>
                          )}
                        </div>

                        {/* Collapsible Optional Referral Code */}
                        <div className="pt-0.5">
                          <button
                            type="button"
                            onClick={() => setShowReferralInput((prev) => !prev)}
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-cyan-200 transition-colors cursor-pointer"
                          >
                            <Gift className="w-3.5 h-3.5 text-cyan-300" />
                            <span>Have a referral code? (Optional)</span>
                            {showReferralInput ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>

                          {showReferralInput && (
                            <div className="mt-2">
                              <input
                                id="signup-referral"
                                type="text"
                                value={referralCode}
                                onChange={(e) => setReferralCode(e.target.value.toUpperCase())}
                                maxLength={12}
                                placeholder="e.g. DC7K9M2P"
                                className="w-full min-h-[42px] px-3.5 py-2 text-xs font-mono tracking-wider uppercase text-white placeholder:text-slate-400 bg-white/6 border border-white/15 focus:border-cyan-400 rounded-xl focus:outline-none"
                              />
                            </div>
                          )}
                        </div>

                        <button
                          type="submit"
                          disabled={isSubmitting || isGoogleLoading}
                          className="w-full min-h-[48px] px-4 py-3 text-sm font-semibold text-white bg-gradient-to-r from-cyan-500 via-blue-600 to-violet-600 hover:from-cyan-400 hover:via-blue-500 hover:to-violet-500 rounded-xl shadow-lg shadow-blue-950/60 transition-all inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                        >
                          {isSubmitting ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>Creating account...</span>
                            </>
                          ) : (
                            <>
                              <span>Create Account</span>
                              <ArrowRight className="w-4 h-4" />
                            </>
                          )}
                        </button>
                      </form>
                    )}

                    {/* Divider */}
                    <div className="relative flex items-center py-0.5">
                      <div className="flex-grow border-t border-white/12" />
                      <span className="mx-3 text-[11px] font-medium uppercase tracking-wider text-slate-400">
                        Or continue with
                      </span>
                      <div className="flex-grow border-t border-white/12" />
                    </div>

                    {/* Google Sign-In Button */}
                    <button
                      type="button"
                      disabled={isSubmitting || isGoogleLoading}
                      onClick={() => void handleGoogleSignIn()}
                      className="w-full min-h-[46px] px-4 py-2.5 text-sm font-semibold text-slate-900 bg-white hover:bg-slate-100 rounded-xl shadow-sm transition-all inline-flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-60"
                    >
                      {isGoogleLoading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                          <span>Connecting to Google...</span>
                        </>
                      ) : (
                        <>
                          <GoogleMark />
                          <span>Continue with Google</span>
                        </>
                      )}
                    </button>

                    {/* Switch Link between Login & Sign Up */}
                    <div className="pt-1 text-center text-xs sm:text-sm text-slate-300">
                      {mode === 'login' ? (
                        <>
                          New to Data clean AI?{' '}
                          <button
                            type="button"
                            onClick={() => switchMode('signup')}
                            className="font-semibold text-cyan-300 hover:text-cyan-200 underline underline-offset-4 cursor-pointer"
                          >
                            Create an account
                          </button>
                        </>
                      ) : (
                        <>
                          Already have an account?{' '}
                          <button
                            type="button"
                            onClick={() => switchMode('login')}
                            className="font-semibold text-cyan-300 hover:text-cyan-200 underline underline-offset-4 cursor-pointer"
                          >
                            Log in
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {/* Subtle Security Footer */}
                <div className="pt-4 border-t border-white/10 flex items-center gap-2 text-[11px] text-slate-400">
                  <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0" />
                  <span>
                    Protected by Firebase Authentication, encrypted sessions, and private workspace isolation.
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN: Futuristic Data clean AI Live Showcase */}
          <div className="lg:col-span-7 space-y-6">
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">
                Data clean AI Workspace
              </p>
              <h2 className="text-3xl sm:text-4xl lg:text-[42px] font-display font-extrabold tracking-tight leading-[1.12] text-white">
                Turn messy files into{' '}
                <span className="bg-gradient-to-r from-cyan-300 via-blue-400 to-violet-400 bg-clip-text text-transparent">
                  verified insights
                </span>{' '}
                in seconds.
              </h2>
              <p className="text-sm sm:text-base text-slate-300 max-w-2xl leading-relaxed">
                Upload Excel, CSV, or PDF files to deduplicate records, standardize dates and contacts, inspect visual analytics, and export presentation-ready PDF &amp; Excel reports.
              </p>
            </div>

            {/* Interactive Before / After Cleaning Preview Card */}
            <div className="rounded-3xl bg-[#0a1433]/80 backdrop-blur-xl border border-white/12 shadow-2xl shadow-blue-950/40 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-white/10 flex flex-wrap items-center justify-between gap-3 bg-white/[0.03]">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-cyan-500/20 to-violet-500/25 border border-cyan-400/25 flex items-center justify-center">
                    <Table2 className="w-4 h-4 text-cyan-300" />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-white">Customer_Leads_Q1.xlsx</p>
                    <p className="text-[11px] text-slate-400">
                      Live Before &amp; After AI transformation preview
                    </p>
                  </div>
                </div>

                <div className="inline-flex p-1 rounded-xl bg-[#050b1d] border border-white/10">
                  <button
                    type="button"
                    onClick={() => setPreviewTab('before')}
                    className={`px-3 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                      previewTab === 'before'
                        ? 'bg-white/14 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Before
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewTab('after')}
                    className={`px-3 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                      previewTab === 'after'
                        ? 'bg-gradient-to-r from-cyan-500 to-blue-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    After AI Clean
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[11px] font-semibold uppercase tracking-wider text-slate-400 bg-white/[0.02]">
                      <th className="py-2.5 px-4">Customer Name</th>
                      <th className="py-2.5 px-4">Order Date</th>
                      <th className="py-2.5 px-4">Email</th>
                      <th className="py-2.5 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {PREVIEW_ROWS.map((row) => {
                      const isRemoved = previewTab === 'after' && row.status === 'Deduplicated';
                      return (
                        <tr
                          key={row.rawName}
                          className={
                            isRemoved
                              ? 'bg-rose-500/[0.06] text-slate-400'
                              : 'hover:bg-white/[0.03] transition-colors'
                          }
                        >
                          <td
                            className={`py-2.5 px-4 font-medium ${
                              isRemoved
                                ? 'line-through text-rose-300/80'
                                : previewTab === 'before'
                                  ? 'font-mono text-amber-200/90'
                                  : 'text-white'
                            }`}
                          >
                            {previewTab === 'before' ? row.rawName : row.cleanName}
                          </td>
                          <td
                            className={`py-2.5 px-4 font-mono tabular-nums ${
                              previewTab === 'before' ? 'text-slate-300' : 'text-cyan-200'
                            }`}
                          >
                            {previewTab === 'before' ? row.rawDate : row.cleanDate}
                          </td>
                          <td
                            className={`py-2.5 px-4 font-mono ${
                              previewTab === 'before' ? 'text-slate-300' : 'text-slate-200'
                            }`}
                          >
                            {previewTab === 'before' ? row.rawEmail : row.cleanEmail}
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <span
                              className={`text-[11px] font-semibold ${
                                row.status === 'Deduplicated'
                                  ? 'text-rose-300'
                                  : 'text-emerald-300'
                              }`}
                            >
                              {previewTab === 'before' ? 'Needs Fix' : row.status}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="px-5 py-3 border-t border-white/10 bg-white/[0.02] flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 text-emerald-300 font-medium">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>98.4% Data Quality Score after AI cleaning</span>
                </span>
                <span className="font-mono text-slate-400">
                  2 free project credits on signup
                </span>
              </div>
            </div>

            {/* 3-Column Feature Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div className="p-4 rounded-2xl bg-white/[0.04] border border-white/10 backdrop-blur-md space-y-2">
                <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-400/25 flex items-center justify-center">
                  <Sparkles className="w-4 h-4 text-cyan-300" />
                </div>
                <h3 className="text-sm font-bold text-white">AI Cleaning Engine</h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Detect duplicates, repair missing values, and review cell-by-cell diffs before applying.
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-white/[0.04] border border-white/10 backdrop-blur-md space-y-2">
                <div className="w-9 h-9 rounded-xl bg-blue-500/15 border border-blue-400/25 flex items-center justify-center">
                  <BarChart3 className="w-4 h-4 text-blue-300" />
                </div>
                <h3 className="text-sm font-bold text-white">Visual Analytics</h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Interactive KPI cards, bar/line/pie charts, and statistical summaries built automatically.
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-white/[0.04] border border-white/10 backdrop-blur-md space-y-2">
                <div className="w-9 h-9 rounded-xl bg-violet-500/15 border border-violet-400/25 flex items-center justify-center">
                  <Download className="w-4 h-4 text-violet-300" />
                </div>
                <h3 className="text-sm font-bold text-white">PDF &amp; Excel Export</h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Download board-ready PDF reports with embedded charts alongside clean XLSX and CSV files.
                </p>
              </div>
            </div>
          </div>
        </div>
        )}
      </main>

      <PolicyFooter
        variant="dark"
        activePolicy={activePolicy}
        onOpenPolicy={(policy) => {
          setPublicView(policy);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
      />
    </div>
  );
}
