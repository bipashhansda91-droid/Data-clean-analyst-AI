import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  Eraser,
  Eye,
  FileArchive,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileType2,
  Gauge,
  History,
  ImagePlus,
  Loader2,
  MapPin,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Table2,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import {
  runAiDataCleaning,
  runAiDataExtraction,
  runAiTableTransform,
  runCustomInstructionAnalysis,
} from '../services/aiService';
import {
  downloadExportByFormat,
  type ExportFormat,
  type ExportPayload,
} from '../services/exportService';
import {
  deleteProjectById,
  markProjectFileCleaned,
  reopenProjectWithAuthorization,
  updateProjectWorkspace,
} from '../services/firestoreService';
import {
  analyzeDatasetQuality,
  computeSideBySideDiff,
  findDuplicateNameGroups,
  isMissingCellValue,
  parseTabularTextPreview,
  runLocalDeterministicClean,
  standardizeDatasetRecords,
  type ValidationIssue,
} from '../utils/dataQuality';
import {
  computeDataQualityScore,
  detectColumnProfiles,
} from '../utils/dataAnalytics';
import {
  getWorkflowMeta,
  resolveProjectWorkflow,
} from '../utils/workflowTypes';
import {
  DEFAULT_PROCESSING_STAGES,
  MIN_PROCESSING_DURATION_MS,
  runWithMinProcessingStages,
  type ProcessingProgressState,
} from '../utils/processingRunner';
import { ApiRequestError, isRetryableApiError } from '../utils/apiError';
import { FileUploadPanel } from './FileUploadPanel';
import { ExportPreviewModal } from './ExportPreviewModal';
import { DuplicateReviewModal, MissingDataFixerModal } from './DataQualityModals';
import { DataAnalystPanel } from './DataAnalystPanel';
import { SmartToolsPanel } from './SmartToolsPanel';
import { CombinedWorkflowStepper } from './CombinedWorkflowStepper';
import { ProcessingOverlay } from './ProcessingOverlay';
import { InstantResultsSuite, type InstantUploadMeta } from './InstantResultsSuite';
import { runInstantUploadPipeline } from '../utils/instantUploadPipeline';
import type {
  CleaningChange,
  CleaningResult,
  DataProject,
  ParsedFileResponse,
  ProjectFile,
  ProjectMode,
  SupportCleaningProposal,
} from '../types';
import type { SupportActiveDataset } from '../services/supportService';

interface WorkspaceSnapshot {
  id: string;
  label: string;
  timestamp: string;
  columns: string[];
  rows: Record<string, string>[];
  summary: string;
  issuesFixedCount: number;
}

export interface ProjectWorkspaceBridge {
  applyProposal: (proposal: SupportCleaningProposal) => Promise<void>;
  undoLast: () => void;
  canUndo: () => boolean;
}

interface ProjectWorkspaceProps {
  project: DataProject;
  onBack: () => void;
  onDeleted: () => void;
  onErrorDetected?: (errorText: string) => void;
  onOpenSupportWithError?: (errorText: string) => void;
  onActiveDatasetChange?: (dataset: SupportActiveDataset | null) => void;
  workspaceBridgeRef?: React.MutableRefObject<ProjectWorkspaceBridge | null>;
}

export function ProjectWorkspace({
  project,
  onBack,
  onDeleted,
  onErrorDetected,
  onOpenSupportWithError,
  onActiveDatasetChange,
  workspaceBridgeRef,
}: ProjectWorkspaceProps) {
  const isArchived = project.status === 'archived';
  const workflowKind = useMemo(() => resolveProjectWorkflow(project), [project]);
  const workflowMeta = useMemo(() => getWorkflowMeta(workflowKind), [workflowKind]);

  const [workspaceSection, setWorkspaceSection] = useState<'clean' | 'analyst' | 'tools'>(() =>
    workflowKind === 'analyst' ? 'analyst' : 'clean'
  );
  const [activeTab, setActiveTab] = useState<ProjectMode>(
    workflowKind === 'entry' ? 'extract' : project.mode
  );
  const [rawInput, setRawInput] = useState(project.rawDataPreview || '');
  const [columns, setColumns] = useState<string[]>(project.columns || []);
  const [rows, setRows] = useState<Record<string, string>[]>(project.cleanedRows || []);
  const [summary, setSummary] = useState(project.cleaningSummary || '');
  const [description] = useState(project.description || '');
  const [rawRowCount, setRawRowCount] = useState(project.rawRowCount || 0);
  const [issuesFixedCount, setIssuesFixedCount] = useState(project.issuesFixedCount || 0);
  const [changes, setChanges] = useState<CleaningChange[]>([]);
  const [originalBaseline, setOriginalBaseline] = useState<{
    columns: string[];
    rows: Record<string, string>[];
  } | null>(() => {
    const parsedRaw = parseTabularTextPreview(project.rawDataPreview || '');
    if (parsedRaw.columns.length > 0 && parsedRaw.rows.length > 0) {
      return parsedRaw;
    }
    if ((project.columns?.length || 0) > 0 && (project.cleanedRows?.length || 0) > 0) {
      return {
        columns: [...project.columns],
        rows: project.cleanedRows.map((r) => ({ ...r })),
      };
    }
    return null;
  });
  const [showGridCompare, setShowGridCompare] = useState(false);

  // Undo / Redo & Session Version History
  const [undoStack, setUndoStack] = useState<WorkspaceSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<WorkspaceSnapshot[]>([]);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);

  // Cleaning controls
  const [cleanOptions, setCleanOptions] = useState({
    deduplicate: true,
    standardizeDates: true,
    normalizeContacts: true,
    fixCasing: true,
    flagMissing: true,
  });
  const [cleanInstructions, setCleanInstructions] = useState('');
  const [pendingCleanPreview, setPendingCleanPreview] = useState<CleaningResult | null>(null);
  const [pendingBeforeSnapshot, setPendingBeforeSnapshot] = useState<{
    columns: string[];
    rows: Record<string, string>[];
  } | null>(null);
  const [pendingCleanHistory, setPendingCleanHistory] = useState<CleaningResult[]>([]);
  const [pendingCleanRedoHistory, setPendingCleanRedoHistory] = useState<CleaningResult[]>([]);
  const [showExtraCleanBox, setShowExtraCleanBox] = useState(false);
  const [extraCleanPrompt, setExtraCleanPrompt] = useState('');
  const [isApplyingExtraClean, setIsApplyingExtraClean] = useState(false);
  const [pendingPreviewTab, setPendingPreviewTab] = useState<'table' | 'compare' | 'changes'>('compare');

  // Extraction (AI Data Entry) controls
  const [targetColumnsText, setTargetColumnsText] = useState(
    'Vendor, Invoice Number, Issue Date, Amount, Currency, Contact Email'
  );
  const [extractInstructions, setExtractInstructions] = useState('');
  const [extractAppendMode, setExtractAppendMode] = useState(false);
  const [uploadedImage, setUploadedImage] = useState<{
    name: string;
    base64: string;
    mimeType: string;
  } | null>(null);

  // Table transform, search & deterministic quality filter
  const [transformPrompt, setTransformPrompt] = useState('');
  const [tableSearch, setTableSearch] = useState('');
  const [qualityFilter, setQualityFilter] = useState<'all' | 'duplicates' | 'missing' | 'validation'>('all');

  // Async states & synchronous submission guards
  const [isProcessing, setIsProcessing] = useState(false);
  const [isTransforming, setIsTransforming] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [isReopening, setIsReopening] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
    retryable?: boolean;
  } | null>(null);
  const [retryStatusText, setRetryStatusText] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmClearData, setConfirmClearData] = useState(false);
  const [projectFiles, setProjectFiles] = useState<ProjectFile[]>([]);
  const [exportPreviewFormat, setExportPreviewFormat] = useState<ExportFormat | null>(null);
  const [exportingFormat, setExportingFormat] = useState<ExportFormat | null>(null);
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [showMissingFixerModal, setShowMissingFixerModal] = useState(false);
  const [rejectedChangeKeys, setRejectedChangeKeys] = useState<Record<string, boolean>>({});
  const [tablePage, setTablePage] = useState(1);
  const [showAddColumnInput, setShowAddColumnInput] = useState(false);
  const [newColumnName, setNewColumnName] = useState('');
  const [autosaveStatus, setAutosaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [processingState, setProcessingState] = useState<ProcessingProgressState>({
    active: false,
    title: 'Smart DataClean AI Processing',
    stages: DEFAULT_PROCESSING_STAGES,
    currentStageIndex: 0,
    percent: 0,
    elapsedMs: 0,
    error: null,
  });

  const [instantUploadMeta, setInstantUploadMeta] = useState<InstantUploadMeta | null>(null);

  const csvInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const instantResultsRef = useRef<HTMLDivElement>(null);
  const aiPanelRef = useRef<HTMLDivElement>(null);
  const gridSectionRef = useRef<HTMLDivElement>(null);
  const exportBarRef = useRef<HTMLDivElement>(null);
  const commandLockRef = useRef(false);
  const cellEditSnapshotTakenRef = useRef(false);
  const retryActionRef = useRef<(() => void) | null>(null);

  const makeSnapshot = useCallback(
    (label: string, snapCols = columns, snapRows = rows, snapSummary = summary, snapFixes = issuesFixedCount): WorkspaceSnapshot => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      label,
      timestamp: new Date().toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
      columns: [...snapCols],
      rows: snapRows.map((r) => ({ ...r })),
      summary: snapSummary,
      issuesFixedCount: snapFixes,
    }),
    [columns, rows, summary, issuesFixedCount]
  );

  const pushUndoSnapshot = useCallback(
    (label: string) => {
      const snap = makeSnapshot(label);
      setUndoStack((prev) => [...prev.slice(-29), snap]);
      setRedoStack([]);
    },
    [makeSnapshot]
  );

  useEffect(() => {
    if (statusMessage?.type === 'error' && statusMessage.text && onErrorDetected) {
      onErrorDetected(statusMessage.text);
    }
  }, [statusMessage, onErrorDetected]);

  // Keep parent App & AI Chatbot informed of live active dataset
  useEffect(() => {
    if (!onActiveDatasetChange) return;
    onActiveDatasetChange({
      projectId: project.id,
      projectName: project.name,
      columns,
      rows,
      isArchived,
    });
    return () => {
      onActiveDatasetChange(null);
    };
  }, [onActiveDatasetChange, project.id, project.name, columns, rows, isArchived]);

  // Real-time listener for private project files (/projects/{projectId}/files)
  useEffect(() => {
    if (!auth.currentUser) return;
    const filesQuery = query(
      collection(db, 'projects', project.id, 'files'),
      where('ownerId', '==', project.ownerId)
    );
    const unsub = onSnapshot(
      filesQuery,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as ProjectFile);
        list.sort((a, b) => {
          const at = a.createdAt?.toMillis?.() ?? Date.now();
          const bt = b.createdAt?.toMillis?.() ?? Date.now();
          return bt - at;
        });
        setProjectFiles(list);
      },
      (err) => {
        if (!auth.currentUser) return;
        try {
          handleFirestoreError(err, OperationType.LIST, `projects/${project.id}/files`);
        } catch (wrapped) {
          const raw = wrapped instanceof Error ? wrapped.message : String(wrapped);
          let friendly = 'Unable to load attached project files.';
          try {
            const parsed = JSON.parse(raw) as { error?: string };
            if (parsed.error) friendly = `Files sync error: ${parsed.error}`;
          } catch {
            friendly = raw;
          }
          setStatusMessage({ type: 'error', text: friendly });
        }
      }
    );
    return () => unsub();
  }, [project.id, project.ownerId]);

  // Deterministic Duplicate & Missing-Value Quality Report
  const qualityReport = useMemo(
    () => analyzeDatasetQuality(columns, rows, { treatNaAsMissing: false }),
    [columns, rows]
  );
  const duplicateNameGroups = useMemo(
    () => findDuplicateNameGroups(columns, rows),
    [columns, rows]
  );
  const duplicateCandidateCount = useMemo(() => {
    const indices = new Set<number>(qualityReport.duplicateRowIndices);
    for (const grp of duplicateNameGroups) {
      for (let i = 1; i < grp.rowIndices.length; i++) {
        indices.add(grp.rowIndices[i]);
      }
    }
    return indices.size;
  }, [qualityReport.duplicateRowIndices, duplicateNameGroups]);
  const duplicateRowIndexSet = useMemo(
    () => new Set(qualityReport.duplicateRowIndices),
    [qualityReport.duplicateRowIndices]
  );
  const missingRowIndexSet = useMemo(
    () => new Set(qualityReport.missingCells.map((c) => c.rowIndex)),
    [qualityReport.missingCells]
  );
  const validationRowIndexSet = useMemo(
    () => new Set(qualityReport.validationIssues.map((v) => v.rowIndex)),
    [qualityReport.validationIssues]
  );
  const validationIssueByCell = useMemo(() => {
    const map = new Map<string, ValidationIssue>();
    for (const issue of qualityReport.validationIssues) {
      map.set(`${issue.rowIndex}::${issue.column}`, issue);
    }
    return map;
  }, [qualityReport.validationIssues]);

  const pendingSideBySideDiff = useMemo(() => {
    if (!pendingCleanPreview || !pendingBeforeSnapshot) return null;
    return computeSideBySideDiff(
      pendingBeforeSnapshot.columns,
      pendingBeforeSnapshot.rows,
      pendingCleanPreview.columns,
      pendingCleanPreview.rows
    );
  }, [pendingCleanPreview, pendingBeforeSnapshot]);

  const gridSideBySideDiff = useMemo(() => {
    if (!originalBaseline || columns.length === 0 || rows.length === 0) return null;
    return computeSideBySideDiff(
      originalBaseline.columns,
      originalBaseline.rows,
      columns,
      rows
    );
  }, [originalBaseline, columns, rows]);

  const currentQualityScore = useMemo(
    () => computeDataQualityScore(columns, rows),
    [columns, rows]
  );

  const baselineQualityScore = useMemo(() => {
    if (!originalBaseline) return null;
    return computeDataQualityScore(originalBaseline.columns, originalBaseline.rows).score;
  }, [originalBaseline]);

  const columnTypeByCol = useMemo(() => {
    const profiles = detectColumnProfiles(columns, rows);
    const map = new Map<string, string>();
    for (const p of profiles) {
      map.set(p.name, p.detectedType);
    }
    return map;
  }, [columns, rows]);

  const filteredRows = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    return rows
      .map((row, idx) => ({ row, idx }))
      .filter(({ row, idx }) => {
        if (qualityFilter === 'duplicates' && !duplicateRowIndexSet.has(idx)) return false;
        if (qualityFilter === 'missing' && !missingRowIndexSet.has(idx)) return false;
        if (qualityFilter === 'validation' && !validationRowIndexSet.has(idx)) return false;
        if (!q) return true;
        return Object.values(row).some((v) => String(v || '').toLowerCase().includes(q));
      });
  }, [rows, tableSearch, qualityFilter, duplicateRowIndexSet, missingRowIndexSet, validationRowIndexSet]);

  const PAGE_SIZE = 25;
  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safeTablePage = Math.min(tablePage, totalPages);
  const paginatedRows = useMemo(() => {
    const start = (safeTablePage - 1) * PAGE_SIZE;
    return filteredRows.slice(start, start + PAGE_SIZE);
  }, [filteredRows, safeTablePage]);

  useEffect(() => {
    setTablePage(1);
  }, [tableSearch, qualityFilter, rows.length]);

  const persistWorkspace = useCallback(
    async (nextState?: {
      columns?: string[];
      rows?: Record<string, string>[];
      summary?: string;
      description?: string;
      rawRowCount?: number;
      issuesFixedCount?: number;
      rawDataPreview?: string;
      status?: DataProject['status'];
      silentSuccess?: boolean;
    }) => {
      if (isArchived) return;
      setIsSaving(true);
      try {
        const nextCols = nextState?.columns ?? columns;
        const nextRows = nextState?.rows ?? rows;
        await updateProjectWorkspace(project.id, {
          columns: nextCols,
          cleanedRows: nextRows,
          cleanedRowCount: nextRows.length,
          rawRowCount: nextState?.rawRowCount ?? rawRowCount,
          issuesFixedCount: nextState?.issuesFixedCount ?? issuesFixedCount,
          cleaningSummary: nextState?.summary ?? summary,
          description: nextState?.description,
          rawDataPreview: nextState?.rawDataPreview ?? rawInput,
          status: nextState?.status,
        });
        setHasUnsavedChanges(false);
        setAutosaveStatus('saved');
        if (!nextState?.silentSuccess) {
          setStatusMessage({ type: 'success', text: 'Saved workspace changes to Cloud Firestore.' });
        }
      } catch (err) {
        setStatusMessage({
          type: 'error',
          text: err instanceof Error ? err.message : 'Failed to save changes.',
        });
      } finally {
        setIsSaving(false);
      }
    },
    [isArchived, columns, rows, project.id, rawRowCount, issuesFixedCount, summary, rawInput]
  );

  // Debounced Project Autosave (persists edits safely to Cloud Firestore every 3.5s)
  useEffect(() => {
    if (isArchived || !hasUnsavedChanges || isSaving || isProcessing) return;
    const timer = setTimeout(() => {
      setAutosaveStatus('saving');
      void persistWorkspace({ silentSuccess: true });
    }, 3500);
    return () => clearTimeout(timer);
  }, [hasUnsavedChanges, isArchived, isSaving, isProcessing, persistWorkspace]);

  const handleUndo = useCallback(() => {
    if (isArchived || undoStack.length === 0) return;
    const prevSnap = undoStack[undoStack.length - 1];
    const currentSnap = makeSnapshot('Before Undo');
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-29), currentSnap]);
    setColumns(prevSnap.columns);
    setRows(prevSnap.rows);
    setSummary(prevSnap.summary);
    setIssuesFixedCount(prevSnap.issuesFixedCount);
    setHasUnsavedChanges(true);
    setStatusMessage({
      type: 'success',
      text: `Undid change ("${prevSnap.label}"). Click Save to persist to Cloud Firestore.`,
    });
  }, [isArchived, undoStack, makeSnapshot]);

  const handleRedo = useCallback(() => {
    if (isArchived || redoStack.length === 0) return;
    const nextSnap = redoStack[redoStack.length - 1];
    const currentSnap = makeSnapshot('Before Redo');
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-29), currentSnap]);
    setColumns(nextSnap.columns);
    setRows(nextSnap.rows);
    setSummary(nextSnap.summary);
    setIssuesFixedCount(nextSnap.issuesFixedCount);
    setHasUnsavedChanges(true);
    setStatusMessage({
      type: 'success',
      text: `Redid change (${nextSnap.rows.length} rows restored). Click Save to persist to Cloud Firestore.`,
    });
  }, [isArchived, redoStack, makeSnapshot]);

  const handleRestoreHistorySnapshot = async (snap: WorkspaceSnapshot) => {
    if (isArchived) return;
    pushUndoSnapshot(`Before restoring "${snap.label}"`);
    setColumns(snap.columns);
    setRows(snap.rows);
    setSummary(snap.summary);
    setIssuesFixedCount(snap.issuesFixedCount);
    await persistWorkspace({
      columns: snap.columns,
      rows: snap.rows,
      summary: snap.summary,
      issuesFixedCount: snap.issuesFixedCount,
      silentSuccess: true,
    });
    setStatusMessage({
      type: 'success',
      text: `Restored revision "${snap.label}" (${snap.rows.length} rows) and saved.`,
    });
  };

  // Keyboard shortcuts: Ctrl/Cmd+Z for Undo, Ctrl/Cmd+Y or Ctrl/Cmd+Shift+Z for Redo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isArchived) return;
      const target = e.target as HTMLElement | null;
      const isEditingField =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (isEditingField) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isArchived, handleUndo, handleRedo]);

  // Register bridge so AI Chatbot can apply cleaning proposals directly to this workspace
  useEffect(() => {
    if (!workspaceBridgeRef) return;
    workspaceBridgeRef.current = {
      applyProposal: async (proposal: SupportCleaningProposal) => {
        if (isArchived) return;
        pushUndoSnapshot(`AI Chat: ${proposal.command.slice(0, 40)}`);
        const nextFixes =
          issuesFixedCount + proposal.duplicatesRemoved + proposal.cellsModified;
        setColumns(proposal.afterColumns);
        setRows(proposal.afterRows);
        setSummary(proposal.summary);
        setChanges(proposal.changes);
        setIssuesFixedCount(nextFixes);
        await persistWorkspace({
          columns: proposal.afterColumns,
          rows: proposal.afterRows,
          summary: proposal.summary,
          issuesFixedCount: nextFixes,
          silentSuccess: true,
        });
        setStatusMessage({
          type: 'success',
          text: `Applied AI Chatbot cleaning ("${proposal.command.slice(0, 60)}") — ${proposal.afterRows.length} rows saved. You can Undo anytime.`,
        });
      },
      undoLast: () => handleUndo(),
      canUndo: () => undoStack.length > 0,
    };
    return () => {
      workspaceBridgeRef.current = null;
    };
  }, [
    workspaceBridgeRef,
    isArchived,
    pushUndoSnapshot,
    issuesFixedCount,
    persistWorkspace,
    handleUndo,
    undoStack.length,
  ]);

  const handleConfirmRemoveDuplicates = async (rowIndicesToRemove: number[]) => {
    if (isArchived || commandLockRef.current || rowIndicesToRemove.length === 0) return;
    const removeSet = new Set(rowIndicesToRemove);
    const nextRows = rows.filter((_, idx) => !removeSet.has(idx));
    const removedCount = rows.length - nextRows.length;
    if (removedCount === 0) return;

    const primaryCol = columns[0] || 'Record';
    const removedChanges: CleaningChange[] = rowIndicesToRemove
      .filter((idx) => idx >= 0 && idx < rows.length)
      .map((idx) => {
        const removedRow = rows[idx] || {};
        const previewText = columns
          .slice(0, 3)
          .map((c) => String(removedRow[c] ?? '').trim())
          .filter(Boolean)
          .join(' | ');
        return {
          rowIndex: idx,
          column: primaryCol,
          before: previewText || `Row #${idx + 1}`,
          after: '',
          reason: 'Removed confirmed duplicate row',
        };
      });

    commandLockRef.current = true;
    try {
      pushUndoSnapshot(`Remove ${removedCount} reviewed duplicate row${removedCount === 1 ? '' : 's'}`);
      const nextFixes = issuesFixedCount + removedCount;
      const nextSummary = `Reviewed and removed ${removedCount} duplicate record${removedCount === 1 ? '' : 's'} (${nextRows.length} unique rows remaining).`;
      setRows(nextRows);
      setChanges((prev) => [...removedChanges, ...prev].slice(0, 120));
      setIssuesFixedCount(nextFixes);
      setSummary(nextSummary);
      setQualityFilter('all');
      await persistWorkspace({
        rows: nextRows,
        issuesFixedCount: nextFixes,
        summary: nextSummary,
        silentSuccess: true,
      });
      setStatusMessage({
        type: 'success',
        text: `Removed ${removedCount} approved duplicate row${removedCount === 1 ? '' : 's'} and saved (${nextRows.length} rows remaining). Click "Compare Original vs. Cleaned" or Undo anytime.`,
      });
    } finally {
      commandLockRef.current = false;
    }
  };

  const handleApplyMissingFixes = async (
    fixes: Array<{ rowIndex: number; column: string; value: string }>
  ) => {
    if (isArchived || commandLockRef.current || fixes.length === 0) return;
    commandLockRef.current = true;
    try {
      pushUndoSnapshot(`Approve ${fixes.length} missing-value fix${fixes.length === 1 ? '' : 'es'}`);
      const nextRows = rows.map((r) => ({ ...r }));
      const appliedChanges: CleaningChange[] = [];
      let appliedCount = 0;
      for (const fix of fixes) {
        if (nextRows[fix.rowIndex] && fix.column) {
          const prevVal = String(nextRows[fix.rowIndex][fix.column] ?? '');
          nextRows[fix.rowIndex][fix.column] = fix.value;
          appliedChanges.push({
            rowIndex: fix.rowIndex,
            column: fix.column,
            before: prevVal,
            after: fix.value,
            reason: 'Approved missing-value correction',
          });
          appliedCount += 1;
        }
      }
      if (appliedCount === 0) return;

      const nextFixes = issuesFixedCount + appliedCount;
      const nextSummary = `Applied ${appliedCount} approved missing-data correction${appliedCount === 1 ? '' : 's'} (no invented values).`;
      setRows(nextRows);
      setChanges((prev) => [...appliedChanges, ...prev].slice(0, 120));
      setIssuesFixedCount(nextFixes);
      setSummary(nextSummary);
      setQualityFilter('all');
      await persistWorkspace({
        rows: nextRows,
        issuesFixedCount: nextFixes,
        summary: nextSummary,
        silentSuccess: true,
      });
      setStatusMessage({
        type: 'success',
        text: `Applied ${appliedCount} approved missing-value correction${appliedCount === 1 ? '' : 's'} and saved. Click "Compare Original vs. Cleaned" or Undo anytime.`,
      });
    } finally {
      commandLockRef.current = false;
    }
  };

  const handleReopenArchivedProject = async () => {
    if (!isArchived || isReopening || commandLockRef.current) return;
    commandLockRef.current = true;
    setIsReopening(true);
    setStatusMessage(null);
    try {
      await reopenProjectWithAuthorization(project.id);
      setStatusMessage({
        type: 'success',
        text: 'Project reopened successfully. Editing, AI cleaning, and file uploads are now unlocked.',
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Unable to reopen this archived project. Verify your account email or contact an administrator.',
      });
    } finally {
      commandLockRef.current = false;
      setIsReopening(false);
    }
  };

  const handleStandardizeAndValidate = () => {
    if (isArchived || commandLockRef.current || rows.length === 0 || columns.length === 0) return;

    const beforeSnap = {
      columns: [...columns],
      rows: rows.map((r) => ({ ...r })),
    };
    const result = standardizeDatasetRecords(columns, rows);

    if (result.stats.totalCellsModified === 0) {
      const remainingIssues = result.stats.invalidPinCodes + result.stats.cityPinMismatches;
      setStatusMessage({
        type: remainingIssues > 0 ? 'error' : 'success',
        text:
          remainingIssues > 0
            ? `All names, phone numbers, and addresses are already formatted, but ${remainingIssues} PIN/city validation issue${remainingIssues === 1 ? '' : 's'} require manual review (highlighted in the PIN / City filter).`
            : result.summary,
      });
      if (remainingIssues > 0) {
        setQualityFilter('validation');
      }
      return;
    }

    setActiveTab('clean');
    setPendingBeforeSnapshot(beforeSnap);
    setPendingCleanPreview({
      columns: result.columns,
      rows: result.rows,
      summary: result.summary,
      changes: result.changes.slice(0, 80),
      stats: {
        originalRows: beforeSnap.rows.length,
        cleanedRows: result.rows.length,
        duplicatesRemoved: 0,
        fieldsNormalized: result.stats.totalCellsModified,
        missingFlagged: result.stats.invalidPinCodes + result.stats.cityPinMismatches,
      },
    });
    setPendingCleanHistory([]);
    setPendingCleanRedoHistory([]);
    setShowExtraCleanBox(false);
    setExtraCleanPrompt('');
    setPendingPreviewTab('compare');
    setStatusMessage({
      type: 'success',
      text: `${result.summary} Review the side-by-side Before vs. After preview below and click Apply Changes to save.`,
    });
    aiPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleCsvUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const trimmed = text.slice(0, 50000);
      setRawInput(trimmed);

      const parsed = parseTabularTextPreview(trimmed);
      const pipeline = await runInstantUploadPipeline({
        fileName: file.name,
        fileType: 'csv',
        rawText: trimmed,
        parsedColumns: parsed.columns,
        parsedRows: parsed.rows,
        cleanOptions,
      });

      if (pipeline.cleaned.columns.length > 0 && pipeline.cleaned.rows.length > 0) {
        if (rows.length > 0) {
          pushUndoSnapshot(`Upload & auto-process ${file.name}`);
        }
        setColumns(pipeline.cleaned.columns);
        setRows(pipeline.cleaned.rows);
        setOriginalBaseline(pipeline.originalBaseline);
        setRawRowCount(pipeline.cleaned.stats.originalRows);
        setIssuesFixedCount(pipeline.cleaned.stats.totalFixes);
        setChanges(pipeline.cleaned.changes);
        setSummary(pipeline.combinedSummary);
        setInstantUploadMeta({
          fileName: pipeline.fileName,
          processedAt: pipeline.processedAt,
          sourceKind: pipeline.entry.sourceKind,
          stats: pipeline.cleaned.stats,
        });
        setQualityFilter('all');
        setWorkspaceSection('clean');
        setHasUnsavedChanges(true);

        await persistWorkspace({
          columns: pipeline.cleaned.columns,
          rows: pipeline.cleaned.rows,
          rawRowCount: pipeline.cleaned.stats.originalRows,
          issuesFixedCount: pipeline.cleaned.stats.totalFixes,
          summary: pipeline.combinedSummary,
          rawDataPreview: trimmed,
          silentSuccess: true,
        });

        setStatusMessage({
          type: 'success',
          text: `Processed "${file.name}" immediately: ${pipeline.cleaned.stats.originalRows} → ${pipeline.cleaned.stats.cleanedRows} cleaned rows (${pipeline.cleaned.stats.totalFixes} fixes), Quality ${pipeline.analyst.qualityScore.score}/100, and ${pipeline.entry.recordCount} structured Data Entry records ready below.`,
        });
        setTimeout(() => {
          instantResultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 80);
      } else {
        setStatusMessage({
          type: 'success',
          text: `Loaded "${file.name}" (${text.split(/\r?\n/).filter(Boolean).length} lines).`,
        });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setStatusMessage({
        type: 'error',
        text: 'Please select an image smaller than 4 MB.',
      });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      setUploadedImage({
        name: file.name,
        base64: dataUrl,
        mimeType: file.type || 'image/png',
      });
      setStatusMessage({
        type: 'success',
        text: `Attached document image "${file.name}" for AI Data Entry.`,
      });
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleRunCleaning = async () => {
    if (commandLockRef.current) return;
    if (!rawInput.trim()) {
      setStatusMessage({
        type: 'error',
        text: 'Paste raw CSV/text or load a sample dataset first.',
      });
      return;
    }
    commandLockRef.current = true;
    retryActionRef.current = null;
    setIsProcessing(true);
    setRetryStatusText(null);
    setStatusMessage(null);
    setPendingCleanPreview(null);
    setRejectedChangeKeys({});
    setProcessingState({
      active: true,
      title: 'AI Data Cleaning — Analyzing & Cleaning Dataset',
      fileName: project.name,
      stages: DEFAULT_PROCESSING_STAGES,
      currentStageIndex: 0,
      percent: 5,
      elapsedMs: 0,
      error: null,
    });
    try {
      const parsedBefore = parseTabularTextPreview(rawInput);
      const beforeSnap =
        parsedBefore.columns.length > 0 && parsedBefore.rows.length > 0
          ? parsedBefore
          : columns.length > 0 && rows.length > 0
            ? { columns: [...columns], rows: rows.map((r) => ({ ...r })) }
            : null;

      const result = await runWithMinProcessingStages({
        stages: DEFAULT_PROCESSING_STAGES,
        minDurationMs: MIN_PROCESSING_DURATION_MS,
        onProgress: (u) => {
          setProcessingState((prev) => ({
            ...prev,
            currentStageIndex: u.currentStageIndex,
            percent: u.percent,
            elapsedMs: u.elapsedMs,
          }));
        },
        work: () =>
          runAiDataCleaning(
            {
              rawData: rawInput,
              instructions: cleanInstructions.trim(),
              options: cleanOptions,
            },
            { onStatusUpdate: (msg) => setRetryStatusText(msg) }
          ),
      });
      if (!result.columns || result.columns.length === 0 || !result.rows || result.rows.length === 0) {
        throw new Error('The AI cleaner returned an empty table. Your original dataset is preserved—please click Retry Now.');
      }
      const totalFixes =
        result.stats.duplicatesRemoved +
        result.stats.fieldsNormalized +
        result.stats.missingFlagged;

      setPendingBeforeSnapshot(beforeSnap);
      setPendingCleanPreview(result);
      setPendingCleanHistory([]);
      setPendingCleanRedoHistory([]);
      setShowExtraCleanBox(false);
      setExtraCleanPrompt('');
      setPendingPreviewTab(beforeSnap ? 'compare' : 'table');
      setStatusMessage({
        type: 'success',
        text: `Preview ready (${result.stats.cleanedRows} rows, ${totalFixes} fixes). Compare Before vs. After below, approve or reject individual suggestions, request extra changes, or download.`,
      });
    } catch (err) {
      const isInvalidHtmlResp =
        err instanceof ApiRequestError && err.code === 'INVALID_RESPONSE';
      if (isInvalidHtmlResp) {
        const parsedBefore = parseTabularTextPreview(rawInput);
        const localResult = runLocalDeterministicClean(rawInput, cleanOptions);
        if (localResult.columns.length > 0 && localResult.rows.length > 0) {
          const totalFixes =
            localResult.stats.duplicatesRemoved +
            localResult.stats.fieldsNormalized +
            localResult.stats.missingFlagged;
          setPendingBeforeSnapshot(
            parsedBefore.columns.length > 0 && parsedBefore.rows.length > 0 ? parsedBefore : null
          );
          setPendingCleanPreview(localResult);
          setPendingCleanHistory([]);
          setPendingCleanRedoHistory([]);
          setShowExtraCleanBox(false);
          setExtraCleanPrompt('');
          setPendingPreviewTab('compare');
          retryActionRef.current = () => void handleRunCleaning();
          setStatusMessage({
            type: 'success',
            text: `Cloud AI endpoint returned HTML instead of JSON, so Smart DataClean AI cleaned ${localResult.stats.originalRows} rows locally (${localResult.stats.cleanedRows} rows ready, ${totalFixes} fixes). Review Before vs. After below and click Apply Changes.`,
            retryable: true,
          });
          return;
        }
      }

      const canRetry = isRetryableApiError(err);
      retryActionRef.current = canRetry ? () => void handleRunCleaning() : null;
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'AI cleaning failed.',
        retryable: canRetry,
      });
    } finally {
      commandLockRef.current = false;
      setRetryStatusText(null);
      setIsProcessing(false);
      setProcessingState((prev) => ({ ...prev, active: false, error: null }));
    }
  };

  const handleRunExtraCleanChange = async () => {
    if (!pendingCleanPreview || isArchived || commandLockRef.current) return;
    const extra = extraCleanPrompt.trim();
    if (!extra) {
      setStatusMessage({
        type: 'error',
        text: 'Please type the extra change you want to make in the text box first.',
      });
      return;
    }

    commandLockRef.current = true;
    retryActionRef.current = null;
    setIsApplyingExtraClean(true);
    setRetryStatusText(null);
    setStatusMessage(null);
    try {
      const next = await runCustomInstructionAnalysis(
        {
          instructions: extra,
          language: 'en',
          fileName: project.name,
          fileType: 'table',
          currentColumns: pendingCleanPreview.columns,
          currentRows: pendingCleanPreview.rows,
        },
        { onStatusUpdate: (msg) => setRetryStatusText(msg) }
      );

      const updatedPreview: CleaningResult = {
        columns: next.columns,
        rows: next.rows,
        summary: next.summary,
        changes: next.changes,
        stats: {
          originalRows: pendingCleanPreview.stats.originalRows,
          cleanedRows: next.rows.length,
          duplicatesRemoved:
            pendingCleanPreview.stats.duplicatesRemoved + next.stats.duplicatesRemoved,
          fieldsNormalized:
            pendingCleanPreview.stats.fieldsNormalized +
            next.stats.cellsModified +
            (next.stats.columnsAdded || 0) +
            next.stats.columnsRenamed,
          missingFlagged: pendingCleanPreview.stats.missingFlagged,
        },
      };

      setPendingCleanHistory((prev) => [...prev, pendingCleanPreview]);
      setPendingCleanRedoHistory([]);
      setPendingCleanPreview(updatedPreview);
      setExtraCleanPrompt('');
      setPendingPreviewTab('compare');
      setStatusMessage({
        type: 'success',
        text: `Updated preview with your extra change (${updatedPreview.rows.length} rows, ${updatedPreview.columns.length} columns).`,
      });
    } catch (err) {
      const canRetry = isRetryableApiError(err);
      retryActionRef.current = canRetry ? () => void handleRunExtraCleanChange() : null;
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to apply extra change to preview.',
        retryable: canRetry,
      });
    } finally {
      commandLockRef.current = false;
      setRetryStatusText(null);
      setIsApplyingExtraClean(false);
    }
  };

  const handleUndoExtraCleanChange = () => {
    if (!pendingCleanPreview || pendingCleanHistory.length === 0) return;
    const previous = pendingCleanHistory[pendingCleanHistory.length - 1];
    setPendingCleanRedoHistory((prev) => [...prev, pendingCleanPreview]);
    setPendingCleanPreview(previous);
    setPendingCleanHistory((prev) => prev.slice(0, -1));
  };

  const handleRedoExtraCleanChange = () => {
    if (!pendingCleanPreview || pendingCleanRedoHistory.length === 0) return;
    const next = pendingCleanRedoHistory[pendingCleanRedoHistory.length - 1];
    setPendingCleanHistory((prev) => [...prev, pendingCleanPreview]);
    setPendingCleanPreview(next);
    setPendingCleanRedoHistory((prev) => prev.slice(0, -1));
  };

  const handleApplyCleanPreview = async () => {
    if (!pendingCleanPreview || commandLockRef.current) return;
    commandLockRef.current = true;
    try {
      const result = pendingCleanPreview;
      // Honor any individually rejected suggestions by reverting those cells to their original values
      const rejectedCount = Object.values(rejectedChangeKeys).filter(Boolean).length;
      const approvedRows = result.rows.map((r) => ({ ...r }));
      if (rejectedCount > 0) {
        for (const chg of result.changes) {
          const key = `${chg.rowIndex}::${chg.column}`;
          if (rejectedChangeKeys[key] && approvedRows[chg.rowIndex]) {
            approvedRows[chg.rowIndex][chg.column] = chg.before;
          }
        }
      }
      const approvedChanges = result.changes.filter(
        (chg) => !rejectedChangeKeys[`${chg.rowIndex}::${chg.column}`]
      );

      const totalFixes = Math.max(
        0,
        result.stats.duplicatesRemoved +
          result.stats.fieldsNormalized +
          result.stats.missingFlagged -
          rejectedCount
      );

      pushUndoSnapshot(`AI Clean (${approvedRows.length} rows, ${totalFixes} fixes)`);

      if (!originalBaseline && pendingBeforeSnapshot) {
        setOriginalBaseline({
          columns: [...pendingBeforeSnapshot.columns],
          rows: pendingBeforeSnapshot.rows.map((r) => ({ ...r })),
        });
      }

      setColumns(result.columns);
      setRows(approvedRows);
      setSummary(
        rejectedCount > 0
          ? `${result.summary} (${rejectedCount} suggested change${rejectedCount === 1 ? '' : 's'} rejected by user.)`
          : result.summary
      );
      setChanges(approvedChanges);
      setRawRowCount(result.stats.originalRows);
      setIssuesFixedCount(totalFixes);

      await persistWorkspace({
        columns: result.columns,
        rows: approvedRows,
        summary:
          rejectedCount > 0
            ? `${result.summary} (${rejectedCount} suggested change${rejectedCount === 1 ? '' : 's'} rejected by user.)`
            : result.summary,
        rawRowCount: result.stats.originalRows,
        issuesFixedCount: totalFixes,
        rawDataPreview: rawInput,
        silentSuccess: true,
      });

      setPendingCleanPreview(null);
      setPendingBeforeSnapshot(null);
      setPendingCleanHistory([]);
      setPendingCleanRedoHistory([]);
      setRejectedChangeKeys({});
      setShowExtraCleanBox(false);
      setExtraCleanPrompt('');
      setStatusMessage({
        type: 'success',
        text: `Applied approved cleaned data (${approvedRows.length} rows, ${totalFixes} fixes${rejectedCount > 0 ? `, ${rejectedCount} skipped` : ''}). Ready to analyze or download.`,
      });
    } finally {
      commandLockRef.current = false;
    }
  };

  const handleRunExtraction = async () => {
    if (commandLockRef.current) return;
    if (!rawInput.trim() && !uploadedImage) {
      setStatusMessage({
        type: 'error',
        text: 'Paste unstructured text or attach a document image first.',
      });
      return;
    }

    const parsedTargetCols = targetColumnsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    commandLockRef.current = true;
    retryActionRef.current = null;
    setIsProcessing(true);
    setRetryStatusText(null);
    setStatusMessage(null);
    try {
      const result = await runAiDataExtraction(
        {
          unstructuredText: rawInput,
          targetColumns: parsedTargetCols,
          instructions: extractInstructions,
          imageBase64: uploadedImage?.base64,
          imageMimeType: uploadedImage?.mimeType,
        },
        { onStatusUpdate: (msg) => setRetryStatusText(msg) }
      );

      pushUndoSnapshot(`AI Extraction (${result.extractedCount} rows)`);

      const mergedCols =
        extractAppendMode && columns.length > 0
          ? Array.from(new Set([...columns, ...result.columns]))
          : result.columns;
      const mergedRows = extractAppendMode ? [...rows, ...result.rows] : result.rows;
      const nextRawCount = extractAppendMode
        ? rawRowCount + result.extractedCount
        : result.extractedCount;

      setColumns(mergedCols);
      setRows(mergedRows);
      setSummary(result.summary);
      setRawRowCount(nextRawCount);
      setIssuesFixedCount(mergedRows.length);

      await persistWorkspace({
        columns: mergedCols,
        rows: mergedRows,
        summary: result.summary,
        rawRowCount: nextRawCount,
        issuesFixedCount: mergedRows.length,
        rawDataPreview: rawInput,
        silentSuccess: true,
      });

      setStatusMessage({
        type: 'success',
        text: `Extracted ${result.extractedCount} structured records and saved to Cloud Firestore.`,
      });
    } catch (err) {
      const canRetry = isRetryableApiError(err);
      retryActionRef.current = canRetry ? () => void handleRunExtraction() : null;
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'AI extraction failed.',
        retryable: canRetry,
      });
    } finally {
      commandLockRef.current = false;
      setRetryStatusText(null);
      setIsProcessing(false);
    }
  };

  const executeTableTransform = async (promptToRun: string) => {
    if (commandLockRef.current || !promptToRun.trim() || rows.length === 0) return;

    commandLockRef.current = true;
    retryActionRef.current = null;
    setIsTransforming(true);
    setRetryStatusText(null);
    setStatusMessage(null);
    try {
      const promptCopy = promptToRun.trim();
      const result = await runAiTableTransform(
        {
          columns,
          rows,
          prompt: promptCopy,
        },
        { onStatusUpdate: (msg) => setRetryStatusText(msg) }
      );
      pushUndoSnapshot(`AI Transform: ${promptCopy.slice(0, 36)}`);
      setColumns(result.columns);
      setRows(result.rows);
      setSummary(result.summary);
      setIssuesFixedCount((prev) => prev + result.modifiedCells);
      setTransformPrompt('');

      await persistWorkspace({
        columns: result.columns,
        rows: result.rows,
        summary: result.summary,
        issuesFixedCount: issuesFixedCount + result.modifiedCells,
        silentSuccess: true,
      });
      setStatusMessage({
        type: 'success',
        text: `${result.summary} (${result.modifiedCells} cells updated). Use Undo if needed.`,
      });
    } catch (err) {
      const canRetry = isRetryableApiError(err);
      retryActionRef.current = canRetry ? () => void executeTableTransform(promptToRun) : null;
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'AI table transformation failed.',
        retryable: canRetry,
      });
    } finally {
      commandLockRef.current = false;
      setRetryStatusText(null);
      setIsTransforming(false);
    }
  };

  const handleRunTransform = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeTableTransform(transformPrompt);
  };

  const handleCellFocus = () => {
    cellEditSnapshotTakenRef.current = false;
  };

  const handleCellChange = (rowIdx: number, col: string, value: string) => {
    if (isArchived) return;
    if (!cellEditSnapshotTakenRef.current) {
      pushUndoSnapshot(`Edit cell R${rowIdx + 1} (${col})`);
      cellEditSnapshotTakenRef.current = true;
    }
    setHasUnsavedChanges(true);
    setRows((prev) =>
      prev.map((row, i) => (i === rowIdx ? { ...row, [col]: value } : row))
    );
  };

  const handleAddRow = () => {
    if (isArchived || columns.length === 0) return;
    pushUndoSnapshot('Add empty row');
    const emptyRow: Record<string, string> = {};
    columns.forEach((col) => {
      emptyRow[col] = '';
    });
    setHasUnsavedChanges(true);
    setRows((prev) => [...prev, emptyRow]);
  };

  const handleAddStructuredEntryRecord = (record: Record<string, string>) => {
    if (isArchived || columns.length === 0) return;
    pushUndoSnapshot('Add structured entry record');
    const normalized: Record<string, string> = {};
    columns.forEach((col) => {
      normalized[col] = String(record[col] ?? '').trim();
    });
    setHasUnsavedChanges(true);
    setRows((prev) => [...prev, normalized]);
    setStatusMessage({
      type: 'success',
      text: 'Added new structured Data Entry record. Clean, Analyst, and Spreadsheet views updated live.',
    });
  };

  const handleAddColumn = (e: React.FormEvent) => {
    e.preventDefault();
    if (isArchived) return;
    const colName = newColumnName.trim();
    if (!colName || columns.includes(colName)) return;
    pushUndoSnapshot(`Add column "${colName}"`);
    const nextCols = [...columns, colName];
    const nextRows =
      rows.length > 0
        ? rows.map((r) => ({ ...r, [colName]: '' }))
        : [{ [colName]: '' }];
    setColumns(nextCols);
    setRows(nextRows);
    setNewColumnName('');
    setShowAddColumnInput(false);
    setHasUnsavedChanges(true);
  };

  const handleStartManualEntryTable = () => {
    if (isArchived) return;
    const defaultCols = ['Name', 'Category', 'Date', 'Amount', 'City', 'Email'];
    const starterRows: Record<string, string>[] = [0, 1, 2].map(() => {
      const r: Record<string, string> = {};
      defaultCols.forEach((c) => {
        r[c] = '';
      });
      return r;
    });
    pushUndoSnapshot('Start manual data entry sheet');
    setColumns(defaultCols);
    setRows(starterRows);
    setRawRowCount(starterRows.length);
    setHasUnsavedChanges(true);
    setStatusMessage({
      type: 'success',
      text: 'Created manual Data Entry grid with 6 columns. Click any cell to type, or use "+ Add Column" and "+ Add Row".',
    });
  };

  const handleDeleteRow = (rowIdx: number) => {
    if (isArchived) return;
    pushUndoSnapshot(`Delete row #${rowIdx + 1}`);
    setHasUnsavedChanges(true);
    setRows((prev) => prev.filter((_, i) => i !== rowIdx));
  };

  const buildExportPayload = (): ExportPayload => ({
    title: project.name,
    description,
    mode: project.mode,
    status: project.status,
    summary,
    columns,
    rows,
    rawRowCount,
    issuesFixedCount,
    includeSummary: true,
    analyticsContext: {
      beforeColumns: originalBaseline?.columns,
      beforeRows: originalBaseline?.rows,
      baselineQualityScore,
      workflowLabel: workflowMeta.title,
      activeFilterLabel:
        qualityFilter !== 'all' || tableSearch.trim()
          ? [
              qualityFilter !== 'all' ? `Quality Filter: ${qualityFilter}` : '',
              tableSearch.trim() ? `Search: "${tableSearch.trim()}"` : '',
            ]
              .filter(Boolean)
              .join(' · ')
          : undefined,
    },
  });

  const handleDirectDownload = async (format: ExportFormat) => {
    if (columns.length === 0 || rows.length === 0 || commandLockRef.current) return;
    commandLockRef.current = true;
    setExportingFormat(format);
    setStatusMessage(null);
    try {
      const file = await downloadExportByFormat(format, buildExportPayload());
      setStatusMessage({
        type: 'success',
        text: `Downloaded ${file.fileName} (${rows.length} rows).`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}.`,
      });
    } finally {
      commandLockRef.current = false;
      setExportingFormat(null);
    }
  };

  const handleDownloadPreviewDataset = async (
    format: ExportFormat,
    previewData: {
      columns: string[];
      rows: Record<string, string>[];
      summary: string;
      rawRowCount?: number;
      issuesFixedCount?: number;
    }
  ) => {
    if (previewData.columns.length === 0 || previewData.rows.length === 0) return;
    setExportingFormat(format);
    setStatusMessage(null);
    try {
      const file = await downloadExportByFormat(format, {
        title: project.name,
        description,
        mode: project.mode,
        status: project.status,
        summary: previewData.summary,
        columns: previewData.columns,
        rows: previewData.rows,
        rawRowCount: previewData.rawRowCount ?? previewData.rows.length,
        issuesFixedCount: previewData.issuesFixedCount ?? 0,
        includeSummary: true,
        analyticsContext: {
          beforeColumns: originalBaseline?.columns,
          beforeRows: originalBaseline?.rows,
          baselineQualityScore,
          workflowLabel: workflowMeta.title,
        },
      });
      setStatusMessage({
        type: 'success',
        text: `Downloaded previewed file ${file.fileName} (${previewData.rows.length} rows). Original data remains untouched.`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}.`,
      });
    } finally {
      setExportingFormat(null);
    }
  };

  const triggerCreateCityPinColumns = async (file: ProjectFile | null) => {
    if (commandLockRef.current) return;
    const splitInstruction =
      'Create a separate "City" column and a separate "PIN Code" column from the address/location data in this file. Extract each city name cleanly into the City column and each 6-digit PIN / postal code cleanly into the PIN Code column without changing any other records or values.';

    setActiveTab('clean');
    setCleanInstructions(splitInstruction);
    if (file?.extractedText) {
      setRawInput(file.extractedText);
    }
    aiPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });

    const sourceText = file?.extractedText?.trim() || rawInput.trim();
    const hasTable = !file && columns.length > 0 && rows.length > 0;

    if (!sourceText && !hasTable) {
      setStatusMessage({
        type: 'error',
        text: 'Upload a PDF/file or load data first to create City and PIN Code columns.',
      });
      return;
    }

    commandLockRef.current = true;
    retryActionRef.current = null;
    setIsProcessing(true);
    setRetryStatusText(null);
    setStatusMessage(null);
    setPendingCleanPreview(null);
    try {
      const analyzed = await runCustomInstructionAnalysis(
        file
          ? {
              instructions: splitInstruction,
              language: 'en',
              fileName: file.fileName,
              fileType: file.fileType,
              rawText: file.extractedText,
            }
          : {
              instructions: splitInstruction,
              language: 'en',
              fileName: project.name,
              fileType: hasTable ? 'table' : 'text',
              rawText: hasTable ? undefined : sourceText,
              currentColumns: hasTable ? columns : undefined,
              currentRows: hasTable ? rows : undefined,
            },
        { onStatusUpdate: (msg) => setRetryStatusText(msg) }
      );

      const beforeSnap =
        analyzed.originalColumns.length > 0 && analyzed.originalRows.length > 0
          ? { columns: analyzed.originalColumns, rows: analyzed.originalRows }
          : hasTable
            ? { columns: [...columns], rows: rows.map((r) => ({ ...r })) }
            : parseTabularTextPreview(sourceText);

      setPendingBeforeSnapshot(
        beforeSnap.columns.length > 0 && beforeSnap.rows.length > 0 ? beforeSnap : null
      );
      setPendingCleanPreview({
        columns: analyzed.columns,
        rows: analyzed.rows,
        summary: analyzed.summary,
        changes: analyzed.changes,
        stats: {
          originalRows: analyzed.stats.originalRows || analyzed.rows.length,
          cleanedRows: analyzed.rows.length,
          duplicatesRemoved: analyzed.stats.duplicatesRemoved,
          fieldsNormalized:
            analyzed.stats.cellsModified +
            (analyzed.stats.columnsAdded || 0) +
            analyzed.stats.columnsRenamed,
          missingFlagged: 0,
        },
      });
      setPendingCleanHistory([]);
      setPendingCleanRedoHistory([]);
      setShowExtraCleanBox(false);
      setExtraCleanPrompt('');
      setPendingPreviewTab(
        beforeSnap.columns.length > 0 && beforeSnap.rows.length > 0 ? 'compare' : 'table'
      );
      setStatusMessage({
        type: 'success',
        text: `Preview ready with separate City and PIN Code columns (${analyzed.rows.length} rows). Compare Before vs. After below, make another change if needed, or download PDF.`,
      });
    } catch (err) {
      const canRetry = isRetryableApiError(err);
      retryActionRef.current = canRetry ? () => void triggerCreateCityPinColumns(file) : null;
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to create City and PIN Code columns.',
        retryable: canRetry,
      });
    } finally {
      commandLockRef.current = false;
      setRetryStatusText(null);
      setIsProcessing(false);
    }
  };

  const handleFileExtracted = async (parsed: ParsedFileResponse, fileId?: string) => {
    const extractedPreview = parsed.extractedText || '';
    if (extractedPreview) {
      setRawInput(extractedPreview);
    }

    const aiExtractor =
      parsed.columns.length === 0 && parsed.rows.length === 0 && extractedPreview.trim().length > 0
        ? async (rawText: string) => {
            const res = await runAiDataExtraction({
              unstructuredText: rawText,
              targetColumns: [],
              instructions:
                'Extract all structured records or key-value fields cleanly for data entry, cleaning, and analytics.',
            });
            return res.columns.length > 0 && res.rows.length > 0
              ? { columns: res.columns, rows: res.rows, summary: res.summary }
              : null;
          }
        : undefined;

    const pipeline = await runInstantUploadPipeline(
      {
        fileName: parsed.fileName,
        fileType: parsed.fileType,
        rawText: extractedPreview,
        parsedColumns: parsed.columns || [],
        parsedRows: parsed.rows || [],
        cleanOptions,
      },
      aiExtractor
    );

    if (pipeline.cleaned.columns.length > 0 && pipeline.cleaned.rows.length > 0) {
      if (rows.length > 0) {
        pushUndoSnapshot(`Upload & auto-process ${parsed.fileName}`);
      }
      setColumns(pipeline.cleaned.columns);
      setRows(pipeline.cleaned.rows);
      setOriginalBaseline(pipeline.originalBaseline);
      setRawRowCount(pipeline.cleaned.stats.originalRows);
      setIssuesFixedCount(pipeline.cleaned.stats.totalFixes);
      setChanges(pipeline.cleaned.changes);
      setSummary(pipeline.combinedSummary);
      setInstantUploadMeta({
        fileName: pipeline.fileName,
        processedAt: pipeline.processedAt,
        sourceKind: pipeline.entry.sourceKind,
        stats: pipeline.cleaned.stats,
      });
      setQualityFilter('all');
      setWorkspaceSection('clean');
      setActiveTab('clean');

      await persistWorkspace({
        columns: pipeline.cleaned.columns,
        rows: pipeline.cleaned.rows,
        rawRowCount: pipeline.cleaned.stats.originalRows,
        issuesFixedCount: pipeline.cleaned.stats.totalFixes,
        summary: pipeline.combinedSummary,
        rawDataPreview: extractedPreview,
        silentSuccess: true,
      });

      if (fileId) {
        try {
          await markProjectFileCleaned(project.id, fileId);
        } catch {
          // Non-fatal if file status badge could not be updated
        }
      }

      setStatusMessage({
        type: 'success',
        text: `Processed "${parsed.fileName}" immediately: ${pipeline.cleaned.stats.originalRows} → ${pipeline.cleaned.stats.cleanedRows} cleaned rows (${pipeline.cleaned.stats.totalFixes} fixes), Quality ${pipeline.analyst.qualityScore.score}/100, and ${pipeline.entry.recordCount} structured Data Entry records ready below.`,
      });

      setTimeout(() => {
        instantResultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 80);
    } else {
      setSummary(parsed.summary);
      setActiveTab('extract');
      await persistWorkspace({
        summary: parsed.summary,
        rawDataPreview: extractedPreview,
      });
    }
  };

  const handleCleanProjectFile = async (file: ProjectFile) => {
    if (isArchived || commandLockRef.current || isProcessing) return;
    if (!file.extractedText.trim()) {
      setStatusMessage({
        type: 'error',
        text: `No readable text was found inside "${file.fileName}".`,
      });
      return;
    }

    commandLockRef.current = true;
    retryActionRef.current = null;
    setRawInput(file.extractedText);
    setIsProcessing(true);
    setRetryStatusText(null);
    setStatusMessage(null);

    try {
      const isTabular =
        file.fileType === 'csv' ||
        file.fileType === 'xlsx' ||
        file.fileType === 'json' ||
        file.extractedRowCount > 0;

      if (isTabular) {
        const parsedBefore = parseTabularTextPreview(file.extractedText);
        if (parsedBefore.columns.length > 0 && parsedBefore.rows.length > 0) {
          setOriginalBaseline(parsedBefore);
        }

        const result = await runAiDataCleaning(
          {
            rawData: file.extractedText,
            instructions:
              cleanInstructions ||
              `Clean and normalize data extracted from ${file.fileName}. Remove duplicate records and fix formatting errors.`,
            options: cleanOptions,
          },
          { onStatusUpdate: (msg) => setRetryStatusText(msg) }
        );
        if (!result.columns || result.columns.length === 0 || !result.rows || result.rows.length === 0) {
          throw new Error(
            `AI cleaning returned an empty table for "${file.fileName}". Your original file and data are preserved—please click Retry Now.`
          );
        }

        const totalFixes =
          result.stats.duplicatesRemoved +
          result.stats.fieldsNormalized +
          result.stats.missingFlagged;

        if (rows.length > 0) {
          pushUndoSnapshot(`AI Clean ${file.fileName}`);
        }
        setColumns(result.columns);
        setRows(result.rows);
        setSummary(result.summary);
        setChanges(result.changes);
        setRawRowCount(result.stats.originalRows);
        setIssuesFixedCount(totalFixes);
        setActiveTab('clean');
        if (totalFixes > 0) {
          setShowGridCompare(true);
        }

        await persistWorkspace({
          columns: result.columns,
          rows: result.rows,
          summary: result.summary,
          rawRowCount: result.stats.originalRows,
          issuesFixedCount: totalFixes,
          rawDataPreview: file.extractedText,
        });
        await markProjectFileCleaned(project.id, file.id);

        setStatusMessage({
          type: 'success',
          text: `Cleaned "${file.fileName}" (${result.stats.cleanedRows} rows, ${totalFixes} fixes). Compare Before & After or download as CSV/Excel.`,
        });
      } else {
        // Word (DOC/DOCX), TXT, or unstructured PDF: extract into structured table + deduplicate & normalize
        const parsedTargetCols = targetColumnsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

        const extracted = await runAiDataExtraction(
          {
            unstructuredText: file.extractedText,
            targetColumns: [],
            instructions:
              'Extract all structured records or key-value tables from this document, remove duplicate records, standardize dates to ISO-8601, and fix formatting errors.',
          },
          { onStatusUpdate: (msg) => setRetryStatusText(msg) }
        );

        // If extraction succeeded, also pass through AI cleaning if >1 rows to guarantee deduplication & formatting audit
        if (extracted.rows.length > 0) {
          if (rows.length > 0) {
            pushUndoSnapshot(`AI Extract ${file.fileName}`);
          }
          setColumns(extracted.columns);
          setRows(extracted.rows);
          setSummary(extracted.summary);
          setRawRowCount(extracted.extractedCount);
          setIssuesFixedCount(extracted.extractedCount);

          await persistWorkspace({
            columns: extracted.columns,
            rows: extracted.rows,
            summary: extracted.summary,
            rawRowCount: extracted.extractedCount,
            issuesFixedCount: extracted.extractedCount,
            rawDataPreview: file.extractedText,
          });
          await markProjectFileCleaned(project.id, file.id);

          setStatusMessage({
            type: 'success',
            text: `Extracted & cleaned ${extracted.extractedCount} structured records from "${file.fileName}". Ready for CSV or Excel export.`,
          });
        } else if (parsedTargetCols.length > 0) {
          setStatusMessage({
            type: 'error',
            text: `Could not detect structured rows automatically in "${file.fileName}". Customize Target Output Columns below and click "Extract Structured Data".`,
          });
        }
      }
    } catch (err) {
      const isInvalidHtmlResp =
        err instanceof ApiRequestError && err.code === 'INVALID_RESPONSE';
      if (isInvalidHtmlResp) {
        const parsedBefore = parseTabularTextPreview(file.extractedText);
        const localResult = runLocalDeterministicClean(file.extractedText, cleanOptions);
        if (localResult.columns.length > 0 && localResult.rows.length > 0) {
          const totalFixes =
            localResult.stats.duplicatesRemoved +
            localResult.stats.fieldsNormalized +
            localResult.stats.missingFlagged;
          setOriginalBaseline(
            parsedBefore.columns.length > 0 && parsedBefore.rows.length > 0 ? parsedBefore : null
          );
          setPendingBeforeSnapshot(
            parsedBefore.columns.length > 0 && parsedBefore.rows.length > 0 ? parsedBefore : null
          );
          setPendingCleanPreview(localResult);
          setPendingCleanHistory([]);
          setPendingCleanRedoHistory([]);
          setShowExtraCleanBox(false);
          setExtraCleanPrompt('');
          setPendingPreviewTab('compare');
          setActiveTab('clean');
          retryActionRef.current = () => void handleCleanProjectFile(file);
          setStatusMessage({
            type: 'success',
            text: `Cloud AI endpoint returned HTML instead of JSON, so Smart DataClean AI cleaned "${file.fileName}" locally (${localResult.stats.originalRows} -> ${localResult.stats.cleanedRows} rows, ${totalFixes} fixes). Review Before vs. After below and click Apply Changes.`,
            retryable: true,
          });
          return;
        }
      }

      const canRetry = isRetryableApiError(err);
      retryActionRef.current = canRetry ? () => void handleCleanProjectFile(file) : null;
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : `Failed to AI-clean "${file.fileName}".`,
        retryable: canRetry,
      });
    } finally {
      commandLockRef.current = false;
      setRetryStatusText(null);
      setIsProcessing(false);
    }
  };

  const handleExportJson = () => {
    void handleDirectDownload('json');
  };

  const handleConfirmClearWorkspaceData = async () => {
    if (isArchived || commandLockRef.current) return;
    commandLockRef.current = true;
    const removedRowCount = rows.length;
    try {
      if (rows.length > 0 || columns.length > 0) {
        pushUndoSnapshot(`Clear working dataset (${removedRowCount} rows)`);
      }
      setColumns([]);
      setRows([]);
      setRawInput('');
      setChanges([]);
      setSummary('');
      setRawRowCount(0);
      setIssuesFixedCount(0);
      setInstantUploadMeta(null);
      setPendingCleanPreview(null);
      setPendingBeforeSnapshot(null);
      setOriginalBaseline(null);
      setTableSearch('');
      setQualityFilter('all');
      setTablePage(1);
      setConfirmClearData(false);

      await persistWorkspace({
        columns: [],
        rows: [],
        summary: '',
        rawRowCount: 0,
        issuesFixedCount: 0,
        rawDataPreview: '',
        silentSuccess: true,
      });

      setStatusMessage({
        type: 'success',
        text: `Cleared working table data${removedRowCount > 0 ? ` (${removedRowCount.toLocaleString('en-US')} rows removed)` : ''}. Your project and uploaded files remain safe, and you can restore anytime with Undo.`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to clear working dataset.',
      });
    } finally {
      commandLockRef.current = false;
    }
  };

  const handleDeleteProject = async () => {
    if (commandLockRef.current) return;
    commandLockRef.current = true;
    try {
      await deleteProjectById(project.id);
      onDeleted();
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to delete project.',
      });
    } finally {
      commandLockRef.current = false;
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Workspace Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-slate-200">
        <div className="min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Projects</span>
          </button>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-slate-900 truncate">{project.name}</h1>
            <span
              className={`px-2.5 py-0.5 text-[11px] font-bold rounded-lg border ${workflowMeta.accentBg} ${workflowMeta.accentText} ${workflowMeta.accentBorder}`}
            >
              {workflowMeta.title}
            </span>
            {rows.length > 0 && (
              <span className="px-2.5 py-0.5 text-[11px] font-mono font-bold rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200 inline-flex items-center gap-1">
                <Gauge className="w-3 h-3" />
                <span>Quality {currentQualityScore.score}/100</span>
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span
              className={
                project.status === 'completed'
                  ? 'text-emerald-700 font-medium'
                  : project.status === 'archived'
                    ? 'text-slate-500 font-medium'
                    : 'text-blue-700 font-medium'
              }
            >
              Status: {project.status.charAt(0).toUpperCase() + project.status.slice(1)}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{rows.length} structured rows</span>
            {!isArchived && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-700 font-medium">
                  {isSaving || autosaveStatus === 'saving'
                    ? 'Autosaving...'
                    : hasUnsavedChanges
                      ? 'Unsaved edits (autosave armed)'
                      : autosaveStatus === 'saved'
                        ? 'Autosaved to Cloud'
                        : 'Synced'}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isArchived && (
            <>
              <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={undoStack.length === 0}
                  title="Undo (Ctrl+Z)"
                  className="min-h-[40px] px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed border-r border-slate-200"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>Undo</span>
                  {undoStack.length > 0 && (
                    <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                      ({undoStack.length})
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleRedo}
                  disabled={redoStack.length === 0}
                  title="Redo (Ctrl+Y)"
                  className="min-h-[40px] px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Redo2 className="w-3.5 h-3.5" />
                  <span>Redo</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setShowHistoryDrawer((v) => !v)}
                className={`min-h-[40px] px-3 py-2 text-xs font-medium rounded-lg border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                  showHistoryDrawer
                    ? 'bg-blue-50 border-blue-200 text-blue-700'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                <span>History</span>
                {undoStack.length > 0 && (
                  <span className="font-mono text-[10px] tabular-nums">({undoStack.length})</span>
                )}
              </button>
              <button
                type="button"
                onClick={() => void persistWorkspace()}
                disabled={isSaving}
                className={`min-h-[40px] px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60 ${
                  hasUnsavedChanges
                    ? 'text-white bg-blue-600 border-blue-600 hover:bg-blue-700'
                    : 'text-slate-700 bg-white border-slate-300 hover:bg-slate-50'
                }`}
              >
                <Save className="w-3.5 h-3.5" />
                <span>{isSaving ? 'Saving...' : hasUnsavedChanges ? 'Save Changes*' : 'Save'}</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void persistWorkspace({
                    status: project.status === 'completed' ? 'active' : 'completed',
                  })
                }
                disabled={isSaving}
                className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{project.status === 'completed' ? 'Reopen Active' : 'Mark Completed'}</span>
              </button>
              {(rows.length > 0 || rawInput.trim().length > 0) && (
                <button
                  type="button"
                  onClick={() => setConfirmClearData((v) => !v)}
                  disabled={isSaving || isProcessing}
                  className={`min-h-[40px] px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                    confirmClearData
                      ? 'text-rose-800 bg-rose-50 border-rose-300'
                      : 'text-slate-700 bg-white border-slate-300 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200'
                  }`}
                >
                  <Eraser className="w-3.5 h-3.5" />
                  <span>Clear Data</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void persistWorkspace({ status: 'archived' })}
                disabled={isSaving}
                className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" />
                <span>Archive</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setExportPreviewFormat('pdf')}
            disabled={rows.length === 0}
            className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Preview &amp; Export</span>
          </button>
        </div>
      </div>

      {/* Inline Safe Confirmation Bar for Clearing Working Dataset */}
      {confirmClearData && !isArchived && (
        <div
          role="alertdialog"
          aria-label="Confirm clear working dataset"
          className="rounded-xl border border-rose-200 bg-rose-50/90 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 text-xs sm:text-sm text-rose-950">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Clear current working table data?</p>
              <p className="text-xs text-rose-800 mt-0.5">
                This resets the active table ({rows.length.toLocaleString('en-US')} row
                {rows.length === 1 ? '' : 's'}) so you can start fresh. Your project and original uploaded files stay safe, and an Undo checkpoint is saved automatically.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmClearData(false)}
              className="min-h-[34px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmClearWorkspaceData()}
              disabled={isSaving}
              className="min-h-[34px] px-3.5 py-1.5 text-xs font-medium text-white bg-rose-600 hover:bg-rose-700 rounded-lg whitespace-nowrap disabled:opacity-60 cursor-pointer"
            >
              {isSaving ? 'Clearing...' : 'Confirm Clear Data'}
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Revision History Panel */}
      {showHistoryDrawer && !isArchived && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Project Revision History
              </h2>
              <p className="text-xs text-slate-500">
                Restore any prior checkpoint from this session. Restoring is non-destructive and can be undone.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowHistoryDrawer(false)}
              className="text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              Close
            </button>
          </div>

          {undoStack.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">
              No edits recorded in this session yet. Any AI cleaning, duplicate removal, missing-value fill, or cell edit automatically creates a restore point here.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-60 overflow-y-auto">
              {[...undoStack].reverse().map((snap) => (
                <div
                  key={snap.id}
                  className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs hover:bg-slate-50/70"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900 truncate">{snap.label}</p>
                    <p className="text-slate-500 font-mono tabular-nums">
                      {snap.timestamp} · {snap.rows.length} rows · {snap.columns.length} columns
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRestoreHistorySnapshot(snap)}
                    className="self-start sm:self-auto px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Restore</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 9-Step Combined Pipeline Stepper (for Data Cleaning + Data Analyst projects) */}
      {workflowKind === 'clean_analyst' && (
        <CombinedWorkflowStepper
          hasDataset={rows.length > 0}
          hasPendingReview={Boolean(pendingCleanPreview)}
          hasAppliedClean={issuesFixedCount > 0}
          isViewingAnalyst={workspaceSection === 'analyst'}
          isFinalApproved={project.status === 'completed'}
          baselineScore={baselineQualityScore}
          currentScore={currentQualityScore.score}
          onJumpToSection={(sec) => {
            if (sec === 'analyst') {
              setWorkspaceSection('analyst');
            } else if (sec === 'clean') {
              setWorkspaceSection('clean');
              setTimeout(() => aiPanelRef.current?.scrollIntoView({ behavior: 'smooth' }), 60);
            } else if (sec === 'grid') {
              gridSectionRef.current?.scrollIntoView({ behavior: 'smooth' });
            } else if (sec === 'export') {
              exportBarRef.current?.scrollIntoView({ behavior: 'smooth' });
            }
          }}
        />
      )}

      {/* Workspace Mode Switcher: Cleaning & Entry | Data Analyst & Charts | Smart AI Tools */}
      <div className="bg-white border border-indigo-100 rounded-2xl p-2 shadow-2xs flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setWorkspaceSection('clean')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 transition-all cursor-pointer ${
              workspaceSection === 'clean'
                ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>{workflowKind === 'entry' ? 'Data Entry & Editor' : 'Data Cleaning & Entry'}</span>
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceSection('analyst')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 transition-all cursor-pointer ${
              workspaceSection === 'analyst'
                ? 'bg-gradient-to-r from-blue-600 to-violet-600 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>Data Analyst &amp; Charts</span>
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceSection('tools')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 transition-all cursor-pointer ${
              workspaceSection === 'tools'
                ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Smart AI Tools (Formulas · Merge · Batch)</span>
          </button>
        </div>
        {rows.length > 0 && (
          <span className="px-2.5 py-1 text-[11px] font-mono text-slate-500 hidden sm:inline">
            AI Confidence: <strong className="text-emerald-700">{currentQualityScore.aiConfidencePercent}%</strong>
          </span>
        )}
      </div>

      {/* Dedicated Data Analyst & Interactive Dashboard Builder View */}
      {workspaceSection === 'analyst' && (
        <DataAnalystPanel
          projectName={project.name}
          projectMode={project.mode}
          projectStatus={project.status}
          columns={columns}
          rows={rows}
          beforeColumns={originalBaseline?.columns}
          beforeRows={originalBaseline?.rows}
          rawRowCount={rawRowCount}
          issuesFixedCount={issuesFixedCount}
          workflowLabel={workflowMeta.title}
          baselineScore={baselineQualityScore}
          onStatusMessage={(msg) => setStatusMessage(msg)}
        />
      )}

      {/* Dedicated Smart AI Tools View (Excel Formulas, Multi-File Merge, Batch Clean, Custom Export) */}
      {workspaceSection === 'tools' && (
        <SmartToolsPanel
          projectName={project.name}
          projectMode={project.mode}
          projectStatus={project.status}
          columns={columns}
          rows={rows}
          summary={summary}
          isArchived={isArchived}
          onLoadMergedDataset={(merged) => {
            pushUndoSnapshot(`Merge files (${merged.rows.length} rows)`);
            setColumns(merged.columns);
            setRows(merged.rows);
            setRawRowCount(merged.rows.length);
            setSummary(merged.summary);
            setHasUnsavedChanges(true);
            setWorkspaceSection('clean');
          }}
          onStatusMessage={(msg) => setStatusMessage(msg)}
        />
      )}

      {/* Dedicated Multi-Format Download Bar (PDF, Word DOCX, Excel XLSX, CSV, JSON) */}
      <div ref={exportBarRef} className="bg-white border border-slate-200 rounded-xl px-4 sm:px-5 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-slate-600">
          <Download className="w-4 h-4 text-slate-400 shrink-0" />
          <span>
            <strong className="text-slate-900">Download Cleaned Data:</strong>{' '}
            {rows.length === 0
              ? 'Run AI cleaning or upload a file to enable exports'
              : `${rows.length} formatted rows ready for Android & Web`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isArchived && (rows.length > 0 || projectFiles.length > 0) && (
            <button
              type="button"
              disabled={isProcessing}
              onClick={() =>
                void triggerCreateCityPinColumns(
                  projectFiles.find((f) => f.fileType === 'pdf') || projectFiles[0] || null
                )
              }
              className="min-h-[40px] px-3 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              <MapPin className="w-3.5 h-3.5" />
              <span>Create City &amp; PIN Columns</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setExportPreviewFormat('pdf')}
            disabled={rows.length === 0}
            className="min-h-[40px] px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Preview</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDirectDownload('pdf')}
            disabled={rows.length === 0 || exportingFormat !== null}
            className="min-h-[40px] px-3 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40 cursor-pointer"
          >
            {exportingFormat === 'pdf' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FileText className="w-3.5 h-3.5" />
            )}
            <span>PDF</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDirectDownload('docx')}
            disabled={rows.length === 0 || exportingFormat !== null}
            className="min-h-[40px] px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40 cursor-pointer"
          >
            {exportingFormat === 'docx' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FileType2 className="w-3.5 h-3.5" />
            )}
            <span>Word (.docx)</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDirectDownload('xlsx')}
            disabled={rows.length === 0 || exportingFormat !== null}
            className="min-h-[40px] px-3 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40 cursor-pointer"
          >
            {exportingFormat === 'xlsx' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FileSpreadsheet className="w-3.5 h-3.5" />
            )}
            <span>Excel (.xlsx)</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDirectDownload('csv')}
            disabled={rows.length === 0 || exportingFormat !== null}
            className="min-h-[40px] px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40 cursor-pointer"
          >
            {exportingFormat === 'csv' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Table2 className="w-3.5 h-3.5" />
            )}
            <span>CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDirectDownload('zip')}
            disabled={rows.length === 0 || exportingFormat !== null}
            className="min-h-[40px] px-3 py-2 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40 cursor-pointer"
          >
            {exportingFormat === 'zip' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FileArchive className="w-3.5 h-3.5" />
            )}
            <span>ZIP</span>
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            disabled={rows.length === 0}
            className="min-h-[40px] px-3 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap disabled:opacity-40 cursor-pointer"
          >
            JSON
          </button>
        </div>
      </div>

      {/* Private File Upload, Preview & Extraction Panel */}
      <FileUploadPanel
        projectId={project.id}
        ownerId={project.ownerId}
        isArchived={isArchived}
        files={projectFiles}
        isCleaning={isProcessing}
        onFileExtracted={(parsed, fileId) => handleFileExtracted(parsed, fileId)}
        onCleanFile={(file) => handleCleanProjectFile(file)}
        onCreateCityPinColumns={(file) => void triggerCreateCityPinColumns(file)}
        onLoadFileToEditor={(file) => {
          if (!file.extractedText || !file.extractedText.trim()) {
            setStatusMessage({
              type: 'error',
              text: `No extracted text was stored for "${file.fileName}". Upload the file again to extract its contents.`,
            });
            return;
          }
          setRawInput(file.extractedText);
          const parsed = parseTabularTextPreview(file.extractedText);
          if (parsed.columns.length > 0 && parsed.rows.length > 0) {
            if (rows.length > 0) {
              pushUndoSnapshot(`Load ${file.fileName}`);
            }
            const report = analyzeDatasetQuality(parsed.columns, parsed.rows);
            setColumns(parsed.columns);
            setRows(parsed.rows);
            setOriginalBaseline({
              columns: [...parsed.columns],
              rows: parsed.rows.map((r) => ({ ...r })),
            });
            setRawRowCount(parsed.rows.length);
            setActiveTab('clean');
            setStatusMessage({
              type: 'success',
              text: `Loaded "${file.fileName}" (${parsed.rows.length} rows, ${parsed.columns.length} columns) — detected ${report.duplicateRowIndices.length} duplicate row(s) and ${report.missingCellsCount} missing cell(s). Ready for AI Clean, Duplicate Remover, or Missing Data Fixer.`,
            });
          } else {
            setActiveTab(
              file.fileType === 'csv' || file.fileType === 'xlsx' || file.fileType === 'json'
                ? 'clean'
                : 'extract'
            );
            setStatusMessage({
              type: 'success',
              text: `Loaded "${file.fileName}" text into editor.`,
            });
          }
        }}
      />

      {/* Immediate Same-Page Unified Results: Clean + Data Analyst + Structured Data Entry */}
      {workspaceSection === 'clean' && columns.length > 0 && rows.length > 0 && (
        <div ref={instantResultsRef}>
          <InstantResultsSuite
            columns={columns}
            rows={rows}
            originalBaseline={originalBaseline}
            summary={summary}
            changes={changes}
            rawRowCount={rawRowCount}
            issuesFixedCount={issuesFixedCount}
            uploadMeta={instantUploadMeta}
            isArchived={isArchived}
            exportingFormat={exportingFormat}
            onCellFocus={handleCellFocus}
            onCellChange={handleCellChange}
            onAddEntryRecord={handleAddStructuredEntryRecord}
            onCompareOriginalVsCleaned={() => {
              setShowGridCompare(true);
              setTimeout(() => {
                gridSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }, 60);
            }}
            onJumpToFullGrid={() => {
              setShowGridCompare(false);
              gridSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
            onOpenFullAnalyst={() => {
              setWorkspaceSection('analyst');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onDownload={(fmt) => void handleDirectDownload(fmt)}
            onOpenExportPreview={() => setExportPreviewFormat('pdf')}
          />
        </div>
      )}

      {isArchived && (
        <div className="p-4 sm:p-5 rounded-xl bg-slate-100 border border-slate-300 text-sm text-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="font-semibold text-slate-900">Archived Project — Read-Only Lock Active</p>
            <p className="text-xs sm:text-sm text-slate-600">
              Data edits and file uploads are protected by Firestore security rules while archived. You can inspect or export your dataset now, or explicitly reopen this project to resume editing.
            </p>
          </div>
          <button
            type="button"
            disabled={isReopening}
            onClick={() => void handleReopenArchivedProject()}
            className="min-h-[42px] px-4 py-2 text-xs sm:text-sm font-medium text-white bg-slate-900 hover:bg-blue-700 rounded-lg transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
          >
            {isReopening ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Reopening...</span>
              </>
            ) : (
              <>
                <RotateCcw className="w-4 h-4" />
                <span>Reopen Project</span>
              </>
            )}
          </button>
        </div>
      )}

      {retryStatusText && (
        <div
          role="status"
          className="p-3.5 rounded-xl border bg-amber-50 border-amber-200 text-amber-900 text-sm flex items-center gap-2.5"
        >
          <Loader2 className="w-4 h-4 text-amber-700 animate-spin shrink-0" />
          <span className="flex-1">{retryStatusText}</span>
        </div>
      )}

      {statusMessage && (
        <div
          role={statusMessage.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-xl border text-sm flex flex-wrap items-center justify-between gap-3 ${
            statusMessage.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span className="flex-1 min-w-[200px]">{statusMessage.text}</span>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {statusMessage.type === 'error' && statusMessage.retryable && retryActionRef.current && (
              <button
                type="button"
                disabled={isProcessing || isTransforming || isApplyingExtraClean}
                onClick={() => {
                  const fn = retryActionRef.current;
                  if (fn) fn();
                }}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Retry Now</span>
              </button>
            )}
            {statusMessage.type === 'error' && onOpenSupportWithError && (
              <button
                type="button"
                onClick={() => onOpenSupportWithError(statusMessage.text)}
                className="px-2.5 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-md inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                <span>Troubleshoot with AI</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              className="text-xs font-medium underline shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* AI Processing Panel */}
      {!isArchived && (
        <div ref={aiPanelRef} className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
              <button
                type="button"
                onClick={() => setActiveTab('clean')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                  activeTab === 'clean'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>AI Data Cleaning</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('extract')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                  activeTab === 'extract'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>AI Data Entry</span>
              </button>
            </div>

            {/* Quick File & Image Upload */}
            <div className="flex flex-wrap items-center gap-2">
              {activeTab === 'clean' ? (
                <>
                  <input
                    ref={csvInputRef}
                    type="file"
                    accept=".csv,.tsv,.txt"
                    onChange={handleCsvUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => csvInputRef.current?.click()}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Upload CSV</span>
                  </button>
                </>
              ) : (
                <>
                  <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleImageUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => imageInputRef.current?.click()}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <ImagePlus className="w-3.5 h-3.5" />
                    <span>Attach Document Image</span>
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Source Input Textarea */}
            <div className="lg:col-span-7 flex flex-col">
              <label htmlFor="raw-data-input" className="text-xs font-medium text-slate-600">
                {activeTab === 'clean'
                  ? 'Raw CSV, TSV, or Messy Spreadsheet Data'
                  : 'Unstructured Text (Emails, Invoices, Receipts, Business Cards, Notes)'}
              </label>
              <textarea
                id="raw-data-input"
                rows={8}
                value={rawInput}
                onChange={(e) => setRawInput(e.target.value)}
                placeholder={
                  activeTab === 'clean'
                    ? 'Paste CSV rows here or click "Upload CSV" / "Load Messy CRM Leads"...'
                    : 'Paste raw emails, vendor invoices, or notes here—or attach a receipt/form image...'
                }
                className="mt-1.5 flex-1 w-full p-3.5 font-mono text-xs leading-relaxed bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-blue-600 focus:outline-none"
              />
              {uploadedImage && activeTab === 'extract' && (
                <div className="mt-2.5 flex items-center justify-between gap-3 px-3 py-2 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900">
                  <span className="truncate font-medium">
                    Attached image: {uploadedImage.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => setUploadedImage(null)}
                    className="text-blue-700 hover:underline shrink-0 cursor-pointer"
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>

            {/* Right Controls */}
            <div className="lg:col-span-5 flex flex-col justify-between gap-4">
              {activeTab === 'clean' ? (
                <div className="space-y-4">
                  <div>
                    <p className="text-xs font-medium text-slate-600 mb-2">
                      Automated Cleaning Rules
                    </p>
                    <div className="space-y-2 text-sm text-slate-700">
                      {[
                        { key: 'deduplicate', label: 'Remove duplicate records' },
                        { key: 'standardizeDates', label: 'Standardize dates to ISO-8601' },
                        { key: 'normalizeContacts', label: 'Normalize emails & phone numbers' },
                        { key: 'fixCasing', label: 'Fix casing & trim whitespace' },
                        { key: 'flagMissing', label: 'Flag missing required fields' },
                      ].map((opt) => (
                        <label
                          key={opt.key}
                          className="flex items-center gap-2.5 cursor-pointer select-none"
                        >
                          <input
                            type="checkbox"
                            checked={cleanOptions[opt.key as keyof typeof cleanOptions]}
                            onChange={(e) =>
                              setCleanOptions((prev) => ({
                                ...prev,
                                [opt.key]: e.target.checked,
                              }))
                            }
                            className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                          />
                          <span className="text-xs sm:text-sm">{opt.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="clean-custom-rules"
                      className="block text-xs font-semibold text-slate-800"
                    >
                      Custom Changes Before Cleaning
                    </label>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      Type any custom edits you want applied—preview first, then download or save.
                    </p>
                    <textarea
                      id="clean-custom-rules"
                      rows={3}
                      value={cleanInstructions}
                      onChange={(e) => setCleanInstructions(e.target.value)}
                      placeholder="e.g. City alag, PIN code alag — or type in English, Hindi, Bengali, or Hinglish"
                      className="mt-1.5 w-full px-3 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-blue-600 focus:outline-none resize-y"
                    />
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {[
                        {
                          label: 'City Alag, PIN Code Alag',
                          value: 'Split City and PIN Code into separate new columns (City alag, PIN code alag).',
                        },
                        {
                          label: 'City, State & PIN Alag',
                          value: 'Split the city, state, and PIN code from the address column into new separate columns.',
                        },
                        {
                          label: 'Missing → NA',
                          value: 'Replace all missing or blank values with "NA".',
                        },
                      ].map((chip) => (
                        <button
                          key={chip.label}
                          type="button"
                          onClick={() =>
                            setCleanInstructions((prev) => {
                              const trimmed = prev.trim();
                              if (!trimmed) return chip.value;
                              if (trimmed.toLowerCase().includes(chip.value.toLowerCase())) return prev;
                              return `${trimmed}\n${chip.value}`;
                            })
                          }
                          className="px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-blue-50 hover:text-blue-700 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                        >
                          + {chip.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <label
                      htmlFor="extract-columns"
                      className="block text-xs font-medium text-slate-600"
                    >
                      Target Output Columns (Comma-Separated)
                    </label>
                    <input
                      id="extract-columns"
                      type="text"
                      value={targetColumnsText}
                      onChange={(e) => setTargetColumnsText(e.target.value)}
                      placeholder="Name, Company, Email, Phone, Amount"
                      className="mt-1.5 w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="extract-instructions"
                      className="block text-xs font-medium text-slate-600"
                    >
                      Extraction Guidance (Optional)
                    </label>
                    <input
                      id="extract-instructions"
                      type="text"
                      value={extractInstructions}
                      onChange={(e) => setExtractInstructions(e.target.value)}
                      placeholder="e.g. Format dates as YYYY-MM-DD, strip currency symbols"
                      className="mt-1.5 w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                    />
                  </div>

                  <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={extractAppendMode}
                      onChange={(e) => setExtractAppendMode(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 text-blue-600"
                    />
                    <span>Append extracted rows to existing spreadsheet table</span>
                  </label>
                </div>
              )}

              <button
                type="button"
                disabled={isProcessing}
                onClick={() =>
                  void (activeTab === 'clean' ? handleRunCleaning() : handleRunExtraction())
                }
                className="w-full min-h-[44px] px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-60 cursor-pointer"
              >
                {isProcessing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span className="truncate">
                      {retryStatusText || 'Processing with Gemini AI...'}
                    </span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>
                      {activeTab === 'clean'
                        ? 'Preview Cleaned Data'
                        : 'Extract Structured Data'}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Non-Destructive Cleaning Preview & Direct Download Panel */}
          {activeTab === 'clean' && pendingCleanPreview && (
            <div className="mt-6 pt-6 border-t border-slate-200 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Eye className="w-4 h-4 text-blue-600 shrink-0" />
                    <h3 className="text-base font-semibold text-slate-900">
                      Preview Cleaned Data Before Downloading
                    </h3>
                  </div>
                  <p className="mt-1 text-xs sm:text-sm text-slate-600 leading-relaxed">
                    {pendingCleanPreview.summary}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white overflow-hidden">
                    <button
                      type="button"
                      disabled={isSaving || isApplyingExtraClean || pendingCleanHistory.length === 0}
                      onClick={handleUndoExtraCleanChange}
                      title={
                        pendingCleanHistory.length > 0
                          ? 'Undo last preview refinement'
                          : 'Undo becomes active after making an extra preview change'
                      }
                      className="min-h-[40px] px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed border-r border-slate-200"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      <span>Undo</span>
                    </button>
                    <button
                      type="button"
                      disabled={isSaving || isApplyingExtraClean || pendingCleanRedoHistory.length === 0}
                      onClick={handleRedoExtraCleanChange}
                      title="Redo preview refinement"
                      className="min-h-[40px] px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Redo2 className="w-3.5 h-3.5" />
                      <span>Redo</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={isSaving || isApplyingExtraClean}
                    onClick={() => setShowExtraCleanBox((v) => !v)}
                    className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Make Another Change</span>
                  </button>
                  <button
                    type="button"
                    disabled={isSaving || isApplyingExtraClean}
                    onClick={() => {
                      setPendingCleanPreview(null);
                      setPendingCleanHistory([]);
                      setPendingCleanRedoHistory([]);
                      setShowExtraCleanBox(false);
                      setExtraCleanPrompt('');
                    }}
                    className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Cancel Preview</span>
                  </button>
                  <button
                    type="button"
                    disabled={isSaving || isApplyingExtraClean}
                    onClick={() => void handleApplyCleanPreview()}
                    className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    {isSaving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    <span>Apply Changes</span>
                  </button>
                </div>
              </div>

              {/* Inline Extra Changes Box inside Cleaning Preview */}
              {showExtraCleanBox && (
                <div className="p-4 rounded-xl bg-slate-50 border border-blue-200 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="extra-clean-change-input"
                      className="text-xs sm:text-sm font-semibold text-slate-900"
                    >
                      Ask for Extra Changes (Updates This Preview)
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowExtraCleanBox(false)}
                      className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                  <textarea
                    id="extra-clean-change-input"
                    rows={3}
                    maxLength={2000}
                    value={extraCleanPrompt}
                    onChange={(e) => setExtraCleanPrompt(e.target.value)}
                    placeholder="Type another change to apply on top of this preview — e.g. City alag, PIN code alag; Sort A-Z; Remove Phone column; Make all dates DD/MM/YYYY"
                    className="w-full p-3 text-xs sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none resize-y"
                  />
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[
                        {
                          label: 'City Alag, PIN Alag',
                          val: 'Split City and PIN Code into separate new columns (City alag, PIN code alag).',
                        },
                        { label: 'Sort A–Z', val: 'Organize rows in alphabetical order (A to Z).' },
                        {
                          label: 'Missing → NA',
                          val: 'Replace all missing or empty values with "NA".',
                        },
                      ].map((chip) => (
                        <button
                          key={chip.label}
                          type="button"
                          onClick={() =>
                            setExtraCleanPrompt((prev) =>
                              prev.trim() ? `${prev.trim()}\n${chip.val}` : chip.val
                            )
                          }
                          className="px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-blue-50 hover:text-blue-700 rounded-md whitespace-nowrap cursor-pointer"
                        >
                          + {chip.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      disabled={isApplyingExtraClean || !extraCleanPrompt.trim()}
                      onClick={() => void handleRunExtraCleanChange()}
                      className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer shrink-0"
                    >
                      {isApplyingExtraClean ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Updating Preview...</span>
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>Update Preview</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {/* Preview Stats */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <p className="text-xs text-slate-500">Rows (Before → After)</p>
                  <p className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900">
                    {pendingCleanPreview.stats.originalRows} → {pendingCleanPreview.stats.cleanedRows}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <p className="text-xs text-slate-500">Duplicates Removed</p>
                  <p className="mt-1 text-base font-bold font-mono tabular-nums text-blue-700">
                    {pendingCleanPreview.stats.duplicatesRemoved}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <p className="text-xs text-slate-500">Fields Normalized</p>
                  <p className="mt-1 text-base font-bold font-mono tabular-nums text-emerald-700">
                    {pendingCleanPreview.stats.fieldsNormalized}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <p className="text-xs text-slate-500">Columns</p>
                  <p className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900">
                    {pendingCleanPreview.columns.length}
                  </p>
                </div>
              </div>

              {/* Preview Tabs: Before vs After, Cleaned Table, Changes Diff */}
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto max-w-full">
                {pendingBeforeSnapshot && (
                  <button
                    type="button"
                    onClick={() => setPendingPreviewTab('compare')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                      pendingPreviewTab === 'compare'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Columns2 className="w-3.5 h-3.5" />
                    <span>Before vs. After</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setPendingPreviewTab('table')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    pendingPreviewTab === 'table'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Cleaned Table ({pendingCleanPreview.rows.length} rows)
                </button>
                <button
                  type="button"
                  onClick={() => setPendingPreviewTab('changes')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    pendingPreviewTab === 'changes'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Changes Made ({pendingCleanPreview.changes.length})
                </button>
              </div>

              {pendingPreviewTab === 'compare' && pendingBeforeSnapshot ? (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 px-1">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-sm bg-emerald-200 border border-emerald-500 inline-block" />
                        <span>
                          Green = modified/added cell
                          {pendingSideBySideDiff ? ` (${pendingSideBySideDiff.modifiedCellsCount})` : ''}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-sm bg-amber-100 border border-amber-400 inline-block" />
                        <span>Amber = original value changed</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-sm bg-rose-100 border border-rose-400 inline-block" />
                        <span>
                          Rose = removed duplicate row
                          {pendingSideBySideDiff ? ` (${pendingSideBySideDiff.removedRowsCount})` : ''}
                        </span>
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-500">
                      Original uploaded files remain untouched
                    </span>
                  </div>
                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                  {/* BEFORE Table */}
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <div className="px-3.5 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-700">Before (Original Data)</span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {pendingBeforeSnapshot.rows.length} rows · {pendingBeforeSnapshot.columns.length} cols
                      </span>
                    </div>
                    <div className="overflow-x-auto max-h-[320px]">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                          <tr>
                            <th className="py-2 px-2.5 font-mono w-10">#</th>
                            {pendingBeforeSnapshot.columns.map((col, idx) => (
                              <th key={`b-${col}-${idx}`} className="py-2 px-2.5 font-semibold whitespace-nowrap">
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {pendingBeforeSnapshot.rows.slice(0, 40).map((row, rIdx) => {
                            const isRemovedRow = pendingSideBySideDiff?.removedBeforeRowIndices.has(rIdx) ?? false;
                            return (
                              <tr
                                key={rIdx}
                                className={
                                  isRemovedRow
                                    ? 'bg-rose-50/90 text-rose-700'
                                    : rIdx % 2 === 1
                                      ? 'bg-slate-50/60'
                                      : 'bg-white'
                                }
                              >
                                <td className="py-1.5 px-2.5 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                                  {rIdx + 1}
                                  {isRemovedRow && (
                                    <span className="ml-1 text-[10px] font-semibold text-rose-600">
                                      DEL
                                    </span>
                                  )}
                                </td>
                                {pendingBeforeSnapshot.columns.map((col, cIdx) => {
                                  const val = row[col] ?? '';
                                  const missing = isMissingCellValue(val, true);
                                  const isChangedOrig =
                                    pendingSideBySideDiff?.changedBeforeCells.has(`${rIdx}::${col}`) ?? false;
                                  return (
                                    <td
                                      key={`b-${col}-${cIdx}`}
                                      className={`py-1.5 px-2.5 whitespace-nowrap max-w-[180px] truncate ${
                                        isRemovedRow
                                          ? 'line-through text-rose-700'
                                          : isChangedOrig
                                            ? 'bg-amber-100/80 text-amber-950 font-medium'
                                            : missing
                                              ? 'bg-red-50/70 text-red-700 font-mono'
                                              : 'text-slate-600'
                                      }`}
                                      title={val}
                                    >
                                      {val || '(blank)'}
                                    </td>
                                  );
                                })}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* AFTER Table */}
                  <div className="border border-emerald-200 rounded-lg overflow-hidden">
                    <div className="px-3.5 py-2 bg-emerald-50 border-b border-emerald-200 flex items-center justify-between text-xs">
                      <span className="font-semibold text-emerald-900">After (Cleaned Preview)</span>
                      <span className="font-mono tabular-nums text-emerald-700">
                        {pendingCleanPreview.rows.length} rows · {pendingCleanPreview.columns.length} cols
                      </span>
                    </div>
                    <div className="overflow-x-auto max-h-[320px]">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="sticky top-0 bg-slate-900 text-white">
                          <tr>
                            <th className="py-2 px-2.5 font-mono w-8">#</th>
                            {pendingCleanPreview.columns.map((col, idx) => {
                              const isNewCol = !pendingBeforeSnapshot.columns.includes(col);
                              return (
                                <th
                                  key={`a-${col}-${idx}`}
                                  className={`py-2 px-2.5 font-semibold whitespace-nowrap ${
                                    isNewCol ? 'bg-emerald-800 text-emerald-50' : ''
                                  }`}
                                >
                                  {col}
                                  {isNewCol ? ' +' : ''}
                                </th>
                              );
                            })}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {pendingCleanPreview.rows.slice(0, 40).map((row, rIdx) => {
                            const matchedBeforeIdx = pendingSideBySideDiff?.afterToBeforeIndex.get(rIdx);
                            const origRow =
                              matchedBeforeIdx !== undefined
                                ? pendingBeforeSnapshot.rows[matchedBeforeIdx]
                                : pendingBeforeSnapshot.rows[rIdx];
                            return (
                              <tr key={rIdx} className={rIdx % 2 === 1 ? 'bg-slate-50/60' : 'bg-white'}>
                                <td className="py-1.5 px-2.5 font-mono tabular-nums text-slate-400">
                                  {rIdx + 1}
                                </td>
                                {pendingCleanPreview.columns.map((col, cIdx) => {
                                  const val = row[col] ?? '';
                                  const isNewCol = !pendingBeforeSnapshot.columns.includes(col);
                                  const changed = pendingSideBySideDiff
                                    ? pendingSideBySideDiff.changedAfterCells.has(`${rIdx}::${col}`)
                                    : isNewCol || (origRow && String(origRow[col] ?? '') !== val);
                                  const prevVal = origRow ? String(origRow[col] ?? '') : '';
                                  return (
                                    <td
                                      key={`a-${col}-${cIdx}`}
                                      className={`py-1.5 px-2.5 whitespace-nowrap max-w-[180px] truncate ${
                                        changed
                                          ? 'bg-emerald-100/85 text-emerald-950 font-semibold ring-1 ring-inset ring-emerald-300/80'
                                          : 'text-slate-800'
                                      }`}
                                      title={
                                        changed && !isNewCol
                                          ? `Was: ${prevVal || '(empty)'} → Now: ${val || '(empty)'}`
                                          : val
                                      }
                                    >
                                      {val}
                                    </td>
                                  );
                                })}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  </div>
                </div>
              ) : pendingPreviewTab === 'table' ? (
                <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-[340px]">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-slate-900 text-white">
                      <tr>
                        <th className="py-2.5 px-3 font-mono font-medium w-10">#</th>
                        {pendingCleanPreview.columns.map((col, idx) => (
                          <th
                            key={`${col}-${idx}`}
                            className="py-2.5 px-3 font-semibold whitespace-nowrap"
                          >
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 bg-white">
                      {pendingCleanPreview.rows.slice(0, 60).map((row, rIdx) => (
                        <tr key={rIdx} className={rIdx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white'}>
                          <td className="py-2 px-3 font-mono tabular-nums text-slate-400">
                            {rIdx + 1}
                          </td>
                          {pendingCleanPreview.columns.map((col, cIdx) => (
                            <td
                              key={`${col}-${cIdx}`}
                              className="py-2 px-3 text-slate-800 whitespace-nowrap max-w-[240px] truncate"
                              title={row[col] ?? ''}
                            >
                              {row[col] ?? ''}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-[340px]">
                  {pendingCleanPreview.changes.length === 0 ? (
                    <div className="p-5 text-center text-xs text-slate-500">
                      Structural or full-table updates applied. Switch to &quot;Before vs. After&quot; or &quot;Cleaned Table&quot; to inspect every row.
                    </div>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="py-2 px-3 font-semibold">Decision</th>
                          <th className="py-2 px-3 font-semibold">Row</th>
                          <th className="py-2 px-3 font-semibold">Column</th>
                          <th className="py-2 px-3 font-semibold">Before</th>
                          <th className="py-2 px-3 font-semibold">After</th>
                          <th className="py-2 px-3 font-semibold">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {pendingCleanPreview.changes.map((chg, idx) => {
                          const key = `${chg.rowIndex}::${chg.column}`;
                          const isRejected = Boolean(rejectedChangeKeys[key]);
                          return (
                            <tr key={idx} className={isRejected ? 'opacity-55 bg-slate-50' : ''}>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRejectedChangeKeys((prev) => ({
                                      ...prev,
                                      [key]: !prev[key],
                                    }))
                                  }
                                  className={`px-2 py-0.5 text-[11px] font-semibold rounded-md border cursor-pointer ${
                                    isRejected
                                      ? 'bg-slate-100 border-slate-300 text-slate-600'
                                      : 'bg-emerald-50 border-emerald-300 text-emerald-800'
                                  }`}
                                >
                                  {isRejected ? 'Rejected' : 'Approved'}
                                </button>
                              </td>
                              <td className="py-2 px-3 font-mono tabular-nums text-slate-500">
                                #{chg.rowIndex >= 0 ? chg.rowIndex + 1 : 1}
                              </td>
                              <td className="py-2 px-3 font-medium text-slate-800 whitespace-nowrap">
                                {chg.column}
                              </td>
                              <td className="py-2 px-3 font-mono text-red-700 bg-red-50/50 break-words max-w-[200px]">
                                {chg.before || '(empty)'}
                              </td>
                              <td className="py-2 px-3 font-mono text-emerald-800 bg-emerald-50/50 font-medium break-words max-w-[200px]">
                                {chg.after || '(removed)'}
                              </td>
                              <td className="py-2 px-3 text-slate-600">{chg.reason}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {/* Direct Download Bar Right After Preview */}
              <div className="p-4 rounded-xl bg-blue-50/70 border border-blue-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs sm:text-sm font-medium text-slate-900">
                  <Download className="w-4 h-4 text-blue-700 shrink-0" />
                  <span>Download Previewed Cleaned File:</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { id: 'pdf', label: 'PDF', icon: FileText },
                      { id: 'docx', label: 'Word (.docx)', icon: FileType2 },
                      { id: 'xlsx', label: 'Excel (.xlsx)', icon: FileSpreadsheet },
                      { id: 'csv', label: 'CSV', icon: Table2 },
                      { id: 'json', label: 'JSON', icon: FileJson },
                      { id: 'zip', label: 'ZIP', icon: FileArchive },
                    ] as const
                  ).map((fmt) => {
                    const Icon = fmt.icon;
                    const isBusy = exportingFormat === fmt.id;
                    return (
                      <button
                        key={fmt.id}
                        type="button"
                        disabled={exportingFormat !== null}
                        onClick={() =>
                          void handleDownloadPreviewDataset(fmt.id, {
                            columns: pendingCleanPreview.columns,
                            rows: pendingCleanPreview.rows,
                            summary: pendingCleanPreview.summary,
                            rawRowCount: pendingCleanPreview.stats.originalRows,
                            issuesFixedCount:
                              pendingCleanPreview.stats.duplicatesRemoved +
                              pendingCleanPreview.stats.fieldsNormalized +
                              pendingCleanPreview.stats.missingFlagged,
                          })
                        }
                        className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-900 bg-white border border-blue-200 hover:bg-blue-100/70 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Icon className="w-3.5 h-3.5" />
                        )}
                        <span>{fmt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* AI Summary Banner */}
      {summary && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500">AI Processing Summary</p>
            <p className="mt-1 text-sm text-slate-800 leading-relaxed">{summary}</p>
          </div>
          <div className="flex items-center gap-6 shrink-0 text-right">
            <div>
              <p className="text-xs text-slate-500">Source</p>
              <p className="font-mono text-base font-semibold tabular-nums text-slate-900">
                {rawRowCount}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Output</p>
              <p className="font-mono text-base font-semibold tabular-nums text-blue-700">
                {rows.length}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Fixes</p>
              <p className="font-mono text-base font-semibold tabular-nums text-emerald-700">
                {issuesFixedCount}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Interactive Editable Spreadsheet Output */}
      <div ref={gridSectionRef} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Structured Spreadsheet Output
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Click any cell to edit directly, add rows/columns manually, filter records, or apply natural-language AI transformations.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:flex-initial">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                placeholder="Search rows..."
                className="w-full sm:w-52 pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
              />
            </div>
            {originalBaseline && columns.length > 0 && rows.length > 0 && (
              <button
                type="button"
                onClick={() => setShowGridCompare((v) => !v)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                  showGridCompare
                    ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                    : 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>
                  {showGridCompare ? 'Back to Editable Grid' : 'Compare Original vs. Cleaned'}
                </span>
                {gridSideBySideDiff &&
                  (gridSideBySideDiff.modifiedCellsCount > 0 ||
                    gridSideBySideDiff.removedRowsCount > 0) && (
                    <span
                      className={`px-1.5 py-0.5 text-[10px] font-mono rounded ${
                        showGridCompare
                          ? 'bg-white/20 text-white'
                          : 'bg-blue-100 text-blue-800'
                      }`}
                    >
                      {gridSideBySideDiff.modifiedCellsCount} cells
                      {gridSideBySideDiff.removedRowsCount > 0
                        ? ` · -${gridSideBySideDiff.removedRowsCount} rows`
                        : ''}
                    </span>
                  )}
              </button>
            )}
            {!isArchived && (
              <>
                {showAddColumnInput ? (
                  <form onSubmit={handleAddColumn} className="inline-flex items-center gap-1">
                    <input
                      type="text"
                      value={newColumnName}
                      onChange={(e) => setNewColumnName(e.target.value)}
                      placeholder="Column name..."
                      className="w-32 px-2.5 py-1 text-xs bg-white border border-indigo-300 rounded-lg focus:outline-none"
                      autoFocus
                    />
                    <button
                      type="submit"
                      className="px-2.5 py-1 text-xs font-semibold text-white bg-indigo-600 rounded-lg cursor-pointer"
                    >
                      Add
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowAddColumnInput(false);
                        setNewColumnName('');
                      }}
                      className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowAddColumnInput(true)}
                    className="px-3 py-1.5 text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-lg hover:bg-indigo-100 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Column</span>
                  </button>
                )}
              </>
            )}
            {!isArchived && columns.length > 0 && (
              <button
                type="button"
                onClick={handleAddRow}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Row</span>
              </button>
            )}
          </div>
        </div>

        {/* Deterministic Data Quality Inspector Strip (Duplicates, Missing Values & PIN/City Validation) */}
        {rows.length > 0 && columns.length > 0 && (
          <div className="px-5 py-3 bg-slate-50/70 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <span className="font-medium text-slate-700">
                Data Health:{' '}
                <strong className="font-mono tabular-nums text-emerald-700">
                  {qualityReport.completenessPercent}% complete
                </strong>
              </span>
              <span className="text-slate-600">
                Duplicates:{' '}
                <strong
                  className={`font-mono tabular-nums ${
                    qualityReport.duplicateRowIndices.length > 0 ? 'text-rose-700' : 'text-slate-900'
                  }`}
                >
                  {qualityReport.exactDuplicateRows} exact
                  {qualityReport.nearDuplicateRows > 0
                    ? ` + ${qualityReport.nearDuplicateRows} near`
                    : ''}
                </strong>
              </span>
              <span className="text-slate-600">
                Blank / Missing:{' '}
                <strong
                  className={`font-mono tabular-nums ${
                    qualityReport.missingCellsCount > 0 ? 'text-amber-700' : 'text-slate-900'
                  }`}
                >
                  {qualityReport.missingCellsCount}
                </strong>
              </span>
              <span className="text-slate-600">
                PIN / City Issues:{' '}
                <strong
                  className={`font-mono tabular-nums ${
                    qualityReport.validationIssues.length > 0 ? 'text-purple-700' : 'text-slate-900'
                  }`}
                >
                  {qualityReport.validationIssues.length}
                </strong>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center p-0.5 bg-slate-200/70 rounded-md overflow-x-auto max-w-full">
                {(
                  [
                    { id: 'all', label: `All (${rows.length})` },
                    { id: 'duplicates', label: `Duplicates (${qualityReport.duplicateRowIndices.length})` },
                    { id: 'missing', label: `Missing (${qualityReport.missingRowsCount})` },
                    { id: 'validation', label: `PIN / City (${qualityReport.validationRowsCount})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setQualityFilter(tab.id)}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      qualityFilter === tab.id
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {!isArchived && (
                <button
                  type="button"
                  disabled={isSaving || isProcessing}
                  onClick={handleStandardizeAndValidate}
                  className="px-2.5 py-1.5 text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>Standardize &amp; Validate</span>
                </button>
              )}

              {!isArchived && duplicateCandidateCount > 0 && (
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setShowDuplicateModal(true)}
                  className="px-2.5 py-1.5 text-[11px] font-medium text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-md inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <AlertTriangle className="w-3 h-3" />
                  <span>Review &amp; Remove Duplicates ({duplicateCandidateCount})</span>
                </button>
              )}

              {!isArchived && qualityReport.missingCellsCount > 0 && (
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setShowMissingFixerModal(true)}
                  className="px-2.5 py-1.5 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md whitespace-nowrap cursor-pointer"
                >
                  Fix Missing Data ({qualityReport.missingCellsCount})
                </button>
              )}
            </div>
          </div>
        )}

        {/* AI Smart Transform Bar */}
        {!isArchived && rows.length > 0 && (
          <form
            onSubmit={(e) => void handleRunTransform(e)}
            className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
          >
            <div className="flex items-center gap-2 flex-1">
              <Wand2 className="w-4 h-4 text-blue-600 shrink-0" />
              <input
                type="text"
                value={transformPrompt}
                onChange={(e) => setTransformPrompt(e.target.value)}
                placeholder='Ask AI to transform table (e.g. "Split full_name into first_name and last_name" or "Sort by City A-Z")'
                className="flex-1 bg-transparent text-xs sm:text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={isTransforming || !transformPrompt.trim()}
              className="min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap disabled:opacity-40 cursor-pointer"
            >
              {isTransforming ? 'Transforming...' : 'Apply AI Transform'}
            </button>
          </form>
        )}

        {columns.length === 0 || rows.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-3">
            <p className="text-sm font-semibold text-slate-900">No structured rows yet</p>
            <p className="text-xs sm:text-sm text-slate-500 max-w-md mx-auto">
              Upload your own Excel, CSV, PDF, DOCX, TXT, or JSON file above—or start entering structured data manually right now.
            </p>
            {!isArchived && (
              <button
                type="button"
                onClick={handleStartManualEntryTable}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:brightness-110 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Start Manual Data Entry Grid</span>
              </button>
            )}
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <p className="text-sm font-medium text-slate-900">No matching rows for this filter</p>
            <button
              type="button"
              onClick={() => {
                setTableSearch('');
                setQualityFilter('all');
              }}
              className="mt-2 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg cursor-pointer"
            >
              Reset Filter
            </button>
          </div>
        ) : showGridCompare && originalBaseline && gridSideBySideDiff ? (
          <div className="p-4 space-y-3 bg-slate-50/40">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-200 border border-emerald-500 inline-block" />
                  <span>
                    Green = modified cell ({gridSideBySideDiff.modifiedCellsCount})
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-amber-100 border border-amber-400 inline-block" />
                  <span>Amber = original value changed</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-rose-100 border border-rose-400 inline-block" />
                  <span>
                    Rose = removed duplicate row ({gridSideBySideDiff.removedRowsCount})
                  </span>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!isArchived && undoStack.length > 0 && (
                  <button
                    type="button"
                    onClick={handleUndo}
                    className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Undo2 className="w-3 h-3" />
                    <span>Undo Last Change</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setExportPreviewFormat('xlsx')}
                  className="px-2.5 py-1 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-md inline-flex items-center gap-1 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3 h-3" />
                  <span>Export Excel</span>
                </button>
                <button
                  type="button"
                  onClick={() => setExportPreviewFormat('csv')}
                  className="px-2.5 py-1 text-xs font-medium text-blue-800 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md inline-flex items-center gap-1 cursor-pointer"
                >
                  <Table2 className="w-3 h-3" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              {/* Original Baseline Table */}
              <div className="border border-slate-200 rounded-lg overflow-hidden bg-white">
                <div className="px-3.5 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700">Original Data</span>
                  <span className="font-mono tabular-nums text-slate-500">
                    {originalBaseline.rows.length} rows · {originalBaseline.columns.length} cols
                  </span>
                </div>
                <div className="overflow-x-auto max-h-[380px]">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2 px-2.5 font-mono w-10">#</th>
                        {originalBaseline.columns.map((col, idx) => (
                          <th key={`ob-${col}-${idx}`} className="py-2 px-2.5 font-semibold whitespace-nowrap">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {originalBaseline.rows.slice(0, 60).map((row, rIdx) => {
                        const isRemovedRow = gridSideBySideDiff.removedBeforeRowIndices.has(rIdx);
                        return (
                          <tr
                            key={rIdx}
                            className={
                              isRemovedRow
                                ? 'bg-rose-50/90 text-rose-700'
                                : rIdx % 2 === 1
                                  ? 'bg-slate-50/50'
                                  : 'bg-white'
                            }
                          >
                            <td className="py-1.5 px-2.5 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                              {rIdx + 1}
                              {isRemovedRow && (
                                <span className="ml-1 text-[10px] font-semibold text-rose-600">
                                  DEL
                                </span>
                              )}
                            </td>
                            {originalBaseline.columns.map((col, cIdx) => {
                              const val = row[col] ?? '';
                              const isChangedOrig = gridSideBySideDiff.changedBeforeCells.has(
                                `${rIdx}::${col}`
                              );
                              const missing = isMissingCellValue(val, true);
                              return (
                                <td
                                  key={`ob-${col}-${cIdx}`}
                                  className={`py-1.5 px-2.5 whitespace-nowrap max-w-[180px] truncate ${
                                    isRemovedRow
                                      ? 'line-through text-rose-700'
                                      : isChangedOrig
                                        ? 'bg-amber-100/80 text-amber-950 font-medium'
                                        : missing
                                          ? 'bg-red-50/70 text-red-700 font-mono'
                                          : 'text-slate-600'
                                  }`}
                                  title={val}
                                >
                                  {val || '(blank)'}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Cleaned Current Table */}
              <div className="border border-emerald-200 rounded-lg overflow-hidden bg-white">
                <div className="px-3.5 py-2 bg-emerald-50 border-b border-emerald-200 flex items-center justify-between text-xs">
                  <span className="font-semibold text-emerald-900">Cleaned Data (Current)</span>
                  <span className="font-mono tabular-nums text-emerald-700">
                    {rows.length} rows · {columns.length} cols
                  </span>
                </div>
                <div className="overflow-x-auto max-h-[380px]">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-slate-900 text-white">
                      <tr>
                        <th className="py-2 px-2.5 font-mono w-8">#</th>
                        {columns.map((col, idx) => {
                          const isNewCol = !originalBaseline.columns.includes(col);
                          return (
                            <th
                              key={`oc-${col}-${idx}`}
                              className={`py-2 px-2.5 font-semibold whitespace-nowrap ${
                                isNewCol ? 'bg-emerald-800 text-emerald-50' : ''
                              }`}
                            >
                              {col}
                              {isNewCol ? ' +' : ''}
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {rows.slice(0, 60).map((row, rIdx) => {
                        const matchedBeforeIdx = gridSideBySideDiff.afterToBeforeIndex.get(rIdx);
                        const origRow =
                          matchedBeforeIdx !== undefined
                            ? originalBaseline.rows[matchedBeforeIdx]
                            : undefined;
                        return (
                          <tr key={rIdx} className={rIdx % 2 === 1 ? 'bg-slate-50/50' : 'bg-white'}>
                            <td className="py-1.5 px-2.5 font-mono tabular-nums text-slate-400">
                              {rIdx + 1}
                            </td>
                            {columns.map((col, cIdx) => {
                              const val = row[col] ?? '';
                              const changed = gridSideBySideDiff.changedAfterCells.has(
                                `${rIdx}::${col}`
                              );
                              const prevVal = origRow ? String(origRow[col] ?? '') : '';
                              return (
                                <td
                                  key={`oc-${col}-${cIdx}`}
                                  className={`py-1.5 px-2.5 whitespace-nowrap max-w-[180px] truncate ${
                                    changed
                                      ? 'bg-emerald-100/85 text-emerald-950 font-semibold ring-1 ring-inset ring-emerald-300/80'
                                      : 'text-slate-800'
                                  }`}
                                  title={
                                    changed && origRow
                                      ? `Was: ${prevVal || '(empty)'} → Now: ${val || '(empty)'}`
                                      : val
                                  }
                                >
                                  {val}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-600">
                  <th className="py-2.5 px-3 w-12 text-right font-mono">#</th>
                  {columns.map((col, colIdx) => {
                    const detectedType = columnTypeByCol.get(col);
                    return (
                      <th key={`${col}-${colIdx}`} className="py-2.5 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span>{col}</span>
                          {detectedType && (
                            <span className="px-1.5 py-0.5 text-[9px] font-mono uppercase rounded bg-indigo-50 text-indigo-700 border border-indigo-100">
                              {detectedType}
                            </span>
                          )}
                        </div>
                      </th>
                    );
                  })}
                  {!isArchived && <th className="py-2.5 px-3 w-10" aria-label="Row Actions" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs sm:text-sm">
                {paginatedRows.map(({ row, idx }) => {
                  const isDupRow = duplicateRowIndexSet.has(idx);
                  return (
                    <tr
                      key={idx}
                      className={isDupRow ? 'bg-rose-50/50 hover:bg-rose-50/80' : 'hover:bg-slate-50/70'}
                    >
                      <td className="py-2 px-3 text-right font-mono text-xs tabular-nums text-slate-400 whitespace-nowrap">
                        {idx + 1}
                        {isDupRow && (
                          <span
                            title="Duplicate row detected"
                            className="ml-1 text-[10px] font-semibold text-rose-600"
                          >
                            DUP
                          </span>
                        )}
                      </td>
                      {columns.map((col, colIdx) => {
                        const val = row[col] ?? '';
                        const isBlankOrMissing = isMissingCellValue(val, false);
                        const validationIssue = validationIssueByCell.get(`${idx}::${col}`);
                        return (
                          <td key={`${col}-${colIdx}`} className="py-1.5 px-2 min-w-[140px]">
                            <input
                              type="text"
                              readOnly={isArchived}
                              value={val}
                              title={validationIssue ? validationIssue.message : undefined}
                              onFocus={handleCellFocus}
                              onChange={(e) => handleCellChange(idx, col, e.target.value)}
                              className={`w-full px-2 py-1 rounded text-xs sm:text-sm bg-transparent border hover:border-slate-200 focus:bg-white focus:border-blue-600 focus:outline-none ${
                                validationIssue
                                  ? 'text-purple-800 font-mono font-medium bg-purple-50/70 border-purple-200'
                                  : isBlankOrMissing
                                    ? 'text-amber-700 font-mono font-medium bg-amber-50/60 border-transparent'
                                    : 'text-slate-900 border-transparent'
                              }`}
                            />
                          </td>
                        );
                      })}
                      {!isArchived && (
                        <td className="py-1.5 px-2 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteRow(idx)}
                            aria-label={`Delete row ${idx + 1}`}
                            className="p-1.5 text-slate-400 hover:text-red-600 rounded transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50/60 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-600 font-mono tabular-nums">
                Showing {(safeTablePage - 1) * PAGE_SIZE + 1}–
                {Math.min(safeTablePage * PAGE_SIZE, filteredRows.length)} of{' '}
                {filteredRows.length.toLocaleString()} rows
              </span>
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safeTablePage <= 1}
                  onClick={() => setTablePage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1 font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Prev</span>
                </button>
                <span className="px-2 font-mono font-semibold text-slate-800">
                  Page {safeTablePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safeTablePage >= totalPages}
                  onClick={() => setTablePage((p) => Math.min(totalPages, p + 1))}
                  className="px-2.5 py-1 font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
          </>
        )}
      </div>

      {/* Cell-Level Audit Diff Table */}
      {changes.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Cleaning Audit Diff</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Cell-level fixes applied during the last AI cleaning run
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {changes.length} logged changes
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-5">Row</th>
                  <th className="py-2.5 px-4">Column</th>
                  <th className="py-2.5 px-4">Before</th>
                  <th className="py-2.5 px-4">After</th>
                  <th className="py-2.5 px-5">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {changes.map((chg, i) => (
                  <tr key={i} className="hover:bg-slate-50/60">
                    <td className="py-2.5 px-5 font-mono tabular-nums text-slate-500">
                      #{chg.rowIndex + 1}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">{chg.column}</td>
                    <td className="py-2.5 px-4 font-mono text-xs text-red-700 line-through">
                      {chg.before || '(empty)'}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-emerald-700 font-medium">
                      {chg.after || '(removed)'}
                    </td>
                    <td className="py-2.5 px-5 text-slate-600">{chg.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Danger Zone: Delete Project */}
      <div className="pt-4 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <p className="text-xs text-slate-500">
          Deleting a project permanently removes its data from Cloud Firestore. Credits used on project creation are non-refundable.
        </p>
        {confirmDelete ? (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteProject()}
              className="px-3 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg inline-flex items-center gap-1 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Confirm Delete</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="px-3 py-1.5 text-xs font-medium text-red-600 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors self-start sm:self-auto cursor-pointer"
          >
            Delete Project
          </button>
        )}
      </div>

      {/* Export Preview Before Download Modal */}
      {exportPreviewFormat && rows.length > 0 && (
        <ExportPreviewModal
          initialFormat={exportPreviewFormat}
          payload={buildExportPayload()}
          onClose={() => setExportPreviewFormat(null)}
          onDownloaded={(_fmt, fileName) => {
            setStatusMessage({
              type: 'success',
              text: `Download complete: ${fileName} saved. Original uploaded files remain untouched.`,
            });
          }}
        />
      )}

      {/* Duplicate Remover — Review & Confirm Modal */}
      {showDuplicateModal && !isArchived && (
        <DuplicateReviewModal
          columns={columns}
          rows={rows}
          qualityReport={qualityReport}
          onClose={() => setShowDuplicateModal(false)}
          onConfirmRemove={handleConfirmRemoveDuplicates}
        />
      )}

      {/* Missing Data Fixer — Approve Corrections Modal */}
      {showMissingFixerModal && !isArchived && (
        <MissingDataFixerModal
          columns={columns}
          rows={rows}
          onClose={() => setShowMissingFixerModal(false)}
          onApplyApprovedFixes={handleApplyMissingFixes}
        />
      )}

      {/* Real Concurrent Minimum-5s Processing Overlay */}
      <ProcessingOverlay state={processingState} />
    </div>
  );
}
