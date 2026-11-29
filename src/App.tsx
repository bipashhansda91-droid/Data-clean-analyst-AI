import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  CreditCard,
  Crown,
  Download,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  FolderKanban,
  Gift,
  HelpCircle,
  Home,
  Layers,
  LifeBuoy,
  Loader2,
  LogOut,
  Menu,
  MessageSquare,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Shield,
  Sparkles,
  Star,
  Trash2,
  UploadCloud,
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
import {
  getWorkflowMeta,
  resolveProjectWorkflow,
  WORKFLOW_OPTIONS,
  type WorkflowKind,
} from './utils/workflowTypes';
import { BrandLogo } from './components/BrandLogo';
import { AuthScreen } from './components/AuthScreen';
import { NewProjectModal } from './components/NewProjectModal';
import { ProjectWorkspace, type ProjectWorkspaceBridge } from './components/ProjectWorkspace';
import { StatisticsView } from './components/StatisticsView';
import { ExportCenterView } from './components/ExportCenterView';
import { SettingsView } from './components/SettingsView';
import { ReferralsView } from './components/ReferralsView';
import { PricingView } from './components/PricingView';
import { AdminDashboard } from './components/AdminDashboard';
import { SupportChatbot } from './components/SupportChatbot';
import { SandboxTestModeView } from './components/SandboxTestModeView';
import { UserUsagePanel } from './components/UserUsagePanel';
import {
  PolicyFooter,
  PolicyPagesView,
  type PolicyPageType,
} from './components/PolicyPagesView';
import { fetchUserBillingSnapshot } from './services/saasService';
import {
  DEFAULT_PUBLIC_PLANS,
  normalizePlanId,
  type UserBillingSnapshot,
} from './shared/saasPlans';
import type { SupportActiveDataset } from './services/supportService';
import { ApiErrorCategory, onApiError } from './api/client';
import dashboardHeroImg from './assets/images/dashboard_ai_hero_1795284657618.jpg';
import type { DataProject, ReferralRecord, UserProfile } from './types';

type AppView =
  | 'dashboard'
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

  const [activeView, setActiveView] = useState<AppView>(() => {
    if (typeof window === 'undefined') return 'dashboard';
    const v = new URLSearchParams(window.location.search).get('view');
    if (v === 'privacy' || v === 'terms' || v === 'subscription-policy' || v === 'pricing') {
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
  const [heroImgError, setHeroImgError] = useState(false);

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
      void refreshBillingSnapshot();

      // If a referral code was provided during signup or via URL, attempt secure redemption once
      const codeToRedeem = pendingReferralRef.current;
      if (codeToRedeem && !ensuredProfile.referredBy) {
        pendingReferralRef.current = '';
        try {
          const res = await redeemReferralCode(ensuredProfile, codeToRedeem);
          setToast({
            type: 'success',
            text: `Referral code ${res.code} verified! +2 credits awarded to ${res.referrerName}.`,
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
        setToast({
          type: 'success',
          text: 'Welcome to Data clean AI. Your account has been credited with 2 free project credits.',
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

  // Refresh billing telemetry when navigating back to dashboard or pricing
  useEffect(() => {
    if (!authReady || !profileReady || !firebaseUser?.emailVerified) return;
    if (activeView === 'dashboard' || activeView === 'pricing') {
      void refreshBillingSnapshot();
    }
  }, [authReady, profileReady, firebaseUser, activeView, refreshBillingSnapshot]);

  // Handle Stripe checkout redirect status safely (NEVER activates plan from query param — only refreshes server state)
  useEffect(() => {
    if (!authReady || !profileReady || !firebaseUser?.emailVerified) return;
    if (checkoutHandledRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const checkoutState = params.get('checkout');
    if (checkoutState !== 'success' && checkoutState !== 'canceled') return;

    checkoutHandledRef.current = true;
    params.delete('checkout');
    params.delete('plan');
    const nextSearch = params.toString();
    const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    window.history.replaceState({}, document.title, cleanUrl);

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
  }, [authReady, profileReady, firebaseUser, refreshBillingSnapshot]);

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

  const cleanModeProjectsCount = useMemo(
    () => projects.filter((p) => p.mode === 'clean').length,
    [projects]
  );

  const extractModeProjectsCount = useMemo(
    () => projects.filter((p) => p.mode === 'extract').length,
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
      icon: CreditCard,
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
    activeView === 'workspace' && selectedProject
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

  const recentDashboardProjects = projects.slice(0, 4);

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
    <div className="min-h-screen bg-[#eef4ff] text-slate-900 flex flex-col lg:flex-row">
      {/* Deep Navy-Indigo Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-gradient-to-b from-[#071538] via-[#0c1f52] to-[#06112e] text-white border-r border-indigo-950/60 shadow-xl shadow-indigo-950/15">
        <div className="h-16 px-4 flex items-center border-b border-white/10">
          <button
            type="button"
            onClick={() => navigateTo('dashboard')}
            className="text-left cursor-pointer"
          >
            <BrandLogo variant="dark" size="sm" />
          </button>
        </div>

        <nav className="flex-1 px-3 py-3 space-y-1 overflow-y-auto" aria-label="Primary navigation">
          {primarySidebarItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                className={`w-full min-h-[40px] px-3.5 py-2 text-sm font-medium rounded-xl flex items-center gap-3 transition-all whitespace-nowrap cursor-pointer ${
                  item.isActive
                    ? 'bg-gradient-to-r from-blue-600 via-blue-500 to-indigo-500 text-white shadow-md shadow-blue-950/40'
                    : 'text-blue-100/80 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}

          <div className="pt-2.5 mt-2.5 border-t border-white/10 space-y-1">
            {utilitySidebarItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={item.onClick}
                  className={`w-full min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-xl flex items-center gap-3 transition-all whitespace-nowrap cursor-pointer ${
                    item.isActive
                      ? 'bg-gradient-to-r from-blue-600 to-violet-600 text-white shadow-sm'
                      : 'text-blue-200/75 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Sidebar Upgrade to Pro Card & Live Credits */}
        <div className="p-3.5 border-t border-white/10 space-y-3 bg-[#050f29]/70">
          <button
            type="button"
            onClick={() => navigateTo('pricing')}
            className="w-full text-left p-3.5 rounded-2xl bg-gradient-to-br from-[#3b47e6] via-[#5b3ff2] to-[#7c3aed] hover:brightness-110 transition-all shadow-md shadow-indigo-950/40 border border-white/15 cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="w-8 h-8 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                <Crown className="w-4 h-4 text-amber-300" />
              </span>
              <span className="text-[11px] font-mono tabular-nums text-indigo-100 font-semibold">
                {billing
                  ? billing.isPaidPlan
                    ? `Daily Files: ${billing.dailyFilesUsed}/${billing.dailyFilesLimit ?? 2}`
                    : `Monthly Files: ${billing.monthlyFilesUsed}/${billing.monthlyFilesLimit ?? 3}`
                  : `${profile.credits} credits`}
              </span>
            </div>
            <p className="mt-2.5 text-sm font-bold text-white leading-tight">
              {effectivePlanId === 'free' ? 'Upgrade Plan' : `${planLabel} Plan`}
            </p>
            <p className="mt-0.5 text-[11px] text-indigo-100/90 inline-flex items-center gap-1">
              <span>{effectivePlanId === 'free' ? 'Unlock higher token limits' : 'Manage subscription'}</span>
              <ArrowRight className="w-3 h-3" />
            </p>
          </button>

          <div className="flex items-center justify-between gap-2 px-1">
            <button
              type="button"
              onClick={() => navigateTo('settings')}
              className="min-w-0 text-left hover:opacity-90 cursor-pointer"
            >
              <p className="text-xs font-semibold text-white truncate">{profile.displayName}</p>
              <p className="text-[11px] text-blue-200/70 truncate">{profile.email}</p>
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              aria-label="Sign out"
              title="Sign out"
              className="p-2 text-blue-200/70 hover:text-white rounded-lg hover:bg-white/10 transition-colors shrink-0 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer Overlay (Deep Navy-Indigo Sidebar) */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileNavOpen(false)}
          />
          <div className="relative w-72 max-w-[85vw] bg-gradient-to-b from-[#071538] via-[#0c1f52] to-[#06112e] text-white h-full flex flex-col border-r border-indigo-950/60 z-10">
            <div className="h-14 px-4 flex items-center justify-between border-b border-white/10">
              <BrandLogo variant="dark" size="sm" />
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation"
                className="p-2 text-blue-100 hover:text-white rounded-lg hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {[...primarySidebarItems, ...utilitySidebarItems].map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={`drawer-${item.id}`}
                    type="button"
                    onClick={item.onClick}
                    className={`w-full min-h-[44px] px-3.5 py-2.5 text-sm font-medium rounded-xl flex items-center gap-3 cursor-pointer ${
                      item.isActive
                        ? 'bg-gradient-to-r from-blue-600 to-indigo-500 text-white shadow-sm'
                        : 'text-blue-100/85 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-white/10 space-y-3 bg-[#050f29]/70">
              <div className="text-xs text-blue-200 flex items-center justify-between">
                <span>Available Credits</span>
                <span className="font-mono font-bold tabular-nums text-white">
                  {profile.credits}
                </span>
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-white/10">
                <span className="text-xs text-blue-200/80 truncate pr-2">{profile.email}</span>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="text-xs font-semibold text-rose-300 hover:underline whitespace-nowrap cursor-pointer"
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
        {/* Clean White Top Header with Live Project Search */}
        <header className="sticky top-0 z-30 h-14 lg:h-16 bg-white/95 backdrop-blur-xs border-b border-indigo-100 px-4 sm:px-8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-indigo-700 rounded-lg cursor-pointer shrink-0"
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
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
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
                className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-[#f4f7fe] border border-indigo-100 rounded-xl text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-indigo-500 focus:outline-none transition-colors"
              />
            </form>

            <p className="md:hidden text-sm font-bold text-slate-800 truncate">{breadcrumbTitle}</p>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3.5 shrink-0">
            <button
              type="button"
              onClick={() => navigateTo('settings')}
              className="hidden sm:inline-flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-indigo-50/70 transition-colors cursor-pointer"
              title="Account & Workspace Settings"
            >
              {firebaseUser.photoURL ? (
                <img
                  src={firebaseUser.photoURL}
                  alt={profile.displayName}
                  className="w-8 h-8 rounded-full object-cover border border-indigo-200 shrink-0"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span className="w-8 h-8 rounded-full bg-gradient-to-br from-blue-600 to-violet-600 text-white text-xs font-bold flex items-center justify-center shrink-0">
                  {initials}
                </span>
              )}
              <span className="text-left hidden md:block">
                <span className="block text-xs font-bold text-slate-900 leading-tight max-w-[140px] truncate">
                  {profile.displayName}
                </span>
                <span className="block text-[11px] font-mono tabular-nums text-indigo-700 leading-tight">
                  {profile.credits} credits · {planLabel}
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => openStartProject('clean')}
              className="min-h-[38px] px-3.5 py-2 text-xs sm:text-sm font-semibold text-white bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-700 hover:via-indigo-700 hover:to-violet-700 rounded-xl shadow-xs shadow-indigo-600/20 transition-all inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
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
            <div className="space-y-6">
              {/* Blue-Purple Welcome Hero Banner with AI Illustration */}
              <div className="relative rounded-2xl overflow-hidden bg-gradient-to-r from-[#1d39b8] via-[#3751e0] to-[#7c3aed] text-white shadow-lg shadow-indigo-900/15">
                <div className="grid grid-cols-1 lg:grid-cols-12 items-center">
                  <div className="lg:col-span-7 p-6 sm:p-8 relative z-10">
                    <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight leading-tight">
                      Welcome back, {firstName}!
                    </h1>
                    <p className="mt-2 text-sm sm:text-base text-blue-100 max-w-lg leading-relaxed">
                      Clean your data, analyze it with AI, and export verified spreadsheets and reports in minutes.
                    </p>
                    <div className="mt-5 flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => openStartProject('clean')}
                        className="min-h-[42px] px-5 py-2.5 text-xs sm:text-sm font-bold text-indigo-700 bg-white hover:bg-blue-50 rounded-xl shadow-sm transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                      >
                        <span>Start Project</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => navigateTo('sandbox')}
                        className="min-h-[42px] px-4 py-2.5 text-xs sm:text-sm font-semibold text-white bg-white/15 hover:bg-white/25 border border-white/25 rounded-xl transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                      >
                        <FlaskConical className="w-4 h-4 text-sky-200" />
                        <span>Free Test Mode</span>
                      </button>
                    </div>
                  </div>

                  <div className="hidden lg:block lg:col-span-5 h-full relative min-h-[210px]">
                    {!heroImgError ? (
                      <img
                        src={dashboardHeroImg}
                        alt="Data clean AI Analytics Assistant"
                        onError={() => setHeroImgError(true)}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover object-right max-h-[235px]"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center p-8">
                        <Sparkles className="w-16 h-16 text-sky-200/80" />
                      </div>
                    )}
                    <div
                      aria-hidden="true"
                      className="absolute inset-y-0 left-0 w-16 bg-gradient-to-r from-[#3a4fe0] to-transparent pointer-events-none"
                    />
                  </div>
                </div>
              </div>

              {/* Dedicated 4-Workflow Start Project Launchpad */}
              <div className="bg-white border border-indigo-100 rounded-2xl p-5 shadow-2xs space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm sm:text-base font-bold text-slate-900">
                      Start Project — Choose an AI Workflow
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Each workflow opens its dedicated workspace with preview, editing, and manual export.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openStartProject('clean')}
                    className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>All Workflows</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {WORKFLOW_OPTIONS.map((wf) => {
                    const Icon =
                      wf.id === 'entry'
                        ? FileText
                        : wf.id === 'analyst'
                          ? BarChart3
                          : wf.id === 'clean_analyst'
                            ? Layers
                            : FileSpreadsheet;
                    return (
                      <button
                        key={wf.id}
                        type="button"
                        onClick={() => openStartProject(wf.id)}
                        className="p-4 rounded-xl border border-indigo-100 hover:border-indigo-400 hover:bg-indigo-50/40 bg-slate-50/40 text-left transition-all flex flex-col justify-between gap-3 group cursor-pointer"
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`w-9 h-9 rounded-xl flex items-center justify-center ${wf.accentBg} ${wf.accentText}`}
                            >
                              <Icon className="w-4 h-4" />
                            </span>
                            <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-indigo-600 transition-colors" />
                          </div>
                          <p className="mt-3 text-sm font-bold text-slate-900">{wf.title}</p>
                          <p className="mt-1 text-xs text-slate-500 leading-relaxed">
                            {wf.tagline}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Zero-Credit Warning Banner */}
              {profile.credits === 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <AlertCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                    <div className="text-sm text-amber-900">
                      <p className="font-semibold">You have 0 project credits available</p>
                      <p className="mt-0.5 text-amber-800">
                        Existing projects remain fully accessible for editing and export. Invite a colleague for +2 free credits or view Premium Plans.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => navigateTo('referrals')}
                      className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap cursor-pointer"
                    >
                      Refer &amp; Earn +2
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateTo('pricing')}
                      className="px-3.5 py-2 text-xs font-semibold text-amber-900 bg-white border border-amber-300 hover:bg-amber-100 rounded-lg whitespace-nowrap cursor-pointer"
                    >
                      View Plans
                    </button>
                  </div>
                </div>
              )}

              {/* 4 KPI Stat Cards */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-indigo-100 rounded-2xl p-5 shadow-2xs">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                      <FolderKanban className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-500">Total Projects</p>
                      <p className="text-2xl font-extrabold font-mono tabular-nums text-slate-900">
                        {projects.length}
                      </p>
                    </div>
                  </div>
                  <p className="mt-2 text-[11px] text-slate-500 tabular-nums">
                    {profile.totalProjectsCreated} created lifetime
                  </p>
                </div>

                <div className="bg-white border border-indigo-100 rounded-2xl p-5 shadow-2xs">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                      <CheckCircle2 className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-500">Completed</p>
                      <p className="text-2xl font-extrabold font-mono tabular-nums text-slate-900">
                        {completedProjectsCount}
                      </p>
                    </div>
                  </div>
                  <p className="mt-2 text-[11px] text-emerald-700 font-medium tabular-nums">
                    {projects.length > 0
                      ? `${Math.round((completedProjectsCount / projects.length) * 100)}% completion rate`
                      : 'Ready for first project'}
                  </p>
                </div>

                <div className="bg-white border border-indigo-100 rounded-2xl p-5 shadow-2xs">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-violet-50 text-violet-600 flex items-center justify-center shrink-0">
                      <Sparkles className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-500">Data Cleaned</p>
                      <p className="text-2xl font-extrabold font-mono tabular-nums text-slate-900">
                        {totalCleanedRows.toLocaleString()}
                      </p>
                    </div>
                  </div>
                  <p className="mt-2 text-[11px] text-indigo-700 font-medium tabular-nums">
                    {totalIssuesFixed.toLocaleString()} issues fixed
                  </p>
                </div>

                <div className="bg-white border border-indigo-100 rounded-2xl p-5 shadow-2xs">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-500 flex items-center justify-center shrink-0">
                      <Star className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-500">Available Credits</p>
                      <p
                        className={`text-2xl font-extrabold font-mono tabular-nums ${
                          profile.credits === 0 ? 'text-amber-700' : 'text-indigo-700'
                        }`}
                      >
                        {profile.credits}
                      </p>
                    </div>
                  </div>
                  <p className="mt-2 text-[11px] text-slate-500 tabular-nums">
                    {planLabel} plan · +{profile.referralCount * 2} referral bonus
                  </p>
                </div>
              </div>

              {/* Live SaaS Subscription, Token Limits, Daily File Counter & Usage History */}
              <UserUsagePanel
                billing={billing}
                loading={loadingBilling}
                onRefresh={() => void refreshBillingSnapshot()}
                onManageSubscription={() => navigateTo('pricing')}
              />

              {/* Project Overview Chart + Recent Activity */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                {/* Project Overview SVG Chart (Real Firestore Project Data) */}
                <div className="lg:col-span-7 bg-white border border-indigo-100 rounded-2xl p-5 sm:p-6 shadow-2xs flex flex-col justify-between">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div>
                      <h2 className="text-base font-bold text-slate-900">Project Overview</h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Source rows vs. cleaned rows across your latest projects
                      </p>
                    </div>
                    <div className="flex items-center gap-4 text-xs font-medium text-slate-600">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-blue-600" />
                        <span>Source Rows</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-violet-600" />
                        <span>Cleaned Data</span>
                      </span>
                    </div>
                  </div>

                  {overviewChartPoints.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center py-10 text-center">
                      <BarChart3 className="w-9 h-9 text-indigo-300" />
                      <p className="mt-3 text-sm font-bold text-slate-900">
                        Your project activity chart will appear here
                      </p>
                      <p className="mt-1 text-xs text-slate-500 max-w-sm">
                        Upload your first CSV, Excel, or document dataset to visualize cleaned row trends in real time.
                      </p>
                      <button
                        type="button"
                        onClick={() => setShowNewProjectModal(true)}
                        className="mt-4 min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 rounded-xl cursor-pointer"
                      >
                        Upload First Dataset (-1 Credit)
                      </button>
                    </div>
                  ) : (
                    <div className="mt-4">
                      <svg
                        viewBox="0 0 420 160"
                        className="w-full h-48"
                        role="img"
                        aria-label="Project overview row count trend chart"
                      >
                        <defs>
                          <linearGradient id="overviewAreaBlue" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.22" />
                            <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.01" />
                          </linearGradient>
                        </defs>

                        {[28, 62, 95, 128].map((y) => (
                          <line
                            key={y}
                            x1="20"
                            y1={y}
                            x2="400"
                            y2={y}
                            stroke="#e2e8f0"
                            strokeDasharray="3 3"
                          />
                        ))}

                        {overviewChartPoints.length > 1 && (
                          <>
                            <polygon
                              points={`${overviewChartPoints[0].x},128 ${overviewChartPoints
                                .map((pt) => `${pt.x},${pt.rawY}`)
                                .join(' ')} ${overviewChartPoints[overviewChartPoints.length - 1].x},128`}
                              fill="url(#overviewAreaBlue)"
                            />
                            <polyline
                              fill="none"
                              stroke="#2563eb"
                              strokeWidth="2.5"
                              strokeLinejoin="round"
                              strokeLinecap="round"
                              points={overviewChartPoints.map((pt) => `${pt.x},${pt.rawY}`).join(' ')}
                            />
                            <polyline
                              fill="none"
                              stroke="#7c3aed"
                              strokeWidth="2.5"
                              strokeLinejoin="round"
                              strokeLinecap="round"
                              points={overviewChartPoints
                                .map((pt) => `${pt.x},${pt.cleanY}`)
                                .join(' ')}
                            />
                          </>
                        )}

                        {overviewChartPoints.map((pt) => (
                          <g key={pt.id}>
                            <circle
                              cx={pt.x}
                              cy={pt.rawY}
                              r="4"
                              fill="#ffffff"
                              stroke="#2563eb"
                              strokeWidth="2.2"
                            >
                              <title>{`${pt.name}: ${pt.rawRows} source rows`}</title>
                            </circle>
                            <circle
                              cx={pt.x}
                              cy={pt.cleanY}
                              r="4"
                              fill="#ffffff"
                              stroke="#7c3aed"
                              strokeWidth="2.2"
                            >
                              <title>{`${pt.name}: ${pt.cleanedRows} cleaned rows`}</title>
                            </circle>
                            <text
                              x={pt.x}
                              y="148"
                              textAnchor="middle"
                              fontSize="10"
                              fill="#64748b"
                            >
                              {pt.shortLabel}
                            </text>
                          </g>
                        ))}
                      </svg>
                    </div>
                  )}
                </div>

                {/* Recent Activity Panel */}
                <div className="lg:col-span-5 bg-white border border-indigo-100 rounded-2xl shadow-2xs overflow-hidden flex flex-col">
                  <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
                    <h2 className="text-base font-bold text-slate-900">Recent Activity</h2>
                    <button
                      type="button"
                      onClick={() => navigateTo('projects')}
                      className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>View All</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {!projectsLoaded ? (
                    <div className="divide-y divide-slate-100" aria-busy="true" aria-label="Loading activity">
                      {[0, 1, 2].map((idx) => (
                        <div key={idx} className="px-5 py-3.5 flex items-center gap-3 animate-pulse">
                          <div className="w-9 h-9 rounded-xl bg-indigo-50 shrink-0" />
                          <div className="space-y-2 flex-1">
                            <div className="h-3.5 bg-slate-200 rounded w-3/4" />
                            <div className="h-2.5 bg-slate-100 rounded w-1/3" />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : recentDashboardProjects.length === 0 ? (
                    <div className="flex-1 px-6 py-10 flex flex-col items-center justify-center text-center">
                      <p className="text-sm font-semibold text-slate-900">No recent activity yet</p>
                      <p className="mt-1 text-xs text-slate-500 max-w-xs">
                        Create a project or run a file cleaning session to see updates here.
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 flex-1">
                      {recentDashboardProjects.map((proj) => {
                        const isCompleted = proj.status === 'completed';
                        return (
                          <button
                            key={proj.id}
                            type="button"
                            onClick={() => openProjectWorkspace(proj.id)}
                            className="w-full px-5 py-3.5 hover:bg-indigo-50/40 transition-colors flex items-center justify-between gap-3 text-left cursor-pointer"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div
                                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                                  isCompleted
                                    ? 'bg-emerald-50 text-emerald-600'
                                    : proj.mode === 'clean'
                                      ? 'bg-blue-50 text-blue-600'
                                      : 'bg-violet-50 text-violet-600'
                                }`}
                              >
                                {isCompleted ? (
                                  <CheckCircle2 className="w-4 h-4" />
                                ) : proj.mode === 'clean' ? (
                                  <FileSpreadsheet className="w-4 h-4" />
                                ) : (
                                  <FileText className="w-4 h-4" />
                                )}
                              </div>
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-slate-900 truncate">
                                  {proj.name}
                                </p>
                                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                                  {formatRelativeTime(proj.updatedAt)} · {proj.cleanedRowCount} rows
                                </p>
                              </div>
                            </div>
                            <span
                              className={`text-xs font-semibold shrink-0 ${
                                isCompleted
                                  ? 'text-emerald-700'
                                  : proj.status === 'archived'
                                    ? 'text-slate-500'
                                    : 'text-indigo-700'
                              }`}
                            >
                              {isCompleted ? 'Done' : proj.status === 'archived' ? 'Archived' : 'Active'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Quick Actions 4-Card Row */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <button
                  type="button"
                  onClick={() => setShowNewProjectModal(true)}
                  className="bg-white border border-indigo-100 hover:border-blue-300 hover:shadow-sm rounded-2xl p-4 text-left transition-all flex items-center justify-between gap-3 cursor-pointer"
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <span className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                      <UploadCloud className="w-5 h-5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-bold text-slate-900 truncate">Upload File</span>
                      <span className="block text-xs text-slate-500 truncate">Excel, CSV, PDF</span>
                    </span>
                  </span>
                  <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={openQuickCleaner}
                  className="bg-white border border-indigo-100 hover:border-violet-300 hover:shadow-sm rounded-2xl p-4 text-left transition-all flex items-center justify-between gap-3 cursor-pointer"
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <span className="w-10 h-10 rounded-xl bg-violet-50 text-violet-600 flex items-center justify-center shrink-0">
                      <Wand2 className="w-5 h-5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-bold text-slate-900 truncate">Clear Data</span>
                      <span className="block text-xs text-slate-500 truncate">AI Cleaning</span>
                    </span>
                  </span>
                  <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={() => navigateTo('statistics')}
                  className="bg-white border border-indigo-100 hover:border-emerald-300 hover:shadow-sm rounded-2xl p-4 text-left transition-all flex items-center justify-between gap-3 cursor-pointer"
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <span className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                      <BarChart3 className="w-5 h-5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-bold text-slate-900 truncate">View Reports</span>
                      <span className="block text-xs text-slate-500 truncate">Charts &amp; Insights</span>
                    </span>
                  </span>
                  <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={() => navigateTo('exports')}
                  className="bg-white border border-indigo-100 hover:border-amber-300 hover:shadow-sm rounded-2xl p-4 text-left transition-all flex items-center justify-between gap-3 cursor-pointer"
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <span className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                      <Download className="w-5 h-5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-bold text-slate-900 truncate">Export Data</span>
                      <span className="block text-xs text-slate-500 truncate">XLSX, CSV, PDF</span>
                    </span>
                  </span>
                  <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
              </div>
            </div>
          )}

          {/* ==================== MY PROJECTS VIEW ==================== */}
          {activeView === 'projects' && (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-600 to-violet-600 text-white flex items-center justify-center shadow-sm shrink-0 mt-0.5">
                    <FolderKanban className="w-5 h-5" />
                  </div>
                  <div>
                    <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
                      My Projects
                    </h1>
                    <p className="mt-0.5 text-sm text-slate-600">
                      Manage your uploaded files, AI data cleaning sessions, and completed exports.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowNewProjectModal(true)}
                  className="self-start sm:self-auto min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 rounded-xl shadow-xs inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>New Project (-1 Credit)</span>
                </button>
              </div>

              {/* Filter & Sort Bar */}
              <div className="bg-white border border-indigo-100 rounded-2xl p-4 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setModeFilter('all');
                      setStatusFilter('all');
                    }}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap cursor-pointer ${
                      modeFilter === 'all' && statusFilter === 'all'
                        ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-xs'
                        : 'bg-indigo-50/70 text-slate-700 hover:bg-indigo-100'
                    }`}
                  >
                    All ({projects.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setModeFilter('clean');
                      setStatusFilter('all');
                    }}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap cursor-pointer ${
                      modeFilter === 'clean' && statusFilter === 'all'
                        ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-xs'
                        : 'bg-indigo-50/70 text-slate-700 hover:bg-indigo-100'
                    }`}
                  >
                    Excel / CSV ({cleanModeProjectsCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setModeFilter('extract');
                      setStatusFilter('all');
                    }}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap cursor-pointer ${
                      modeFilter === 'extract' && statusFilter === 'all'
                        ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-xs'
                        : 'bg-indigo-50/70 text-slate-700 hover:bg-indigo-100'
                    }`}
                  >
                    PDF / Docs ({extractModeProjectsCount})
                  </button>
                  {(['active', 'completed', 'archived'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => {
                        setModeFilter('all');
                        setStatusFilter(st);
                      }}
                      className={`px-3.5 py-1.5 text-xs font-semibold rounded-xl transition-colors capitalize whitespace-nowrap cursor-pointer ${
                        statusFilter === st
                          ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-xs'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {st === 'active' ? 'Processing' : st}
                    </button>
                  ))}
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={projectSearch}
                      onChange={(e) => setProjectSearch(e.target.value)}
                      placeholder="Search projects..."
                      className="w-full sm:w-52 pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:bg-white focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                  <select
                    aria-label="Sort projects"
                    value={projectSort}
                    onChange={(e) => setProjectSort(e.target.value as 'updated' | 'created' | 'name')}
                    className="px-3 py-2 text-xs font-medium bg-slate-50 border border-slate-200 rounded-xl text-slate-700 focus:bg-white focus:border-indigo-600 focus:outline-none cursor-pointer"
                  >
                    <option value="updated">Sort: Recently Updated</option>
                    <option value="created">Sort: Newest First</option>
                    <option value="name">Sort: Name A–Z</option>
                  </select>
                </div>
              </div>

              {/* Modern 2-Column Project Cards Grid */}
              {!projectsLoaded ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4" aria-busy="true">
                  {[0, 1, 2, 3].map((skeletonIdx) => (
                    <div
                      key={skeletonIdx}
                      className="bg-white border border-indigo-100 rounded-2xl p-5 space-y-4 animate-pulse"
                    >
                      <div className="flex items-center gap-3.5">
                        <div className="w-12 h-12 rounded-xl bg-indigo-50 shrink-0" />
                        <div className="space-y-2 flex-1">
                          <div className="h-4 bg-slate-200 rounded w-2/3" />
                          <div className="h-3 bg-slate-100 rounded w-1/2" />
                        </div>
                      </div>
                      <div className="h-9 bg-slate-100 rounded-xl w-full" />
                    </div>
                  ))}
                </div>
              ) : filteredProjects.length === 0 ? (
                <div className="bg-white border border-indigo-100 rounded-2xl px-6 py-14 text-center shadow-2xs">
                  <p className="text-base font-bold text-slate-900">
                    {projects.length === 0
                      ? 'No projects created yet'
                      : 'No projects match your current search or filter'}
                  </p>
                  <p className="mt-1.5 text-sm text-slate-500 max-w-md mx-auto">
                    {projects.length === 0
                      ? 'Create an AI Data Cleaning or AI Data Entry project to start organizing your datasets.'
                      : 'Try clearing the search query or switching the filter tabs above.'}
                  </p>
                  {projects.length === 0 && (
                    <button
                      type="button"
                      onClick={() => setShowNewProjectModal(true)}
                      className="mt-5 min-h-[42px] px-4 py-2 text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 rounded-xl inline-flex items-center gap-2 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Create First Project</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {filteredProjects.map((proj) => {
                    const wfKind = resolveProjectWorkflow(proj);
                    const wfMeta = getWorkflowMeta(wfKind);
                    const isCompleted = proj.status === 'completed';
                    const isArchived = proj.status === 'archived';
                    const WfIcon =
                      wfKind === 'entry'
                        ? FileText
                        : wfKind === 'analyst'
                          ? BarChart3
                          : wfKind === 'clean_analyst'
                            ? Layers
                            : FileSpreadsheet;

                    return (
                      <div
                        key={proj.id}
                        className="bg-white border border-indigo-100 hover:border-indigo-300 rounded-2xl p-5 shadow-2xs hover:shadow-md transition-all flex flex-col justify-between gap-4"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-3.5 min-w-0">
                            <div
                              className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 border ${wfMeta.accentBg} ${wfMeta.accentText} ${wfMeta.accentBorder}`}
                            >
                              <WfIcon className="w-6 h-6" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <h2 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                                  {proj.name}
                                </h2>
                                <span
                                  className={`px-2 py-0.5 text-[10px] font-bold rounded-md border ${wfMeta.accentBg} ${wfMeta.accentText} ${wfMeta.accentBorder}`}
                                >
                                  {wfMeta.shortLabel}
                                </span>
                              </div>
                              <p className="mt-1 text-xs text-slate-600 font-mono tabular-nums">
                                Rows: {proj.cleanedRowCount.toLocaleString()} · Fixes:{' '}
                                {proj.issuesFixedCount.toLocaleString()}
                              </p>
                              <p className="mt-0.5 text-[11px] text-slate-400 font-mono tabular-nums">
                                Created {formatShortDate(proj.createdAt)} · Updated{' '}
                                {formatRelativeTime(proj.updatedAt)}
                              </p>
                            </div>
                          </div>

                          <span
                            className={`text-xs font-semibold shrink-0 ${
                              isCompleted
                                ? 'text-emerald-700'
                                : isArchived
                                  ? 'text-slate-500'
                                  : 'text-blue-700'
                            }`}
                          >
                            {isCompleted ? 'Completed' : isArchived ? 'Archived' : 'Active'}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => openProjectWorkspace(proj.id)}
                            className="flex-1 min-h-[38px] px-3.5 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 rounded-xl whitespace-nowrap cursor-pointer"
                          >
                            Open Workspace
                          </button>

                          {!isArchived && (
                            <button
                              type="button"
                              onClick={() => {
                                setRenamingProject(proj);
                                setRenameDraft(proj.name);
                              }}
                              title="Rename project"
                              className="min-h-[38px] px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>Rename</span>
                            </button>
                          )}

                          {(isCompleted || isArchived) && (
                            <button
                              type="button"
                              disabled={reopeningProjectId === proj.id}
                              onClick={() => void handleReopenProject(proj)}
                              className="min-h-[38px] px-3 py-2 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-xl inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                            >
                              {reopeningProjectId === proj.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <RotateCcw className="w-3.5 h-3.5" />
                              )}
                              <span>Reopen</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setDeletingProject(proj)}
                            title="Delete project"
                            aria-label={`Delete ${proj.name}`}
                            className="min-h-[38px] px-2.5 py-2 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 rounded-xl inline-flex items-center justify-center cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ==================== CLEAR DATA / WORKSPACE VIEW ==================== */}
          {activeView === 'workspace' &&
            (selectedProject ? (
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
            ) : !projectsLoaded ? (
              <div className="bg-white border border-indigo-100 rounded-2xl p-10 text-center space-y-3">
                <Loader2 className="w-6 h-6 text-indigo-600 animate-spin mx-auto" />
                <p className="text-sm font-semibold text-slate-900">Loading Clear Data workspace...</p>
                <p className="text-xs text-slate-500">
                  Syncing project data from Cloud Firestore.
                </p>
              </div>
            ) : (
              /* Clear Data Quick-Start Hub when user has no active project yet */
              <div className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-600 to-violet-600 text-white flex items-center justify-center shadow-sm shrink-0 mt-0.5">
                      <Wand2 className="w-5 h-5" />
                    </div>
                    <div>
                      <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
                        Clear Data
                      </h1>
                      <p className="mt-0.5 text-sm text-slate-600">
                        Upload your spreadsheet or document, review duplicates &amp; missing values, and preview Before vs. After changes.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigateTo('sandbox')}
                    className="self-start sm:self-auto min-h-[40px] px-4 py-2 text-xs font-semibold text-indigo-700 bg-white border border-indigo-200 hover:bg-indigo-50 rounded-xl inline-flex items-center gap-2 cursor-pointer"
                  >
                    <FlaskConical className="w-4 h-4" />
                    <span>Try Free Test Mode (0 Credits)</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                  {/* Upload Dropzone Card */}
                  <div className="lg:col-span-7 bg-white border-2 border-dashed border-indigo-200 rounded-2xl p-8 flex flex-col items-center justify-center text-center shadow-2xs">
                    <div className="w-14 h-14 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                      <UploadCloud className="w-7 h-7" />
                    </div>
                    <h2 className="mt-4 text-lg font-bold text-slate-900">
                      Upload a file to start cleaning
                    </h2>
                    <p className="mt-1 text-xs sm:text-sm text-slate-500 max-w-md">
                      Supports Excel (.xlsx, .xls), CSV (.csv), PDF (.pdf), Word (.docx), JSON, and TXT files.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowNewProjectModal(true)}
                      className="mt-5 min-h-[44px] px-6 py-2.5 text-sm font-semibold text-white bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 rounded-xl shadow-md shadow-indigo-600/20 inline-flex items-center gap-2 cursor-pointer"
                    >
                      <UploadCloud className="w-4 h-4" />
                      <span>Choose File &amp; Create Project (-1 Credit)</span>
                    </button>
                  </div>

                  {/* Cleaning Capabilities Checklist Card */}
                  <div className="lg:col-span-5 bg-white border border-indigo-100 rounded-2xl p-6 shadow-2xs flex flex-col justify-between">
                    <div>
                      <h2 className="text-base font-bold text-slate-900">Cleaning Tools Included</h2>
                      <p className="mt-1 text-xs text-slate-500">
                        Available inside every Clear Data project workspace with full Undo/Redo
                      </p>
                      <ul className="mt-4 space-y-2.5 text-sm text-slate-700">
                        {[
                          'Remove Duplicates (review side-by-side)',
                          'Fix Missing Data (never invents unknown facts)',
                          'Standardize Names, Addresses & PIN Codes',
                          'Highlight Every Changed Cell (Before / After)',
                          'Apply Changes, Undo & Redo Controls',
                          'Export Cleaned Excel, CSV & PDF Reports',
                        ].map((tool) => (
                          <li key={tool} className="flex items-start gap-2.5">
                            <CheckCircle2 className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                            <span>{tool}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowNewProjectModal(true)}
                      className="mt-6 w-full min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-xl inline-flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Sparkles className="w-4 h-4" />
                      <span>Start Cleaning</span>
                    </button>
                  </div>
                </div>
              </div>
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
            <ReferralsView user={profile} earnedReferrals={earnedReferrals} />
          )}

          {/* ==================== PRICING VIEW ==================== */}
          {activeView === 'pricing' && (
            <PricingView
              user={profile}
              billing={billing}
              onBillingUpdated={refreshBillingSnapshot}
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
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-14 bg-white/95 backdrop-blur-xs border-t border-blue-100 px-1 grid grid-cols-5 items-center"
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
