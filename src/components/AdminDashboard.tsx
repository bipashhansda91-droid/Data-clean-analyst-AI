import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collection, getDocs, onSnapshot, orderBy, query, limit } from 'firebase/firestore';
import {
  AlertOctagon,
  AlertTriangle,
  Ban,
  CheckCircle2,
  CreditCard,
  DollarSign,
  Loader2,
  MessageSquare,
  PauseCircle,
  PlayCircle,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  Shield,
  Sliders,
  TrendingUp,
  UserCheck,
  Users,
} from 'lucide-react';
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
import {
  adminAcknowledgeAlert,
  adminSetAiControl,
  adminSuspendUser,
  adminRestoreUser,
  adminSyncUserRole,
  adminUpdatePlanConfig,
  adminUpdateUserSubscription,
  fetchAdminOverview,
} from '../services/saasService';
import {
  normalizePlanId,
  PLAN_ORDER,
  type AdminDashboardSnapshot,
  type AdminPlanConfig,
  type SaasPlanId,
} from '../shared/saasPlans';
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

type AdminTab =
  | 'overview'
  | 'budget'
  | 'plans'
  | 'users'
  | 'payments'
  | 'usage'
  | 'projects'
  | 'referrals'
  | 'tickets'
  | 'audit';

function formatTimestamp(ts: { toDate?: () => Date } | null | undefined): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  return ts.toDate().toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatIso(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatUsd(amount: number, digits = 2): string {
  if (!Number.isFinite(amount)) return '$0.00';
  return `$${amount.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function AdminDashboard({ currentUser }: AdminDashboardProps) {
  const [tab, setTab] = useState<AdminTab>('overview');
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

  // Private Backend SaaS Admin Overview (Revenue, AI Cost Budget Protection, Subscriptions, Payments, Audit)
  const [saasOverview, setSaasOverview] = useState<AdminDashboardSnapshot | null>(null);
  const [loadingSaas, setLoadingSaas] = useState(true);
  const [saasError, setSaasError] = useState<string | null>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [planDrafts, setPlanDrafts] = useState<
    Record<
      SaasPlanId,
      {
        monthlyPriceUsd: string;
        inputTokenLimit: string;
        outputTokenLimit: string;
        dailyFileLimit: string;
        monthlyFileLimit: string;
        aiCostBudgetUsd: string;
      }
    >
  >({} as never);

  const actionLockRef = useRef(false);
  const canListAll = isBootstrappedAdminEmail(currentUser.email);

  const hydratePlanDrafts = useCallback((plans: AdminPlanConfig[]) => {
    const next = {} as Record<
      SaasPlanId,
      {
        monthlyPriceUsd: string;
        inputTokenLimit: string;
        outputTokenLimit: string;
        dailyFileLimit: string;
        monthlyFileLimit: string;
        aiCostBudgetUsd: string;
      }
    >;
    for (const p of plans) {
      next[p.id] = {
        monthlyPriceUsd: String(p.monthlyPriceUsd),
        inputTokenLimit: String(p.monthlyInputTokens),
        outputTokenLimit: String(p.monthlyOutputTokens),
        dailyFileLimit: p.dailyFileLimit === null ? '' : String(p.dailyFileLimit),
        monthlyFileLimit: p.monthlyFileLimit === null ? '' : String(p.monthlyFileLimit),
        aiCostBudgetUsd: p.aiCostBudgetUsd === null ? '' : String(p.aiCostBudgetUsd),
      };
    }
    setPlanDrafts(next);
  }, []);

  const refreshSaasOverview = useCallback(
    async (isManualRefresh = false) => {
      setLoadingSaas(true);
      setSaasError(null);
      if (isManualRefresh) {
        setFeedback(null);
      }

      try {
        const overviewPromise = fetchAdminOverview();
        const firestoreRefreshPromise =
          isManualRefresh && canListAll
            ? Promise.allSettled([
                getDocs(query(collection(db, 'users'), orderBy('createdAt', 'desc'), limit(100))),
                getDocs(query(collection(db, 'projects'), orderBy('createdAt', 'desc'), limit(100))),
                getDocs(query(collection(db, 'referrals'), orderBy('createdAt', 'desc'), limit(100))),
                getDocs(query(collection(db, 'supportTickets'), orderBy('createdAt', 'desc'), limit(100))),
                getDocs(query(collection(db, 'auditLogs'), orderBy('createdAt', 'desc'), limit(100))),
              ])
            : null;

        const data = await overviewPromise;
        setSaasOverview(data);
        hydratePlanDrafts(data.plans);

        if (firestoreRefreshPromise) {
          const [usersRes, projectsRes, referralsRes, ticketsRes, logsRes] =
            await firestoreRefreshPromise;
          if (usersRes.status === 'fulfilled') {
            setUsers(usersRes.value.docs.map((d) => d.data() as UserProfile));
          }
          if (projectsRes.status === 'fulfilled') {
            setProjects(projectsRes.value.docs.map((d) => d.data() as DataProject));
          }
          if (referralsRes.status === 'fulfilled') {
            setReferrals(referralsRes.value.docs.map((d) => d.data() as ReferralRecord));
          }
          if (ticketsRes.status === 'fulfilled') {
            setTickets(ticketsRes.value.docs.map((d) => d.data() as SupportTicket));
          }
          if (logsRes.status === 'fulfilled') {
            setAuditLogs(logsRes.value.docs.map((d) => d.data() as AuditLog));
          }
        }

        const syncedTime = new Date().toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        setLastRefreshedAt(syncedTime);

        if (isManualRefresh) {
          setFeedback({
            type: 'success',
            text: `Live metrics refreshed at ${syncedTime}.`,
          });
        }
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Unable to load private admin SaaS overview.';
        setSaasError(message);
        setFeedback({
          type: 'error',
          text: message,
        });
      } finally {
        setLoadingSaas(false);
      }
    },
    [canListAll, hydratePlanDrafts]
  );

  useEffect(() => {
    void refreshSaasOverview(false);
  }, [refreshSaasOverview]);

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

  const saasUserMap = useMemo(() => {
    const map = new Map<string, AdminDashboardSnapshot['users'][number]>();
    for (const u of saasOverview?.users || []) {
      map.set(u.uid, u);
    }
    return map;
  }, [saasOverview]);

  const saasPlanMap = useMemo(() => {
    const map = new Map<SaasPlanId, AdminPlanConfig>();
    for (const p of saasOverview?.plans || []) {
      map.set(p.id, p);
    }
    return map;
  }, [saasOverview]);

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

  const unacknowledgedAlerts = useMemo(
    () => (saasOverview?.alerts || []).filter((a) => !a.acknowledged),
    [saasOverview]
  );

  // ==================== FIRESTORE + SAAS ADMIN ACTIONS ====================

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
        text: `Backend confirmed: "${res.transactionLabel}" saved for ${res.email}. Updated Available Credits: ${res.previousCredits} → ${res.updatedCredits}.`,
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

  const handlePlanChange = async (target: UserProfile, newPlan: SaasPlanId) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyId(target.uid);
    setFeedback(null);
    try {
      // Sync BOTH authoritative server-side SaaS subscription store AND Firestore user profile
      await adminUpdateUserSubscription(target.uid, {
        planId: newPlan,
        status: 'active',
        reason: `Admin assigned ${newPlan} plan from Admin Console`,
        email: target.email,
        displayName: target.displayName,
      });
      await adminUpdateUserPlan(currentUser.uid, target, newPlan as PlanTier);
      await refreshSaasOverview(false);
      setFeedback({
        type: 'success',
        text: `Updated ${target.email} subscription plan to ${newPlan.replace('_', ' ').toUpperCase()}.`,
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

  const handleToggleSuspend = async (
    uid: string,
    email: string,
    currentlySuspended: boolean,
    displayName?: string
  ) => {
    if (uid === currentUser.uid || actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyId(`suspend:${uid}`);
    setFeedback(null);
    try {
      if (currentlySuspended) {
        await adminRestoreUser(uid, 'Restored by administrator', { email, displayName });
        setFeedback({ type: 'success', text: `Restored account access for ${email}.` });
      } else {
        await adminSuspendUser(uid, 'Suspended by administrator', { email, displayName });
        setFeedback({ type: 'success', text: `Suspended processing access for ${email}.` });
      }
      await refreshSaasOverview(false);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to update suspension status.',
      });
    } finally {
      actionLockRef.current = false;
      setBusyId(null);
    }
  };

  const handleResetUserUsage = async (
    uid: string,
    email: string,
    planId: SaasPlanId,
    displayName?: string
  ) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyId(`reset:${uid}`);
    setFeedback(null);
    try {
      await adminUpdateUserSubscription(uid, {
        planId,
        resetMonthlyUsage: true,
        resetAiCost: true,
        reason: 'Admin reset monthly tokens and AI budget cycle',
        email,
        displayName,
      });
      await refreshSaasOverview(false);
      setFeedback({
        type: 'success',
        text: `Reset monthly tokens & AI cost cycle for ${email}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to reset user usage.',
      });
    } finally {
      actionLockRef.current = false;
      setBusyId(null);
    }
  };

  const handleToggleAiControl = async (scope: 'global' | SaasPlanId, paused: boolean) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyId(`ai:${scope}`);
    setFeedback(null);
    try {
      await adminSetAiControl({
        scope,
        paused,
        reason: paused
          ? `Admin paused AI processing (${scope})`
          : `Admin resumed AI processing (${scope})`,
      });
      await refreshSaasOverview();
      setFeedback({
        type: 'success',
        text: paused
          ? `Paused AI processing for ${scope === 'global' ? 'ALL plans' : scope.toUpperCase()}.`
          : `Resumed AI processing for ${scope === 'global' ? 'ALL plans' : scope.toUpperCase()}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to update AI processing control.',
      });
    } finally {
      actionLockRef.current = false;
      setBusyId(null);
    }
  };

  const handleSavePlanConfig = async (planId: SaasPlanId) => {
    if (actionLockRef.current) return;
    const draft = planDrafts[planId];
    if (!draft) return;

    const monthlyPriceUsd = Number(draft.monthlyPriceUsd);
    const monthlyInputTokens = Number(draft.inputTokenLimit);
    const monthlyOutputTokens = Number(draft.outputTokenLimit);
    const dailyFileLimit =
      draft.dailyFileLimit.trim() === '' ? null : Number(draft.dailyFileLimit);
    const monthlyFileLimit =
      draft.monthlyFileLimit.trim() === '' ? null : Number(draft.monthlyFileLimit);
    const aiCostBudgetUsd =
      draft.aiCostBudgetUsd.trim() === '' ? null : Number(draft.aiCostBudgetUsd);

    if (
      draft.monthlyPriceUsd.trim() === '' ||
      !Number.isFinite(monthlyPriceUsd) ||
      monthlyPriceUsd < 0
    ) {
      setFeedback({ type: 'error', text: 'Price must be a valid non-negative number.' });
      return;
    }
    if (
      draft.inputTokenLimit.trim() === '' ||
      !Number.isFinite(monthlyInputTokens) ||
      monthlyInputTokens < 1000
    ) {
      setFeedback({ type: 'error', text: 'Input token limit must be at least 1,000.' });
      return;
    }
    if (
      draft.outputTokenLimit.trim() === '' ||
      !Number.isFinite(monthlyOutputTokens) ||
      monthlyOutputTokens < 500
    ) {
      setFeedback({ type: 'error', text: 'Output token limit must be at least 500.' });
      return;
    }
    if (dailyFileLimit !== null && (!Number.isFinite(dailyFileLimit) || dailyFileLimit < 1)) {
      setFeedback({ type: 'error', text: 'Daily file limit must be empty or at least 1.' });
      return;
    }
    if (monthlyFileLimit !== null && (!Number.isFinite(monthlyFileLimit) || monthlyFileLimit < 1)) {
      setFeedback({ type: 'error', text: 'Total/monthly file limit must be empty or at least 1.' });
      return;
    }
    if (aiCostBudgetUsd !== null && (!Number.isFinite(aiCostBudgetUsd) || aiCostBudgetUsd < 0)) {
      setFeedback({ type: 'error', text: 'Private AI cost budget must be empty or non-negative.' });
      return;
    }

    actionLockRef.current = true;
    setBusyId(`plan:${planId}`);
    setFeedback(null);
    try {
      await adminUpdatePlanConfig(planId, {
        monthlyPriceUsd,
        monthlyInputTokens,
        monthlyOutputTokens,
        dailyFileLimit,
        monthlyFileLimit,
        aiCostBudgetUsd,
      });
      await refreshSaasOverview(false);
      setFeedback({
        type: 'success',
        text: `Saved updated configuration for ${planId.replace('_', ' ').toUpperCase()} plan.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to update plan configuration.',
      });
    } finally {
      actionLockRef.current = false;
      setBusyId(null);
    }
  };

  const handleAcknowledgeAlert = async (alertId: string) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyId(`ack:${alertId}`);
    try {
      await adminAcknowledgeAlert(alertId);
      await refreshSaasOverview(false);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to acknowledge alert.',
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
      await adminSyncUserRole(target.uid, {
        role: nextRole,
        email: target.email,
        displayName: target.displayName,
      });
      await refreshSaasOverview(false);
      setFeedback({
        type: 'success',
        text: `Set ${target.email} role to ${nextRole} across Firestore and Admin API RBAC.`,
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

  const overview = saasOverview?.kpis;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-indigo-700">
            <Shield className="w-4 h-4" />
            <span>Private Admin Console · Server-Verified RBAC &amp; AI Cost Budget Protection</span>
          </div>
          <h1 className="mt-1.5 text-2xl font-extrabold text-slate-900">
            Data Clean AI Administration
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Internal revenue, private AI cost budgets (80% / 95% / 100% auto-protection), subscription management, plan controls, and immutable audit trails.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {lastRefreshedAt && (
            <span className="text-[11px] font-mono text-slate-500">
              Synced {lastRefreshedAt}
            </span>
          )}
          <button
            type="button"
            disabled={loadingSaas}
            onClick={() => void refreshSaasOverview(true)}
            className="min-h-[38px] px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingSaas ? 'animate-spin' : ''}`} />
            <span>{loadingSaas ? 'Refreshing...' : 'Refresh Live Metrics'}</span>
          </button>
          {saasOverview && (
            <button
              type="button"
              disabled={busyId !== null}
              onClick={() =>
                void handleToggleAiControl('global', !saasOverview.aiProcessingGloballyPaused)
              }
              className={`min-h-[38px] px-3.5 py-2 text-xs font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                saasOverview.aiProcessingGloballyPaused
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-rose-600 hover:bg-rose-700 text-white'
              }`}
            >
              {saasOverview.aiProcessingGloballyPaused ? (
                <>
                  <PlayCircle className="w-4 h-4" />
                  <span>Resume Global AI</span>
                </>
              ) : (
                <>
                  <PauseCircle className="w-4 h-4" />
                  <span>Emergency Pause AI</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Active Budget Protection Alerts (80% Warning / 95% Critical / 100% Hard Stop) */}
      {unacknowledgedAlerts.length > 0 && (
        <div className="space-y-2.5">
          {unacknowledgedAlerts.slice(0, 5).map((alert) => {
            const levelLabel =
              alert.level === 'limit_100'
                ? '100% HARD STOP'
                : alert.level === 'critical_95'
                  ? '95% CRITICAL'
                  : '80% WARNING';
            return (
              <div
                key={alert.id}
                className={`rounded-xl p-4 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  alert.level === 'limit_100'
                    ? 'bg-rose-50 border-rose-300 text-rose-950'
                    : alert.level === 'critical_95'
                      ? 'bg-orange-50 border-orange-300 text-orange-950'
                      : 'bg-amber-50 border-amber-300 text-amber-950'
                }`}
              >
                <div className="flex items-start gap-3">
                  {alert.level === 'limit_100' ? (
                    <AlertOctagon className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                  )}
                  <div className="text-xs sm:text-sm">
                    <p className="font-bold">
                      [{levelLabel} · {alert.usagePercent.toFixed(1)}%] ·{' '}
                      {alert.targetEmail || 'Plan Budget'} ({alert.planId.replace('_', ' ').toUpperCase()})
                    </p>
                    <p className="mt-0.5 opacity-90">{alert.message}</p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyId === `ack:${alert.id}`}
                  onClick={() => void handleAcknowledgeAlert(alert.id)}
                  className="px-3 py-1.5 text-xs font-semibold bg-white border border-current/25 rounded-lg hover:bg-white/80 whitespace-nowrap self-start sm:self-center cursor-pointer"
                >
                  Acknowledge
                </button>
              </div>
            );
          })}
        </div>
      )}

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

      {/* Navigation Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl self-start overflow-x-auto max-w-full">
          {[
            { id: 'overview', label: 'Overview & Profit' },
            {
              id: 'budget',
              label: `AI Cost Budget${unacknowledgedAlerts.length > 0 ? ` (${unacknowledgedAlerts.length})` : ''}`,
            },
            { id: 'plans', label: 'Plan Controls' },
            { id: 'users', label: `Users (${Math.max(users.length, overview?.totalRegisteredUsers || 0)})` },
            { id: 'payments', label: `Payments (${saasOverview?.payments.length || 0})` },
            { id: 'usage', label: 'Usage Log' },
            { id: 'projects', label: `Projects (${projects.length})` },
            { id: 'referrals', label: `Referrals (${referrals.length})` },
            { id: 'tickets', label: `Tickets (${tickets.length})` },
            { id: 'audit', label: 'Audit Logs' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id as AdminTab)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                tab === item.id
                  ? 'bg-white text-indigo-700 shadow-xs'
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

      {/* ==================== TAB 1: OVERVIEW & PROFIT ==================== */}
      {tab === 'overview' && (
        <div className="space-y-6">
          {!saasOverview && saasError && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs sm:text-sm text-amber-900">
                <p className="font-bold">Live Backend Metrics Temporarily Unavailable</p>
                <p className="mt-0.5 text-amber-800">{saasError}</p>
              </div>
              <button
                type="button"
                disabled={loadingSaas}
                onClick={() => void refreshSaasOverview(true)}
                className="px-3.5 py-2 text-xs font-semibold text-amber-900 bg-white border border-amber-300 hover:bg-amber-100 rounded-lg inline-flex items-center gap-1.5 self-start sm:self-center cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingSaas ? 'animate-spin' : ''}`} />
                <span>Retry Metrics</span>
              </button>
            </div>
          )}

          {/* Top KPI Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
                <span>Monthly Revenue</span>
                <DollarSign className="w-4 h-4 text-emerald-600" />
              </div>
              <p className="mt-2 text-2xl font-extrabold font-mono tabular-nums text-emerald-700">
                {formatUsd(overview?.monthlyRevenueUsd || 0)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {overview?.activeSubscriptions || 0} active paid · {overview?.freeUsers || 0} free
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
                <span>Actual AI API Expenses</span>
                <AlertTriangle className="w-4 h-4 text-amber-600" />
              </div>
              <p className="mt-2 text-2xl font-extrabold font-mono tabular-nums text-amber-700">
                {formatUsd(overview?.actualAiApiExpensesUsd || 0, 4)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500 font-mono">
                {overview?.totalFilesProcessed || 0} files ·{' '}
                {((overview?.totalInputTokens || 0) + (overview?.totalOutputTokens || 0)).toLocaleString()} tokens
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
                <span>Estimated Monthly Profit</span>
                <TrendingUp className="w-4 h-4 text-indigo-600" />
              </div>
              <p className="mt-2 text-2xl font-extrabold font-mono tabular-nums text-indigo-700">
                {formatUsd(overview?.estimatedProfitUsd || 0)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Revenue minus actual AI API spend
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
                <span>Registered Users &amp; Payments</span>
                <Users className="w-4 h-4 text-blue-600" />
              </div>
              <p className="mt-2 text-2xl font-extrabold font-mono tabular-nums text-slate-900">
                {Math.max(users.length, overview?.totalRegisteredUsers || 0)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500 font-mono">
                {overview?.successfulPayments || 0} paid OK · {overview?.failedPayments || 0} failed
              </p>
            </div>
          </div>

          {/* Token & Processing Breakdown */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-semibold text-slate-500">Total Input Tokens Consumed</p>
              <p className="mt-1.5 text-xl font-extrabold font-mono tabular-nums text-slate-900">
                {(overview?.totalInputTokens || 0).toLocaleString()}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-semibold text-slate-500">Total Output Tokens Consumed</p>
              <p className="mt-1.5 text-xl font-extrabold font-mono tabular-nums text-slate-900">
                {(overview?.totalOutputTokens || 0).toLocaleString()}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-semibold text-slate-500">Avg AI Cost per File</p>
              <p className="mt-1.5 text-xl font-extrabold font-mono tabular-nums text-slate-900">
                {formatUsd(
                  overview && overview.totalFilesProcessed > 0
                    ? overview.actualAiApiExpensesUsd / overview.totalFilesProcessed
                    : 0,
                  5
                )}
              </p>
            </div>
          </div>

          {/* Self Test Credit Card (Preserved) */}
          <div className="bg-white border border-blue-200 rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-2xs">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-blue-700 uppercase tracking-wide">
                Authorized Admin Self Test Credit
              </p>
              <p className="mt-1 text-sm font-semibold text-slate-900">
                Authenticated Admin: <span className="font-mono text-blue-700">{currentUser.email}</span>
              </p>
              <p className="mt-0.5 text-xs text-slate-600">
                Adds +1 project credit strictly to your own account with full Firestore audit logging. Current credits:{' '}
                <strong className="font-mono tabular-nums text-slate-900">{currentUser.credits}</strong>.
              </p>
            </div>
            <button
              type="button"
              disabled={busyId !== null}
              onClick={() => void handleGrantSelfTestCredit()}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              {busyId === 'self-test-credit' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <PlusCircle className="w-4 h-4" />
              )}
              <span>Add +1 Test Credit</span>
            </button>
          </div>
        </div>
      )}

      {/* ==================== TAB 2: PRIVATE AI COST BUDGET PROTECTION ==================== */}
      {tab === 'budget' && !saasOverview && (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
          {loadingSaas ? (
            <div className="inline-flex items-center gap-2 text-sm text-slate-600">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
              <span>Loading private AI cost budget telemetry...</span>
            </div>
          ) : (
            <>
              <p className="text-sm font-semibold text-slate-900">
                Unable to load AI Cost Budget telemetry
              </p>
              <p className="text-xs text-slate-600 max-w-md mx-auto">
                {saasError || 'The backend admin overview has not loaded yet.'}
              </p>
              <button
                type="button"
                onClick={() => void refreshSaasOverview(true)}
                className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Now</span>
              </button>
            </>
          )}
        </div>
      )}

      {tab === 'budget' && saasOverview && (
        <div className="space-y-6">
          <div className="bg-slate-900 text-white rounded-2xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-cyan-300">
                Strictly Private Admin-Only Margin Guardrail
              </p>
              <h2 className="mt-1 text-lg font-extrabold">
                AI Cost Budget Protection (80% Warning · 95% Critical · 100% Automatic Hard Stop)
              </h2>
              <p className="mt-1 text-xs text-slate-300 max-w-2xl">
                Never exposed to customers or public pricing. Tracks real Gemini API token costs per user &amp; plan with concurrency-safe budget reservations.
              </p>
            </div>
            <div className="text-right shrink-0">
              <span
                className={`inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg ${
                  saasOverview.aiProcessingGloballyPaused
                    ? 'bg-rose-500/20 text-rose-200 border border-rose-400/40'
                    : 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
                }`}
              >
                {saasOverview.aiProcessingGloballyPaused ? 'GLOBAL AI PAUSED' : 'AI PROCESSING ACTIVE'}
              </span>
            </div>
          </div>

          {/* Per-Plan Cost vs Budget Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                Cost Per Plan, Margin &amp; Per-Plan AI Kill Switch
              </h3>
              <span className="text-xs text-slate-500">Internal Admin View Only</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Plan</th>
                    <th className="py-3 px-3 text-right">Price</th>
                    <th className="py-3 px-3 text-right">AI Cost Budget</th>
                    <th className="py-3 px-3 text-right">Actual AI Cost</th>
                    <th className="py-3 px-3 text-right">Remaining</th>
                    <th className="py-3 px-3 text-right">Usage %</th>
                    <th className="py-3 px-3 text-right">Cost/User</th>
                    <th className="py-3 px-3 text-right">Cost/File</th>
                    <th className="py-3 px-4 text-right">AI Control</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {saasOverview.planCostBreakdown.map((row) => {
                    const isPaused = row.aiProcessingPaused;
                    const pct = row.totalPlanBudgetUsd === null ? null : row.budgetUsagePercent;
                    return (
                      <tr key={row.planId} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-bold text-slate-900">
                          {row.planName}
                          <span className="block text-[11px] font-normal text-slate-500">
                            {row.activeSubscribers} {row.planId === 'day_pass' ? 'paid job' : 'user'}
                            {row.activeSubscribers === 1 ? '' : 's'}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold">
                          ${row.subscriptionPriceUsd}
                          {row.planId === 'day_pass' ? '/file' : '/mo'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-indigo-700">
                          {row.aiCostBudgetPerUserUsd === null
                            ? 'Not configured'
                            : `$${row.aiCostBudgetPerUserUsd}/user`}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-900">
                          {formatUsd(row.actualAiCostUsd, 4)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700">
                          {row.remainingBudgetUsd === null
                            ? '—'
                            : formatUsd(row.remainingBudgetUsd, 4)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          {pct === null ? (
                            <span className="text-slate-400">—</span>
                          ) : (
                            <span
                              className={`font-bold ${
                                pct >= 100
                                  ? 'text-rose-700'
                                  : pct >= 95
                                    ? 'text-orange-700'
                                    : pct >= 80
                                      ? 'text-amber-700'
                                      : 'text-emerald-700'
                              }`}
                            >
                              {pct.toFixed(1)}%
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                          {formatUsd(row.costPerUserUsd, 4)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                          {formatUsd(row.costPerFileUsd, 5)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            disabled={busyId === `ai:${row.planId}`}
                            onClick={() => void handleToggleAiControl(row.planId, !isPaused)}
                            className={`px-2.5 py-1 text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap ${
                              isPaused
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                                : 'bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100'
                            }`}
                          >
                            {isPaused ? 'Resume AI' : 'Pause AI'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Per-User AI Cost & Budget Monitor */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-bold text-slate-900">
                Per-User AI Cost Budget Telemetry
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">User</th>
                    <th className="py-3 px-3">Plan</th>
                    <th className="py-3 px-3 text-right">Budget</th>
                    <th className="py-3 px-3 text-right">Actual Cost</th>
                    <th className="py-3 px-3 text-right">Remaining</th>
                    <th className="py-3 px-3 text-right">Usage %</th>
                    <th className="py-3 px-4 text-right">Reset Cycle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {saasOverview.users.map((sub) => {
                    const budgetUsd = saasPlanMap.get(sub.planId)?.aiCostBudgetUsd ?? null;
                    const remainingUsd =
                      budgetUsd === null ? null : Math.max(0, budgetUsd - sub.monthlyAiCostUsd);
                    const usagePct =
                      budgetUsd === null || budgetUsd <= 0
                        ? null
                        : (sub.monthlyAiCostUsd / budgetUsd) * 100;
                    return (
                      <tr key={sub.uid} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900">{sub.displayName}</p>
                          <p className="text-xs text-slate-500">{sub.email}</p>
                        </td>
                        <td className="py-3 px-3 font-semibold uppercase text-xs text-indigo-700">
                          {sub.planId.replace('_', ' ')}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          {budgetUsd === null ? 'Not configured' : formatUsd(budgetUsd)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          {formatUsd(sub.monthlyAiCostUsd, 4)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700">
                          {remainingUsd === null ? '—' : formatUsd(remainingUsd, 4)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-bold">
                          {usagePct === null ? '—' : `${usagePct.toFixed(1)}%`}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            disabled={busyId === `reset:${sub.uid}`}
                            onClick={() =>
                              void handleResetUserUsage(
                                sub.uid,
                                sub.email,
                                sub.planId,
                                sub.displayName
                              )
                            }
                            className="px-2.5 py-1 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-lg cursor-pointer"
                          >
                            Reset Usage
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {saasOverview.users.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-sm text-slate-500">
                        No tracked SaaS usage yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 3: PLAN PRICE, TOKEN, FILE & BUDGET CONTROLS ==================== */}
      {tab === 'plans' && !saasOverview && (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
          {loadingSaas ? (
            <div className="inline-flex items-center gap-2 text-sm text-slate-600">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
              <span>Loading subscription plan controls...</span>
            </div>
          ) : (
            <>
              <p className="text-sm font-semibold text-slate-900">
                Unable to load Plan Controls
              </p>
              <p className="text-xs text-slate-600 max-w-md mx-auto">
                {saasError || 'The backend admin plan configuration has not loaded yet.'}
              </p>
              <button
                type="button"
                onClick={() => void refreshSaasOverview(true)}
                className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Now</span>
              </button>
            </>
          )}
        </div>
      )}

      {tab === 'plans' && saasOverview && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
            <Sliders className="w-4 h-4 text-indigo-600" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Configure Plan Prices, Token Limits, File Limits &amp; Private AI Cost Budgets
              </h2>
              <p className="text-xs text-slate-500">
                Changes persist on the backend and are recorded in the immutable Admin Audit Log.
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Plan</th>
                  <th className="py-3 px-3">Price ($)</th>
                  <th className="py-3 px-3">Input Tokens/mo</th>
                  <th className="py-3 px-3">Output Tokens/mo</th>
                  <th className="py-3 px-3">Daily Files</th>
                  <th className="py-3 px-3">Free Total Files</th>
                  <th className="py-3 px-3">Private AI Budget ($)</th>
                  <th className="py-3 px-4 text-right">Save</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {PLAN_ORDER.map((planId) => {
                  const draft = planDrafts[planId];
                  const plan = saasOverview.plans.find((p) => p.id === planId);
                  if (!draft || !plan) return null;
                  const updateField = (key: keyof typeof draft, value: string) =>
                    setPlanDrafts((prev) => ({
                      ...prev,
                      [planId]: { ...prev[planId], [key]: value },
                    }));

                  return (
                    <tr key={planId} className="hover:bg-slate-50/50">
                      <td className="py-3 px-4 font-bold text-slate-900 whitespace-nowrap">
                        {plan.name}
                        {planId === 'day_pass' && (
                          <span className="block text-[10px] font-normal text-slate-500">
                            One-time per file
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <input
                          type="number"
                          min={0}
                          value={draft.monthlyPriceUsd}
                          onChange={(e) => updateField('monthlyPriceUsd', e.target.value)}
                          className="w-24 px-2 py-1.5 font-mono text-xs border border-slate-300 rounded-lg"
                        />
                      </td>
                      <td className="py-3 px-3">
                        <input
                          type="number"
                          min={1000}
                          step={1000}
                          value={draft.inputTokenLimit}
                          onChange={(e) => updateField('inputTokenLimit', e.target.value)}
                          className="w-28 px-2 py-1.5 font-mono text-xs border border-slate-300 rounded-lg"
                        />
                      </td>
                      <td className="py-3 px-3">
                        <input
                          type="number"
                          min={500}
                          step={500}
                          value={draft.outputTokenLimit}
                          onChange={(e) => updateField('outputTokenLimit', e.target.value)}
                          className="w-28 px-2 py-1.5 font-mono text-xs border border-slate-300 rounded-lg"
                        />
                      </td>
                      <td className="py-3 px-3">
                        <input
                          type="number"
                          min={1}
                          placeholder="—"
                          value={draft.dailyFileLimit}
                          onChange={(e) => updateField('dailyFileLimit', e.target.value)}
                          className="w-20 px-2 py-1.5 font-mono text-xs border border-slate-300 rounded-lg"
                        />
                      </td>
                      <td className="py-3 px-3">
                        <input
                          type="number"
                          min={1}
                          placeholder="None"
                          value={draft.monthlyFileLimit}
                          onChange={(e) => updateField('monthlyFileLimit', e.target.value)}
                          className="w-20 px-2 py-1.5 font-mono text-xs border border-slate-300 rounded-lg"
                        />
                      </td>
                      <td className="py-3 px-3">
                        <input
                          type="number"
                          min={0}
                          step={1}
                          placeholder="Not set"
                          value={draft.aiCostBudgetUsd}
                          onChange={(e) => updateField('aiCostBudgetUsd', e.target.value)}
                          className="w-24 px-2 py-1.5 font-mono text-xs border border-indigo-300 bg-indigo-50/40 rounded-lg"
                        />
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          disabled={busyId === `plan:${planId}`}
                          onClick={() => void handleSavePlanConfig(planId)}
                          className="px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>Save</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== TAB 4: USERS & SUBSCRIPTIONS ==================== */}
      {tab === 'users' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">User</th>
                  <th className="py-3 px-4">Plan</th>
                  <th className="py-3 px-4 text-right">Credits</th>
                  <th className="py-3 px-4 text-right">Tokens (In/Out)</th>
                  <th className="py-3 px-4 text-right">Status</th>
                  <th className="py-3 px-5 text-right">Admin Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredUsers.map((u) => {
                  const sub = saasUserMap.get(u.uid);
                  const activePlanId = sub?.planId ?? normalizePlanId(u.plan);
                  const isSuspended = Boolean(sub?.suspended);

                  return (
                    <tr key={u.uid} className="hover:bg-slate-50/60">
                      <td className="py-3.5 px-5">
                        <p className="font-medium text-slate-900">{u.displayName}</p>
                        <p className="text-xs text-slate-500">
                          {u.email} · {u.role} · {u.referralCode}
                        </p>
                      </td>
                      <td className="py-3.5 px-4">
                        <select
                          aria-label={`Plan for ${u.email}`}
                          disabled={busyId === u.uid}
                          value={activePlanId}
                          onChange={(e) => void handlePlanChange(u, e.target.value as SaasPlanId)}
                          className="px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md text-slate-800 focus:border-blue-600 focus:outline-none cursor-pointer"
                        >
                          <option value="free">Free ($0/mo)</option>
                          <option value="day_pass">Pay Per File ($6 IN / $15 Global)</option>
                          <option value="small">Small ($99/mo)</option>
                          <option value="medium">Medium ($299/mo)</option>
                          <option value="long">Long ($599/mo)</option>
                          <option value="very_long">Very Long ($999/mo)</option>
                        </select>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {u.credits}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-600">
                        {sub
                          ? `${sub.monthlyInputTokensUsed.toLocaleString()} / ${sub.monthlyOutputTokensUsed.toLocaleString()}`
                          : '0 / 0'}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        {isSuspended ? (
                          <span className="text-xs font-bold text-rose-700">Suspended</span>
                        ) : (
                          <span className="text-xs font-semibold text-emerald-700 capitalize">
                            {sub?.subscriptionStatus || 'active'}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-5 text-right">
                        <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyId === u.uid}
                            onClick={() => void handleGrantCredits(u, 2)}
                            className="px-2 py-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md whitespace-nowrap cursor-pointer"
                          >
                            +2 Cr
                          </button>
                          {u.uid !== currentUser.uid && (
                            <>
                              <button
                                type="button"
                                disabled={busyId === `suspend:${u.uid}`}
                                onClick={() =>
                                  void handleToggleSuspend(
                                    u.uid,
                                    u.email,
                                    isSuspended,
                                    u.displayName
                                  )
                                }
                                className={`px-2 py-1 text-xs font-semibold rounded-md inline-flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                                  isSuspended
                                    ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                    : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                                }`}
                              >
                                {isSuspended ? (
                                  <>
                                    <UserCheck className="w-3 h-3" />
                                    <span>Restore</span>
                                  </>
                                ) : (
                                  <>
                                    <Ban className="w-3 h-3" />
                                    <span>Suspend</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={busyId === u.uid}
                                onClick={() => void handleToggleAdmin(u)}
                                className="px-2 py-1 text-xs font-medium text-slate-600 border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap cursor-pointer"
                              >
                                {u.role === 'admin' ? 'Revoke Admin' : 'Make Admin'}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredUsers.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-sm text-slate-500">
                      No matching users found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== TAB 5: PAYMENTS LEDGER ==================== */}
      {tab === 'payments' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-indigo-600" />
              <h2 className="text-sm font-bold text-slate-900">
                Verified Payment &amp; Subscription Billing Ledger
              </h2>
            </div>
            <span className="text-xs font-mono text-slate-500">
              {saasOverview?.payments.length || 0} events
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">User</th>
                  <th className="py-3 px-3">Plan</th>
                  <th className="py-3 px-3 text-right">Amount</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3">Webhook Event</th>
                  <th className="py-3 px-4 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(saasOverview?.payments || []).map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-medium text-slate-900">{p.email}</td>
                    <td className="py-3 px-3 uppercase text-xs font-semibold text-indigo-700">
                      {p.planId.replace('_', ' ')}
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-bold tabular-nums">
                      {formatUsd(p.amountUsd || 0)}
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`inline-flex items-center gap-1 font-semibold capitalize ${
                          p.status === 'succeeded'
                            ? 'text-emerald-700'
                            : p.status === 'failed'
                              ? 'text-rose-700'
                              : 'text-amber-700'
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {p.status}
                      </span>
                    </td>
                    <td className="py-3 px-3 font-mono text-xs text-slate-500">{p.eventType}</td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-slate-500">
                      {formatIso(p.createdAt)}
                    </td>
                  </tr>
                ))}
                {(saasOverview?.payments || []).length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-sm text-slate-500">
                      No webhook-verified payment events recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== TAB 6: GLOBAL USAGE & AI COST LOG ==================== */}
      {tab === 'usage' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="text-sm font-bold text-slate-900">
              Platform Usage History (Includes Admin-Only Actual AI Cost)
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                  <th className="py-3 px-4">User</th>
                  <th className="py-3 px-3">Action</th>
                  <th className="py-3 px-3">File</th>
                  <th className="py-3 px-3 text-right">In / Out Tokens</th>
                  <th className="py-3 px-3 text-right">Actual Cost</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-4 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(saasOverview?.recentUsage || []).map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 text-slate-800">{u.email}</td>
                    <td className="py-2.5 px-3 font-mono text-slate-700">{u.action}</td>
                    <td className="py-2.5 px-3 text-slate-600 max-w-[160px] truncate">
                      {u.fileName || '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {u.inputTokens.toLocaleString()} / {u.outputTokens.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-amber-700">
                      {formatUsd(u.costUsd, 5)}
                    </td>
                    <td className="py-2.5 px-3 capitalize font-semibold">{u.status}</td>
                    <td className="py-2.5 px-4 text-right font-mono text-slate-500">
                      {formatIso(u.createdAt)}
                    </td>
                  </tr>
                ))}
                {(saasOverview?.recentUsage || []).length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-sm text-slate-500">
                      No usage events recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== PRESERVED FIRESTORE TABS ==================== */}
      {tab === 'projects' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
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
                      <p className="text-xs font-mono text-slate-500">
                        Owner: {p.ownerId.slice(0, 12)}...
                      </p>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-700">
                      {p.mode === 'clean' ? 'AI Cleaning' : 'AI Entry'}
                    </td>
                    <td className="py-3.5 px-4 text-xs font-medium text-slate-700">{p.status}</td>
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
        </div>
      )}

      {tab === 'referrals' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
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
        </div>
      )}

      {tab === 'tickets' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-200">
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
                      <span className="text-xs font-medium px-2 py-0.5 rounded-md capitalize bg-slate-100 text-slate-700">
                        {t.status.replace('_', ' ')}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      {t.userName} ({t.userEmail}) · {t.language.toUpperCase()} ·{' '}
                      <span className="font-mono">{formatTimestamp(t.createdAt)}</span>
                    </p>
                  </div>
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
                    className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                  >
                    <option value="open">Open</option>
                    <option value="in_review">In Review</option>
                    <option value="resolved">Resolved</option>
                  </select>
                </div>
                <p className="text-sm text-slate-700 whitespace-pre-wrap">{t.description}</p>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5">
                  <textarea
                    rows={2}
                    value={draftReply}
                    onChange={(e) =>
                      setTicketReplies((prev) => ({ ...prev, [t.id]: e.target.value }))
                    }
                    placeholder="Write admin response..."
                    className="flex-1 px-3 py-2 text-xs sm:text-sm bg-white border border-slate-300 rounded-lg"
                  />
                  <button
                    type="button"
                    disabled={busyId === t.id}
                    onClick={() => void handleSaveTicketReply(t)}
                    className="min-h-[38px] px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Save Reply</span>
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
        <div className="space-y-5">
          {/* SaaS Admin Audit Logs */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="text-sm font-bold text-slate-900">
                SaaS Admin Control Audit Log (Plans, Budgets, AI Pause, Suspensions)
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="py-3 px-4">Action</th>
                    <th className="py-3 px-3">Admin</th>
                    <th className="py-3 px-3">Details</th>
                    <th className="py-3 px-4 text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(saasOverview?.auditLogs || []).map((log) => (
                    <tr key={log.id}>
                      <td className="py-2.5 px-4 font-mono text-indigo-700">{log.action}</td>
                      <td className="py-2.5 px-3 text-slate-600">{log.actorEmail}</td>
                      <td className="py-2.5 px-3 text-slate-800">{log.details}</td>
                      <td className="py-2.5 px-4 text-right font-mono text-slate-500">
                        {formatIso(log.createdAt)}
                      </td>
                    </tr>
                  ))}
                  {(saasOverview?.auditLogs || []).length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-slate-500">
                        No SaaS admin configuration changes logged yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Firestore Credit Audit Logs */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="text-sm font-bold text-slate-900">
                Firestore Credits &amp; Referral Audit Trail
              </h3>
            </div>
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
                      <td className="py-3 px-5 font-mono text-xs text-slate-700">{log.action}</td>
                      <td className="py-3 px-4 text-xs sm:text-sm text-slate-700">{log.details}</td>
                      <td className="py-3 px-4 text-right font-mono font-semibold tabular-nums">
                        {log.creditDelta > 0 ? `+${log.creditDelta}` : log.creditDelta}
                      </td>
                      <td className="py-3 px-5 text-right text-xs font-mono text-slate-500">
                        {formatTimestamp(log.createdAt)}
                      </td>
                    </tr>
                  ))}
                  {auditLogs.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-sm text-slate-500">
                        No credit audit events logged yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
