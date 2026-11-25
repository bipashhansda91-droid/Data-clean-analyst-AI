import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  Bot,
  Check,
  CheckCircle2,
  Database,
  Download,
  FileSpreadsheet,
  Headphones,
  ImagePlus,
  Languages,
  Loader2,
  Lock,
  MessageSquare,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import {
  clearUserSupportHistory,
  createSupportTicket,
  saveSupportMessage,
} from '../services/firestoreService';
import {
  parseFlowchart,
  parseSteps,
  parseSuggestedActions,
  prepareScreenshotForSupport,
  sendSupportChatMessage,
  SUPPORT_UI_COPY,
  type PreparedScreenshot,
  type SupportActiveDataset,
  type SupportAppContext,
} from '../services/supportService';
import { downloadExportByFormat } from '../services/exportService';
import { formatFileSize, uploadAndParseFile } from '../services/fileService';
import { isRetryableApiError } from '../utils/apiError';
import { parseTabularTextPreview } from '../utils/dataQuality';
import {
  answerDatasetQuestion,
  type ChartSeriesResult,
} from '../utils/dataAnalytics';
import { AnalyticsChartCard } from './AnalyticsChartCard';
import { SupportFlowchart } from './SupportFlowchart';
import aiCompanionImg from '../assets/images/ai_chat_companion_1795284467370.jpg';
import type {
  SupportCleaningProposal,
  SupportLanguage,
  SupportMessageRecord,
  SupportSuggestedAction,
  SupportTicket,
  UserProfile,
} from '../types';

interface SupportChatbotProps {
  user: UserProfile;
  appContext: SupportAppContext;
  variant: 'page' | 'drawer';
  initialTab?: 'chat' | 'tickets';
  onClose?: () => void;
  onNavigate: (target: 'dashboard' | 'referrals' | 'pricing') => void;
  initialPrompt?: string;
  onConsumedInitialPrompt?: () => void;
  activeDataset?: SupportActiveDataset | null;
  onApplyCleaningProposal?: (proposal: SupportCleaningProposal) => Promise<void>;
  onUndoWorkspace?: () => void;
}

function formatMessageTime(ts: SupportMessageRecord['createdAt']): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  return ts.toDate().toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatTicketDate(ts: SupportTicket['createdAt']): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  return ts.toDate().toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SupportChatbot({
  user,
  appContext,
  variant,
  initialTab = 'chat',
  onClose,
  onNavigate,
  initialPrompt,
  onConsumedInitialPrompt,
  activeDataset,
  onApplyCleaningProposal,
  onUndoWorkspace,
}: SupportChatbotProps) {
  const [language, setLanguage] = useState<SupportLanguage>('en');
  const [activeTab, setActiveTab] = useState<'chat' | 'tickets'>(initialTab);
  const [companionImgError, setCompanionImgError] = useState(false);
  const [messages, setMessages] = useState<SupportMessageRecord[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [inputText, setInputText] = useState('');
  const [screenshot, setScreenshot] = useState<PreparedScreenshot | null>(null);
  const [isDraggingImg, setIsDraggingImg] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [retryStatusText, setRetryStatusText] = useState<string | null>(null);
  const [isClearing, setIsClearing] = useState(false);
  const [completedSteps, setCompletedSteps] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
    retryable?: boolean;
  } | null>(null);

  // Live cleaning proposals returned by action-capable AI chatbot (stored in local state, not Firestore schema)
  const [proposalsByMsgId, setProposalsByMsgId] = useState<
    Record<
      string,
      {
        proposal: SupportCleaningProposal;
        beforeColumns: string[];
        beforeRows: Record<string, string>[];
        applied: boolean;
      }
    >
  >({});
  const [applyingProposalMsgId, setApplyingProposalMsgId] = useState<string | null>(null);
  const [downloadingProposalKey, setDownloadingProposalKey] = useState<string | null>(null);
  const [proposalCompareMode, setProposalCompareMode] = useState<Record<string, 'after' | 'diff'>>({});

  // Direct Excel/CSV dataset attached inside AI Chat & inline computed analytics charts/highlights
  const [uploadedChatDataset, setUploadedChatDataset] = useState<SupportActiveDataset | null>(null);
  const [isUploadingDataset, setIsUploadingDataset] = useState(false);
  const [analyticsByMsgId, setAnalyticsByMsgId] = useState<
    Record<
      string,
      {
        chart?: ChartSeriesResult | null;
        highlights?: Array<{ label: string; value: string }>;
      }
    >
  >({});

  // Contact Admin modal state
  const [showAdminForm, setShowAdminForm] = useState(false);
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketDesc, setTicketDesc] = useState('');
  const [ticketErrorContext, setTicketErrorContext] = useState('');
  const [isSubmittingTicket, setIsSubmittingTicket] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const datasetFileInputRef = useRef<HTMLInputElement>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const sendLockRef = useRef(false);
  const lastSubmissionRef = useRef<{ key: string; at: number } | null>(null);
  const lastFailedRequestRef = useRef<{
    text: string;
    screenshot: PreparedScreenshot | null;
    userMsgSaved: boolean;
  } | null>(null);
  const ticketLockRef = useRef(false);
  const applyLockRef = useRef(false);
  const clearLockRef = useRef(false);
  const proposalDownloadLockRef = useRef(false);

  const copy = SUPPORT_UI_COPY[language];
  const effectiveDataset = uploadedChatDataset || activeDataset || null;
  const hasActiveCleanableDataset = Boolean(
    effectiveDataset && !effectiveDataset.isArchived && effectiveDataset.rows.length > 0
  );
  const isWorkspaceConnected = Boolean(
    !uploadedChatDataset && activeDataset && !activeDataset.isArchived && activeDataset.rows.length > 0
  );

  // Real-time private listener for per-user support chat history
  useEffect(() => {
    if (!auth.currentUser) return;
    const messagesRef = collection(db, 'users', user.uid, 'supportMessages');
    const unsubMessages = onSnapshot(
      messagesRef,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as SupportMessageRecord);
        list.sort((a, b) => {
          const at = a.createdAt?.toMillis?.() ?? Date.now();
          const bt = b.createdAt?.toMillis?.() ?? Date.now();
          return at - bt;
        });
        setMessages(list);
      },
      (err) => {
        if (!auth.currentUser) return;
        try {
          handleFirestoreError(err, OperationType.LIST, `users/${user.uid}/supportMessages`);
        } catch (wrapped) {
          setNotice({
            type: 'error',
            text:
              wrapped instanceof Error
                ? 'Unable to sync conversation history right now.'
                : 'Conversation history sync error.',
          });
        }
      }
    );

    const ticketsQuery = query(
      collection(db, 'supportTickets'),
      where('ownerId', '==', user.uid)
    );
    const unsubTickets = onSnapshot(
      ticketsQuery,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as SupportTicket);
        list.sort((a, b) => {
          const at = a.createdAt?.toMillis?.() ?? Date.now();
          const bt = b.createdAt?.toMillis?.() ?? Date.now();
          return bt - at;
        });
        setTickets(list);
      },
      (err) => {
        if (!auth.currentUser) return;
        try {
          handleFirestoreError(err, OperationType.LIST, 'supportTickets');
        } catch {
          // Non-fatal
        }
      }
    );

    return () => {
      unsubMessages();
      unsubTickets();
    };
  }, [user.uid]);

  // Auto-scroll chat to newest message
  useEffect(() => {
    if (activeTab === 'chat') {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, isSending, activeTab]);

  // Sync tab when parent switches between AI Chat and Help & Support
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Pre-fill prompt if launched directly from an error banner
  useEffect(() => {
    if (initialPrompt && initialPrompt.trim()) {
      setInputText(initialPrompt.trim());
      setActiveTab('chat');
      onConsumedInitialPrompt?.();
    }
  }, [initialPrompt, onConsumedInitialPrompt]);

  const latestDetectedError = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].detectedError) return messages[i].detectedError;
    }
    return appContext.recentError || '';
  }, [messages, appContext.recentError]);

  const handleAttachScreenshot = async (file: File | undefined) => {
    if (!file) return;
    setNotice(null);
    try {
      const prepared = await prepareScreenshotForSupport(file);
      setScreenshot(prepared);
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not attach error screenshot.',
      });
    }
  };

  const handleAttachDatasetFile = async (file: File | undefined) => {
    if (!file || isUploadingDataset) return;
    setNotice(null);
    setIsUploadingDataset(true);
    try {
      const parsed = await uploadAndParseFile(file);
      let cols = parsed.columns || [];
      let rows = parsed.rows || [];
      if ((cols.length === 0 || rows.length === 0) && parsed.extractedText) {
        const fallback = parseTabularTextPreview(parsed.extractedText);
        if (fallback.columns.length > 0 && fallback.rows.length > 0) {
          cols = fallback.columns;
          rows = fallback.rows;
        }
      }
      if (cols.length === 0 || rows.length === 0) {
        throw new Error(
          `"${file.name}" did not contain structured rows and columns. Please upload a valid CSV or Excel (.xlsx/.xls) file.`
        );
      }
      setUploadedChatDataset({
        projectId: `chat-upload-${Date.now()}`,
        projectName: parsed.fileName || file.name,
        columns: cols,
        rows,
        isArchived: false,
      });
      setActiveTab('chat');
      setNotice({
        type: 'success',
        text: `Attached "${parsed.fileName || file.name}" (${rows.length} rows · ${cols.length} columns). Ask any question in English, हिन्दी, or বাংলা—no data will be modified without your approval.`,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not parse uploaded spreadsheet.',
      });
    } finally {
      setIsUploadingDataset(false);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          void handleAttachScreenshot(file);
          break;
        }
      }
    }
  };

  const handleSendMessage = async (
    overrideText?: string,
    retryContext?: { text: string; screenshot: PreparedScreenshot | null; skipUserSave: boolean }
  ) => {
    const isManualRetry = Boolean(retryContext);
    const textToSend = (
      retryContext
        ? retryContext.text
        : overrideText !== undefined
          ? overrideText
          : inputText
    ).trim();
    const attached = retryContext
      ? retryContext.screenshot
      : overrideText !== undefined
        ? null
        : screenshot;

    if (!textToSend && !attached) return;
    if (isSending || sendLockRef.current) return;

    // Prevent accidental duplicate command submissions within a short window (manual Retry Now bypasses cooldown)
    const submissionKey = `${textToSend.toLowerCase()}::${attached?.fileName || ''}`;
    const now = Date.now();
    if (
      !isManualRetry &&
      lastSubmissionRef.current &&
      lastSubmissionRef.current.key === submissionKey &&
      now - lastSubmissionRef.current.at < 2500
    ) {
      return;
    }

    sendLockRef.current = true;
    lastSubmissionRef.current = { key: submissionKey, at: now };
    lastFailedRequestRef.current = null;
    setNotice(null);
    setRetryStatusText(null);
    setIsSending(true);
    if (!isManualRetry && overrideText === undefined) {
      setInputText('');
      setScreenshot(null);
    }

    const displayUserText =
      textToSend ||
      (language === 'hi'
        ? `एरर स्क्रीनशॉट का विश्लेषण करें: ${attached?.fileName || 'screenshot'}`
        : language === 'bn'
          ? `এরর স্ক্রিনশট বিশ্লেষণ করুন: ${attached?.fileName || 'screenshot'}`
          : `Analyze uploaded error screenshot: ${attached?.fileName || 'screenshot'}`);

    const snapshotBeforeColumns = effectiveDataset ? [...effectiveDataset.columns] : [];
    const snapshotBeforeRows = effectiveDataset
      ? effectiveDataset.rows.map((r) => ({ ...r }))
      : [];

    let userMsgSaved = Boolean(retryContext?.skipUserSave);

    try {
      // 1. Save user message privately in Firestore conversation history (skip duplicate save on Retry Now)
      if (!userMsgSaved) {
        await saveSupportMessage(user.uid, {
          role: 'user',
          language,
          text: displayUserText,
          screenshotName: attached?.fileName || '',
          screenshotPreview: attached?.compactThumbnail || '',
        });
        userMsgSaved = true;
      }

      // 1b. Deterministic verified dataset Q&A & inline chart engine (never fabricates numbers or modifies data)
      if (hasActiveCleanableDataset && effectiveDataset && !attached) {
        const localAnswer = answerDatasetQuestion(
          displayUserText,
          effectiveDataset.columns,
          effectiveDataset.rows,
          language
        );
        if (localAnswer.answered) {
          const assistantMsgId = await saveSupportMessage(user.uid, {
            role: 'assistant',
            language,
            text: localAnswer.reply,
            detectedError: '',
            rootCause: '',
            severity: 'info',
            steps: [],
            flowchart: null,
            suggestedActions: [],
            needsAdminEscalation: false,
          });
          if (assistantMsgId && (localAnswer.chart || (localAnswer.highlights && localAnswer.highlights.length > 0))) {
            setAnalyticsByMsgId((prev) => ({
              ...prev,
              [assistantMsgId]: {
                chart: localAnswer.chart || null,
                highlights: localAnswer.highlights || [],
              },
            }));
          }
          return;
        }
      }

      // 2. Call server-side multimodal Gemini Support & Data-Cleaning API with automatic 503 retries
      const recentHistory = messages.slice(-8).map((m) => ({
        role: m.role,
        text: m.text,
      }));

      const aiResp = await sendSupportChatMessage(
        {
          message: displayUserText,
          language,
          history: recentHistory,
          screenshotBase64: attached?.fullBase64,
          screenshotMimeType: attached?.mimeType,
          appContext,
          activeDataset: effectiveDataset || null,
        },
        { onStatusUpdate: (statusText) => setRetryStatusText(statusText) }
      );

      // 3. Persist structured AI solution, flowchart, and suggested buttons to Firestore
      const assistantMsgId = await saveSupportMessage(user.uid, {
        role: 'assistant',
        language,
        text: aiResp.reply,
        detectedError: aiResp.detectedError,
        rootCause: aiResp.rootCause,
        severity: aiResp.severity,
        steps: aiResp.steps,
        flowchart: aiResp.flowchart,
        suggestedActions: aiResp.suggestedActions,
        needsAdminEscalation: aiResp.needsAdminEscalation,
      });

      if (aiResp.cleaningProposal && assistantMsgId) {
        setProposalsByMsgId((prev) => ({
          ...prev,
          [assistantMsgId]: {
            proposal: aiResp.cleaningProposal!,
            beforeColumns: snapshotBeforeColumns,
            beforeRows: snapshotBeforeRows,
            applied: false,
          },
        }));
      }
    } catch (err) {
      const retryable = isRetryableApiError(err);
      if (retryable) {
        lastFailedRequestRef.current = {
          text: displayUserText,
          screenshot: attached,
          userMsgSaved,
        };
      }
      // Restore composer input if user message wasn't saved yet so user never loses their prompt/screenshot
      if (!userMsgSaved && !isManualRetry && overrideText === undefined) {
        setInputText(textToSend);
        setScreenshot(attached);
      }
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to get an AI Support response.',
        retryable,
      });
    } finally {
      sendLockRef.current = false;
      setRetryStatusText(null);
      setIsSending(false);
    }
  };

  const handleApplyProposal = async (msgId: string) => {
    const entry = proposalsByMsgId[msgId];
    if (!entry || entry.applied || applyingProposalMsgId || applyLockRef.current) return;
    if (!onApplyCleaningProposal) {
      setNotice({
        type: 'error',
        text: 'Open a project workspace first to apply proposed changes directly.',
      });
      return;
    }
    applyLockRef.current = true;
    setApplyingProposalMsgId(msgId);
    setNotice(null);
    try {
      await onApplyCleaningProposal(entry.proposal);
      setProposalsByMsgId((prev) => ({
        ...prev,
        [msgId]: { ...entry, applied: true },
      }));
      setNotice({
        type: 'success',
        text: `Applied "${entry.proposal.command || entry.proposal.summary}" to your workspace (${entry.proposal.afterRows.length} rows). You can undo anytime.`,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not apply dataset changes.',
      });
    } finally {
      applyLockRef.current = false;
      setApplyingProposalMsgId(null);
    }
  };

  const handleDownloadProposal = async (
    msgId: string,
    proposal: SupportCleaningProposal,
    format: 'pdf' | 'xlsx' | 'csv' | 'json'
  ) => {
    if (proposalDownloadLockRef.current) return;
    proposalDownloadLockRef.current = true;
    const key = `${msgId}-${format}`;
    setDownloadingProposalKey(key);
    try {
      await downloadExportByFormat(format, {
        title: effectiveDataset?.projectName || 'DataClean-AI-Result',
        mode: 'clean',
        status: 'active',
        columns: proposal.afterColumns,
        rows: proposal.afterRows,
        rawRowCount: proposal.beforeRows.length,
        summary: proposal.summary || proposal.command,
        issuesFixedCount: proposal.cellsModified + proposal.duplicatesRemoved,
      });
      setNotice({
        type: 'success',
        text: `Downloaded cleaned preview as ${format.toUpperCase()}.`,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not download preview file.',
      });
    } finally {
      proposalDownloadLockRef.current = false;
      setDownloadingProposalKey(null);
    }
  };

  const openContactAdmin = (prefillError?: string) => {
    const errText = prefillError || latestDetectedError || '';
    setTicketErrorContext(errText);
    if (!ticketSubject.trim()) {
      setTicketSubject(
        errText ? `Help needed: ${errText.slice(0, 100)}` : 'Support request from DataClean AI'
      );
    }
    if (!ticketDesc.trim() && messages.length > 0) {
      const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
      if (lastUserMsg) {
        setTicketDesc(lastUserMsg.text.slice(0, 1000));
      }
    }
    setShowAdminForm(true);
  };

  const handleSuggestedAction = (action: SupportSuggestedAction) => {
    switch (action.actionType) {
      case 'navigate_dashboard':
        onNavigate('dashboard');
        onClose?.();
        return;
      case 'navigate_referrals':
        onNavigate('referrals');
        onClose?.();
        return;
      case 'navigate_pricing':
        onNavigate('pricing');
        onClose?.();
        return;
      case 'upload_screenshot':
        fileInputRef.current?.click();
        return;
      case 'contact_admin':
        openContactAdmin();
        return;
      case 'followup':
      default:
        void handleSendMessage(action.prompt || action.label);
    }
  };

  const handleClearHistory = async () => {
    if (messages.length === 0 || isClearing || clearLockRef.current) return;
    clearLockRef.current = true;
    setIsClearing(true);
    setNotice(null);
    try {
      await clearUserSupportHistory(
        user.uid,
        messages.map((m) => m.id)
      );
      setCompletedSteps({});
      setNotice({ type: 'success', text: 'Private support conversation history cleared.' });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not clear history.',
      });
    } finally {
      clearLockRef.current = false;
      setIsClearing(false);
    }
  };

  const handleSubmitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (ticketLockRef.current || isSubmittingTicket) return;
    ticketLockRef.current = true;
    setNotice(null);
    setIsSubmittingTicket(true);
    try {
      await createSupportTicket(user, {
        language,
        subject: ticketSubject,
        description: ticketDesc,
        errorContext: ticketErrorContext,
      });
      setShowAdminForm(false);
      setTicketSubject('');
      setTicketDesc('');
      setTicketErrorContext('');
      setActiveTab('tickets');
      setNotice({ type: 'success', text: copy.ticketSubmitted });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to submit support ticket.',
      });
    } finally {
      ticketLockRef.current = false;
      setIsSubmittingTicket(false);
    }
  };

  const isDrawer = variant === 'drawer';

  return (
    <div className={isDrawer ? 'flex flex-col h-full bg-white' : 'grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch'}>
    <div
      className={
        isDrawer
          ? 'flex flex-col h-full bg-white'
          : 'xl:col-span-8 flex flex-col bg-white border border-indigo-100 rounded-2xl shadow-xs overflow-hidden min-h-[72vh] max-h-[calc(100vh-8.5rem)]'
      }
    >
      {/* Top Header with Language Switcher & Contact Admin */}
      <div className="px-4 sm:px-5 py-3.5 border-b border-indigo-100 bg-white flex flex-col gap-3 shrink-0">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-600 to-violet-600 text-white flex items-center justify-center shadow-xs shrink-0 mt-0.5">
              <Bot className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-extrabold text-slate-900 truncate">{copy.title}</h1>
              <p className="text-xs text-slate-500 line-clamp-1">{copy.subtitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => openContactAdmin()}
              className="min-h-[34px] px-2.5 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Headphones className="w-3.5 h-3.5 text-blue-600" />
              <span className="hidden sm:inline">{copy.contactAdmin}</span>
              <span className="sm:hidden">Admin</span>
            </button>
            {isDrawer && onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close AI Support drawer"
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>

        {/* Controls Bar: Chat/Tickets Switch + Language Selector + Clear History */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setActiveTab('chat')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'chat'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {copy.chatTab}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('tickets')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'tickets'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {copy.ticketsTab} ({tickets.length})
            </button>
          </div>

          <div className="flex items-center gap-2">
            {/* Language Switcher: English / Hindi / Bengali */}
            <div className="inline-flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-lg p-0.5">
              <Languages className="w-3.5 h-3.5 text-slate-400 ml-1.5" aria-hidden="true" />
              {(
                [
                  { id: 'en', label: 'EN' },
                  { id: 'hi', label: 'हिन्दी' },
                  { id: 'bn', label: 'বাংলা' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setLanguage(opt.id)}
                  className={`px-2 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    language === opt.id
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {activeTab === 'chat' && messages.length > 0 && (
              <button
                type="button"
                disabled={isClearing}
                onClick={() => void handleClearHistory()}
                title={copy.clearHistory}
                className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Inline Feedback Notice */}
      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`mx-4 mt-3 px-3.5 py-2.5 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 shrink-0 ${
            notice.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span className="flex-1 min-w-[180px]">{notice.text}</span>
          <div className="flex items-center gap-2 shrink-0">
            {notice.type === 'error' && notice.retryable && lastFailedRequestRef.current && (
              <button
                type="button"
                disabled={isSending}
                onClick={() => {
                  const failed = lastFailedRequestRef.current;
                  if (failed) {
                    void handleSendMessage(undefined, {
                      text: failed.text,
                      screenshot: failed.screenshot,
                      skipUserSave: failed.userMsgSaved,
                    });
                  }
                }}
                className="px-2.5 py-1 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Retry Now</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="font-medium underline shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Recent App Error Auto-Detection Bar */}
      {activeTab === 'chat' && appContext.recentError && (
        <div className="mx-4 mt-3 px-3.5 py-2.5 rounded-lg bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shrink-0">
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <p className="text-xs text-amber-900 truncate">
              <strong>Detected app error:</strong> {appContext.recentError}
            </p>
          </div>
          <button
            type="button"
            disabled={isSending}
            onClick={() =>
              void handleSendMessage(
                `Explain and fix this error I just saw in DataClean AI: "${appContext.recentError}". Give step-by-step instructions and a solution flowchart.`
              )
            }
            className="px-2.5 py-1 text-xs font-medium text-white bg-amber-700 hover:bg-amber-800 rounded-md whitespace-nowrap self-start sm:self-auto cursor-pointer"
          >
            Diagnose Error
          </button>
        </div>
      )}

      {/* Connected Workspace or Chat-Uploaded Dataset Bar */}
      {activeTab === 'chat' && hasActiveCleanableDataset && effectiveDataset && (
        <div className="mx-4 mt-3 px-3.5 py-2.5 rounded-xl bg-gradient-to-r from-blue-50/90 to-indigo-50/70 border border-indigo-200 shrink-0 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Database className="w-3.5 h-3.5 text-indigo-700 shrink-0" />
              <p className="text-xs text-slate-900 truncate">
                <strong className="font-semibold">
                  {uploadedChatDataset ? 'Chat Dataset:' : 'Live Workspace:'}
                </strong>{' '}
                {effectiveDataset.projectName}{' '}
                <span className="font-mono text-[11px] text-indigo-700">
                  ({effectiveDataset.rows.length} rows · {effectiveDataset.columns.length} cols)
                </span>
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isUploadingDataset}
                onClick={() => datasetFileInputRef.current?.click()}
                className="text-[11px] font-semibold text-indigo-700 hover:text-indigo-900 underline cursor-pointer"
              >
                Switch Excel/CSV
              </button>
              {uploadedChatDataset && (
                <button
                  type="button"
                  onClick={() => setUploadedChatDataset(null)}
                  className="text-[11px] font-medium text-slate-500 hover:text-red-600 cursor-pointer"
                >
                  Remove
                </button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(language === 'hi'
              ? [
                  { label: 'रो व कॉलम गिनें', cmd: 'इस डेटा में कितनी रो और कॉलम हैं?', kind: 'analytics' },
                  { label: 'डुप्लिकेट खोजें', cmd: 'इस डेटा में डुप्लिकेट रिकॉर्ड खोजें', kind: 'analytics' },
                  { label: 'मिसिंग वैल्यू', cmd: 'सभी मिसिंग और खाली वैल्यू दिखाएँ', kind: 'analytics' },
                  { label: 'कुल व औसत', cmd: 'संख्यात्मक कॉलम का कुल और औसत दिखाएँ', kind: 'analytics' },
                  { label: 'चार्ट बनाएँ', cmd: 'इस डेटा का बार चार्ट बनाएँ', kind: 'analytics' },
                  { label: 'ट्रेंड समझाएँ', cmd: 'इस डेटा के मुख्य ट्रेंड और इनसाइट्स समझाएँ', kind: 'analytics' },
                ]
              : language === 'bn'
                ? [
                    { label: 'সারি ও কলাম', cmd: 'এই ডেটাতে কতগুলো সারি এবং কলাম আছে?', kind: 'analytics' },
                    { label: 'ডুপ্লিকেট খুঁজুন', cmd: 'এই ডেটাতে ডুপ্লিকেট রেকর্ড খুঁজুন', kind: 'analytics' },
                    { label: 'মিসিং মান', cmd: 'সব মিসিং এবং ফাঁকা মান দেখান', kind: 'analytics' },
                    { label: 'মোট ও গড়', cmd: 'সংখ্যাসূচক কলামের মোট এবং গড় দেখান', kind: 'analytics' },
                    { label: 'চার্ট তৈরি করুন', cmd: 'এই ডেটার একটি বার চার্ট তৈরি করুন', kind: 'analytics' },
                    { label: 'ট্রেন্ড ব্যাখ্যা', cmd: 'এই ডেটার মূল ট্রেন্ড এবং ইনসাইটস ব্যাখ্যা করুন', kind: 'analytics' },
                  ]
                : [
                    { label: 'Rows & Columns', cmd: 'How many rows and columns are in this dataset?', kind: 'analytics' },
                    { label: 'Find Duplicates', cmd: 'Find duplicate rows in this dataset.', kind: 'analytics' },
                    { label: 'Missing Values', cmd: 'Find missing values across all columns.', kind: 'analytics' },
                    { label: 'Totals & Averages', cmd: 'Show totals, averages, min and max for numeric columns.', kind: 'analytics' },
                    { label: 'Create Bar Chart', cmd: 'Create a bar chart from this dataset.', kind: 'analytics' },
                    { label: 'Explain Trends', cmd: 'Explain key trends and insights in this dataset.', kind: 'analytics' },
                  ]
            ).map((chip) => (
              <button
                key={chip.label}
                type="button"
                disabled={isSending}
                onClick={() => void handleSendMessage(chip.cmd)}
                className="min-h-[30px] px-2.5 py-1 text-[11px] font-medium text-indigo-900 bg-white border border-indigo-200 hover:bg-indigo-100 rounded-md inline-flex items-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
              >
                <BarChart3 className="w-3 h-3 text-indigo-600 shrink-0" />
                <span>{chip.label}</span>
              </button>
            ))}

            {isWorkspaceConnected &&
              [
                {
                  label: language === 'hi' ? 'डुप्लिकेट हटाएँ' : language === 'bn' ? 'ডুপ্লিকেট সরান' : 'Clean Duplicates',
                  cmd:
                    language === 'hi'
                      ? 'इस डेटासेट से सभी डुप्लिकेट रो हटाएँ और सबसे साफ रिकॉर्ड रखें।'
                      : language === 'bn'
                        ? 'এই ডেটাসেট থেকে সমস্ত ডুপ্লিকেট সারি সরিয়ে সবচেয়ে পরিষ্কার রেকর্ড রাখুন।'
                        : 'Remove duplicate rows from the current dataset and keep the cleanest records.',
                },
                {
                  label: language === 'hi' ? 'फॉर्मेट सुधारें' : language === 'bn' ? 'ফরম্যাট ঠিক করুন' : 'Standardize & Validate',
                  cmd:
                    language === 'hi'
                      ? 'नामों को Title Case में बदलें, फ़ोन नंबर सही फॉर्मेट करें, पता साफ करें और 6-अंकों के पिन कोड की जाँच करें।'
                      : language === 'bn'
                        ? 'নাম Title Case করুন, ফোন নম্বর ফরম্যাট করুন, ঠিকানা পরিষ্কার করুন এবং ৬-অঙ্কের পিন কোড যাচাই করুন।'
                        : 'Standardize names to Title Case, format 10-digit phone numbers as +91 XXXXX XXXXX, normalize addresses, and validate 6-digit PIN codes and cities.',
                },
              ].map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  disabled={isSending}
                  onClick={() => void handleSendMessage(chip.cmd)}
                  className="min-h-[30px] px-2.5 py-1 text-[11px] font-medium text-blue-900 bg-white border border-blue-200 hover:bg-blue-100 rounded-md inline-flex items-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Wand2 className="w-3 h-3 text-blue-600 shrink-0" />
                  <span>{chip.label}</span>
                </button>
              ))}
          </div>
        </div>
      )}

      {/* TAB 1: AI SUPPORT CONVERSATION */}
      {activeTab === 'chat' ? (
        <>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingImg(true);
            }}
            onDragLeave={() => setIsDraggingImg(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingImg(false);
              const file = e.dataTransfer.files?.[0];
              if (!file) return;
              const lower = file.name.toLowerCase();
              if (
                lower.endsWith('.csv') ||
                lower.endsWith('.tsv') ||
                lower.endsWith('.xlsx') ||
                lower.endsWith('.xls') ||
                lower.endsWith('.json')
              ) {
                void handleAttachDatasetFile(file);
              } else {
                void handleAttachScreenshot(file);
              }
            }}
            className={`flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4 bg-slate-50/70 transition-colors ${
              isDraggingImg ? 'ring-2 ring-inset ring-blue-500 bg-blue-50/40' : ''
            }`}
          >
            {/* Empty State with Quick Prompts, Excel/CSV Chat Upload & Screenshot CTA */}
            {messages.length === 0 && (
              <div className="max-w-2xl mx-auto py-4 space-y-5">
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <div className="flex items-center gap-2 text-xs font-medium text-blue-700">
                    <Sparkles className="w-4 h-4" />
                    <span>English · हिन्दी · বাংলা · Chat with Excel/CSV Data & Charts</span>
                  </div>
                  <h2 className="mt-2 text-lg font-bold text-slate-900">{copy.welcomeTitle}</h2>
                  <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                    {copy.welcomeBody}
                  </p>

                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={isUploadingDataset}
                      onClick={() => datasetFileInputRef.current?.click()}
                      className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 rounded-lg inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                    >
                      {isUploadingDataset ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <FileSpreadsheet className="w-4 h-4" />
                      )}
                      <span>Upload Excel / CSV to Ask Data</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg inline-flex items-center gap-2 cursor-pointer"
                    >
                      <ImagePlus className="w-4 h-4" />
                      <span>{copy.uploadScreenshot}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openContactAdmin()}
                      className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-2 cursor-pointer"
                    >
                      <Headphones className="w-4 h-4" />
                      <span>{copy.contactAdmin}</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {copy.quickPrompts.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      disabled={isSending}
                      onClick={() => void handleSendMessage(item.prompt)}
                      className="text-left p-3.5 bg-white border border-slate-200 hover:border-blue-400 hover:bg-blue-50/30 rounded-xl transition-colors cursor-pointer"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-xs sm:text-sm font-medium text-slate-800 leading-snug">
                          {item.label}
                        </span>
                        <ArrowUpRight className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Persisted Conversation Messages */}
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              const steps = !isUser ? parseSteps(msg.stepsJson) : [];
              const flowchart = !isUser ? parseFlowchart(msg.flowchartJson) : null;
              const actions = !isUser ? parseSuggestedActions(msg.suggestedActionsJson) : [];
              const proposalEntry = !isUser ? proposalsByMsgId[msg.id] : undefined;
              const analyticsEntry = !isUser ? analyticsByMsgId[msg.id] : undefined;
              const hasBeforeRows = Boolean(
                proposalEntry &&
                  (proposalEntry.proposal.beforeRows.length > 0 ||
                    proposalEntry.beforeRows.length > 0)
              );
              const compareTab =
                proposalCompareMode[msg.id] || (hasBeforeRows ? 'diff' : 'after');

              return (
                <div
                  key={msg.id}
                  className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[94%] sm:max-w-[85%] rounded-2xl px-4 py-3.5 shadow-2xs ${
                      isUser
                        ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white'
                        : 'bg-white border border-indigo-100 text-slate-900 w-full sm:w-auto'
                    }`}
                  >
                    {/* User Uploaded Screenshot Thumbnail */}
                    {isUser && msg.screenshotName && (
                      <div className="mb-2.5 space-y-1.5">
                        {msg.screenshotPreview && (
                          <img
                            src={msg.screenshotPreview}
                            alt={msg.screenshotName}
                            className="max-h-44 rounded-lg border border-slate-700 object-contain bg-slate-950"
                          />
                        )}
                        <p className="text-[11px] font-mono text-slate-300 truncate">
                          Screenshot: {msg.screenshotName}
                        </p>
                      </div>
                    )}

                    {/* Assistant Detected Error Diagnosis Card */}
                    {!isUser && (msg.detectedError || msg.rootCause) && (
                      <div
                        className={`mb-3 p-3 rounded-lg border text-xs space-y-1 ${
                          msg.severity === 'critical'
                            ? 'bg-red-50 border-red-200 text-red-900'
                            : msg.severity === 'warning'
                              ? 'bg-amber-50 border-amber-200 text-amber-950'
                              : 'bg-blue-50 border-blue-200 text-blue-950'
                        }`}
                      >
                        {msg.detectedError && (
                          <div className="flex items-start gap-2 font-semibold">
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                            <span>
                              {copy.detectedErrorLabel}: {msg.detectedError}
                            </span>
                          </div>
                        )}
                        {msg.rootCause && (
                          <p className="pl-6 leading-relaxed opacity-90">
                            <strong>{copy.rootCauseLabel}:</strong> {msg.rootCause}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Main Reply Text */}
                    <p
                      className={`text-sm leading-relaxed whitespace-pre-wrap break-words ${
                        isUser ? 'text-white' : 'text-slate-800'
                      }`}
                    >
                      {msg.text}
                    </p>

                    {/* Verified Computed Analytics Highlights & Inline Interactive Chart */}
                    {!isUser && analyticsEntry && (
                      <div className="mt-3 space-y-3">
                        {analyticsEntry.highlights && analyticsEntry.highlights.length > 0 && (
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {analyticsEntry.highlights.map((h) => (
                              <div
                                key={`${msg.id}-${h.label}`}
                                className="px-2.5 py-2 rounded-lg bg-indigo-50/70 border border-indigo-100"
                              >
                                <p className="text-[10px] font-semibold uppercase tracking-wide text-indigo-700 truncate">
                                  {h.label}
                                </p>
                                <p className="text-xs font-mono font-bold text-slate-900 tabular-nums mt-0.5 truncate">
                                  {h.value}
                                </p>
                              </div>
                            ))}
                          </div>
                        )}
                        {analyticsEntry.chart && (
                          <AnalyticsChartCard series={analyticsEntry.chart} compact />
                        )}
                      </div>
                    )}

                    {/* Step-by-Step Interactive Solution Checklist */}
                    {!isUser && steps.length > 0 && (
                      <div className="mt-3.5 pt-3 border-t border-slate-100">
                        <p className="text-xs font-semibold text-slate-900 mb-2">
                          {copy.stepsLabel}
                        </p>
                        <ol className="space-y-2">
                          {steps.map((step, sIdx) => {
                            const key = `${msg.id}-${sIdx}`;
                            const done = Boolean(completedSteps[key]);
                            return (
                              <li key={key}>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCompletedSteps((prev) => ({
                                      ...prev,
                                      [key]: !prev[key],
                                    }))
                                  }
                                  className={`w-full text-left p-2.5 rounded-lg border transition-colors flex items-start gap-2.5 cursor-pointer ${
                                    done
                                      ? 'bg-emerald-50/70 border-emerald-200'
                                      : 'bg-slate-50/80 border-slate-200 hover:bg-slate-100/70'
                                  }`}
                                >
                                  <span
                                    className={`w-5 h-5 rounded-full text-[11px] font-mono font-bold flex items-center justify-center shrink-0 mt-0.5 ${
                                      done
                                        ? 'bg-emerald-600 text-white'
                                        : 'bg-slate-900 text-white'
                                    }`}
                                  >
                                    {done ? '✓' : sIdx + 1}
                                  </span>
                                  <div className="min-w-0">
                                    <p
                                      className={`text-xs font-semibold ${
                                        done ? 'line-through text-emerald-900' : 'text-slate-900'
                                      }`}
                                    >
                                      {step.title}
                                    </p>
                                    <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">
                                      {step.detail}
                                    </p>
                                  </div>
                                </button>
                              </li>
                            );
                          })}
                        </ol>
                      </div>
                    )}

                    {/* Solution Flowchart / Diagram */}
                    {!isUser && flowchart && <SupportFlowchart flowchart={flowchart} />}

                    {/* Actionable Data-Cleaning Proposal Card (Before vs. After + Apply / Undo / Download) */}
                    {!isUser && proposalEntry && (
                      <div className="mt-3.5 rounded-xl border border-emerald-200 bg-emerald-50/40 overflow-hidden">
                        <div className="px-3.5 py-2.5 bg-emerald-50 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <Wand2 className="w-4 h-4 text-emerald-700 shrink-0" />
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-emerald-950 truncate">
                                {proposalEntry.proposal.command || proposalEntry.proposal.summary || 'Proposed Data Cleaning'}
                              </p>
                              <p className="text-[11px] font-mono tabular-nums text-emerald-800">
                                Rows: {proposalEntry.proposal.beforeRows.length} →{' '}
                                {proposalEntry.proposal.afterRows.length} · Duplicates removed:{' '}
                                {proposalEntry.proposal.duplicatesRemoved} · Cells modified:{' '}
                                {proposalEntry.proposal.cellsModified}
                              </p>
                            </div>
                          </div>

                          <div className="inline-flex items-center gap-1 p-0.5 bg-white border border-emerald-200 rounded-md">
                            <button
                              type="button"
                              onClick={() =>
                                setProposalCompareMode((prev) => ({ ...prev, [msg.id]: 'after' }))
                              }
                              className={`px-2 py-0.5 text-[11px] font-medium rounded cursor-pointer ${
                                compareTab === 'after'
                                  ? 'bg-slate-900 text-white'
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              After ({proposalEntry.proposal.afterRows.length})
                            </button>
                            {(proposalEntry.proposal.beforeRows.length > 0 || proposalEntry.beforeRows.length > 0) && (
                              <button
                                type="button"
                                onClick={() =>
                                  setProposalCompareMode((prev) => ({ ...prev, [msg.id]: 'diff' }))
                                }
                                className={`px-2 py-0.5 text-[11px] font-medium rounded cursor-pointer ${
                                  compareTab === 'diff'
                                    ? 'bg-slate-900 text-white'
                                    : 'text-slate-600 hover:text-slate-900'
                                }`}
                              >
                                Before vs After
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Compact Preview Table */}
                        <div className="p-3 bg-white space-y-2.5">
                          {(() => {
                            const beforeCols =
                              proposalEntry.proposal.beforeColumns.length > 0
                                ? proposalEntry.proposal.beforeColumns
                                : proposalEntry.beforeColumns;
                            const beforeRowsList =
                              proposalEntry.proposal.beforeRows.length > 0
                                ? proposalEntry.proposal.beforeRows
                                : proposalEntry.beforeRows;
                            const afterCols = proposalEntry.proposal.afterColumns;
                            const afterRowsList = proposalEntry.proposal.afterRows;

                            if (compareTab === 'diff' && beforeRowsList.length > 0) {
                              return (
                                <div className={`grid grid-cols-1 ${!isDrawer ? 'lg:grid-cols-2' : ''} gap-2.5`}>
                                  <div className="min-w-0">
                                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                                      Before (First {Math.min(5, beforeRowsList.length)} of {beforeRowsList.length} rows)
                                    </p>
                                    <div className="overflow-x-auto border border-slate-200 rounded-lg">
                                      <table className="w-full text-[11px] border-collapse">
                                        <thead>
                                          <tr className="bg-slate-50 border-b border-slate-200">
                                            {beforeCols.slice(0, 6).map((col) => (
                                              <th
                                                key={col}
                                                className="px-2 py-1.5 text-left font-semibold text-slate-700 whitespace-nowrap"
                                              >
                                                {col}
                                              </th>
                                            ))}
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                          {beforeRowsList.slice(0, 5).map((row, idx) => (
                                            <tr key={idx}>
                                              {beforeCols.slice(0, 6).map((col) => (
                                                <td
                                                  key={col}
                                                  className="px-2 py-1 text-slate-600 whitespace-nowrap max-w-[140px] truncate"
                                                >
                                                  {row[col] || '—'}
                                                </td>
                                              ))}
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </div>
                                  </div>

                                  <div className="min-w-0">
                                    <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 mb-1">
                                      After (First {Math.min(5, afterRowsList.length)} of {afterRowsList.length} rows)
                                    </p>
                                    <div className="overflow-x-auto border border-emerald-200 rounded-lg">
                                      <table className="w-full text-[11px] border-collapse">
                                        <thead>
                                          <tr className="bg-emerald-50/70 border-b border-emerald-200">
                                            {afterCols.slice(0, 6).map((col) => {
                                              const isNewCol = !beforeCols.includes(col);
                                              return (
                                                <th
                                                  key={col}
                                                  className="px-2 py-1.5 text-left font-semibold text-emerald-950 whitespace-nowrap"
                                                >
                                                  {isNewCol ? `+ ${col}` : col}
                                                </th>
                                              );
                                            })}
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-emerald-100">
                                          {afterRowsList.slice(0, 5).map((row, idx) => (
                                            <tr key={idx}>
                                              {afterCols.slice(0, 6).map((col) => {
                                                const isNewCol = !beforeCols.includes(col);
                                                const prevVal = beforeRowsList[idx]?.[col];
                                                const curVal = row[col] ?? '';
                                                const changed =
                                                  (isNewCol && curVal.trim() !== '') ||
                                                  (prevVal !== undefined && prevVal !== curVal);
                                                return (
                                                  <td
                                                    key={col}
                                                    title={
                                                      changed
                                                        ? `Before: "${prevVal ?? ''}" → After: "${curVal}"`
                                                        : curVal
                                                    }
                                                    className={`px-2 py-1 whitespace-nowrap max-w-[140px] truncate ${
                                                      changed
                                                        ? 'bg-emerald-50 text-emerald-900 font-medium'
                                                        : 'text-slate-700'
                                                    }`}
                                                  >
                                                    {curVal || '—'}
                                                  </td>
                                                );
                                              })}
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </div>
                                  </div>
                                </div>
                              );
                            }

                            return (
                              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                                <table className="w-full text-[11px] border-collapse">
                                  <thead>
                                    <tr className="bg-slate-50 border-b border-slate-200">
                                      {afterCols.slice(0, 6).map((col) => (
                                        <th
                                          key={col}
                                          className="px-2 py-1.5 text-left font-semibold text-slate-700 whitespace-nowrap"
                                        >
                                          {col}
                                        </th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {afterRowsList.slice(0, 5).map((row, idx) => (
                                      <tr key={idx}>
                                        {afterCols.slice(0, 6).map((col) => (
                                          <td
                                            key={col}
                                            className="px-2 py-1 text-slate-700 whitespace-nowrap max-w-[150px] truncate"
                                          >
                                            {row[col] || '—'}
                                          </td>
                                        ))}
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            );
                          })()}

                          {/* Action Bar */}
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            {proposalEntry.applied ? (
                              <>
                                <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-100 text-emerald-900 text-xs font-medium">
                                  <Check className="w-3.5 h-3.5" />
                                  Applied to Workspace
                                </span>
                                {onUndoWorkspace && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onUndoWorkspace();
                                      setProposalsByMsgId((prev) => ({
                                        ...prev,
                                        [msg.id]: { ...proposalEntry, applied: false },
                                      }));
                                      setNotice({
                                        type: 'success',
                                        text: 'Reverted last workspace change.',
                                      });
                                    }}
                                    className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Undo2 className="w-3.5 h-3.5" />
                                    <span>Undo</span>
                                  </button>
                                )}
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={Boolean(applyingProposalMsgId) || !onApplyCleaningProposal}
                                onClick={() => void handleApplyProposal(msg.id)}
                                className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                              >
                                {applyingProposalMsgId === msg.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Check className="w-3.5 h-3.5" />
                                )}
                                <span>Apply to Workspace</span>
                              </button>
                            )}

                            {(['pdf', 'xlsx', 'csv', 'json'] as const).map((fmt) => {
                              const dlKey = `${msg.id}-${fmt}`;
                              return (
                                <button
                                  key={fmt}
                                  type="button"
                                  disabled={Boolean(downloadingProposalKey)}
                                  onClick={() =>
                                    void handleDownloadProposal(msg.id, proposalEntry.proposal, fmt)
                                  }
                                  className="min-h-[34px] px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                                >
                                  {downloadingProposalKey === dlKey ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Download className="w-3.5 h-3.5" />
                                  )}
                                  <span>{fmt.toUpperCase()}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Suggested Solution Buttons */}
                    {!isUser && actions.length > 0 && (
                      <div className="mt-3.5 pt-3 border-t border-slate-100">
                        <p className="text-[11px] font-medium text-slate-500 mb-2">
                          {copy.suggestedLabel}
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {actions.map((act, aIdx) => (
                            <button
                              key={`${msg.id}-act-${aIdx}`}
                              type="button"
                              disabled={isSending}
                              onClick={() => handleSuggestedAction(act)}
                              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                                act.actionType === 'contact_admin'
                                  ? 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100'
                                  : 'bg-blue-50 text-blue-800 border border-blue-200 hover:bg-blue-100'
                              }`}
                            >
                              {act.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Admin Escalation Prompt when AI detects unresolved/account issue */}
                    {!isUser && msg.needsAdminEscalation && (
                      <div className="mt-3 p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <span className="text-xs text-slate-600">{copy.escalateBanner}</span>
                        <button
                          type="button"
                          onClick={() => openContactAdmin(msg.detectedError || msg.text.slice(0, 120))}
                          className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap self-start sm:self-auto cursor-pointer"
                        >
                          {copy.contactAdmin}
                        </button>
                      </div>
                    )}

                    <p
                      className={`mt-2 text-[10px] font-mono ${
                        isUser ? 'text-slate-400 text-right' : 'text-slate-400'
                      }`}
                    >
                      {formatMessageTime(msg.createdAt)}
                    </p>
                  </div>
                </div>
              );
            })}

            {/* AI Thinking & Retry Status Indicator */}
            {isSending && (
              <div className="flex justify-start">
                <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 inline-flex items-center gap-2.5 text-xs text-slate-600">
                  <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />
                  <span>{retryStatusText || copy.analyzing}</span>
                </div>
              </div>
            )}

            <div ref={scrollEndRef} />
          </div>

          {/* Composer Footer with Screenshot Picker & Privacy Notice */}
          <div className="p-3 sm:p-4 border-t border-slate-200 bg-white shrink-0 space-y-2.5">
            {screenshot && (
              <div className="px-3 py-2 rounded-lg bg-blue-50 border border-blue-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  {screenshot.compactThumbnail && (
                    <img
                      src={screenshot.compactThumbnail}
                      alt={screenshot.fileName}
                      className="w-10 h-10 rounded object-cover border border-blue-200 shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-blue-950 truncate">
                      {screenshot.fileName}
                    </p>
                    <p className="text-[11px] font-mono text-blue-700">
                      {formatFileSize(screenshot.sizeBytes)} · Ready for error diagnosis
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setScreenshot(null)}
                  aria-label="Remove attached screenshot"
                  className="p-1 text-blue-700 hover:text-red-600 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendMessage();
              }}
              className="flex items-end gap-2"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  void handleAttachScreenshot(file);
                  e.target.value = '';
                }}
                className="hidden"
              />
              <input
                ref={datasetFileInputRef}
                type="file"
                accept=".csv,.tsv,.xlsx,.xls,.json"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  void handleAttachDatasetFile(file);
                  e.target.value = '';
                }}
                className="hidden"
              />
              <button
                type="button"
                disabled={isSending || isUploadingDataset}
                onClick={() => datasetFileInputRef.current?.click()}
                title="Upload Excel or CSV file to ask questions & generate charts"
                aria-label="Upload Excel or CSV file"
                className="min-h-[42px] min-w-[42px] px-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-50"
              >
                {isUploadingDataset ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <FileSpreadsheet className="w-4 h-4" />
                )}
              </button>
              <button
                type="button"
                disabled={isSending}
                onClick={() => fileInputRef.current?.click()}
                title={copy.uploadScreenshot}
                aria-label={copy.uploadScreenshot}
                className="min-h-[42px] min-w-[42px] px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
              >
                <ImagePlus className="w-4 h-4" />
              </button>

              <textarea
                rows={1}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onPaste={handlePaste}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendMessage();
                  }
                }}
                placeholder={copy.placeholder}
                className="flex-1 min-h-[42px] max-h-28 px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-blue-600 focus:outline-none resize-none"
              />

              <button
                type="submit"
                disabled={isSending || (!inputText.trim() && !screenshot)}
                className="min-h-[42px] px-4 bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 text-white text-xs sm:text-sm font-semibold rounded-xl shadow-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50 transition-all cursor-pointer"
              >
                {isSending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Send className="w-4 h-4" />
                )}
                <span className="hidden sm:inline">{copy.send}</span>
              </button>
            </form>

            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1 truncate">
                <Lock className="w-3 h-3 shrink-0" />
                <span className="truncate">{copy.privacyNote}</span>
              </span>
              <span className="hidden sm:inline whitespace-nowrap">
                Tip: Paste screenshot with Ctrl+V
              </span>
            </div>
          </div>
        </>
      ) : (
        /* TAB 2: MY ADMIN SUPPORT TICKETS */
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 bg-slate-50/70 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">{copy.ticketsTab}</h2>
              <p className="text-xs text-slate-500">
                Track issues escalated to DataClean AI administrators.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openContactAdmin()}
              className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>New Admin Request</span>
            </button>
          </div>

          {tickets.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
              <p className="text-sm font-medium text-slate-900">No admin tickets submitted</p>
              <p className="mt-1 text-xs text-slate-500 max-w-sm mx-auto">
                If the AI Support assistant cannot resolve your error, click &quot;Contact Admin&quot; to send a private support ticket directly to our team.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {tickets.map((tkt) => (
                <div
                  key={tkt.id}
                  className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">{tkt.subject}</p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                        {tkt.id} · {formatTicketDate(tkt.createdAt)} · Lang: {tkt.language.toUpperCase()}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-semibold capitalize shrink-0 ${
                        tkt.status === 'resolved'
                          ? 'text-emerald-700'
                          : tkt.status === 'in_review'
                            ? 'text-blue-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {tkt.status.replace('_', ' ')}
                    </span>
                  </div>

                  <p className="text-xs sm:text-sm text-slate-700 whitespace-pre-wrap">
                    {tkt.description}
                  </p>

                  {tkt.errorContext && (
                    <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-600 break-words">
                      Error Context: {tkt.errorContext}
                    </div>
                  )}

                  {tkt.adminResponse ? (
                    <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs sm:text-sm text-emerald-950 space-y-1">
                      <div className="flex items-center gap-1.5 font-semibold text-emerald-800 text-xs">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Administrator Response</span>
                      </div>
                      <p className="whitespace-pre-wrap">{tkt.adminResponse}</p>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">
                      Awaiting administrator response...
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Contact Admin Escalation Modal */}
      {showAdminForm && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="contact-admin-heading"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="contact-admin-heading" className="text-base font-semibold text-slate-900">
                  {copy.contactAdmin}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Your request is sent privately to DataClean AI administrators with your account email ({user.email}).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAdminForm(false)}
                aria-label="Close Contact Admin dialog"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmitTicket(e)} className="space-y-3.5">
              <div>
                <label htmlFor="ticket-subject" className="block text-xs font-medium text-slate-700">
                  Subject
                </label>
                <input
                  id="ticket-subject"
                  type="text"
                  required
                  maxLength={160}
                  value={ticketSubject}
                  onChange={(e) => setTicketSubject(e.target.value)}
                  placeholder={copy.ticketSubjectPlaceholder}
                  className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="ticket-desc" className="block text-xs font-medium text-slate-700">
                  Problem Details
                </label>
                <textarea
                  id="ticket-desc"
                  rows={4}
                  required
                  maxLength={4000}
                  value={ticketDesc}
                  onChange={(e) => setTicketDesc(e.target.value)}
                  placeholder={copy.ticketDescPlaceholder}
                  className="mt-1 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-blue-600 focus:outline-none resize-none"
                />
              </div>

              <div>
                <label htmlFor="ticket-err" className="block text-xs font-medium text-slate-700">
                  Detected Error / Context (Optional)
                </label>
                <input
                  id="ticket-err"
                  type="text"
                  maxLength={2000}
                  value={ticketErrorContext}
                  onChange={(e) => setTicketErrorContext(e.target.value)}
                  placeholder="Error code, file name, or project name..."
                  className="mt-1 w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-800 focus:bg-white focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isSubmittingTicket}
                  onClick={() => setShowAdminForm(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingTicket}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                >
                  {isSubmittingTicket && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{copy.submitTicket}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>

    {/* Right-Hand Companion Panel (Page View Only on Large Screens) */}
    {!isDrawer && (
      <aside className="hidden xl:flex xl:col-span-4 flex-col justify-between bg-gradient-to-b from-[#eef3ff] via-[#f4f3ff] to-white border border-indigo-100 rounded-2xl p-5 shadow-xs min-h-[72vh] max-h-[calc(100vh-8.5rem)] overflow-y-auto">
        <div className="space-y-4">
          <div className="rounded-2xl overflow-hidden border border-indigo-100 bg-gradient-to-br from-indigo-100/70 to-sky-100/70 aspect-[4/3] flex items-center justify-center">
            {!companionImgError ? (
              <img
                src={aiCompanionImg}
                alt="Smart DataClean AI Assistant"
                onError={() => setCompanionImgError(true)}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="p-6 text-center">
                <Bot className="w-12 h-12 text-indigo-600 mx-auto" />
              </div>
            )}
          </div>

          <div className="text-center px-2">
            <h2 className="text-lg font-extrabold text-slate-900">Get Insights with AI</h2>
            <p className="mt-1 text-xs text-slate-600 leading-relaxed">
              Ask questions in English, हिन्दी, or বাংলা to detect duplicates, fix formatting, or troubleshoot workspace errors.
            </p>
          </div>

          <div className="space-y-2 pt-1">
            <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-700">
              Suggested Prompts
            </p>
            {(hasActiveCleanableDataset
              ? [
                  {
                    label: 'Count rows & columns',
                    prompt: 'How many rows and columns are in this dataset?',
                  },
                  {
                    label: 'Find duplicates',
                    prompt: 'Find duplicate rows in this dataset.',
                  },
                  {
                    label: 'Show totals & averages',
                    prompt: 'Show totals, averages, min and max for numeric columns.',
                  },
                  {
                    label: 'Generate bar chart',
                    prompt: 'Create a bar chart from this dataset.',
                  },
                  {
                    label: 'Explain trends',
                    prompt: 'Explain key trends and insights in this dataset.',
                  },
                ]
              : [
                  {
                    label: 'Summarize my data',
                    prompt: 'Summarize my current Smart DataClean AI workspace, projects, and data quality status.',
                  },
                  {
                    label: 'Find duplicates',
                    prompt: 'How do I detect and safely review duplicate rows before removing them?',
                  },
                  {
                    label: 'Show insights',
                    prompt: 'Give me practical data quality checks for names, addresses, phone numbers, and 6-digit PIN codes.',
                  },
                  {
                    label: 'Generate report',
                    prompt: 'How can I export a cleaned Excel spreadsheet and PDF summary report from my project?',
                  },
                ]
            ).map((item) => (
              <button
                key={item.label}
                type="button"
                disabled={isSending}
                onClick={() => {
                  setActiveTab('chat');
                  void handleSendMessage(item.prompt);
                }}
                className="w-full text-left px-3.5 py-2.5 rounded-xl bg-white border border-indigo-100 hover:border-indigo-300 hover:bg-indigo-50/50 text-xs font-semibold text-slate-800 flex items-center justify-between transition-colors disabled:opacity-50 cursor-pointer"
              >
                <span>{item.label}</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
              </button>
            ))}
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-indigo-100/80 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-500">Account Credits</span>
            <span className="font-mono font-bold tabular-nums text-indigo-700">{user.credits}</span>
          </div>
          <button
            type="button"
            onClick={() => openContactAdmin()}
            className="w-full min-h-[38px] px-3 py-2 text-xs font-semibold text-indigo-700 bg-white border border-indigo-200 hover:bg-indigo-50 rounded-xl inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Headphones className="w-3.5 h-3.5" />
            <span>Open Support Ticket</span>
          </button>
        </div>
      </aside>
    )}
    </div>
  );
}
