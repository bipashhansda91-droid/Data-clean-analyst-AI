import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FolderKanban,
  Info,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  getPayPerFileOfferForRegion,
  type PayPerFileJobDetail,
  type PayPerFileJobSummary,
  type PayPerFilePaymentStatus,
  type PayPerFileProcessingStatus,
  type UserBillingSnapshot,
} from '../shared/saasPlans';
import {
  createPayPerFileCheckout,
  detectBrowserRegionHint,
  downloadPayPerFileResult,
  fetchPayPerFileJobDetail,
  processPayPerFileJob,
  uploadPayPerFileJob,
  verifyPayPerFilePayment,
} from '../services/saasService';
import type { DataProject } from '../types';

interface PayPerFileWorkflowProps {
  jobs: PayPerFileJobSummary[];
  jobsLoading: boolean;
  paymentProviderConfigured: boolean;
  initialJobId?: string | null;
  autoVerifyJobId?: string | null;
  onConsumedAutoVerify?: () => void;
  billing: UserBillingSnapshot | null;
  projects: DataProject[];
  onJobsChanged: () => Promise<void> | void;
  onBillingChanged: () => Promise<void> | void;
  onOpenProjectWorkspace: (projectId: string) => void;
  onBackToDashboard: () => void;
  onContactSupport?: (message: string) => void;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getPaymentStatusMeta(
  status: PayPerFilePaymentStatus,
  priceUsd?: number
): {
  label: string;
  className: string;
} {
  const priceTag = typeof priceUsd === 'number' && priceUsd > 0 ? `$${priceUsd} ` : '';
  switch (status) {
    case 'paid':
      return {
        label: priceTag ? `Paid (${priceTag.trim()} Verified)` : 'Paid (Verified)',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      };
    case 'pending':
      return {
        label: 'Payment Pending',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'failed':
      return {
        label: 'Payment Failed',
        className: 'bg-rose-50 text-rose-700 border-rose-200',
      };
    case 'unpaid':
    default:
      return {
        label: `Awaiting ${priceTag}Payment`,
        className: 'bg-slate-100 text-slate-700 border-slate-200',
      };
  }
}

export function getProcessingStatusMeta(status: PayPerFileProcessingStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'completed':
      return {
        label: 'Completed & Ready',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      };
    case 'processing':
      return {
        label: 'AI Cleaning...',
        className: 'bg-blue-50 text-blue-700 border-blue-200',
      };
    case 'unlocked':
      return {
        label: 'Unlocked (Ready to Clean)',
        className: 'bg-indigo-50 text-indigo-700 border-indigo-200',
      };
    case 'failed':
      return {
        label: 'Processing Failed',
        className: 'bg-rose-50 text-rose-700 border-rose-200',
      };
    case 'locked':
    default:
      return {
        label: 'Locked Until Paid',
        className: 'bg-slate-100 text-slate-600 border-slate-200',
      };
  }
}

export function PayPerFileWorkflow({
  jobs,
  jobsLoading,
  paymentProviderConfigured,
  initialJobId = null,
  autoVerifyJobId = null,
  onConsumedAutoVerify,
  billing,
  projects,
  onJobsChanged,
  onBillingChanged,
  onOpenProjectWorkspace,
  onBackToDashboard,
  onContactSupport,
}: PayPerFileWorkflowProps) {
  const [activeJob, setActiveJob] = useState<PayPerFileJobDetail | null>(null);
  const [providerReady, setProviderReady] = useState<boolean>(paymentProviderConfigured);
  const [loadingJob, setLoadingJob] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [startingCheckout, setStartingCheckout] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [downloadingFormat, setDownloadingFormat] = useState<'csv' | 'xlsx' | 'pdf' | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [previewTab, setPreviewTab] = useState<'cleaned' | 'original' | 'changes'>('cleaned');
  const [historyTab, setHistoryTab] = useState<'jobs' | 'payments' | 'projects'>('jobs');
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    title: string;
    message: string;
  } | null>(null);

  const regionalOffer =
    billing?.payPerFileOffer ?? getPayPerFileOfferForRegion(detectBrowserRegionHint());
  const displayPriceUsd = activeJob?.priceUsd ?? regionalOffer.priceUsd;
  const effectiveRegion = activeJob?.region ?? regionalOffer.region;
  const showIndiaSpecialOffer =
    effectiveRegion === 'IN' && regionalOffer.originalPriceUsd !== null;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const autoVerifyTriggeredRef = useRef<string | null>(null);

  useEffect(() => {
    setProviderReady(paymentProviderConfigured);
  }, [paymentProviderConfigured]);

  const loadJobDetail = useCallback(async (jobId: string) => {
    setLoadingJob(true);
    try {
      const res = await fetchPayPerFileJobDetail(jobId);
      setActiveJob(res.job);
      setProviderReady(res.paymentProviderConfigured);
      if (res.job.processingStatus === 'completed') {
        setPreviewTab('cleaned');
      } else {
        setPreviewTab('original');
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        title: 'Unable to Load File Job',
        message: err instanceof Error ? err.message : 'Could not load this file job.',
      });
    } finally {
      setLoadingJob(false);
    }
  }, []);

  useEffect(() => {
    if (initialJobId && activeJob?.id !== initialJobId) {
      void loadJobDetail(initialJobId);
    }
  }, [initialJobId, activeJob?.id, loadJobDetail]);

  const runProcessingForJob = useCallback(
    async (jobId: string) => {
      setProcessing(true);
      setFeedback(null);
      try {
        const res = await processPayPerFileJob(jobId);
        setActiveJob(res.job);
        setPreviewTab('cleaned');
        setFeedback({
          type: 'success',
          title: 'File Cleaned & Analyzed',
          message: `Your file "${res.job.fileName}" has been cleaned and analyzed. Review the original vs. cleaned preview below and download your processed file.`,
        });
        await Promise.all([onJobsChanged(), onBillingChanged()]);
      } catch (err) {
        setFeedback({
          type: 'error',
          title: 'Processing Could Not Start',
          message:
            err instanceof Error
              ? err.message
              : 'Payment verification is required before AI processing can run.',
        });
      } finally {
        setProcessing(false);
      }
    },
    [onBillingChanged, onJobsChanged]
  );

  // Server-authoritative verification on return from Stripe Checkout (never trusts URL params!)
  useEffect(() => {
    if (!autoVerifyJobId || autoVerifyTriggeredRef.current === autoVerifyJobId) return;
    autoVerifyTriggeredRef.current = autoVerifyJobId;

    const verifyAndUnlock = async () => {
      setVerifying(true);
      setFeedback({
        type: 'info',
        title: 'Verifying Payment on Server',
        message: 'Confirming your one-time payment directly with Stripe before unlocking this file...',
      });
      try {
        const res = await verifyPayPerFilePayment(autoVerifyJobId);
        setActiveJob(res.job);
        setProviderReady(res.paymentProviderConfigured);
        await Promise.all([onJobsChanged(), onBillingChanged()]);

        if (res.job.paymentStatus === 'paid' && res.job.processingStatus === 'unlocked') {
          setFeedback({
            type: 'success',
            title: 'Payment Verified — Starting AI Cleaning',
            message: `Your $${res.job.priceUsd} one-time payment is verified. Running AI data cleaning and analysis now...`,
          });
          onConsumedAutoVerify?.();
          await runProcessingForJob(res.job.id);
          return;
        }

        if (res.job.paymentStatus === 'paid' && res.job.processingStatus === 'completed') {
          setPreviewTab('cleaned');
          setFeedback({
            type: 'success',
            title: 'Processed File Ready',
            message: `Your $${res.job.priceUsd} payment was verified and this file is already cleaned and ready for download.`,
          });
        } else if (res.job.paymentStatus === 'failed') {
          setFeedback({
            type: 'error',
            title: 'Payment Not Completed',
            message: `Your payment did not succeed or expired. File processing remains locked until a $${res.job.priceUsd} payment is verified.`,
          });
        } else {
          setFeedback({
            type: 'info',
            title: 'Waiting for Payment Confirmation',
            message:
              'Stripe has not finalized your payment yet. Click "Verify Payment Status" in a few seconds once the payment completes.',
          });
        }
      } catch (err) {
        setFeedback({
          type: 'error',
          title: 'Verification Failed',
          message:
            err instanceof Error
              ? err.message
              : 'Could not verify payment status with the server.',
        });
      } finally {
        setVerifying(false);
        onConsumedAutoVerify?.();
      }
    };

    void verifyAndUnlock();
  }, [autoVerifyJobId, onBillingChanged, onConsumedAutoVerify, onJobsChanged, runProcessingForJob]);

  const handleFileSelected = async (file: File | null | undefined) => {
    if (!file) return;
    setFeedback(null);
    const lowerName = file.name.toLowerCase();
    if (
      !lowerName.endsWith('.csv') &&
      !lowerName.endsWith('.xlsx') &&
      !lowerName.endsWith('.xls') &&
      !lowerName.endsWith('.pdf')
    ) {
      setFeedback({
        type: 'error',
        title: 'Unsupported File Format',
        message: 'Please upload a PDF (.pdf), CSV (.csv), or Excel (.xlsx / .xls) file.',
      });
      return;
    }

    setUploading(true);
    try {
      const res = await uploadPayPerFileJob(file);
      setActiveJob(res.job);
      setProviderReady(res.paymentProviderConfigured);
      setPreviewTab('original');
      setFeedback({
        type: 'info',
        title: `File Uploaded — Complete $${res.job.priceUsd} One-Time Payment`,
        message: `"${res.job.fileName}" (${res.job.originalRowCount.toLocaleString()} rows × ${res.job.originalColumnCount} columns) is ready. Complete the $${res.job.priceUsd} one-time payment to unlock AI cleaning and download (only 1 file access).`,
      });
      await onJobsChanged();
    } catch (err) {
      setFeedback({
        type: 'error',
        title: 'Upload Failed',
        message: err instanceof Error ? err.message : 'Unable to upload this file.',
      });
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleStartCheckout = async () => {
    if (!activeJob) return;
    setStartingCheckout(true);
    setFeedback(null);
    try {
      const res = await createPayPerFileCheckout(activeJob.id);
      if (res.checkoutUrl && /^https:\/\//i.test(res.checkoutUrl)) {
        window.location.assign(res.checkoutUrl);
        return;
      }
      setFeedback({
        type: 'error',
        title: 'Checkout Link Unavailable',
        message: 'The payment gateway did not return a valid checkout link. Please try again.',
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : `Unable to start $${displayPriceUsd} one-time checkout right now.`;
      setFeedback({
        type: msg.toLowerCase().includes('stripe') ? 'info' : 'error',
        title: msg.toLowerCase().includes('stripe')
          ? 'Payment Gateway Configuration Required'
          : 'Payment Checkout Error',
        message: msg,
      });
    } finally {
      setStartingCheckout(false);
    }
  };

  const handleManualVerify = async () => {
    if (!activeJob) return;
    setVerifying(true);
    setFeedback(null);
    try {
      const res = await verifyPayPerFilePayment(activeJob.id);
      setActiveJob(res.job);
      setProviderReady(res.paymentProviderConfigured);
      await Promise.all([onJobsChanged(), onBillingChanged()]);
      if (res.job.paymentStatus === 'paid' && res.job.processingStatus === 'unlocked') {
        await runProcessingForJob(res.job.id);
      } else if (res.job.paymentStatus === 'paid') {
        setFeedback({
          type: 'success',
          title: 'Payment Verified',
          message: `Your $${res.job.priceUsd} one-time payment is confirmed on the server.`,
        });
      } else {
        setFeedback({
          type: 'info',
          title: 'Payment Not Yet Confirmed',
          message: `No completed $${res.job.priceUsd} payment has been verified for this file yet. Complete Stripe Checkout to unlock processing.`,
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        title: 'Could Not Verify Payment',
        message: err instanceof Error ? err.message : 'Server payment verification failed.',
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleDownload = async (jobId: string, format: 'csv' | 'xlsx' | 'pdf', fileName: string) => {
    setDownloadingFormat(format);
    setFeedback(null);
    try {
      await downloadPayPerFileResult(jobId, format, fileName);
      setFeedback({
        type: 'success',
        title: 'Download Started',
        message: `Downloading your cleaned ${format.toUpperCase()} file securely.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        title: 'Download Blocked',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to authorize download for this file.',
      });
    } finally {
      setDownloadingFormat(null);
    }
  };

  const currentStep = !activeJob
    ? 1
    : activeJob.paymentStatus !== 'paid'
      ? 2
      : activeJob.processingStatus !== 'completed'
        ? 3
        : 4;

  const payPerFilePayments = (billing?.recentPayments || []).filter(
    (p) => p.jobId || p.planId === 'day_pass'
  );
  const allPayments = billing?.recentPayments || [];

  const activeColumns =
    previewTab === 'cleaned' && activeJob?.cleanedColumns.length
      ? activeJob.cleanedColumns
      : activeJob?.originalColumns || [];
  const activeRows =
    previewTab === 'cleaned' && activeJob?.cleanedRows.length
      ? activeJob.cleanedRows
      : activeJob?.originalRows || [];

  return (
    <div className="space-y-6">
      {/* Top Header Banner */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={onBackToDashboard}
              className="text-xs font-medium text-slate-500 hover:text-slate-800 inline-flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Dashboard</span>
            </button>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
                Pay ${displayPriceUsd} &amp; Process One File
              </h1>
              {showIndiaSpecialOffer ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-lg bg-amber-100 text-amber-950 border border-amber-300 font-mono">
                  <span>SPECIAL OFFER</span>
                  <span className="line-through opacity-60">${regionalOffer.originalPriceUsd}</span>
                  <span>→ ${displayPriceUsd}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 font-mono">
                  ${displayPriceUsd} per file
                </span>
              )}
              <span className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 border border-slate-200">
                Only 1 File Access · Never Auto-Renews
              </span>
            </div>
            <p className="text-sm font-medium text-slate-700">
              {showIndiaSpecialOffer
                ? 'Limited Time India Special Offer — Original Price: $20 · Offer Price: $6 · Only 1 file access.'
                : 'Pay once, process one file. Pay again for your next file.'}
            </p>
            <p className="text-xs text-slate-500 max-w-2xl">
              Upload one PDF, CSV, or Excel file, complete a single server-verified ${displayPriceUsd} USD payment, let AI clean and analyze your data, preview original vs. cleaned rows, and download as PDF, CSV, or Excel.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {activeJob && (
              <button
                type="button"
                onClick={() => {
                  setActiveJob(null);
                  setFeedback(null);
                }}
                className="min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-semibold text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Upload Another File (${regionalOffer.priceUsd})</span>
              </button>
            )}
          </div>
        </div>

        {/* 4-Step Workflow Progress Bar */}
        <div className="mt-5 pt-5 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { num: 1, title: 'Upload File', desc: 'PDF, CSV or Excel' },
            { num: 2, title: `Pay $${displayPriceUsd} Once`, desc: 'Server-verified' },
            { num: 3, title: 'AI Clean & Analyze', desc: 'Only 1 file access' },
            { num: 4, title: 'Preview & Download', desc: 'PDF, CSV & Excel' },
          ].map((step) => {
            const done = currentStep > step.num || (step.num === 4 && currentStep === 4);
            const active = currentStep === step.num;
            return (
              <div
                key={step.num}
                className={`rounded-xl px-3 py-2.5 border text-xs flex items-center gap-2.5 ${
                  done
                    ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                    : active
                      ? 'bg-blue-50/80 border-blue-300 text-blue-950'
                      : 'bg-slate-50 border-slate-200/80 text-slate-500'
                }`}
              >
                <span
                  className={`w-6 h-6 rounded-full flex items-center justify-center font-mono text-[11px] font-bold shrink-0 ${
                    done
                      ? 'bg-emerald-600 text-white'
                      : active
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {done ? '✓' : step.num}
                </span>
                <div className="min-w-0">
                  <p className="font-semibold truncate">{step.title}</p>
                  <p className="text-[11px] opacity-80 truncate">{step.desc}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Honest Stripe Configuration Notice (if server keys are missing) */}
      {!providerReady && (
        <div
          role="status"
          className="rounded-xl bg-amber-50 border border-amber-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 text-xs sm:text-sm text-amber-950">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Stripe Payment Gateway Keys Not Configured Yet</p>
              <p className="text-xs text-amber-900 mt-0.5 leading-relaxed">
                You can upload a PDF, CSV, or Excel file to stage a ${regionalOffer.priceUsd} job now, but live checkout requires{' '}
                <code className="font-mono bg-amber-100 px-1 rounded">STRIPE_SECRET_KEY</code> and{' '}
                <code className="font-mono bg-amber-100 px-1 rounded">STRIPE_WEBHOOK_SECRET</code> in
                server environment secrets. For your security, files are never unlocked without verified server payment confirmation.
              </p>
            </div>
          </div>
          {onContactSupport && (
            <button
              type="button"
              onClick={() =>
                onContactSupport(
                  `Please help configure STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET for $${regionalOffer.priceUsd} One-Time Per File payments.`
                )
              }
              className="min-h-[36px] px-3.5 py-1.5 text-xs font-semibold text-amber-950 bg-white border border-amber-300 hover:bg-amber-100 rounded-lg whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-center"
            >
              Setup Help
            </button>
          )}
        </div>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`rounded-xl p-4 border flex items-start gap-3 text-xs sm:text-sm ${
            feedback.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-900'
              : feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : 'bg-blue-50 border-blue-200 text-blue-950'
          }`}
        >
          {feedback.type === 'error' ? (
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          ) : feedback.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <Info className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
          )}
          <div className="flex-1 min-w-0">
            <p className="font-bold">{feedback.title}</p>
            <p className="mt-0.5 text-xs sm:text-sm opacity-90">{feedback.message}</p>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-semibold underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Active Step Area */}
      {loadingJob ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-3">
          <Loader2 className="w-6 h-6 text-blue-600 animate-spin mx-auto" />
          <p className="text-sm font-semibold text-slate-900">Loading file job details...</p>
        </div>
      ) : !activeJob ? (
        /* STEP 1: Upload CSV or Excel File */
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-8 shadow-2xs">
          <div className="max-w-2xl mx-auto text-center">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                const dropped = e.dataTransfer.files?.[0];
                void handleFileSelected(dropped);
              }}
              className={`rounded-2xl border-2 border-dashed p-8 sm:p-10 transition-colors ${
                dragActive
                  ? 'border-blue-500 bg-blue-50/70'
                  : 'border-slate-300 bg-slate-50/60 hover:border-blue-400'
              }`}
            >
              <div className="w-12 h-12 rounded-2xl bg-blue-600 text-white flex items-center justify-center mx-auto shadow-sm">
                {uploading ? (
                  <Loader2 className="w-6 h-6 animate-spin" />
                ) : (
                  <Upload className="w-6 h-6" />
                )}
              </div>
              <h2 className="mt-4 text-lg font-bold text-slate-900">
                Upload One PDF, CSV or Excel File
              </h2>
              <p className="mt-1.5 text-xs sm:text-sm text-slate-600">
                Drag &amp; drop a <span className="font-mono font-semibold">.pdf</span>,{' '}
                <span className="font-mono font-semibold">.csv</span>, or{' '}
                <span className="font-mono font-semibold">.xlsx</span> file (max 10 MB) to start a{' '}
                <strong>
                  ${regionalOffer.priceUsd} one-time single-file job
                  {showIndiaSpecialOffer ? ` (Special Offer, Original $${regionalOffer.originalPriceUsd})` : ''}
                </strong>.
              </p>

              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.csv,.xlsx,.xls"
                className="hidden"
                onChange={(e) => void handleFileSelected(e.target.files?.[0])}
              />

              <div className="mt-5 flex flex-col sm:flex-row items-center justify-center gap-3">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition-colors inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Uploading &amp; Inspecting...</span>
                    </>
                  ) : (
                    <>
                      <FileSpreadsheet className="w-4 h-4" />
                      <span>Select PDF / CSV / Excel File</span>
                    </>
                  )}
                </button>
              </div>

              <div className="mt-6 pt-5 border-t border-slate-200/80 grid grid-cols-1 sm:grid-cols-3 gap-3 text-left text-xs text-slate-600">
                <div className="flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>
                    <strong className="text-slate-900">${regionalOffer.priceUsd} per file</strong> — only 1 file access, zero subscription.
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <Sparkles className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                  <span>
                    <strong className="text-slate-900">PDF upload &amp; download</strong> — plus CSV and Excel cleaning.
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <Lock className="w-4 h-4 text-slate-700 shrink-0 mt-0.5" />
                  <span>
                    <strong className="text-slate-900">Private downloads</strong> — strictly bound to your account.
                  </span>
                </div>
              </div>
            </div>
          </div>
        </section>
      ) : (
        /* STEPS 2, 3 & 4: Payment Card, Processing Control, Data Preview & Download */
        <div className="space-y-6">
          {/* Job Summary + Payment / Action Card */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            {/* Uploaded File Metadata & Statuses */}
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 flex flex-col justify-between space-y-4">
              <div className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center shrink-0">
                      <FileSpreadsheet className="w-5 h-5 text-blue-600" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-base sm:text-lg font-bold text-slate-900 truncate">
                        {activeJob.fileName}
                      </h2>
                      <p className="text-xs text-slate-500 font-mono">
                        {activeJob.fileType.toUpperCase()} · {formatFileSize(activeJob.fileSize)} ·{' '}
                        {activeJob.originalRowCount.toLocaleString()} rows ×{' '}
                        {activeJob.originalColumnCount} columns
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`text-xs font-semibold px-2.5 py-1 rounded-lg border ${getPaymentStatusMeta(activeJob.paymentStatus, activeJob.priceUsd).className}`}
                    >
                      {getPaymentStatusMeta(activeJob.paymentStatus, activeJob.priceUsd).label}
                    </span>
                    <span
                      className={`text-xs font-semibold px-2.5 py-1 rounded-lg border ${getProcessingStatusMeta(activeJob.processingStatus).className}`}
                    >
                      {getProcessingStatusMeta(activeJob.processingStatus).label}
                    </span>
                  </div>
                </div>

                {/* Quality & Cleaning Stats Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                  <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
                    <p className="text-[11px] font-medium text-slate-500">Original Rows</p>
                    <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
                      {activeJob.originalRowCount.toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
                    <p className="text-[11px] font-medium text-slate-500">Quality Before</p>
                    <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
                      {activeJob.qualityScoreBefore}/100
                    </p>
                  </div>
                  <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
                    <p className="text-[11px] font-medium text-slate-500">
                      {activeJob.processingStatus === 'completed' ? 'Cleaned Rows' : 'Price'}
                    </p>
                    <p className="mt-1 text-lg font-bold font-mono tabular-nums text-emerald-700">
                      {activeJob.processingStatus === 'completed'
                        ? activeJob.cleanedRowCount.toLocaleString()
                        : `$${activeJob.priceUsd}`}
                    </p>
                  </div>
                  <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
                    <p className="text-[11px] font-medium text-slate-500">
                      {activeJob.processingStatus === 'completed' ? 'Quality After' : 'Issues Fixed'}
                    </p>
                    <p className="mt-1 text-lg font-bold font-mono tabular-nums text-blue-700">
                      {activeJob.processingStatus === 'completed'
                        ? `${activeJob.qualityScoreAfter}/100`
                        : 'Locked'}
                    </p>
                  </div>
                </div>

                {activeJob.lastError && (
                  <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
                    {activeJob.lastError}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span>Uploaded {formatDateTime(activeJob.createdAt)}</span>
                {activeJob.paidAt && (
                  <span className="text-emerald-700 font-medium">
                    Paid {formatDateTime(activeJob.paidAt)}
                  </span>
                )}
              </div>
            </div>

            {/* Right Action Panel: Pay OR Run AI Clean OR Download */}
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 flex flex-col justify-between space-y-4">
              {activeJob.paymentStatus !== 'paid' ? (
                <>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-emerald-700">
                        {showIndiaSpecialOffer ? 'India Special Offer Checkout' : 'One-Time File Checkout'}
                      </span>
                      <div className="flex items-baseline gap-1.5">
                        {showIndiaSpecialOffer && regionalOffer.originalPriceUsd && (
                          <span className="text-sm font-bold font-mono line-through text-slate-400">
                            ${regionalOffer.originalPriceUsd}
                          </span>
                        )}
                        <span className="text-2xl font-extrabold font-mono text-slate-900">
                          ${activeJob.priceUsd}{' '}
                          <span className="text-xs font-sans font-medium text-slate-500">
                            / 1 file
                          </span>
                        </span>
                      </div>
                    </div>
                    <p className="text-xs font-semibold text-slate-800">
                      Pay once, process one file. Pay again for your next file.
                    </p>
                    <ul className="space-y-1.5 text-xs text-slate-600 pt-1">
                      <li className="flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        Unlocks AI cleaning &amp; analysis for only this 1 file
                      </li>
                      <li className="flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        One-time Stripe Checkout — never auto-charges again
                      </li>
                      <li className="flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        Download cleaned PDF, CSV &amp; Excel (.xlsx) immediately after
                      </li>
                    </ul>
                  </div>

                  <div className="space-y-2.5">
                    <button
                      type="button"
                      disabled={startingCheckout || verifying}
                      onClick={() => void handleStartCheckout()}
                      className="w-full min-h-[44px] px-4 py-2.5 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 shadow-xs"
                    >
                      {startingCheckout ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Opening Secure ${activeJob.priceUsd} Checkout...</span>
                        </>
                      ) : (
                        <>
                          <CreditCard className="w-4 h-4" />
                          <span>Pay ${activeJob.priceUsd} &amp; Process One File</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </>
                      )}
                    </button>

                    {activeJob.paymentStatus === 'pending' && (
                      <button
                        type="button"
                        disabled={verifying}
                        onClick={() => void handleManualVerify()}
                        className="w-full min-h-[38px] px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${verifying ? 'animate-spin' : ''}`} />
                        <span>{verifying ? 'Checking Stripe...' : 'Verify Payment Status'}</span>
                      </button>
                    )}
                  </div>
                </>
              ) : activeJob.processingStatus !== 'completed' ? (
                <>
                  <div className="space-y-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-700">
                      <CheckCircle2 className="w-4 h-4" />
                      ${activeJob.priceUsd} Payment Verified
                    </span>
                    <h3 className="text-base font-bold text-slate-900">
                      File Unlocked for AI Cleaning
                    </h3>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Your one-time ${activeJob.priceUsd} payment is confirmed on the server. Run AI cleaning and analysis to deduplicate rows, normalize dates/contacts, fix casing, flag missing values, and generate insights.
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={processing}
                    onClick={() => void runProcessingForJob(activeJob.id)}
                    className="w-full min-h-[44px] px-4 py-2.5 text-sm font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition-colors inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    {processing ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Cleaning &amp; Analyzing File...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4" />
                        <span>Start AI Cleaning &amp; Analysis</span>
                      </>
                    )}
                  </button>
                </>
              ) : (
                <>
                  <div className="space-y-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-700">
                      <CheckCircle2 className="w-4 h-4" />
                      Processing Complete
                    </span>
                    <h3 className="text-base font-bold text-slate-900">
                      Download Processed File
                    </h3>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {activeJob.stats.duplicatesRemoved} duplicate
                      {activeJob.stats.duplicatesRemoved === 1 ? '' : 's'} removed ·{' '}
                      {activeJob.stats.fieldsNormalized} field
                      {activeJob.stats.fieldsNormalized === 1 ? '' : 's'} normalized ·{' '}
                      {activeJob.stats.missingFlagged} missing flagged.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <button
                        type="button"
                        disabled={Boolean(downloadingFormat)}
                        onClick={() => void handleDownload(activeJob.id, 'pdf', activeJob.fileName)}
                        className="min-h-[42px] px-3 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        {downloadingFormat === 'pdf' ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Download className="w-4 h-4" />
                        )}
                        <span>Download PDF</span>
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(downloadingFormat)}
                        onClick={() => void handleDownload(activeJob.id, 'csv', activeJob.fileName)}
                        className="min-h-[42px] px-3 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        {downloadingFormat === 'csv' ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Download className="w-4 h-4" />
                        )}
                        <span>Download CSV</span>
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(downloadingFormat)}
                        onClick={() => void handleDownload(activeJob.id, 'xlsx', activeJob.fileName)}
                        className="min-h-[42px] px-3 py-2 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 rounded-xl transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        {downloadingFormat === 'xlsx' ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Download className="w-4 h-4" />
                        )}
                        <span>Download Excel</span>
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveJob(null);
                        setFeedback(null);
                      }}
                      className="w-full min-h-[38px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl transition-colors cursor-pointer"
                    >
                      Need another file cleaned? Upload &amp; Pay ${regionalOffer.priceUsd}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* AI Cleaning Summary & Insights (when completed) */}
          {activeJob.processingStatus === 'completed' && (
            <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-blue-600" />
                <h3 className="text-sm sm:text-base font-bold text-slate-900">
                  AI Cleaning Summary &amp; Data Analysis Insights
                </h3>
              </div>
              {activeJob.cleaningSummary && (
                <p className="text-xs sm:text-sm text-slate-700 leading-relaxed bg-slate-50 border border-slate-200/80 rounded-xl p-3.5">
                  {activeJob.cleaningSummary}
                </p>
              )}
              {activeJob.analysisInsights.length > 0 && (
                <ul className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {activeJob.analysisInsights.map((insight, idx) => (
                    <li
                      key={`${idx}-${insight.slice(0, 24)}`}
                      className="text-xs text-slate-700 bg-white border border-slate-200 rounded-xl p-3 flex items-start gap-2"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                      <span>{insight}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {/* Original vs. Cleaned Data Preview Table */}
          <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm sm:text-base font-bold text-slate-900">
                  {activeJob.processingStatus === 'completed'
                    ? 'Original & Cleaned Data Preview'
                    : 'Uploaded File Preview (Original Data)'}
                </h3>
                <p className="text-xs text-slate-500">
                  {previewTab === 'changes'
                    ? `Showing ${activeJob.changes.length} recorded cell/row change${activeJob.changes.length === 1 ? '' : 's'}`
                    : `Showing up to 50 preview rows out of ${activeRows.length.toLocaleString()} stored rows`}
                </p>
              </div>

              <div className="inline-flex items-center rounded-xl bg-slate-100 p-1 text-xs font-semibold self-start sm:self-auto">
                {activeJob.processingStatus === 'completed' && (
                  <button
                    type="button"
                    onClick={() => setPreviewTab('cleaned')}
                    className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                      previewTab === 'cleaned'
                        ? 'bg-white text-emerald-700 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Cleaned Data ({activeJob.cleanedRowCount})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewTab('original')}
                  className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                    previewTab === 'original' || activeJob.processingStatus !== 'completed'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Original Data ({activeJob.originalRowCount})
                </button>
                {activeJob.processingStatus === 'completed' && (
                  <button
                    type="button"
                    onClick={() => setPreviewTab('changes')}
                    className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                      previewTab === 'changes'
                        ? 'bg-white text-blue-700 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Changes ({activeJob.changes.length})
                  </button>
                )}
              </div>
            </div>

            {previewTab === 'changes' && activeJob.processingStatus === 'completed' ? (
              activeJob.changes.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  No cell-level formatting changes were needed — your dataset was already clean.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                        <th className="py-2.5 px-4">Row</th>
                        <th className="py-2.5 px-4">Column</th>
                        <th className="py-2.5 px-4">Original</th>
                        <th className="py-2.5 px-4">Cleaned</th>
                        <th className="py-2.5 px-4">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeJob.changes.map((ch, idx) => (
                        <tr key={`${ch.rowIndex}-${ch.column}-${idx}`} className="hover:bg-slate-50/60">
                          <td className="py-2.5 px-4 font-mono text-slate-500">#{ch.rowIndex + 1}</td>
                          <td className="py-2.5 px-4 font-semibold text-slate-900">{ch.column}</td>
                          <td className="py-2.5 px-4 text-rose-700 font-mono">{ch.before || '—'}</td>
                          <td className="py-2.5 px-4 text-emerald-700 font-mono font-semibold">
                            {ch.after || '—'}
                          </td>
                          <td className="py-2.5 px-4 text-slate-600">{ch.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : (
              <div className="overflow-x-auto max-h-[380px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 z-10">
                    <tr className="border-b border-slate-200 text-slate-600 font-semibold">
                      <th className="py-2.5 px-3 font-mono text-slate-400">#</th>
                      {activeColumns.map((col) => (
                        <th key={col} className="py-2.5 px-3 whitespace-nowrap">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeRows.slice(0, 50).map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-slate-50/70">
                        <td className="py-2 px-3 font-mono text-slate-400">{rIdx + 1}</td>
                        {activeColumns.map((col) => (
                          <td
                            key={`${rIdx}-${col}`}
                            className="py-2 px-3 text-slate-700 max-w-[220px] truncate"
                            title={String(row[col] ?? '')}
                          >
                            {row[col] || <span className="text-slate-300">—</span>}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* History Section: Processed File Jobs, Payment History & Project History */}
      <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Your File Jobs, Payment History &amp; Project History
            </h2>
            <p className="text-xs text-slate-500">
              Every payment is linked to one file job. Select any completed file to preview or download again.
            </p>
          </div>

          <div className="inline-flex items-center rounded-xl bg-slate-100 p-1 text-xs font-semibold self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setHistoryTab('jobs')}
              className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                historyTab === 'jobs'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Single-File Jobs ({jobs.length})
            </button>
            <button
              type="button"
              onClick={() => setHistoryTab('payments')}
              className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                historyTab === 'payments'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Payment History ({allPayments.length})
            </button>
            <button
              type="button"
              onClick={() => setHistoryTab('projects')}
              className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                historyTab === 'projects'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Project History ({projects.length})
            </button>
          </div>
        </div>

        {historyTab === 'jobs' && (
          jobsLoading ? (
            <div className="p-8 text-center text-xs text-slate-500">Loading your single-file jobs...</div>
          ) : jobs.length === 0 ? (
            <div className="p-8 text-center text-xs sm:text-sm text-slate-500">
              <FileSpreadsheet className="w-7 h-7 text-slate-300 mx-auto mb-2" />
              <p className="font-semibold text-slate-700">No single-file jobs yet</p>
              <p className="text-xs text-slate-500 mt-1">
                Upload a PDF, CSV, or Excel file above to create your first ${regionalOffer.priceUsd} one-time file job.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">File</th>
                    <th className="py-3 px-4">Payment Status</th>
                    <th className="py-3 px-4">Processing Status</th>
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {jobs.map((job) => (
                    <tr
                      key={job.id}
                      className={`hover:bg-slate-50/70 ${
                        activeJob?.id === job.id ? 'bg-blue-50/40' : ''
                      }`}
                    >
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900 max-w-[220px] truncate">
                          {job.fileName}
                        </p>
                        <p className="text-[11px] text-slate-500 font-mono">
                          {job.fileType.toUpperCase()} · {job.originalRowCount.toLocaleString()} rows · ${job.priceUsd} one-time
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center text-[11px] font-semibold px-2 py-0.5 rounded-md border ${getPaymentStatusMeta(job.paymentStatus, job.priceUsd).className}`}
                        >
                          {getPaymentStatusMeta(job.paymentStatus, job.priceUsd).label}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center text-[11px] font-semibold px-2 py-0.5 rounded-md border ${getProcessingStatusMeta(job.processingStatus).className}`}
                        >
                          {getProcessingStatusMeta(job.processingStatus).label}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-500 whitespace-nowrap">
                        {formatDateTime(job.createdAt)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => void loadJobDetail(job.id)}
                          className="min-h-[32px] px-2.5 py-1 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg cursor-pointer"
                        >
                          {job.paymentStatus !== 'paid' ? `Pay $${job.priceUsd}` : 'Inspect'}
                        </button>
                        {job.paymentStatus === 'paid' && job.processingStatus === 'completed' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleDownload(job.id, 'pdf', job.fileName)}
                              className="min-h-[32px] px-2.5 py-1 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>PDF</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDownload(job.id, 'csv', job.fileName)}
                              className="min-h-[32px] px-2.5 py-1 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>CSV</span>
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}

        {historyTab === 'payments' && (
          allPayments.length === 0 ? (
            <div className="p-8 text-center text-xs sm:text-sm text-slate-500">
              <CreditCard className="w-7 h-7 text-slate-300 mx-auto mb-2" />
              <p className="font-semibold text-slate-700">No payment history yet</p>
              <p className="text-xs text-slate-500 mt-1">
                Verified single-file payments ({payPerFilePayments.length}) and plan charges appear here automatically.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Plan / File</th>
                    <th className="py-3 px-4">Amount</th>
                    <th className="py-3 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {allPayments.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 whitespace-nowrap">
                        {formatDateTime(p.createdAt)}
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900">
                          {p.planName || p.planId.replace('_', ' ')}
                        </p>
                        {p.fileName && (
                          <p className="text-[11px] text-slate-500 truncate max-w-[240px]">
                            File: {p.fileName}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono font-semibold text-slate-900">
                        ${Number(p.amountUsd || 0).toFixed(2)} {p.currency}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-semibold ${
                            p.status === 'succeeded'
                              ? 'text-emerald-700'
                              : p.status === 'failed'
                                ? 'text-rose-700'
                                : 'text-amber-700'
                          }`}
                        >
                          {p.status === 'succeeded' ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : p.status === 'failed' ? (
                            <XCircle className="w-3.5 h-3.5" />
                          ) : (
                            <Clock className="w-3.5 h-3.5" />
                          )}
                          <span className="capitalize">{p.status}</span>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}

        {historyTab === 'projects' && (
          projects.length === 0 ? (
            <div className="p-8 text-center text-xs sm:text-sm text-slate-500">
              <FolderKanban className="w-7 h-7 text-slate-300 mx-auto mb-2" />
              <p className="font-semibold text-slate-700">No workspace projects yet</p>
              <p className="text-xs text-slate-500 mt-1">
                Your saved Cloud Firestore workspace projects appear here alongside your single-file jobs.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {projects.slice(0, 10).map((project) => (
                <div
                  key={project.id}
                  className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-slate-50/70"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">{project.name}</p>
                    <p className="text-xs text-slate-500 font-mono">
                      {(project.cleanedRowCount || 0).toLocaleString()} cleaned rows ·{' '}
                      <span className="capitalize">{project.status}</span>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenProjectWorkspace(project.id)}
                    className="min-h-[34px] px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg inline-flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <span>Open</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )
        )}
      </section>
    </div>
  );
}
