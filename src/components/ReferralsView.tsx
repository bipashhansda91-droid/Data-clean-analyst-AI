import React, { useEffect, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { Check, Copy, FileCheck2, Gift, Link2, Mail, Share2, ShieldCheck, Users } from 'lucide-react';
import { auth, db } from '../firebase';
import { redeemReferralCode } from '../services/firestoreService';
import { linkReferralOnServer } from '../services/saasService';
import type { UserBillingSnapshot } from '../shared/saasPlans';
import type { AuditLog, ReferralRecord, UserProfile } from '../types';

interface ReferralsViewProps {
  user: UserProfile;
  earnedReferrals: ReferralRecord[];
  billing?: UserBillingSnapshot | null;
  onBillingUpdated?: () => Promise<void> | void;
}

function formatDate(ts: ReferralRecord['createdAt']): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  return ts.toDate().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function ReferralsView({
  user,
  earnedReferrals,
  billing = null,
  onBillingUpdated,
}: ReferralsViewProps) {
  const [copiedField, setCopiedField] = useState<'code' | 'link' | null>(null);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const [redeemInput, setRedeemInput] = useState('');
  const [isRedeeming, setIsRedeeming] = useState(false);
  const [redeemError, setRedeemError] = useState<string | null>(null);
  const [redeemSuccess, setRedeemSuccess] = useState<string | null>(null);
  const [creditLedger, setCreditLedger] = useState<AuditLog[]>([]);
  const redeemLockRef = useRef(false);

  useEffect(() => {
    if (!auth.currentUser) return;
    const ledgerQuery = query(
      collection(db, 'auditLogs'),
      where('targetUid', '==', user.uid)
    );
    const unsub = onSnapshot(
      ledgerQuery,
      (snap) => {
        const rows = snap.docs
          .map((d) => d.data() as AuditLog)
          .sort((a, b) => {
            const at = a.createdAt?.toMillis?.() ?? 0;
            const bt = b.createdAt?.toMillis?.() ?? 0;
            return bt - at;
          })
          .slice(0, 30);
        setCreditLedger(rows);
      },
      () => {
        // Ignore transient permission errors during sign-out transitions
      }
    );
    return () => unsub();
  }, [user.uid]);

  const referralLink = `${window.location.origin}/?ref=${user.referralCode}`;
  const shareMessage = `Join Smart DataClean AI using my referral link (${referralLink}) or code ${user.referralCode} to clean spreadsheets and documents with AI!`;

  const handleCopy = async (text: string, field: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    }
  };

  const handleNativeShare = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Smart DataClean AI Invite',
          text: shareMessage,
          url: referralLink,
        });
        setShareFeedback('Invite shared successfully.');
        setTimeout(() => setShareFeedback(null), 2500);
        return;
      } catch {
        // User cancelled or share unsupported; fall back to clipboard copy
      }
    }
    await handleCopy(shareMessage, 'link');
    setShareFeedback('Invite message copied to clipboard for sharing.');
    setTimeout(() => setShareFeedback(null), 2500);
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (redeemLockRef.current) return;
    setRedeemError(null);
    setRedeemSuccess(null);

    if (!redeemInput.trim()) {
      setRedeemError('Enter a valid referral code.');
      return;
    }

    redeemLockRef.current = true;
    setIsRedeeming(true);
    try {
      const res = await redeemReferralCode(user, redeemInput);
      try {
        await linkReferralOnServer(res.referrerUid);
        await onBillingUpdated?.();
      } catch {
        // Firestore link succeeded; server sync retries automatically on next session load
      }
      setRedeemSuccess(
        `Verified code ${res.code} from ${res.referrerName}. Once you process 2 files, ${res.referrerName} will automatically receive +1 bonus file (one-time).`
      );
      setRedeemInput('');
    } catch (err) {
      let msg = err instanceof Error ? err.message : 'Unable to verify referral code.';
      try {
        const parsed = JSON.parse(msg) as { error?: string };
        if (parsed.error) {
          msg =
            'Verification rejected by backend security rules. Self-referrals, invalid codes, and duplicate claims are prohibited.';
        }
      } catch {
        // Keep clean message
      }
      setRedeemError(msg);
    } finally {
      redeemLockRef.current = false;
      setIsRedeeming(false);
    }
  };

  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(shareMessage)}`;
  const mailtoHref = `mailto:?subject=${encodeURIComponent('Try Smart DataClean AI')}&body=${encodeURIComponent(shareMessage)}`;

  return (
    <div className="space-y-7">
      {/* Blue-Purple Referral Hero Banner */}
      <div className="rounded-2xl bg-gradient-to-r from-[#1d39a8] via-[#4f46e5] to-[#7c3aed] p-6 sm:p-7 text-white shadow-lg shadow-indigo-900/15">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-4 max-w-2xl">
            <div className="w-12 h-12 rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
              <Gift className="w-6 h-6 text-sky-200" />
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
                Refer a Friend &amp; Earn +1 Bonus File
              </h1>
              <p className="mt-1 text-sm text-indigo-100">
                Share your referral code with a friend. When your referred friend processes{' '}
                <strong className="text-white">2 files</strong>, you automatically receive{' '}
                <strong className="text-white">+1 bonus file (one-time per friend)</strong> directly on your account.
              </p>
            </div>
          </div>

          <div className="px-4 py-3 rounded-xl bg-white/12 border border-white/20 text-left md:text-right shrink-0">
            <p className="text-[11px] uppercase tracking-wider text-indigo-200 font-semibold">
              Your Unique Code
            </p>
            <p className="mt-0.5 text-lg font-mono font-bold tracking-widest text-white">
              {user.referralCode}
            </p>
          </div>
        </div>
      </div>

      {/* Top Metrics Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-indigo-100 rounded-2xl p-5 shadow-2xs">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Invited Friends</p>
            <Users className="w-4 h-4 text-indigo-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold font-mono tabular-nums text-slate-900">
            {user.referralCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">Verified referral signups</p>
        </div>
        <div className="bg-white border border-indigo-100 rounded-2xl p-5 shadow-2xs">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Qualified Friends (2+ Files)</p>
            <FileCheck2 className="w-4 h-4 text-blue-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold font-mono tabular-nums text-slate-900">
            {billing?.qualifiedReferralsCount ?? 0}
          </p>
          <p className="mt-1 text-xs text-slate-500">Completed 2 processed files</p>
        </div>
        <div className="bg-white border border-indigo-100 rounded-2xl p-5 shadow-2xs">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Bonus Files Earned</p>
            <Gift className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold font-mono tabular-nums text-emerald-700">
            +{billing?.referralBonusFilesEarned ?? 0}
          </p>
          <p className="mt-1 text-xs text-slate-500">+1 file one-time per qualified friend</p>
        </div>
        <div className="bg-white border border-indigo-100 rounded-2xl p-5 shadow-2xs">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Available Bonus Files</p>
            <ShieldCheck className="w-4 h-4 text-indigo-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold font-mono tabular-nums text-indigo-700">
            {billing?.bonusFilesRemaining ?? 0}
          </p>
          <p className="mt-1 text-xs text-slate-500">Auto-used after plan allowance</p>
        </div>
      </div>

      {/* Share & Redeem 2-Column Section */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Share Your Code */}
        <div className="bg-white border border-indigo-100 rounded-2xl p-6 shadow-2xs flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <Gift className="w-5 h-5 text-indigo-600" />
              <h2 className="text-base font-bold text-slate-900">Your Referral Invite</h2>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Send your unique code or invite link. When a referred friend uses <strong>2 files</strong>, our backend automatically grants <strong>+1 bonus file</strong> to your account (one-time per friend).
            </p>

            <div className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-600">Referral Code</label>
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="flex-1 px-3.5 py-2.5 bg-indigo-50/50 border border-indigo-100 rounded-xl font-mono text-base font-bold tracking-wider text-slate-900">
                    {user.referralCode}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy(user.referralCode, 'code')}
                    className="min-h-[44px] px-4 py-2 text-sm font-semibold text-indigo-700 bg-white border border-indigo-200 rounded-xl hover:bg-indigo-50 transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                  >
                    {copiedField === 'code' ? (
                      <>
                        <Check className="w-4 h-4 text-emerald-600" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        <span>Copy Code</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600">Direct Invite Link</label>
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={referralLink}
                    className="flex-1 min-w-0 px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono text-slate-600 truncate"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCopy(referralLink, 'link')}
                    className="min-h-[44px] px-4 py-2 text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 rounded-xl shadow-xs transition-all inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                  >
                    {copiedField === 'link' ? (
                      <>
                        <Check className="w-4 h-4 text-sky-200" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Link2 className="w-4 h-4" />
                        <span>Copy Link</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Share Options */}
              <div className="pt-2">
                <p className="text-xs font-semibold text-slate-600 mb-2">Quick Share</p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleNativeShare()}
                    className="min-h-[38px] px-3.5 py-2 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>Share Invite</span>
                  </button>
                  <a
                    href={whatsappHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[38px] px-3.5 py-2 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-xl inline-flex items-center gap-1.5"
                  >
                    <span>WhatsApp</span>
                  </a>
                  <a
                    href={mailtoHref}
                    className="min-h-[38px] px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl inline-flex items-center gap-1.5"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    <span>Email</span>
                  </a>
                </div>
                {shareFeedback && (
                  <p className="mt-2 text-xs font-medium text-emerald-700">{shareFeedback}</p>
                )}
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 flex items-start gap-2.5 text-xs text-slate-500">
            <ShieldCheck className="w-4 h-4 text-indigo-500 shrink-0 mt-0.5" />
            <span>
              Anti-fraud enforcement: self-referrals, invalid codes, and repeat redemptions are rejected at the Firestore database rule level.
            </span>
          </div>
        </div>

        {/* Redeem a Referral Code */}
        <div className="bg-white border border-indigo-100 rounded-2xl p-6 shadow-2xs flex flex-col justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">Redeem a Friend&apos;s Code</h2>
            <p className="mt-2 text-sm text-slate-600">
              Invited by a friend? Enter their code once. As soon as you process <strong>2 files</strong>, your friend automatically receives <strong>+1 bonus file (one-time)</strong>.
            </p>

            {user.referredBy ? (
              <div className="mt-6 p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 space-y-2">
                <p className="font-semibold">Referral Linked &amp; Verified</p>
                <p className="text-emerald-800">
                  Your account is linked to your referrer.{' '}
                  {billing?.referralRewardGranted
                    ? 'You have processed 2+ files — your friend has already received their +1 one-time bonus file!'
                    : `Progress toward unlocking your friend's +1 bonus file: ${billing?.referralFilesProgress ?? 0} / 2 files processed.`}
                </p>
              </div>
            ) : (
              <form onSubmit={(e) => void handleRedeem(e)} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="redeem-code" className="block text-xs font-semibold text-slate-600">
                    Colleague&apos;s Referral Code
                  </label>
                  <input
                    id="redeem-code"
                    type="text"
                    value={redeemInput}
                    onChange={(e) => setRedeemInput(e.target.value.toUpperCase())}
                    maxLength={12}
                    placeholder="Enter 8-character code (e.g. DC7K9M2P)"
                    className="mt-1.5 w-full px-3.5 py-2.5 text-sm font-mono uppercase tracking-wider bg-white border border-slate-300 rounded-xl text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
                  />
                </div>

                {redeemError && (
                  <div
                    role="alert"
                    className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700"
                  >
                    {redeemError}
                  </div>
                )}

                {redeemSuccess && (
                  <div
                    role="status"
                    className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800"
                  >
                    {redeemSuccess}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isRedeeming}
                  className="min-h-[44px] px-5 py-2.5 text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 rounded-xl shadow-xs transition-all whitespace-nowrap disabled:opacity-60 cursor-pointer"
                >
                  {isRedeeming ? 'Verifying...' : 'Verify Referral Code'}
                </button>
              </form>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 text-xs text-slate-500">
            One-time reward rule: your referrer receives +1 bonus file strictly once after you process 2 files. Self-referrals (<span className="font-mono">{user.referralCode}</span>) are automatically blocked.
          </div>
        </div>
      </div>

      {/* Verified Referrals Ledger */}
      <div className="bg-white border border-indigo-100 rounded-2xl shadow-2xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">Your Verified Referrals</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Immutable ledger of friends who signed up with your referral code
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            {earnedReferrals.length} {earnedReferrals.length === 1 ? 'record' : 'records'}
          </span>
        </div>

        {earnedReferrals.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-semibold text-slate-900">No verified referrals yet</p>
            <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
              Copy your referral link above and share it with a friend. When they use 2 files, you receive +1 bonus file automatically (one-time per friend).
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-indigo-50/40 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-6">Referred User</th>
                  <th className="py-3 px-4">Code Used</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Reward</th>
                  <th className="py-3 px-6 text-right">Verified Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {earnedReferrals.map((ref) => (
                  <tr key={ref.refereeUid} className="hover:bg-indigo-50/30">
                    <td className="py-3.5 px-6 font-medium text-slate-900">{ref.refereeEmail}</td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-600">{ref.referralCode}</td>
                    <td className="py-3.5 px-4 text-xs font-semibold text-emerald-700">Verified</td>
                    <td className="py-3.5 px-4 text-right font-mono text-sm font-semibold tabular-nums text-emerald-700">
                      +{ref.creditsAwarded} credits
                    </td>
                    <td className="py-3.5 px-6 text-right text-xs font-mono tabular-nums text-slate-500">
                      {formatDate(ref.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Verifiable Credit & Audit Ledger */}
      <div className="bg-white border border-indigo-100 rounded-2xl shadow-2xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">Verified Credit Activity Ledger</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Read-only Cloud Firestore audit trail of project deductions, referral bonuses, and admin grants
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
            {creditLedger.length} {creditLedger.length === 1 ? 'event' : 'events'}
          </span>
        </div>

        {creditLedger.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <p className="text-sm font-semibold text-slate-900">No credit transactions recorded yet</p>
            <p className="mt-1 text-xs sm:text-sm text-slate-500 max-w-md mx-auto">
              Every project creation (-1 credit) and verified referral reward (+2 credits) is logged immutably here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-indigo-50/40 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-6">Event</th>
                  <th className="py-3 px-4">Details</th>
                  <th className="py-3 px-4 text-right">Credit Delta</th>
                  <th className="py-3 px-6 text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs sm:text-sm">
                {creditLedger.map((entry) => {
                  const delta = entry.creditDelta || 0;
                  const label =
                    entry.action === 'project_created'
                      ? 'Project Created'
                      : entry.action === 'referral_verified'
                        ? 'Referral Verified'
                        : entry.action === 'admin_credit_grant'
                          ? 'Admin Credit Adjustment'
                          : entry.action.replace(/_/g, ' ');
                  return (
                    <tr key={entry.id} className="hover:bg-indigo-50/30">
                      <td className="py-3 px-6 font-medium text-slate-900 whitespace-nowrap capitalize">
                        {label}
                      </td>
                      <td className="py-3 px-4 text-slate-600">{entry.details}</td>
                      <td
                        className={`py-3 px-4 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                          delta > 0
                            ? 'text-emerald-700'
                            : delta < 0
                              ? 'text-slate-800'
                              : 'text-slate-400'
                        }`}
                      >
                        {delta > 0 ? `+${delta}` : delta < 0 ? `${delta}` : '0'}
                      </td>
                      <td className="py-3 px-6 text-right text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatDate(entry.createdAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
