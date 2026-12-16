import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import {
  ArrowRight,
  BarChart3,
  CreditCard,
  Crown,
  Download,
  FlaskConical,
  FolderKanban,
  Gift,
  HelpCircle,
  Home,
  LifeBuoy,
  Loader2,
  LogOut,
  Menu,
  MessageSquare,
  Plus,
  Search,
  Shield,
  Sparkles,
  Trash2,
  User as UserIcon,
  Wand2,
  X,
} from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import {
  checkIsAdminUser,
  deleteProjectById,
  ensureUserProfile,
  redeemReferralCode,
  reopenProjectWithAuthorization,
  updateProjectWorkspace,
} from './services/firestoreService';
import { logoutUser } from './services/authService';
import type { WorkflowKind } from './utils/workflowTypes';
import { BrandLogo } from './components/BrandLogo';
import { AuthScreen } from './components/AuthScreen';
import { NewProjectModal } from './components/NewProjectModal';
import { ProjectWorkspace, type ProjectWorkspaceBridge } from './components/ProjectWorkspace';
import { DashboardHomeView } from './components/DashboardHomeView';
import { ProjectsDirectoryView } from './components/ProjectsDirectoryView';
import { ClearDataHubView, ClearDataProjectSwitcher } from './components/ClearDataHubView';
import { StatisticsView } from './components/StatisticsView';
import { ExportCenterView } from './components/ExportCenterView';
import { SettingsView } from './components/SettingsView';
import { ReferralsView } from './components/ReferralsView';
import { PricingView } from './components/PricingView';
import { PayPerFileWorkflow } from './components/PayPerFileWorkflow';
import { AdminDashboard } from './components/AdminDashboard';
import { SupportChatbot } from './components/SupportChatbot';
import { SandboxTestModeView } from './components/SandboxTestModeView';
import {
  PolicyFooter,
  PolicyPagesView,
  type PolicyPageType,
} from './components/PolicyPagesView';
import {
  detectBrowserRegionHint,
  downloadPayPerFileResult,
  fetchPayPerFileJobs,
  fetchUserBillingSnapshot,
  linkReferralOnServer,
} from './services/saasService';
import {
  DEFAULT_PUBLIC_PLANS,
  getPayPerFileOfferForRegion,
  normalizePlanId,
  type PayPerFileJobSummary,
  type UserBillingSnapshot,
} from './shared/saasPlans';
import type { SupportActiveDataset } from './services/supportService';
import { ApiErrorCategory, onApiError } from './api/client';
import type { DataProject, ReferralRecord, UserProfile } from './types';

type AppView =
  | 'dashboard'
  | 'pay-per-file'
  | 'workspace'
  | 'sandbox'
  | 'projects'
  | 'statistics'
  | 'exports'
  | 'referrals'
  | 'pricing'
  | 'support'
  | 'settings'
  | 'admin'
  | 'privacy'
  | 'terms'
  | 'subscription-policy';

function formatShortDate(ts: DataProject['updatedAt']): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  return ts.toDate().toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatRelativeTime(ts: DataProject['updatedAt']): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  const diffMs = Date.now() - ts.toDate().getTime();
  if (diffMs < 60_000) return 'Just now';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins} min${mins === 1 ? '' : 's'} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return formatShortDate(ts);
}

function getFirstName(displayName?: string | null, email?: string | null): string {
  const cleaned = (displayName || '').trim();
  if (cleaned) {
    return cleaned.split(/\s+/)[0];
  }
  if (email) {
    return email.split('@')[0];
  }
  return 'there';
}

function getInitials(displayName?: string | null, email?: string | null): string {
  const cleaned = (displayName || '').trim();
  if (cleaned) {
    const parts = cleaned.split(/\s+/);
    return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || 'U';
  }
  return (email?.[0] || 'U').toUpperCase();
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [profileReady, setProfileReady] = useState(false);
  const [isInitializingWorkspace, setIsInitializingWorkspace] = useState(false);
  const [workspaceInitError, setWorkspaceInitError] = useState<string | null>(null);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [projects, setProjects] = useState<DataProject[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [earnedReferrals, setEarnedReferrals] = useState<ReferralRecord[]>([]);
  const [billing, setBilling] = useState<UserBillingSnapshot | null>(null);
  const [loadingBilling, setLoadingBilling] = useState(false);
  const [payPerFileJobs, setPayPerFileJobs] = useState<PayPerFileJobSummary[]>([]);
  const [loadingPayPerFileJobs, setLoadingPayPerFileJobs] = useState(false);
  const [paymentProviderConfigured, setPaymentProviderConfigured] = useState(false);
  const [selectedPayPerFileJobId, setSelectedPayPerFileJobId] = useState<string | null>(null);
  const [autoVerifyPayPerFileJobId, setAutoVerifyPayPerFileJobId] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<AppView>(() => {
    if (typeof window === 'undefined') return 'dashboard';
    const v = new URLSearchParams(window.location.search).get('view');
    if (
      v === 'privacy' ||
      v === 'terms' ||
      v === 'subscription-policy' ||
      v === 'pricing' ||
      v === 'pay-per-file'
    ) {
      return v;
    }
    return 'dashboard';
  });
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [lastProjectId, setLastProjectId] = useState<string | null>(null);
  const [showNewProjectModal, setShowNewProjectModal] = useState(false);
  const [selectedInitialWorkflow, setSelectedInitialWorkflow] = useState<WorkflowKind>('clean');
  const [renamingProject, setRenamingProject] = useState<DataProject | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [isRenamingProject, setIsRenamingProject] = useState(false);
  const [deletingProject, setDeletingProject] = useState<DataProject | null>(null);
  const [isDeletingProject, setIsDeletingProject] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [projectSearch, setProjectSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'completed' | 'archived'>('all');
  const [modeFilter, setModeFilter] = useState<'all' | 'clean' | 'extract'>('all');
  const [projectSort, setProjectSort] = useState<'updated' | 'created' | 'name'>('updated');
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [supportDrawerOpen, setSupportDrawerOpen] = useState(false);
  const [supportInitialTab, setSupportInitialTab] = useState<'chat' | 'tickets'>('chat');
  const [supportInitialPrompt, setSupportInitialPrompt] = useState('');
  const [recentAppError, setRecentAppError] = useState('');
  const [activeDataset, setActiveDataset] = useState<SupportActiveDataset | null>(null);
  const [reopeningProjectId, setReopeningProjectId] = useState<string | null>(null);

  const workspaceBridgeRef = useRef<ProjectWorkspaceBridge | null>(null);
  const reopenLockRef = useRef(false);
  const checkoutHandledRef = useRef(false);

  const refreshBillingSnapshot = useCallback(async () => {
    if (!auth.currentUser || !auth.currentUser.emailVerified) return;
    setLoadingBilling(true);
    try {
      const snapshot = await fetchUserBillingSnapshot();
      setBilling(snapshot);
    } catch {
      // Keep previous snapshot silently; errors surface via centralized interceptor if auth failed
    } finally {
      setLoadingBilling(false);
    }
  }, []);

  const refreshPayPerFileJobs = useCallback(async () => {
    if (!auth.currentUser || !auth.currentUser.emailVerified) return;
    setLoadingPayPerFileJobs(true);
    try {
      const res = await fetchPayPerFileJobs();
      setPayPerFileJobs(res.jobs || []);
      setPaymentProviderConfigured(Boolean(res.paymentProviderConfigured));
    } catch {
      // Keep previous list silently
    } finally {
      setLoadingPayPerFileJobs(false);
    }
  }, []);

  useEffect(() => {
    if (toast?.type === 'error' && toast.text) {
      setRecentAppError(toast.text);
    }
  }, [toast]);

  // Listen to centralized HTTP error interceptor (400/401/403/429/500/503/504)
  useEffect(() => {
    return onApiError((err) => {
      setRecentAppError(`${err.title}: ${err.userMessage}`);
      if (err.category === ApiErrorCategory.AUTHENTICATION) {
        setToast({
          type: 'error',
          text: err.userMessage,
        });
      }
    });
  }, []);

  // Capture ?ref=CODE from URL on initial mount
  const [initialReferralCode] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('ref') || '').trim().toUpperCase();
  });
  const pendingReferralRef = useRef<string>(initialReferralCode);
  const pendingDisplayNameRef = useRef<string>('');

  const initializeVerifiedUser = useCallback(async (user: User) => {
    setProfileReady(false);
    setIsInitializingWorkspace(true);
    setWorkspaceInitError(null);

    try {
      const preferredName = pendingDisplayNameRef.current;
      const { profile: ensuredProfile, isNewUser } = await ensureUserProfile(
        user,
        preferredName || undefined
      );
      pendingDisplayNameRef.current = '';
      setProfile(ensuredProfile);

      const adminFlag = await checkIsAdminUser(user.uid, user.email);
      setIsAdmin(adminFlag);
      setProfileReady(true);

      // Sync existing Firestore referral link to backend billing store (idempotent)
      if (ensuredProfile.referredBy) {
        void linkReferralOnServer(ensuredProfile.referredBy)
          .catch(() => {})
          .finally(() => {
            void refreshBillingSnapshot();
          });
      } else {
        void refreshBillingSnapshot();
      }
      void refreshPayPerFileJobs();

      // If a referral code was provided during signup or via URL, attempt secure redemption once
      const codeToRedeem = pendingReferralRef.current;
      if (codeToRedeem && !ensuredProfile.referredBy) {
        pendingReferralRef.current = '';
        try {
          const res = await redeemReferralCode(ensuredProfile, codeToRedeem);
          await linkReferralOnServer(res.referrerUid).catch(() => {});
          void refreshBillingSnapshot();
          setToast({
            type: 'success',
            text: `Referral code ${res.code} verified! When you process 2 files, ${res.referrerName} receives +1 bonus file (one-time).`,
          });
        } catch (refErr) {
          setToast({
            type: 'error',
            text:
              refErr instanceof Error
                ? refErr.message
                : 'Referral code could not be verified.',
          });
        }
      } else if (isNewUser) {
        const welcomeOffer = getPayPerFileOfferForRegion(detectBrowserRegionHint());
        setToast({
          type: 'success',
          text: `Welcome to Data clean AI. Start with 1 free file, or process 1 file (PDF, CSV, Excel) anytime for $${welcomeOffer.priceUsd}.`,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to initialize your workspace.';
      setWorkspaceInitError(msg);
      setToast({
        type: 'error',
        text: msg,
      });
    } finally {
      setIsInitializingWorkspace(false);
      setAuthReady(true);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!user) {
        setProfileReady(false);
        setIsInitializingWorkspace(false);
        setWorkspaceInitError(null);
        setFirebaseUser(null);
        setProfile(null);
        setIsAdmin(false);
        setProjects([]);
        setProjectsLoaded(false);
        setEarnedReferrals([]);
        setBilling(null);
        setSelectedProjectId(null);
        setActiveView('dashboard');
        pendingDisplayNameRef.current = '';
        setAuthReady(true);
        return;
      }

      setFirebaseUser(user);

      // Gate Firestore profile creation & protected workspace access until email is verified.
      // Google sign-in accounts are verified immediately; Email/Password signups complete verification first.
      if (!user.emailVerified) {
        setProfileReady(false);
        setIsInitializingWorkspace(false);
        setWorkspaceInitError(null);
        setProfile(null);
        setIsAdmin(false);
        setProjects([]);
        setProjectsLoaded(false);
        setEarnedReferrals([]);
        setBilling(null);
        setAuthReady(true);
        return;
      }

      await initializeVerifiedUser(user);
    });

    return () => unsubscribe();
  }, [initializeVerifiedUser]);

  // Refresh billing & pay-per-file jobs when navigating back to dashboard, pay-per-file, pricing, or referrals
  useEffect(() => {
    if (!authReady || !profileReady || !firebaseUser?.emailVerified) return;
    if (
      activeView === 'dashboard' ||
      activeView === 'pay-per-file' ||
      activeView === 'pricing' ||
      activeView === 'referrals'
    ) {
      void refreshBillingSnapshot();
      void refreshPayPerFileJobs();
    }
  }, [authReady, profileReady, firebaseUser, activeView, refreshBillingSnapshot, refreshPayPerFileJobs]);

  // Handle Stripe checkout redirect status safely (NEVER activates plan or unlocks file from query param — always verifies on server)
  useEffect(() => {
    if (!authReady || !profileReady || !firebaseUser?.emailVerified) return;
    if (checkoutHandledRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const checkoutState = params.get('checkout');
    const payPerFileJobId = (params.get('pay_per_file_job') || '').trim();
    if (checkoutState !== 'success' && checkoutState !== 'canceled') return;

    checkoutHandledRef.current = true;
    params.delete('checkout');
    params.delete('plan');
    params.delete('pay_per_file_job');
    params.delete('session_id');
    const nextSearch = params.toString();
    const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    window.history.replaceState({}, document.title, cleanUrl);

    if (payPerFileJobId) {
      setSelectedPayPerFileJobId(payPerFileJobId);
      setActiveView('pay-per-file');
      void refreshBillingSnapshot();
      void refreshPayPerFileJobs();

      if (checkoutState === 'success') {
        setAutoVerifyPayPerFileJobId(payPerFileJobId);
        setToast({
          type: 'success',
          text: 'Payment received. Verifying your one-time payment securely on the server before unlocking AI processing...',
        });
      } else {
        setToast({
          type: 'error',
          text: 'Payment was canceled. File processing remains locked until a one-time payment is verified.',
        });
      }
      return;
    }

    setActiveView('pricing');
    void refreshBillingSnapshot();

    if (checkoutState === 'success') {
      setToast({
        type: 'success',
        text: 'Checkout completed. Your subscription status is being verified securely via our payment webhook.',
      });
    } else {
      setToast({
        type: 'error',
        text: 'Checkout canceled — your current subscription plan was not changed.',
      });
    }
  }, [authReady, profileReady, firebaseUser, refreshBillingSnapshot, refreshPayPerFileJobs]);

  // Attach real-time Cloud Firestore listeners strictly after profile initialization completes
  useEffect(() => {
    if (!authReady || !profileReady || !firebaseUser) return;

    const handleListenerError = (err: unknown, op: OperationType, path: string) => {
      if (!auth.currentUser) return;
      try {
        handleFirestoreError(err, op, path);
      } catch (wrapped) {
        const raw = wrapped instanceof Error ? wrapped.message : String(wrapped);
        let friendly = 'Unable to sync data with Cloud Firestore. Please reload the page.';
        try {
          const parsed = JSON.parse(raw) as { error?: string };
          if (parsed.error) friendly = `${parsed.error} (${path})`;
        } catch {
          friendly = raw;
        }
        setToast({ type: 'error', text: friendly });
      }
    };

    const userPath = `users/${firebaseUser.uid}`;
    const unsubProfile = onSnapshot(
      doc(db, 'users', firebaseUser.uid),
      (snap) => {
        if (snap.exists()) {
          setProfile(snap.data() as UserProfile);
        }
      },
      (err) => handleListenerError(err, OperationType.GET, userPath)
    );

    const projectsQuery = query(
      collection(db, 'projects'),
      where('ownerId', '==', firebaseUser.uid)
    );
    const unsubProjects = onSnapshot(
      projectsQuery,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as DataProject);
        list.sort((a, b) => {
          const at = a.updatedAt?.toMillis?.() ?? Date.now();
          const bt = b.updatedAt?.toMillis?.() ?? Date.now();
          return bt - at;
        });
        setProjects(list);
        setProjectsLoaded(true);
      },
      (err) => {
        setProjectsLoaded(true);
        handleListenerError(err, OperationType.LIST, 'projects');
      }
    );

    const referralsQuery = query(
      collection(db, 'referrals'),
      where('referrerUid', '==', firebaseUser.uid)
    );
    const unsubReferrals = onSnapshot(
      referralsQuery,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as ReferralRecord);
        list.sort((a, b) => {
          const at = a.createdAt?.toMillis?.() ?? Date.now();
          const bt = b.createdAt?.toMillis?.() ?? Date.now();
          return bt - at;
        });
        setEarnedReferrals(list);
      },
      (err) => handleListenerError(err, OperationType.LIST, 'referrals')
    );

    return () => {
      unsubProfile();
      unsubProjects();
      unsubReferrals();
    };
  }, [authReady, profileReady, firebaseUser]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) || null,
    [projects, selectedProjectId]
  );

  const filteredProjects = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    const list = projects.filter((p) => {
      const matchesStatus = statusFilter === 'all' || p.status === statusFilter;
      const matchesMode = modeFilter === 'all' || p.mode === modeFilter;
      const matchesQuery =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q);
      return matchesStatus && matchesMode && matchesQuery;
    });
    return list.sort((a, b) => {
      if (projectSort === 'name') {
        return a.name.localeCompare(b.name);
      }
      if (projectSort === 'created') {
        const at = a.createdAt?.toMillis?.() ?? 0;
        const bt = b.createdAt?.toMillis?.() ?? 0;
        return bt - at;
      }
      const at = a.updatedAt?.toMillis?.() ?? 0;
      const bt = b.updatedAt?.toMillis?.() ?? 0;
      return bt - at;
    });
  }, [projects, projectSearch, statusFilter, modeFilter, projectSort]);

  const totalCleanedRows = useMemo(
    () => projects.reduce((sum, p) => sum + (p.cleanedRowCount || 0), 0),
    [projects]
  );

  const totalIssuesFixed = useMemo(
    () => projects.reduce((sum, p) => sum + (p.issuesFixedCount || 0), 0),
    [projects]
  );

  const completedProjectsCount = useMemo(
    () => projects.filter((p) => p.status === 'completed').length,
    [projects]
  );

  const overviewChartPoints = useMemo(() => {
    const recent = [...projects].slice(0, 7).reverse();
    if (recent.length === 0) return [];
    const maxVal = Math.max(
      1,
      ...recent.map((p) => Math.max(p.rawRowCount || 0, p.cleanedRowCount || 0))
    );
    return recent.map((p, idx) => {
      const x =
        recent.length === 1
          ? 210
          : 28 + (idx / (recent.length - 1)) * 364;
      const rawY = 128 - Math.round(((p.rawRowCount || 0) / maxVal) * 98);
      const cleanY = 128 - Math.round(((p.cleanedRowCount || 0) / maxVal) * 98);
      const shortLabel = p.name.length > 8 ? `${p.name.slice(0, 7)}…` : p.name;
      return {
        id: p.id,
        name: p.name,
        shortLabel,
        rawRows: p.rawRowCount || 0,
        cleanedRows: p.cleanedRowCount || 0,
        x,
        rawY,
        cleanY,
      };
    });
  }, [projects]);

  const handleSignOut = async () => {
    setProfileReady(false);
    setIsInitializingWorkspace(false);
    setWorkspaceInitError(null);
    setSelectedProjectId(null);
    setLastProjectId(null);
    setActiveDataset(null);
    setSupportDrawerOpen(false);
    setRecentAppError('');
    setSupportInitialPrompt('');
    setBilling(null);
    setActiveView('dashboard');
    pendingDisplayNameRef.current = '';
    pendingReferralRef.current = '';
    await logoutUser();
  };

  const openProjectWorkspace = (projectId: string) => {
    setSelectedProjectId(projectId);
    setLastProjectId(projectId);
    setActiveView('workspace');
    setMobileNavOpen(false);
  };

  const openQuickCleaner = () => {
    setMobileNavOpen(false);
    if (selectedProjectId && projects.some((p) => p.id === selectedProjectId)) {
      setActiveView('workspace');
      return;
    }
    if (lastProjectId && projects.some((p) => p.id === lastProjectId)) {
      openProjectWorkspace(lastProjectId);
      return;
    }
    const candidate = projects.find((p) => p.status !== 'archived') || projects[0];
    if (candidate) {
      openProjectWorkspace(candidate.id);
      return;
    }
    setActiveView('workspace');
  };

  const navigateTo = (view: AppView, supportTab?: 'chat' | 'tickets') => {
    if (selectedProjectId) {
      setLastProjectId(selectedProjectId);
    }
    if (view === 'support' && supportTab) {
      setSupportInitialTab(supportTab);
    }
    setActiveView(view);
    setMobileNavOpen(false);
    if (view === 'support') {
      setSupportDrawerOpen(false);
    }
    if (view !== 'workspace') {
      setSelectedProjectId(null);
      setActiveDataset(null);
    }
  };

  const handleReopenProject = async (proj: DataProject) => {
    if (reopenLockRef.current || reopeningProjectId) return;
    reopenLockRef.current = true;
    setReopeningProjectId(proj.id);
    try {
      await reopenProjectWithAuthorization(proj.id);
      openProjectWorkspace(proj.id);
      setToast({
        type: 'success',
        text: `Reopened ${proj.status === 'archived' ? 'archived ' : ''}project "${proj.name}" for editing and AI cleaning.`,
      });
    } catch (err) {
      setToast({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to reopen project.',
      });
    } finally {
      reopenLockRef.current = false;
      setReopeningProjectId(null);
    }
  };

  const openStartProject = (wf: WorkflowKind = 'clean') => {
    setSelectedInitialWorkflow(wf);
    setShowNewProjectModal(true);
  };

  const handleConfirmRenameProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingProject || isRenamingProject) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) return;
    setIsRenamingProject(true);
    try {
      await updateProjectWorkspace(renamingProject.id, { name: trimmed });
      setToast({ type: 'success', text: `Renamed project to "${trimmed}".` });
      setRenamingProject(null);
      setRenameDraft('');
    } catch (err) {
      setToast({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to rename project.',
      });
    } finally {
      setIsRenamingProject(false);
    }
  };

  const handleConfirmDeleteProject = async () => {
    if (!deletingProject || isDeletingProject) return;
    setIsDeletingProject(true);
    try {
      const deletedName = deletingProject.name;
      await deleteProjectById(deletingProject.id);
      if (selectedProjectId === deletingProject.id) {
        setSelectedProjectId(null);
      }
      setToast({ type: 'success', text: `Deleted project "${deletedName}" permanently.` });
      setDeletingProject(null);
    } catch (err) {
      setToast({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to delete project.',
      });
    } finally {
      setIsDeletingProject(false);
    }
  };

  const openSupportWithError = (errorText: string) => {
    setRecentAppError(errorText);
    setSupportInitialPrompt(
      `I encountered this error in Data clean AI. Please explain what happened, give me a step-by-step fix, and include a troubleshooting flowchart:\n${errorText}`
    );
    if (activeView !== 'support') {
      setSupportDrawerOpen(true);
    }
  };

  if (!authReady || (firebaseUser && firebaseUser.emailVerified && isInitializingWorkspace)) {
    return (
      <div className="min-h-screen bg-[#060c1f] text-white flex items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-4 text-center flex flex-col items-center">
          <BrandLogo variant="dark" size="md" />
          <div className="h-1.5 w-full bg-white/10 rounded-full overflow-hidden">
            <div className="h-full w-1/2 bg-gradient-to-r from-cyan-400 via-blue-500 to-violet-500 rounded-full animate-pulse" />
          </div>
          <p className="text-xs text-slate-300">Connecting to Data clean AI workspace...</p>
        </div>
      </div>
    );
  }

  if (firebaseUser && firebaseUser.emailVerified && !profile && workspaceInitError) {
    return (
      <div className="min-h-screen bg-[#060c1f] text-white flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl bg-[#0b1535]/90 border border-white/15 p-6 space-y-4 text-center shadow-2xl">
          <div className="flex justify-center">
            <BrandLogo variant="dark" size="md" />
          </div>
          <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-400/30 text-xs text-rose-200">
            {workspaceInitError}
          </div>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => void initializeVerifiedUser(firebaseUser)}
              className="min-h-[42px] px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-500 hover:to-violet-500 rounded-xl cursor-pointer"
            >
              Retry Connection
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="min-h-[42px] px-4 py-2 text-xs font-semibold text-slate-200 bg-white/10 hover:bg-white/15 border border-white/15 rounded-xl cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!firebaseUser || !firebaseUser.emailVerified || !profile) {
    return (
      <AuthScreen
        initialReferralCode={initialReferralCode}
        unverifiedUser={firebaseUser && !firebaseUser.emailVerified ? firebaseUser : null}
        onAuthComplete={(code, displayName) => {
          pendingReferralRef.current = code;
          if (displayName) {
            pendingDisplayNameRef.current = displayName;
          }
        }}
        onEmailVerified={async () => {
          const current = auth.currentUser;
          if (current && current.emailVerified) {
            setFirebaseUser(current);
            await initializeVerifiedUser(current);
          }
        }}
      />
    );
  }

  const firstName = getFirstName(profile.displayName, profile.email);
  const initials = getInitials(profile.displayName, profile.email);
  const effectivePlanId = billing?.planId ?? normalizePlanId(profile.plan);
  const planLabel =
    billing?.planName ?? DEFAULT_PUBLIC_PLANS[effectivePlanId].name;
  const ppfPriceUsd =
    billing?.payPerFileOffer?.priceUsd ??
    getPayPerFileOfferForRegion(detectBrowserRegionHint()).priceUsd;

  interface SidebarItem {
    id: string;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    isActive: boolean;
    onClick: () => void;
  }

  const primarySidebarItems: SidebarItem[] = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      icon: Home,
      isActive: activeView === 'dashboard',
      onClick: () => navigateTo('dashboard'),
    },
    {
      id: 'projects',
      label: 'Projects',
      icon: FolderKanban,
      isActive: activeView === 'projects',
      onClick: () => navigateTo('projects'),
    },
    {
      id: 'workspace',
      label: 'Clear Data',
      icon: Wand2,
      isActive: activeView === 'workspace',
      onClick: openQuickCleaner,
    },
    {
      id: 'pay-per-file',
      label: `Pay $${ppfPriceUsd} / File`,
      icon: CreditCard,
      isActive: activeView === 'pay-per-file',
      onClick: () => {
        setSelectedPayPerFileJobId(null);
        navigateTo('pay-per-file');
      },
    },
    {
      id: 'statistics',
      label: 'Reports',
      icon: BarChart3,
      isActive: activeView === 'statistics',
      onClick: () => navigateTo('statistics'),
    },
    {
      id: 'support-chat',
      label: 'AI Chat',
      icon: MessageSquare,
      isActive: activeView === 'support' && supportInitialTab === 'chat',
      onClick: () => navigateTo('support', 'chat'),
    },
    {
      id: 'pricing',
      label: 'Premium Plans',
      icon: Crown,
      isActive: activeView === 'pricing',
      onClick: () => navigateTo('pricing'),
    },
    {
      id: 'referrals',
      label: 'Referral',
      icon: Gift,
      isActive: activeView === 'referrals',
      onClick: () => navigateTo('referrals'),
    },
    {
      id: 'settings',
      label: 'Account',
      icon: UserIcon,
      isActive: activeView === 'settings',
      onClick: () => navigateTo('settings'),
    },
    {
      id: 'support-help',
      label: 'Help & Support',
      icon: HelpCircle,
      isActive: activeView === 'support' && supportInitialTab === 'tickets',
      onClick: () => navigateTo('support', 'tickets'),
    },
  ];

  const utilitySidebarItems: SidebarItem[] = [
    {
      id: 'exports',
      label: 'Export Center',
      icon: Download,
      isActive: activeView === 'exports',
      onClick: () => navigateTo('exports'),
    },
    {
      id: 'sandbox',
      label: 'Test Mode',
      icon: FlaskConical,
      isActive: activeView === 'sandbox',
      onClick: () => navigateTo('sandbox'),
    },
    ...(isAdmin
      ? [
          {
            id: 'admin',
            label: 'Admin Console',
            icon: Shield,
            isActive: activeView === 'admin',
            onClick: () => navigateTo('admin'),
          },
        ]
      : []),
  ];

  const breadcrumbTitle =
    activeView === 'pay-per-file'
      ? `Pay $${ppfPriceUsd} & Process One File`
      : activeView === 'workspace' && selectedProject
        ? `Clear Data / ${selectedProject.name}`
        : activeView === 'workspace'
          ? 'Clear Data'
          : activeView === 'sandbox'
            ? 'Workspace / Test Mode'
            : activeView === 'projects'
              ? 'My Projects'
              : activeView === 'statistics'
                ? 'Data Cleaning Reports'
                : activeView === 'exports'
                  ? 'Export Center'
                  : activeView === 'referrals'
                    ? 'Referral Program'
                    : activeView === 'pricing'
                      ? 'Premium Plans'
                      : activeView === 'support'
                        ? supportInitialTab === 'tickets'
                          ? 'Help & Support'
                          : 'AI Chat Assistant'
                        : activeView === 'settings'
                          ? 'Account Settings'
                          : activeView === 'admin'
                            ? 'Admin Console'
                            : activeView === 'privacy'
                              ? 'Privacy Policy'
                              : activeView === 'terms'
                                ? 'Terms & Conditions'
                                : activeView === 'subscription-policy'
                                  ? 'Subscription Policy'
                                  : 'Dashboard';

  const supportAppContext = {
    currentView: activeView,
    credits: profile.credits,
    projectCount: projects.length,
    plan: profile.plan,
    recentError: recentAppError || undefined,
    activeProjectName: selectedProject?.name,
    activeDatasetRowCount: activeDataset?.rows.length,
    activeDatasetColumns: activeDataset?.columns,
  };

  const mobileTabs = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      icon: Home,
      isActive: activeView === 'dashboard',
      onClick: () => navigateTo('dashboard'),
    },
    {
      id: 'projects',
      label: 'Projects',
      icon: FolderKanban,
      isActive: activeView === 'projects',
      onClick: () => navigateTo('projects'),
    },
    {
      id: 'workspace',
      label: 'Clear Data',
      icon: Wand2,
      isActive: activeView === 'workspace',
      onClick: openQuickCleaner,
    },
    {
      id: 'statistics',
      label: 'Reports',
      icon: BarChart3,
      isActive: activeView === 'statistics',
      onClick: () => navigateTo('statistics'),
    },
    {
      id: 'support',
      label: 'AI Chat',
      icon: MessageSquare,
      isActive: activeView === 'support',
      onClick: () => navigateTo('support', 'chat'),
    },
  ];

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex flex-col lg:flex-row">
      {/* Executive Slate Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-[#0F172A] text-white border-r border-slate-800">
        <div className="h-16 px-4 flex items-center border-b border-slate-800">
          <button
            type="button"
            onClick={() => navigateTo('dashboard')}
            className="text-left cursor-pointer"
          >
            <BrandLogo variant="dark" size="sm" />
          </button>
        </div>

        <nav className="flex-1 px-3 py-3 space-y-0.5 overflow-y-auto" aria-label="Primary navigation">
          {primarySidebarItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                className={`w-full min-h-[38px] px-3 py-2 text-sm font-medium rounded-lg flex items-center gap-3 transition-colors whitespace-nowrap cursor-pointer ${
                  item.isActive
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}

          <div className="pt-3 mt-3 border-t border-slate-800 space-y-0.5">
            {utilitySidebarItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={item.onClick}
                  className={`w-full min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg flex items-center gap-3 transition-colors whitespace-nowrap cursor-pointer ${
                    item.isActive
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:bg-slate-800/80 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Sidebar Plan & Live Quota Summary */}
        <div className="p-3.5 border-t border-slate-800 space-y-3 bg-slate-950/50">
          <button
            type="button"
            onClick={() => navigateTo('pricing')}
            className="w-full text-left p-3 rounded-xl bg-slate-800/80 hover:bg-slate-800 transition-colors border border-slate-700/80 cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
                <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>{effectivePlanId === 'free' ? 'Upgrade Plan' : `${planLabel} Plan`}</span>
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </div>
            <p className="mt-1.5 text-[11px] font-mono tabular-nums text-slate-300">
              {billing
                ? billing.isPaidPlan
                  ? `Daily Files: ${billing.dailyFilesUsed}/${billing.dailyFilesLimit ?? (billing.planId === 'day_pass' ? 1 : 2)}${billing.bonusFilesRemaining > 0 ? ` (+${billing.bonusFilesRemaining} bonus)` : ''}`
                  : `Files: ${billing.monthlyFilesUsed}/${billing.monthlyFilesLimit ?? 1} total${billing.bonusFilesRemaining > 0 ? ` (+${billing.bonusFilesRemaining} bonus)` : ''}`
                : `${profile.credits} credits available`}
            </p>
          </button>

          <div className="flex items-center justify-between gap-2 px-1">
            <button
              type="button"
              onClick={() => navigateTo('settings')}
              className="min-w-0 text-left hover:opacity-90 cursor-pointer"
            >
              <p className="text-xs font-semibold text-white truncate">{profile.displayName}</p>
              <p className="text-[11px] text-slate-400 truncate">{profile.email}</p>
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              aria-label="Sign out"
              title="Sign out"
              className="p-2 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileNavOpen(false)}
          />
          <div className="relative w-72 max-w-[85vw] bg-[#0F172A] text-white h-full flex flex-col border-r border-slate-800 z-10">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800">
              <BrandLogo variant="dark" size="sm" />
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation"
                className="p-2 text-slate-300 hover:text-white rounded-lg hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto">
              {[...primarySidebarItems, ...utilitySidebarItems].map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={`drawer-${item.id}`}
                    type="button"
                    onClick={item.onClick}
                    className={`w-full min-h-[42px] px-3 py-2 text-sm font-medium rounded-lg flex items-center gap-3 cursor-pointer ${
                      item.isActive
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-800 space-y-3 bg-slate-950/50">
              <div className="text-xs text-slate-300 flex items-center justify-between">
                <span>Available Credits</span>
                <span className="font-mono font-semibold tabular-nums text-white">
                  {profile.credits}
                </span>
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-slate-800">
                <span className="text-xs text-slate-400 truncate pr-2">{profile.email}</span>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="text-xs font-medium text-rose-400 hover:underline whitespace-nowrap cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Crisp White Top Header Bar */}
        <header className="sticky top-0 z-30 h-14 lg:h-16 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (activeView !== 'projects') {
                  navigateTo('projects');
                }
              }}
              className="hidden md:flex items-center relative max-w-sm w-full"
            >
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={projectSearch}
                onChange={(e) => {
                  setProjectSearch(e.target.value);
                  if (activeView === 'dashboard' && e.target.value.trim().length > 0) {
                    navigateTo('projects');
                  }
                }}
                aria-label="Search projects"
                placeholder="Search projects..."
                className="w-full pl-9 pr-3 py-1.5 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-blue-500 focus:outline-none transition-colors"
              />
            </form>

            <p className="md:hidden text-sm font-semibold text-slate-900 truncate">{breadcrumbTitle}</p>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => navigateTo('settings')}
              className="hidden sm:inline-flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
              title="Account & Workspace Settings"
            >
              {firebaseUser.photoURL ? (
                <img
                  src={firebaseUser.photoURL}
                  alt={profile.displayName}
                  className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span className="w-8 h-8 rounded-full bg-slate-900 text-white text-xs font-semibold flex items-center justify-center shrink-0">
                  {initials}
                </span>
              )}
              <span className="text-left hidden md:block">
                <span className="block text-xs font-semibold text-slate-900 leading-tight max-w-[140px] truncate">
                  {profile.displayName}
                </span>
                <span className="block text-[11px] font-mono tabular-nums text-slate-500 leading-tight">
                  {profile.credits} credits · {planLabel}
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => openStartProject('clean')}
              className="min-h-[36px] px-3.5 py-1.5 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>Start Project</span>
            </button>
          </div>
        </header>

        <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-8 pt-6 pb-24 sm:py-7 sm:pb-12">
          {toast && (
            <div
              role={toast.type === 'error' ? 'alert' : 'status'}
              className={`mb-6 p-3.5 rounded-xl border text-sm flex flex-wrap items-center justify-between gap-3 ${
                toast.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-700'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              <span className="flex-1 min-w-[200px]">{toast.text}</span>
              <div className="flex items-center gap-2 shrink-0">
                {toast.type === 'error' && (
                  <button
                    type="button"
                    onClick={() => openSupportWithError(toast.text)}
                    className="px-2.5 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-md inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>Troubleshoot with AI</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setToast(null)}
                  className="text-xs font-medium underline shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* ==================== DASHBOARD VIEW ==================== */}
          {activeView === 'dashboard' && (
            <DashboardHomeView
              firstName={firstName}
              profile={profile}
              planLabel={planLabel}
              projects={projects}
              projectsLoading={!projectsLoaded}
              completedProjectsCount={completedProjectsCount}
              totalCleanedRows={totalCleanedRows}
              totalIssuesFixed={totalIssuesFixed}
              overviewChartPoints={overviewChartPoints}
              billing={billing}
              billingLoading={loadingBilling}
              payPerFileJobs={payPerFileJobs}
              onRefreshBilling={() => {
                void refreshBillingSnapshot();
                void refreshPayPerFileJobs();
              }}
              onOpenPayPerFile={(jobId) => {
                setSelectedPayPerFileJobId(jobId || null);
                navigateTo('pay-per-file');
              }}
              onDownloadPayPerFile={async (jobId, format, fileName) => {
                try {
                  await downloadPayPerFileResult(jobId, format, fileName);
                  setToast({
                    type: 'success',
                    text: `Downloading cleaned ${format.toUpperCase()} for "${fileName}".`,
                  });
                } catch (err) {
                  setToast({
                    type: 'error',
                    text:
                      err instanceof Error
                        ? err.message
                        : 'Download could not be authorized.',
                  });
                }
              }}
              onOpenStartProject={openStartProject}
              onOpenClearData={openQuickCleaner}
              onOpenSandbox={() => navigateTo('sandbox')}
              onOpenProjects={() => navigateTo('projects')}
              onOpenProjectWorkspace={openProjectWorkspace}
              onOpenPricing={() => navigateTo('pricing')}
              onOpenReports={() => navigateTo('statistics')}
              formatRelativeTime={formatRelativeTime}
            />
          )}

          {/* ==================== SINGLE-FILE ONE-TIME VIEW ==================== */}
          {activeView === 'pay-per-file' && (
            <PayPerFileWorkflow
              jobs={payPerFileJobs}
              jobsLoading={loadingPayPerFileJobs}
              paymentProviderConfigured={paymentProviderConfigured}
              initialJobId={selectedPayPerFileJobId}
              autoVerifyJobId={autoVerifyPayPerFileJobId}
              onConsumedAutoVerify={() => setAutoVerifyPayPerFileJobId(null)}
              billing={billing}
              projects={projects}
              onJobsChanged={refreshPayPerFileJobs}
              onBillingChanged={refreshBillingSnapshot}
              onOpenProjectWorkspace={openProjectWorkspace}
              onBackToDashboard={() => navigateTo('dashboard')}
              onContactSupport={(prompt) => {
                setSupportInitialPrompt(prompt);
                navigateTo('support', 'tickets');
              }}
            />
          )}

          {/* ==================== PROJECTS DIRECTORY VIEW ==================== */}
          {activeView === 'projects' && (
            <ProjectsDirectoryView
              projects={projects}
              filteredProjects={filteredProjects}
              projectsLoading={!projectsLoaded}
              projectSearch={projectSearch}
              onProjectSearchChange={setProjectSearch}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              modeFilter={modeFilter}
              onModeFilterChange={setModeFilter}
              projectSort={projectSort}
              onProjectSortChange={setProjectSort}
              reopeningProjectId={reopeningProjectId}
              onOpenStartProject={openStartProject}
              onOpenProjectWorkspace={openProjectWorkspace}
              onReopenProject={(proj) => void handleReopenProject(proj)}
              onRequestRename={(proj) => {
                setRenamingProject(proj);
                setRenameDraft(proj.name);
              }}
              onRequestDelete={(proj) => setDeletingProject(proj)}
              formatShortDate={formatShortDate}
              formatRelativeTime={formatRelativeTime}
            />
          )}

          {/* ==================== CLEAR DATA / WORKSPACE VIEW ==================== */}
          {activeView === 'workspace' &&
            (selectedProject ? (
              <div>
                <ClearDataProjectSwitcher
                  projects={projects}
                  selectedProject={selectedProject}
                  onSelectProject={openProjectWorkspace}
                  onStartNewProject={openStartProject}
                  onOpenAllProjects={() => navigateTo('projects')}
                />
                <ProjectWorkspace
                  key={selectedProject.id}
                  project={selectedProject}
                  onBack={() => navigateTo('projects')}
                  onDeleted={() => {
                    setToast({ type: 'success', text: 'Project deleted permanently.' });
                    navigateTo('projects');
                  }}
                  onErrorDetected={(msg) => setRecentAppError(msg)}
                  onOpenSupportWithError={(msg) => openSupportWithError(msg)}
                  onActiveDatasetChange={setActiveDataset}
                  workspaceBridgeRef={workspaceBridgeRef}
                />
              </div>
            ) : !projectsLoaded ? (
              <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
                <Loader2 className="w-6 h-6 text-blue-600 animate-spin mx-auto" />
                <p className="text-sm font-semibold text-slate-900">Loading Clear Data workspace...</p>
                <p className="text-xs text-slate-500">
                  Syncing project data from Cloud Firestore.
                </p>
              </div>
            ) : (
              <ClearDataHubView
                onStartWorkflow={openStartProject}
                onOpenSandbox={() => navigateTo('sandbox')}
                onOpenProjects={() => navigateTo('projects')}
                projectCount={projects.length}
              />
            ))}

          {/* ==================== STATISTICS VIEW ==================== */}
          {activeView === 'statistics' && (
            <StatisticsView
              user={profile}
              projects={projects}
              onOpenProject={openProjectWorkspace}
              onGoToExportCenter={() => navigateTo('exports')}
              onCreateProject={() => setShowNewProjectModal(true)}
            />
          )}

          {/* ==================== EXPORT CENTER VIEW ==================== */}
          {activeView === 'exports' && (
            <ExportCenterView
              projects={projects}
              onOpenProject={openProjectWorkspace}
              onCreateProject={() => setShowNewProjectModal(true)}
            />
          )}

          {/* ==================== REFERRALS VIEW ==================== */}
          {activeView === 'referrals' && (
            <ReferralsView
              user={profile}
              earnedReferrals={earnedReferrals}
              billing={billing}
              onBillingUpdated={refreshBillingSnapshot}
            />
          )}

          {/* ==================== PRICING VIEW ==================== */}
          {activeView === 'pricing' && (
            <PricingView
              user={profile}
              billing={billing}
              onBillingUpdated={refreshBillingSnapshot}
              onOpenPayPerFile={() => {
                setSelectedPayPerFileJobId(null);
                navigateTo('pay-per-file');
              }}
              onGoToReferrals={() => navigateTo('referrals')}
              onContactSupport={(planName) => {
                setSupportInitialPrompt(
                  `I would like assistance upgrading to the ${planName} plan for my account (${profile.email}).`
                );
                navigateTo('support');
              }}
            />
          )}

          {/* ==================== AI SUPPORT VIEW ==================== */}
          {activeView === 'support' && (
            <div className="space-y-3">
              {lastProjectId && projects.some((p) => p.id === lastProjectId) && (
                <div className="px-4 py-2.5 rounded-xl bg-white border border-blue-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-600">
                    Want to run live AI cleaning commands directly on your table? Reopen your recent project and use the slide-over AI Assistant.
                  </span>
                  <button
                    type="button"
                    onClick={() => openProjectWorkspace(lastProjectId)}
                    className="min-h-[34px] px-3 py-1.5 font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap cursor-pointer"
                  >
                    Return to Project →
                  </button>
                </div>
              )}
              <SupportChatbot
                user={profile}
                appContext={supportAppContext}
                variant="page"
                initialTab={supportInitialTab}
                onNavigate={(target) => navigateTo(target)}
                initialPrompt={supportInitialPrompt}
                onConsumedInitialPrompt={() => setSupportInitialPrompt('')}
                activeDataset={activeDataset}
                onApplyCleaningProposal={(proposal) =>
                  workspaceBridgeRef.current
                    ? workspaceBridgeRef.current.applyProposal(proposal)
                    : Promise.reject(new Error('Open a project workspace to apply dataset edits.'))
                }
                onUndoWorkspace={() => workspaceBridgeRef.current?.undoLast()}
              />
            </div>
          )}

          {/* ==================== SETTINGS VIEW ==================== */}
          {activeView === 'settings' && (
            <SettingsView
              user={profile}
              isAdmin={isAdmin}
              onGoToPricing={() => navigateTo('pricing')}
              onGoToReferrals={() => navigateTo('referrals')}
              onSignOut={handleSignOut}
            />
          )}

          {/* ==================== SANDBOX TEST MODE VIEW ==================== */}
          {activeView === 'sandbox' && <SandboxTestModeView user={profile} />}

          {/* ==================== ADMIN CONSOLE VIEW ==================== */}
          {activeView === 'admin' && isAdmin && <AdminDashboard currentUser={profile} />}

          {/* ==================== POLICY PAGES ==================== */}
          {(activeView === 'privacy' ||
            activeView === 'terms' ||
            activeView === 'subscription-policy') && (
            <PolicyPagesView
              policy={activeView}
              variant="dashboard"
              onSwitchPolicy={(next) => {
                navigateTo(next);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onBack={() => {
                navigateTo('dashboard');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onOpenSupport={() => navigateTo('support', 'tickets')}
              onOpenPricing={() => navigateTo('pricing')}
            />
          )}

          {/* Global Workspace Policy Footer */}
          <PolicyFooter
            variant="light"
            activePolicy={
              activeView === 'privacy' ||
              activeView === 'terms' ||
              activeView === 'subscription-policy'
                ? (activeView as PolicyPageType)
                : null
            }
            onOpenPolicy={(policy) => {
              navigateTo(policy);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        </main>
      </div>

      {/* Android / Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile quick navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-14 bg-white/95 backdrop-blur-xs border-t border-slate-200 px-1 grid grid-cols-5 items-center"
      >
        {mobileTabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={`mob-${tab.id}`}
              type="button"
              onClick={tab.onClick}
              className={`h-full flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                tab.isActive ? 'text-blue-600' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate max-w-[68px]">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Floating Quick AI Support Trigger */}
      {activeView !== 'support' && !supportDrawerOpen && (
        <button
          type="button"
          onClick={() => setSupportDrawerOpen(true)}
          aria-label="Open AI Help and Support Chatbot"
          className="fixed bottom-16 right-3 lg:bottom-6 lg:right-6 z-40 min-h-[44px] px-4 py-2.5 bg-gradient-to-r from-[#1d39a8] via-indigo-600 to-violet-600 hover:brightness-110 text-white text-xs sm:text-sm font-semibold rounded-full shadow-lg shadow-indigo-950/25 border border-indigo-400/30 transition-all inline-flex items-center gap-2 cursor-pointer"
        >
          <LifeBuoy className="w-4 h-4 text-sky-200 shrink-0" />
          <span>
            {activeDataset
              ? 'AI Data Assistant'
              : recentAppError
                ? 'AI Error Help'
                : 'AI Chat'}
          </span>
        </button>
      )}

      {/* Slide-Over Responsive AI Support Drawer */}
      {supportDrawerOpen && activeView !== 'support' && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="AI Smart Help and Support"
        >
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setSupportDrawerOpen(false)}
          />
          <div className="relative z-10 w-full sm:w-[480px] md:w-[540px] max-w-full h-full bg-white shadow-2xl border-l border-blue-100 flex flex-col">
            <SupportChatbot
              user={profile}
              appContext={supportAppContext}
              variant="drawer"
              onClose={() => setSupportDrawerOpen(false)}
              onNavigate={(target) => {
                setSupportDrawerOpen(false);
                navigateTo(target);
              }}
              initialPrompt={supportInitialPrompt}
              onConsumedInitialPrompt={() => setSupportInitialPrompt('')}
              activeDataset={activeDataset}
              onApplyCleaningProposal={(proposal) =>
                workspaceBridgeRef.current
                  ? workspaceBridgeRef.current.applyProposal(proposal)
                  : Promise.reject(new Error('Open a project workspace to apply dataset edits.'))
              }
              onUndoWorkspace={() => workspaceBridgeRef.current?.undoLast()}
            />
          </div>
        </div>
      )}

      {/* Create New Project Modal */}
      {showNewProjectModal && (
        <NewProjectModal
          user={profile}
          initialWorkflow={selectedInitialWorkflow}
          onClose={() => setShowNewProjectModal(false)}
          onCreated={(projectId) => {
            setShowNewProjectModal(false);
            openProjectWorkspace(projectId);
            void refreshBillingSnapshot();
            setToast({
              type: 'success',
              text: 'Project created. 1 project credit deducted atomically.',
            });
          }}
          onGoToReferrals={() => {
            setShowNewProjectModal(false);
            navigateTo('referrals');
          }}
          onGoToPricing={() => {
            setShowNewProjectModal(false);
            navigateTo('pricing');
          }}
        />
      )}

      {/* Rename Project Modal */}
      {renamingProject && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rename-project-title"
        >
          <form
            onSubmit={(e) => void handleConfirmRenameProject(e)}
            className="bg-white border border-indigo-100 rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="rename-project-title" className="text-base font-bold text-slate-900">
                  Rename Project
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Update the project name saved in your Cloud Firestore history.
                </p>
              </div>
              <button
                type="button"
                disabled={isRenamingProject}
                onClick={() => setRenamingProject(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              required
              maxLength={120}
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:border-indigo-600 focus:outline-none"
              autoFocus
            />
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isRenamingProject}
                onClick={() => setRenamingProject(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-xl hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isRenamingProject || !renameDraft.trim()}
                className="px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 rounded-xl hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                {isRenamingProject ? 'Saving...' : 'Save Name'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Project Confirmation Modal */}
      {deletingProject && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-project-title"
        >
          <div className="bg-white border border-rose-200 rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h2 id="delete-project-title" className="text-base font-bold text-slate-900">
                  Delete &ldquo;{deletingProject.name}&rdquo;?
                </h2>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  This permanently deletes the project from your Cloud Firestore history. Credits spent when creating the project are non-refundable.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isDeletingProject}
                onClick={() => setDeletingProject(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-xl hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingProject}
                onClick={() => void handleConfirmDeleteProject()}
                className="px-4 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-xl disabled:opacity-50 cursor-pointer"
              >
                {isDeletingProject ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
