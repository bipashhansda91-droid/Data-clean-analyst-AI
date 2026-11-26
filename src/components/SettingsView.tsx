import React, { useEffect, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import {
  Check,
  Copy,
  CreditCard,
  Gift,
  History,
  KeyRound,
  Loader2,
  LogOut,
  MailCheck,
  PlusCircle,
  ShieldCheck,
  User as UserIcon,
} from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { adminGrantSelfTestCredit } from '../services/firestoreService';
import { mapFirebaseAuthError, requestPasswordReset } from '../services/authService';
import type { AuditLog, UserProfile } from '../types';

interface SettingsViewProps {
  user: UserProfile;
  isAdmin?: boolean;
  onGoToPricing: () => void;
  onGoToReferrals: () => void;
  onSignOut: () => Promise<void> | void;
}

const PREF_STORAGE_KEY = 'smart_dataclean_prefs_v1';

interface WorkspacePrefs {
  defaultExportFormat: 'xlsx' | 'csv' | 'pdf';
  includeSummaryInExports: boolean;
  confirmBeforeRemovingDuplicates: boolean;
}

function loadPrefs(): WorkspacePrefs {
  try {
    const raw = window.localStorage.getItem(PREF_STORAGE_KEY);
    if (!raw) {
      return {
        defaultExportFormat: 'xlsx',
        includeSummaryInExports: true,
        confirmBeforeRemovingDuplicates: true,
      };
    }
    const parsed = JSON.parse(raw) as Partial<WorkspacePrefs>;
    return {
      defaultExportFormat:
        parsed.defaultExportFormat === 'csv' || parsed.defaultExportFormat === 'pdf'
          ? parsed.defaultExportFormat
          : 'xlsx',
      includeSummaryInExports: parsed.includeSummaryInExports ?? true,
      confirmBeforeRemovingDuplicates: parsed.confirmBeforeRemovingDuplicates ?? true,
    };
  } catch {
    return {
      defaultExportFormat: 'xlsx',
      includeSummaryInExports: true,
      confirmBeforeRemovingDuplicates: true,
    };
  }
}

function formatLogTimestamp(ts: { toDate?: () => Date } | null | undefined): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  return ts.toDate().toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SettingsView({
  user,
  isAdmin = false,
  onGoToPricing,
  onGoToReferrals,
  onSignOut,
}: SettingsViewProps) {
  const [prefs, setPrefs] = useState<WorkspacePrefs>(loadPrefs);
  const [savedNotice, setSavedNotice] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [transactions, setTransactions] = useState<AuditLog[]>([]);
  const [isGrantingTestCredit, setIsGrantingTestCredit] = useState(false);
  const [creditFeedback, setCreditFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [isSendingReset, setIsSendingReset] = useState(false);
  const [resetCooldown, setResetCooldown] = useState(0);
  const [securityFeedback, setSecurityFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const testCreditLockRef = useRef(false);

  const connectedProviders = (auth.currentUser?.providerData || []).map((p) => p.providerId);
  const hasPasswordProvider = connectedProviders.includes('password');
  const hasGoogleProvider = connectedProviders.includes('google.com');
  const isEmailVerified = Boolean(auth.currentUser?.emailVerified);

  useEffect(() => {
    if (resetCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResetCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resetCooldown]);

  const handleSendPasswordReset = async () => {
    if (!user.email || isSendingReset || resetCooldown > 0) return;
    setIsSendingReset(true);
    setSecurityFeedback(null);
    try {
      await requestPasswordReset(user.email);
      setResetCooldown(60);
      setSecurityFeedback({
        type: 'success',
        text: `Password reset link sent to ${user.email}. Check your inbox or spam folder.`,
      });
    } catch (err) {
      setSecurityFeedback({
        type: 'error',
        text: mapFirebaseAuthError(err, 'reset').message,
      });
    } finally {
      setIsSendingReset(false);
    }
  };

  // Live owner-scoped Credit Transaction History (/auditLogs where targetUid == user.uid)
  useEffect(() => {
    if (!auth.currentUser) return;
    const txQuery = query(collection(db, 'auditLogs'), where('targetUid', '==', user.uid));
    const unsub = onSnapshot(
      txQuery,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as AuditLog);
        list.sort((a, b) => {
          const at = a.createdAt?.toMillis?.() ?? Date.now();
          const bt = b.createdAt?.toMillis?.() ?? Date.now();
          return bt - at;
        });
        setTransactions(list.slice(0, 30));
      },
      (err) => {
        if (!auth.currentUser) return;
        try {
          handleFirestoreError(err, OperationType.LIST, 'auditLogs');
        } catch {
          // Silently surface without crashing settings screen
        }
      }
    );
    return () => unsub();
  }, [user.uid]);

  const handleAdminSelfTestCredit = async () => {
    if (!isAdmin || testCreditLockRef.current) return;
    testCreditLockRef.current = true;
    setIsGrantingTestCredit(true);
    setCreditFeedback(null);
    try {
      const res = await adminGrantSelfTestCredit();
      setCreditFeedback({
        type: 'success',
        text: `Backend confirmed: "${res.transactionLabel}" saved for ${res.email}. Updated Available Credits: ${res.previousCredits} → ${res.updatedCredits}.`,
      });
    } catch (err) {
      setCreditFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to authorize +1 test credit.',
      });
    } finally {
      testCreditLockRef.current = false;
      setIsGrantingTestCredit(false);
    }
  };

  const updatePrefs = (patch: Partial<WorkspacePrefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try {
      window.localStorage.setItem(PREF_STORAGE_KEY, JSON.stringify(next));
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch {
      // Storage unavailable
    }
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(user.referralCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Account &amp; Workspace Settings</h1>
        <p className="mt-1 text-sm text-slate-600">
          Manage your Data clean AI profile, authentication security, active plan, credit balance, and default export behavior.
        </p>
      </div>

      {/* Account Profile Card */}
      <div className="bg-white border border-indigo-100 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-100">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-blue-600 via-indigo-600 to-violet-600 text-white font-display font-bold text-lg flex items-center justify-center shadow-sm shadow-indigo-600/20 shrink-0">
              {(user.displayName || user.email || 'U').charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <p className="text-base font-bold text-slate-900 truncate">{user.displayName}</p>
              <p className="text-xs sm:text-sm text-slate-500 truncate">{user.email}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void onSignOut()}
            className="self-start sm:self-auto min-h-[40px] px-4 py-2 text-xs sm:text-sm font-medium text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded-xl inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <CreditCard className="w-4 h-4 text-blue-600" />
              <span>Active Plan</span>
            </div>
            <p className="mt-2 text-lg font-bold text-slate-900 capitalize">{user.plan} Plan</p>
            <button
              type="button"
              onClick={onGoToPricing}
              className="mt-2 text-xs font-semibold text-blue-700 hover:underline cursor-pointer"
            >
              Manage Plan →
            </button>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <UserIcon className="w-4 h-4 text-emerald-600" />
              <span>Available Credits</span>
            </div>
            <p className="mt-2 text-lg font-bold font-mono tabular-nums text-slate-900">
              {user.credits}
            </p>
            <p className="mt-1 text-xs text-slate-500">1 credit per new project</p>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <Gift className="w-4 h-4 text-indigo-600" />
              <span>Your Referral Code</span>
            </div>
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="font-mono font-bold text-base text-slate-900 tracking-wider">
                {user.referralCode}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyCode()}
                className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded-lg cursor-pointer"
                aria-label="Copy referral code"
              >
                {copiedCode ? (
                  <Check className="w-4 h-4 text-emerald-600" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
              </button>
            </div>
            <button
              type="button"
              onClick={onGoToReferrals}
              className="mt-1 text-xs font-semibold text-blue-700 hover:underline cursor-pointer"
            >
              Invite Friends (+2 Credits) →
            </button>
          </div>
        </div>

        {/* Authentication & Security Status */}
        <div className="pt-4 border-t border-slate-100 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200/80">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-slate-800 uppercase tracking-wide">
                  Authentication &amp; Security
                </span>
                {isEmailVerified && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md">
                    <MailCheck className="w-3 h-3" />
                    Email Verified
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-600">
                Sign-in method:{' '}
                <span className="font-semibold text-slate-800">
                  {hasPasswordProvider && hasGoogleProvider
                    ? 'Email & Password, Google'
                    : hasPasswordProvider
                      ? 'Email & Password'
                      : hasGoogleProvider
                        ? 'Google Sign-In'
                        : 'Firebase Auth'}
                </span>
              </p>
            </div>

            {hasPasswordProvider && (
              <button
                type="button"
                disabled={isSendingReset || resetCooldown > 0}
                onClick={() => void handleSendPasswordReset()}
                className="min-h-[38px] px-3.5 py-2 text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 rounded-xl inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isSendingReset ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Sending...</span>
                  </>
                ) : resetCooldown > 0 ? (
                  <span>Resend Reset ({resetCooldown}s)</span>
                ) : (
                  <>
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>Send Password Reset Email</span>
                  </>
                )}
              </button>
            )}
          </div>

          {securityFeedback && (
            <div
              role={securityFeedback.type === 'error' ? 'alert' : 'status'}
              className={`p-3 rounded-xl border text-xs sm:text-sm flex items-center justify-between gap-3 ${
                securityFeedback.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-700'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              <span>{securityFeedback.text}</span>
              <button
                type="button"
                onClick={() => setSecurityFeedback(null)}
                className="text-xs font-medium underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>

        {/* Admin-Only Self Test Credit Action (Strict Firestore RBAC) */}
        {isAdmin && (
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-blue-50/70 border border-blue-200">
              <div className="min-w-0">
                <p className="text-xs font-bold text-blue-800 uppercase tracking-wide">
                  Admin-Authorized Self Test Credit
                </p>
                <p className="mt-1 text-xs text-slate-700">
                  Add exactly <strong>+1 test credit</strong> to{' '}
                  <span className="font-mono font-semibold text-slate-900">{user.email}</span> only
                  and log <span className="font-mono">&quot;Admin Test Credit +1&quot;</span> below.
                  Plan ({user.plan.toUpperCase()}) and all other accounts remain unchanged.
                </p>
              </div>
              <button
                type="button"
                disabled={isGrantingTestCredit}
                onClick={() => void handleAdminSelfTestCredit()}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 rounded-xl shadow-xs inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                {isGrantingTestCredit ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <PlusCircle className="w-3.5 h-3.5" />
                    <span>Add +1 Test Credit</span>
                  </>
                )}
              </button>
            </div>

            {creditFeedback && (
              <div
                role={creditFeedback.type === 'error' ? 'alert' : 'status'}
                className={`p-3 rounded-xl border text-xs sm:text-sm flex items-center justify-between gap-3 ${
                  creditFeedback.type === 'error'
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                }`}
              >
                <span>{creditFeedback.text}</span>
                <button
                  type="button"
                  onClick={() => setCreditFeedback(null)}
                  className="text-xs font-medium underline shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Credit Transaction History (Owner-Scoped Live Firestore Audit Ledger) */}
      <div className="bg-white border border-indigo-100 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-indigo-600" />
            <div>
              <h2 className="text-base font-bold text-slate-900">Credit Transaction History</h2>
              <p className="text-xs text-slate-500">
                Immutable backend ledger of credit additions, project deductions, and referral bonuses for your account
              </p>
            </div>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
            {transactions.length} record{transactions.length === 1 ? '' : 's'}
          </span>
        </div>

        {transactions.length === 0 ? (
          <div className="p-6 text-center rounded-xl bg-slate-50 border border-slate-200/70 text-xs sm:text-sm text-slate-500">
            No credit transactions recorded yet. Project creations, referral rewards, and authorized admin credits will appear here automatically.
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-4">Transaction</th>
                  <th className="py-2.5 px-4 text-right">Credits</th>
                  <th className="py-2.5 px-4 text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {transactions.map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-50/60">
                    <td className="py-2.5 px-4 text-slate-800 font-medium">{tx.details}</td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                        tx.creditDelta > 0
                          ? 'text-emerald-700'
                          : tx.creditDelta < 0
                            ? 'text-amber-700'
                            : 'text-slate-500'
                      }`}
                    >
                      {tx.creditDelta > 0 ? `+${tx.creditDelta}` : tx.creditDelta}
                    </td>
                    <td className="py-2.5 px-4 text-right text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {formatLogTimestamp(tx.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Workspace Preferences */}
      <div className="bg-white border border-indigo-100 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">Cleaning &amp; Export Preferences</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Saved locally in your browser for fast repeat workflows
            </p>
          </div>
          {savedNotice && (
            <span className="text-xs font-medium text-emerald-700 inline-flex items-center gap-1">
              <Check className="w-3.5 h-3.5" />
              Saved
            </span>
          )}
        </div>

        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-2 border-b border-slate-100">
            <div>
              <p className="text-sm font-medium text-slate-900">Preferred Export Format</p>
              <p className="text-xs text-slate-500">
                Highlighted default format when opening Export Center
              </p>
            </div>
            <select
              aria-label="Preferred export format"
              value={prefs.defaultExportFormat}
              onChange={(e) =>
                updatePrefs({
                  defaultExportFormat: e.target.value as WorkspacePrefs['defaultExportFormat'],
                })
              }
              className="px-3 py-2 text-xs sm:text-sm font-medium bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:border-blue-600 focus:outline-none cursor-pointer"
            >
              <option value="xlsx">Excel (.xlsx)</option>
              <option value="csv">CSV (.csv)</option>
              <option value="pdf">PDF Report (.pdf)</option>
            </select>
          </div>

          <label className="flex items-start justify-between gap-4 py-2 border-b border-slate-100 cursor-pointer">
            <div>
              <p className="text-sm font-medium text-slate-900">Include Cleaning Summary in Reports</p>
              <p className="text-xs text-slate-500">
                Attach row counts and applied fixes metadata in exported PDF and Word files
              </p>
            </div>
            <input
              type="checkbox"
              checked={prefs.includeSummaryInExports}
              onChange={(e) => updatePrefs({ includeSummaryInExports: e.target.checked })}
              className="mt-1 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
            />
          </label>

          <label className="flex items-start justify-between gap-4 py-2 cursor-pointer">
            <div>
              <p className="text-sm font-medium text-slate-900">
                Always Review Duplicates Before Removal
              </p>
              <p className="text-xs text-slate-500">
                Show duplicate records side-by-side and require confirmation before deleting rows
              </p>
            </div>
            <input
              type="checkbox"
              checked={prefs.confirmBeforeRemovingDuplicates}
              onChange={(e) => updatePrefs({ confirmBeforeRemovingDuplicates: e.target.checked })}
              className="mt-1 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
            />
          </label>
        </div>

        <div className="pt-4 border-t border-slate-100 flex items-start gap-2.5 text-xs text-slate-500">
          <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
          <span>
            Your projects, files, credits, and chat history are isolated privately to your authenticated Firebase account and protected by Firestore Security Rules.
          </span>
        </div>
      </div>
    </div>
  );
}
