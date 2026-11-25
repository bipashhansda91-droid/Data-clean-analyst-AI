import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot, orderBy, query, limit } from 'firebase/firestore';
import { Loader2, MessageSquare, PlusCircle, RotateCcw, Search, Send, Shield } from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import {
  adminAdjustUserCredits,
  adminGrantSelfTestCredit,
  adminSetUserRole,
  adminUpdateProjectStatus,
  adminUpdateSupportTicket,
  adminUpdateUserPlan,
  isBootstrappedAdminEmail,
} from '../services/firestoreService';
import type {
  AuditLog,
  DataProject,
  PlanTier,
  ReferralRecord,
  SupportTicket,
  SupportTicketStatus,
  UserProfile,
} from '../types';

interface AdminDashboardProps {
  currentUser: UserProfile;
}

type AdminTab = 'users' | 'projects' | 'referrals' | 'tickets' | 'audit';

function formatTimestamp(ts: { toDate?: () => Date } | null | undefined): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  return ts.toDate().toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AdminDashboard({ currentUser }: AdminDashboardProps) {
  const [tab, setTab] = useState<AdminTab>('users');
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [projects, setProjects] = useState<DataProject[]>([]);
  const [referrals, setReferrals] = useState<ReferralRecord[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [ticketReplies, setTicketReplies] = useState<Record<string, string>>({});
  const [ticketStatuses, setTicketStatuses] = useState<Record<string, SupportTicketStatus>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const actionLockRef = useRef(false);

  const canListAll = isBootstrappedAdminEmail(currentUser.email);

  useEffect(() => {
    if (!canListAll) return;

    const onListenerError = (err: unknown, path: string) => {
      if (!auth.currentUser) return;
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        const raw = wrapped instanceof Error ? wrapped.message : String(wrapped);
        let friendly = `Unable to load ${path}.`;
        try {
          const parsed = JSON.parse(raw) as { error?: string };
          if (parsed.error) friendly = `${parsed.error} (${path})`;
        } catch {
          friendly = raw;
        }
        setFeedback({ type: 'error', text: friendly });
      }
    };

    const unsubUsers = onSnapshot(
      query(collection(db, 'users'), orderBy('createdAt', 'desc'), limit(100)),
      (snap) => setUsers(snap.docs.map((d) => d.data() as UserProfile)),
      (err) => onListenerError(err, 'users')
    );

    const unsubProjects = onSnapshot(
      query(collection(db, 'projects'), orderBy('createdAt', 'desc'), limit(100)),
      (snap) => setProjects(snap.docs.map((d) => d.data() as DataProject)),
      (err) => onListenerError(err, 'projects')
    );

    const unsubReferrals = onSnapshot(
      query(collection(db, 'referrals'), orderBy('createdAt', 'desc'), limit(100)),
      (snap) => setReferrals(snap.docs.map((d) => d.data() as ReferralRecord)),
      (err) => onListenerError(err, 'referrals')
    );

    const unsubTickets = onSnapshot(
      query(collection(db, 'supportTickets'), orderBy('createdAt', 'desc'), limit(100)),
      (snap) => setTickets(snap.docs.map((d) => d.data() as SupportTicket)),
      (err) => onListenerError(err, 'supportTickets')
    );

    const unsubLogs = onSnapshot(
      query(collection(db, 'auditLogs'), orderBy('createdAt', 'desc'), limit(100)),
      (snap) => setAuditLogs(snap.docs.map((d) => d.data() as AuditLog)),
      (err) => onListenerError(err, 'auditLogs')
    );

    return () => {
      unsubUsers();
      unsubProjects();
      unsubReferrals();
      unsubTickets();
      unsubLogs();
    };
  }, [canListAll]);

  const totalCredits = useMemo(
    () => users.reduce((sum, u) => sum + (u.credits || 0), 0),
    [users]
  );

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.email.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q) ||
        u.referralCode.toLowerCase().includes(q)
    );
  }, [users, searchQuery]);

  const handleGrantCredits = async (target: UserProfile, delta: number) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyId(target.uid);
    setFeedback(null);
    try {
      await adminAdjustUserCredits(
        currentUser.uid,
        target,
        delta,
        `Admin console ${delta >= 0 ? 'grant' : 'deduction'}`
      );
      setFeedback({
        type: 'success',
        text: `Updated ${target.email} credits by ${delta >= 0 ? '+' : ''}${delta}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to adjust credits.',
      });
    } finally {
      actionLockRef.current = false;
      setBusyId(null);
    }
  };

  const handleGrantSelfTestCredit = async () => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyId('self-test-credit');
    setFeedback(null);
    try {
      const res = await adminGrantSelfTestCredit();
      setFeedback({
        type: 'success',
        text: `Backend confirmed: "${res.transactionLabel}" saved for ${res.email}. Updated Available Credits: ${res.previousCredits} → ${res.updatedCredits} (plan & subscription unchanged).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to authorize +1 test credit.',
      });
    } finally {
      actionLockRef.current = false;
      setBusyId(null);
    }
  };

  const handlePlanChange = async (target: UserProfile, newPlan: PlanTier) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyId(target.uid);
    setFeedback(null);
    try {
      await adminUpdateUserPlan(currentUser.uid, target, newPlan);
      setFeedback({
        type: 'success',
        text: `Updated ${target.email} plan to ${newPlan.toUpperCase()}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to change user plan.',
      });
    } finally {
      actionLockRef.current = false;
      setBusyId(null);
    }
  };

  const handleToggleAdmin = async (target: UserProfile) => {
    if (target.uid === currentUser.uid || actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyId(target.uid);
    setFeedback(null);
    try {
      const nextRole = target.role === 'admin' ? 'user' : 'admin';
      await adminSetUserRole(currentUser.uid, target, nextRole);
      setFeedback({
        type: 'success',
        text: `Set ${target.email} role to ${nextRole}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to update admin role.',
      });
    } finally {
      actionLockRef.current = false;
      setBusyId(null);
    }
  };

  const handleRestoreProject = async (proj: DataProject) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyId(proj.id);
    setFeedback(null);
    try {
      await adminUpdateProjectStatus(proj, 'active');
      setFeedback({ type: 'success', text: `Restored project "${proj.name}" to active.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to restore project.',
      });
    } finally {
      actionLockRef.current = false;
      setBusyId(null);
    }
  };

  const handleSaveTicketReply = async (ticket: SupportTicket) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyId(ticket.id);
    setFeedback(null);
    try {
      const nextStatus = ticketStatuses[ticket.id] ?? ticket.status;
      const nextResponse = (ticketReplies[ticket.id] ?? ticket.adminResponse ?? '').trim();
      await adminUpdateSupportTicket(ticket, {
        status: nextStatus,
        adminResponse: nextResponse,
      });
      setFeedback({
        type: 'success',
        text: `Updated support ticket "${ticket.subject}" (${nextStatus.replace('_', ' ')}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to update support ticket.',
      });
    } finally {
      actionLockRef.current = false;
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-blue-700">
            <Shield className="w-4 h-4" />
            <span>Protected Admin Console · Firestore RBAC Verified</span>
          </div>
          <h1 className="mt-1.5 text-2xl font-bold text-slate-900">Administration</h1>
          <p className="mt-1 text-sm text-slate-600">
            Manage user credit allocations, plan tiers, verified referrals, and immutable platform audit logs.
          </p>
        </div>
      </div>

      {!canListAll && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900">
          Secondary admin accounts are protected from O(n) collection scans by Firestore cost-optimization rules. Sign in as the primary bootstrapped administrator to view full directory listings.
        </div>
      )}

      {/* Strictly Self-Scoped Authorized Admin Test Credit (+1) Card */}
      <div className="bg-white border border-blue-200 rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-blue-700 uppercase tracking-wide">
            Authorized Self Test Credit
          </p>
          <p className="mt-1 text-sm font-semibold text-slate-900">
            Authenticated Admin: <span className="font-mono text-blue-700">{currentUser.email}</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-600">
            Adds exactly <strong>+1 credit</strong> to your own account only, logs{' '}
            <span className="font-mono text-slate-800">&quot;Admin Test Credit +1&quot;</span> in
            transaction history, and leaves your plan ({currentUser.plan.toUpperCase()}) and all
            other accounts untouched. Current balance:{' '}
            <strong className="font-mono tabular-nums text-slate-900">{currentUser.credits}</strong>.
          </p>
        </div>
        <button
          type="button"
          disabled={busyId !== null}
          onClick={() => void handleGrantSelfTestCredit()}
          className="min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
        >
          {busyId === 'self-test-credit' ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Saving to Backend...</span>
            </>
          ) : (
            <>
              <PlusCircle className="w-4 h-4" />
              <span>Add +1 Test Credit (My Account)</span>
            </>
          )}
        </button>
      </div>

      {/* Platform KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Registered Users</p>
          <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {users.length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Total Projects</p>
          <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {projects.length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Credits in Circulation</p>
          <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-blue-700">
            {totalCredits}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Verified Referrals</p>
          <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-emerald-700">
            {referrals.length}
          </p>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-xl border text-sm flex items-center justify-between gap-3 ${
            feedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Tabs + Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start overflow-x-auto max-w-full">
          {[
            { id: 'users', label: `Users (${users.length})` },
            { id: 'projects', label: `Projects (${projects.length})` },
            { id: 'referrals', label: `Referrals (${referrals.length})` },
            { id: 'tickets', label: `Support Tickets (${tickets.length})` },
            { id: 'audit', label: `Audit Logs (${auditLogs.length})` },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id as AdminTab)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                tab === item.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {tab === 'users' && (
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search user email or code..."
              className="w-full sm:w-64 pl-9 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* Tab Content Tables */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {tab === 'users' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">User</th>
                  <th className="py-3 px-4">Referral Code</th>
                  <th className="py-3 px-4">Plan</th>
                  <th className="py-3 px-4 text-right">Credits</th>
                  <th className="py-3 px-4 text-right">Projects</th>
                  <th className="py-3 px-4 text-right">Referrals</th>
                  <th className="py-3 px-5 text-right">Admin Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredUsers.map((u) => (
                  <tr key={u.uid} className="hover:bg-slate-50/60">
                    <td className="py-3.5 px-5">
                      <p className="font-medium text-slate-900">{u.displayName}</p>
                      <p className="text-xs text-slate-500">
                        {u.email} · {u.role}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-600">
                      {u.referralCode}
                    </td>
                    <td className="py-3.5 px-4">
                      <select
                        aria-label={`Plan for ${u.email}`}
                        disabled={busyId === u.uid}
                        value={u.plan}
                        onChange={(e) => void handlePlanChange(u, e.target.value as PlanTier)}
                        className="px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md text-slate-800 focus:border-blue-600 focus:outline-none cursor-pointer"
                      >
                        <option value="free">Starter (Free)</option>
                        <option value="pro">Pro</option>
                        <option value="enterprise">Enterprise</option>
                      </select>
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {u.credits}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-600">
                      {u.totalProjectsCreated}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-emerald-700">
                      {u.referralCount}
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {u.uid === currentUser.uid && (
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => void handleGrantSelfTestCredit()}
                            className="px-2.5 py-1 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-md transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                          >
                            +1 Test
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyId === u.uid}
                          onClick={() => void handleGrantCredits(u, 2)}
                          className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                        >
                          +2 Credits
                        </button>
                        <button
                          type="button"
                          disabled={busyId === u.uid}
                          onClick={() => void handleGrantCredits(u, 10)}
                          className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                        >
                          +10
                        </button>
                        {u.uid !== currentUser.uid && (
                          <button
                            type="button"
                            disabled={busyId === u.uid}
                            onClick={() => void handleToggleAdmin(u)}
                            className="px-2.5 py-1 text-xs font-medium text-slate-600 border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                          >
                            {u.role === 'admin' ? 'Revoke Admin' : 'Make Admin'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {filteredUsers.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-sm text-slate-500">
                      No matching users found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'projects' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Project</th>
                  <th className="py-3 px-4">Mode</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Rows</th>
                  <th className="py-3 px-4 text-right">Created</th>
                  <th className="py-3 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {projects.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/60">
                    <td className="py-3.5 px-5">
                      <p className="font-medium text-slate-900">{p.name}</p>
                      <p className="text-xs font-mono text-slate-500">Owner: {p.ownerId.slice(0, 12)}...</p>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-700">
                      {p.mode === 'clean' ? 'AI Cleaning' : 'AI Entry'}
                    </td>
                    <td className="py-3.5 px-4 text-xs font-medium text-slate-700">
                      {p.status}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {p.cleanedRowCount}
                    </td>
                    <td className="py-3.5 px-4 text-right text-xs font-mono tabular-nums text-slate-500">
                      {formatTimestamp(p.createdAt)}
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      {p.status === 'archived' ? (
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() => void handleRestoreProject(p)}
                          className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Restore</span>
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
                {projects.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-sm text-slate-500">
                      No projects created yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'referrals' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Referee Email</th>
                  <th className="py-3 px-4">Code</th>
                  <th className="py-3 px-4">Referrer UID</th>
                  <th className="py-3 px-4 text-right">Awarded</th>
                  <th className="py-3 px-5 text-right">Verified At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {referrals.map((r) => (
                  <tr key={r.refereeUid} className="hover:bg-slate-50/60">
                    <td className="py-3.5 px-5 font-medium text-slate-900">{r.refereeEmail}</td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-600">{r.referralCode}</td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-500">
                      {r.referrerUid.slice(0, 14)}...
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono font-semibold tabular-nums text-emerald-700">
                      +{r.creditsAwarded}
                    </td>
                    <td className="py-3.5 px-5 text-right text-xs font-mono tabular-nums text-slate-500">
                      {formatTimestamp(r.createdAt)}
                    </td>
                  </tr>
                ))}
                {referrals.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-sm text-slate-500">
                      No referrals verified yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'tickets' && (
          <div className="divide-y divide-slate-200">
            {tickets.map((t) => {
              const draftStatus = ticketStatuses[t.id] ?? t.status;
              const draftReply = ticketReplies[t.id] ?? t.adminResponse ?? '';
              return (
                <div key={t.id} className="p-5 space-y-3 hover:bg-slate-50/40">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <MessageSquare className="w-4 h-4 text-blue-600 shrink-0" />
                        <p className="text-sm font-semibold text-slate-900">{t.subject}</p>
                        <span
                          className={`text-xs font-medium px-2 py-0.5 rounded-md capitalize ${
                            t.status === 'resolved'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : t.status === 'in_review'
                                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                : 'bg-amber-50 text-amber-800 border border-amber-200'
                          }`}
                        >
                          {t.status.replace('_', ' ')}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        {t.userName} ({t.userEmail}) · Language: {t.language.toUpperCase()} ·{' '}
                        <span className="font-mono tabular-nums">{formatTimestamp(t.createdAt)}</span>
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <select
                        aria-label={`Status for ticket ${t.subject}`}
                        disabled={busyId === t.id}
                        value={draftStatus}
                        onChange={(e) =>
                          setTicketStatuses((prev) => ({
                            ...prev,
                            [t.id]: e.target.value as SupportTicketStatus,
                          }))
                        }
                        className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-800 focus:border-blue-600 focus:outline-none cursor-pointer"
                      >
                        <option value="open">Open</option>
                        <option value="in_review">In Review</option>
                        <option value="resolved">Resolved</option>
                      </select>
                    </div>
                  </div>

                  <p className="text-sm text-slate-700 whitespace-pre-wrap">{t.description}</p>

                  {t.errorContext && (
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                      <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                        Captured Error / Context
                      </p>
                      <p className="mt-1 text-xs font-mono text-slate-700 whitespace-pre-wrap break-words">
                        {t.errorContext}
                      </p>
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5 pt-1">
                    <div className="flex-1">
                      <label
                        htmlFor={`admin-reply-${t.id}`}
                        className="block text-xs font-medium text-slate-600 mb-1"
                      >
                        Admin Response (visible to user in AI Support → My Admin Tickets)
                      </label>
                      <textarea
                        id={`admin-reply-${t.id}`}
                        rows={2}
                        value={draftReply}
                        onChange={(e) =>
                          setTicketReplies((prev) => ({ ...prev, [t.id]: e.target.value }))
                        }
                        placeholder="Write a solution or follow-up note for the user..."
                        className="w-full px-3 py-2 text-xs sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={busyId === t.id}
                      onClick={() => void handleSaveTicketReply(t)}
                      className="min-h-[38px] px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{busyId === t.id ? 'Saving...' : 'Save Reply'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
            {tickets.length === 0 && (
              <div className="py-12 text-center text-sm text-slate-500">
                No user support tickets submitted yet.
              </div>
            )}
          </div>
        )}

        {tab === 'audit' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Event</th>
                  <th className="py-3 px-4">Details</th>
                  <th className="py-3 px-4 text-right">Credit Delta</th>
                  <th className="py-3 px-5 text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/60">
                    <td className="py-3.5 px-5 font-mono text-xs text-slate-700">{log.action}</td>
                    <td className="py-3.5 px-4 text-xs sm:text-sm text-slate-700">{log.details}</td>
                    <td
                      className={`py-3.5 px-4 text-right font-mono font-semibold tabular-nums ${
                        log.creditDelta > 0
                          ? 'text-emerald-700'
                          : log.creditDelta < 0
                            ? 'text-amber-700'
                            : 'text-slate-500'
                      }`}
                    >
                      {log.creditDelta > 0 ? `+${log.creditDelta}` : log.creditDelta}
                    </td>
                    <td className="py-3.5 px-5 text-right text-xs font-mono tabular-nums text-slate-500">
                      {formatTimestamp(log.createdAt)}
                    </td>
                  </tr>
                ))}
                {auditLogs.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-10 text-center text-sm text-slate-500">
                      No audit events logged yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
