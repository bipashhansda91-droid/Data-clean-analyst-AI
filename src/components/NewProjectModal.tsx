import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Layers,
  RotateCcw,
  Sparkles,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  BLUEPRINT_LIMITS,
  type ParsedFileResponse,
  type UserProfile,
} from '../types';
import {
  createClientProjectId,
  createProjectWithCreditDeduction,
  saveProjectFileRecord,
} from '../services/firestoreService';
import {
  formatFileSize,
  uploadAndParseFile,
  validateUploadFile,
} from '../services/fileService';
import { isRetryableApiError } from '../utils/apiError';
import {
  encodeWorkflowDescription,
  mapWorkflowToFirestoreMode,
  WORKFLOW_OPTIONS,
  type WorkflowKind,
} from '../utils/workflowTypes';
import {
  ANALYST_PROCESSING_STAGES,
  DEFAULT_PROCESSING_STAGES,
  ENTRY_PROCESSING_STAGES,
  MIN_PROCESSING_DURATION_MS,
  runWithMinProcessingStages,
  type ProcessingProgressState,
} from '../utils/processingRunner';
import { ProcessingOverlay } from './ProcessingOverlay';
import { runInstantUploadPipeline } from '../utils/instantUploadPipeline';

interface NewProjectModalProps {
  user: UserProfile;
  initialWorkflow?: WorkflowKind;
  onClose: () => void;
  onCreated: (projectId: string) => void;
  onGoToReferrals: () => void;
  onGoToPricing: () => void;
}

const ACCEPT_ATTR =
  '.pdf,.doc,.docx,.txt,.csv,.xlsx,.xls,.json,.zip,application/pdf,text/plain,text/csv,application/json,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/zip,application/x-zip-compressed';

export function formatProjectCreationError(err: unknown): {
  message: string;
  retryable: boolean;
} {
  if (isRetryableApiError(err) && err instanceof Error) {
    return { message: err.message, retryable: true };
  }

  if (err instanceof Error) {
    const rawMsg = err.message || '';
    if (rawMsg.startsWith('{') && rawMsg.endsWith('}')) {
      try {
        const parsed = JSON.parse(rawMsg) as {
          error?: string;
          operationType?: string;
          path?: string;
          authInfo?: {
            userId?: string | null;
            emailVerified?: boolean | null;
          };
        };
        const inner = String(parsed.error || '');
        const lower = inner.toLowerCase();

        if (!parsed.authInfo?.userId) {
          return {
            message:
              'Your sign-in session expired. Please sign in again to create this project. Your file and inputs are preserved.',
            retryable: false,
          };
        }
        if (parsed.authInfo?.emailVerified === false) {
          return {
            message:
              'Your email address is not verified yet. Please verify your email or sign in with Google, then try again. Your file and inputs are preserved.',
            retryable: false,
          };
        }
        if (lower.includes('permission-denied') || lower.includes('insufficient permissions')) {
          return {
            message:
              'Project creation was blocked by Firebase security rules. Verify you are signed in with a verified account and have at least 1 credit available. Your file and inputs are preserved.',
            retryable: false,
          };
        }
        if (
          lower.includes('offline') ||
          lower.includes('unavailable') ||
          lower.includes('deadline-exceeded') ||
          lower.includes('network')
        ) {
          return {
            message:
              'Could not reach the Firestore database right now. Your file and inputs are preserved—click Retry Now when connected.',
            retryable: true,
          };
        }
        if (
          lower.includes('maximum size') ||
          lower.includes('1048576') ||
          lower.includes('resource-exhausted')
        ) {
          return {
            message:
              'The extracted file preview exceeds the database size limit. Please upload a smaller spreadsheet or split the file into smaller parts.',
            retryable: false,
          };
        }
        if (inner) {
          return {
            message: `Project creation failed: ${inner}. Your file and inputs are preserved.`,
            retryable: true,
          };
        }
      } catch {
        // Fall through to standard Error handling
      }
    }

    return {
      message: rawMsg || 'Could not create project. Please verify your available credits.',
      retryable: isRetryableApiError(err),
    };
  }

  return {
    message: 'Could not create project. Please verify your available credits.',
    retryable: false,
  };
}

export function NewProjectModal({
  user,
  initialWorkflow = 'clean',
  onClose,
  onCreated,
  onGoToReferrals,
  onGoToPricing,
}: NewProjectModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [workflow, setWorkflow] = useState<WorkflowKind>(initialWorkflow);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canRetryError, setCanRetryError] = useState(false);
  const [processingState, setProcessingState] = useState<ProcessingProgressState>({
    active: false,
    title: 'Preparing Workspace',
    stages: DEFAULT_PROCESSING_STAGES,
    currentStageIndex: 0,
    percent: 0,
    elapsedMs: 0,
    error: null,
  });

  const fileInputRef = useRef<HTMLInputElement>(null);
  const submitLockRef = useRef(false);
  const pendingProjectIdRef = useRef<string>(createClientProjectId());
  const createdProjectIdRef = useRef<string | null>(null);
  const parsedFileCacheRef = useRef<{ fileKey: string; parsed: ParsedFileResponse } | null>(null);
  const hasCredits = user.credits >= 1;

  const getStagesForWorkflow = (wf: WorkflowKind) => {
    if (wf === 'analyst') return ANALYST_PROCESSING_STAGES;
    if (wf === 'entry') return ENTRY_PROCESSING_STAGES;
    return DEFAULT_PROCESSING_STAGES;
  };

  const handleAttachFile = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setCanRetryError(false);
    const validationErr = validateUploadFile(file);
    if (validationErr) {
      setError(validationErr);
      return;
    }

    parsedFileCacheRef.current = null;
    setSelectedFile(file);
    const baseTitle = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
    if (!name.trim() && baseTitle) {
      setName(baseTitle.slice(0, BLUEPRINT_LIMITS.PROJECT_NAME_MAX));
    }
  };

  const executeSubmit = async () => {
    if (!hasCredits || submitLockRef.current) return;
    if (createdProjectIdRef.current) {
      onCreated(createdProjectIdRef.current);
      return;
    }

    setError(null);
    setCanRetryError(false);
    if (!name.trim()) {
      setError('Please enter a project name.');
      return;
    }

    if (selectedFile) {
      const validationErr = validateUploadFile(selectedFile);
      if (validationErr) {
        setError(validationErr);
        return;
      }
    }

    const stages = getStagesForWorkflow(workflow);
    const workflowLabel =
      WORKFLOW_OPTIONS.find((w) => w.id === workflow)?.title || 'Data Cleaning';

    submitLockRef.current = true;
    setIsSubmitting(true);

    if (selectedFile) {
      setProcessingState({
        active: true,
        title: `${workflowLabel} — Processing File`,
        fileName: selectedFile.name,
        fileSizeBytes: selectedFile.size,
        stages,
        currentStageIndex: 0,
        percent: 5,
        elapsedMs: 0,
        error: null,
      });
    }

    try {
      const runCoreCreation = async (): Promise<string> => {
        // Parse attached file BEFORE deducting a credit so invalid/corrupt files never cost a credit
        let parsedFile: ParsedFileResponse | null = null;
        if (selectedFile) {
          const fileKey = `${selectedFile.name}:${selectedFile.size}:${selectedFile.lastModified}`;
          if (parsedFileCacheRef.current?.fileKey === fileKey) {
            parsedFile = parsedFileCacheRef.current.parsed;
          } else {
            parsedFile = await uploadAndParseFile(selectedFile);
            parsedFileCacheRef.current = { fileKey, parsed: parsedFile };
          }
        }

        const pipelineResult = parsedFile
          ? await runInstantUploadPipeline({
              fileName: parsedFile.fileName,
              fileType: parsedFile.fileType,
              rawText: parsedFile.extractedText || '',
              parsedColumns: parsedFile.columns || [],
              parsedRows: parsedFile.rows || [],
            })
          : null;

        const firestoreMode = mapWorkflowToFirestoreMode(workflow);
        const encodedDescription = encodeWorkflowDescription(workflow, description);

        const initialColumns = pipelineResult?.cleaned.columns.length
          ? pipelineResult.cleaned.columns
          : parsedFile?.columns || [];
        const initialRows = pipelineResult?.cleaned.rows.length
          ? pipelineResult.cleaned.rows
          : parsedFile?.rows || [];
        const initialRawCount =
          pipelineResult?.cleaned.stats.originalRows ||
          parsedFile?.extractedRowCount ||
          parsedFile?.rows.length ||
          0;
        const initialFixes = pipelineResult?.cleaned.stats.totalFixes || 0;
        const initialSummary = pipelineResult?.combinedSummary || parsedFile?.summary || '';

        const projectId = await createProjectWithCreditDeduction(user, {
          idempotencyProjectId: pendingProjectIdRef.current,
          name: name.trim(),
          description: encodedDescription,
          mode: firestoreMode,
          rawDataPreview: parsedFile?.extractedText || '',
          columns: initialColumns,
          cleanedRows: initialRows,
          rawRowCount: initialRawCount,
          cleanedRowCount: initialRows.length,
          issuesFixedCount: initialFixes,
          cleaningSummary: initialSummary,
        });
        createdProjectIdRef.current = projectId;

        if (parsedFile) {
          try {
            await saveProjectFileRecord(
              projectId,
              user.uid,
              parsedFile,
              initialRows.length > 0 ? 'cleaned' : 'uploaded'
            );
          } catch (fileSaveErr) {
            console.warn(
              'Project created atomically, but file metadata record could not be attached:',
              fileSaveErr
            );
          }
        }

        return projectId;
      };

      const projectId = selectedFile
        ? await runWithMinProcessingStages({
            work: runCoreCreation,
            stages,
            minDurationMs: MIN_PROCESSING_DURATION_MS,
            onProgress: (u) => {
              setProcessingState((prev) => ({
                ...prev,
                currentStageIndex: u.currentStageIndex,
                percent: u.percent,
                elapsedMs: u.elapsedMs,
              }));
            },
          })
        : await runCoreCreation();

      setProcessingState((prev) => ({ ...prev, active: false, error: null }));
      onCreated(projectId);
    } catch (err) {
      const formatted = formatProjectCreationError(err);
      setCanRetryError(formatted.retryable);
      setError(formatted.message);
      setProcessingState((prev) => ({ ...prev, active: false, error: null }));
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeSubmit();
  };

  const getWorkflowIcon = (id: WorkflowKind) => {
    switch (id) {
      case 'entry':
        return FileText;
      case 'clean':
        return FileSpreadsheet;
      case 'analyst':
        return BarChart3;
      case 'clean_analyst':
        return Layers;
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-title"
      >
        <div className="bg-white border border-indigo-100 rounded-2xl shadow-2xl max-w-2xl w-full p-6 sm:p-7 my-auto">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                <Sparkles className="w-3.5 h-3.5" />
                <span>Start Project · Choose Your AI Workflow</span>
              </div>
              <h2 id="new-project-title" className="mt-1 text-lg sm:text-xl font-extrabold text-slate-900">
                Start New Data Project
              </h2>
              <p className="mt-0.5 text-xs sm:text-sm text-slate-500 tabular-nums">
                Available balance: <strong className="text-slate-900">{user.credits}</strong>{' '}
                {user.credits === 1 ? 'credit' : 'credits'} · Cost: 1 credit per project
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              aria-label="Close modal"
              className="p-2 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {!hasCredits ? (
            <div className="mt-6">
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div className="text-sm text-amber-900">
                  <p className="font-semibold">You have 0 project credits remaining</p>
                  <p className="mt-1 text-amber-800">
                    Starting a new project requires 1 credit. Existing projects remain fully open for editing, cleaning, analytics, and exports. Invite a colleague to earn +2 free credits or view Pro plans.
                  </p>
                </div>
              </div>

              <div className="mt-6 flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={onGoToPricing}
                  className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-xl hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer"
                >
                  View Premium Plans
                </button>
                <button
                  type="button"
                  onClick={onGoToReferrals}
                  className="px-4 py-2.5 text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 rounded-xl hover:brightness-110 transition-all whitespace-nowrap cursor-pointer"
                >
                  Earn +2 Credits via Referrals
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
              {/* 4 Dedicated Workflows Grid */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                  1. Select Dedicated Workflow
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {WORKFLOW_OPTIONS.map((opt) => {
                    const Icon = getWorkflowIcon(opt.id);
                    const selected = workflow === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setWorkflow(opt.id)}
                        className={`p-3.5 text-left rounded-xl border-2 transition-all cursor-pointer relative ${
                          selected
                            ? 'border-indigo-600 bg-indigo-50/50 shadow-xs'
                            : 'border-slate-200 bg-white hover:border-indigo-200 hover:bg-slate-50/70'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                                selected
                                  ? 'bg-gradient-to-br from-blue-600 to-violet-600 text-white'
                                  : `${opt.accentBg} ${opt.accentText}`
                              }`}
                            >
                              <Icon className="w-4 h-4" />
                            </span>
                            <span className="font-bold text-xs sm:text-sm text-slate-900 leading-tight">
                              {opt.title}
                            </span>
                          </div>
                          {selected && (
                            <CheckCircle2 className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                          )}
                        </div>
                        <p className="mt-1.5 text-[11px] text-slate-600 leading-relaxed">
                          {opt.tagline}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Optional File Dropzone */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  2. Upload File (Optional — Excel, CSV, PDF, Word, TXT, JSON)
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPT_ATTR}
                  onChange={(e) => {
                    handleAttachFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
                {selectedFile ? (
                  <div className="px-3.5 py-3 rounded-xl bg-indigo-50/50 border border-indigo-200 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 truncate">
                        {selectedFile.name}
                      </p>
                      <p className="text-xs font-mono tabular-nums text-indigo-700">
                        {formatFileSize(selectedFile.size)} · Ready for validation &amp; processing
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => {
                        parsedFileCacheRef.current = null;
                        setSelectedFile(null);
                      }}
                      className="text-xs font-semibold text-slate-500 hover:text-red-600 shrink-0 cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDragging(false);
                      handleAttachFile(e.dataTransfer.files?.[0]);
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    className={`rounded-xl border-2 border-dashed p-4 text-center cursor-pointer transition-colors ${
                      isDragging
                        ? 'border-indigo-600 bg-indigo-50/50'
                        : 'border-slate-300 bg-slate-50 hover:bg-indigo-50/30 hover:border-indigo-300'
                    }`}
                  >
                    <UploadCloud className="w-5 h-5 text-indigo-600 mx-auto" />
                    <p className="mt-1.5 text-xs font-semibold text-slate-800">
                      Drag &amp; drop or click to upload Excel (.xlsx, .xls), CSV, PDF, DOCX, TXT, or JSON
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {workflow === 'entry'
                        ? 'Or skip upload to enter structured data manually inside the workspace'
                        : 'Max 10 MB · Original file is preserved read-only'}
                    </p>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="project-name" className="block text-xs font-semibold text-slate-700">
                    Project Name
                  </label>
                  <input
                    id="project-name"
                    type="text"
                    required
                    maxLength={BLUEPRINT_LIMITS.PROJECT_NAME_MAX}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={
                      workflow === 'entry'
                        ? 'e.g. Monthly Customer Entry Sheet'
                        : workflow === 'analyst'
                          ? 'e.g. Q4 Regional Sales Analytics'
                          : workflow === 'clean_analyst'
                            ? 'e.g. Sales Data Clean & Insights'
                            : 'e.g. CRM Leads Deduplication'
                    }
                    className="mt-1 w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="project-desc" className="block text-xs font-semibold text-slate-700">
                    Notes / Goal (Optional)
                  </label>
                  <input
                    id="project-desc"
                    type="text"
                    maxLength={440}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Target columns, charts, or rules..."
                    className="mt-1 w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700 flex flex-wrap items-center justify-between gap-2.5"
                >
                  <span className="flex-1 min-w-[180px]">{error}</span>
                  {canRetryError && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void executeSubmit()}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer shrink-0"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Retry Now</span>
                    </button>
                  )}
                </div>
              )}

              <div className="pt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100">
                <span className="text-xs text-slate-500 tabular-nums">
                  Balance after creation:{' '}
                  <strong className="text-slate-900">{user.credits - 1}</strong>{' '}
                  {user.credits - 1 === 1 ? 'credit' : 'credits'}
                </span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={onClose}
                    className="px-4 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-xl hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="px-5 py-2 text-xs sm:text-sm font-semibold text-white bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:brightness-110 rounded-xl shadow-sm transition-all whitespace-nowrap disabled:opacity-60 cursor-pointer"
                  >
                    {isSubmitting
                      ? selectedFile
                        ? 'Processing File...'
                        : 'Creating...'
                      : 'Start Project (-1 Credit)'}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>

      <ProcessingOverlay state={processingState} />
    </>
  );
}

