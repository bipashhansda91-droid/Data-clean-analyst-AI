import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  FolderKanban,
  Layers,
  Loader2,
  Plus,
  Sparkles,
  Wand2,
  XCircle,
} from 'lucide-react';
import { UserUsagePanel } from './UserUsagePanel';
import {
  getPaymentStatusMeta,
  getProcessingStatusMeta,
} from './PayPerFileWorkflow';
import {
  getWorkflowMeta,
  resolveProjectWorkflow,
  WORKFLOW_OPTIONS,
  type WorkflowKind,
} from '../utils/workflowTypes';
import {
  getPayPerFileOfferForRegion,
  type PayPerFileJobSummary,
  type UserBillingSnapshot,
} from '../shared/saasPlans';
import { detectBrowserRegionHint } from '../services/saasService';
import type { DataProject, UserProfile } from '../types';

export interface OverviewChartPoint {
  id: string;
  name: string;
  shortLabel: string;
  rawRows: number;
  cleanedRows: number;
  x: number;
  rawY: number;
  cleanY: number;
}

interface DashboardHomeViewProps {
  firstName: string;
  profile: UserProfile;
  planLabel: string;
  projects: DataProject[];
  projectsLoading: boolean;
  completedProjectsCount: number;
  totalCleanedRows: number;
  totalIssuesFixed: number;
  overviewChartPoints: OverviewChartPoint[];
  billing: UserBillingSnapshot | null;
  billingLoading: boolean;
  payPerFileJobs: PayPerFileJobSummary[];
  onRefreshBilling: () => void;
  onOpenPayPerFile: (jobId?: string) => void;
  onDownloadPayPerFile: (jobId: string, format: 'csv' | 'xlsx' | 'pdf', fileName: string) => Promise<void>;
  onOpenStartProject: (workflow: WorkflowKind) => void;
  onOpenClearData: () => void;
  onOpenSandbox: () => void;
  onOpenProjects: () => void;
  onOpenProjectWorkspace: (projectId: string) => void;
  onOpenPricing: () => void;
  onOpenReports: () => void;
  formatRelativeTime: (ts: DataProject['updatedAt']) => string;
}

function getWorkflowIcon(wf: WorkflowKind) {
  switch (wf) {
    case 'entry':
      return FileText;
    case 'analyst':
      return BarChart3;
    case 'clean_analyst':
      return Layers;
    case 'clean':
    default:
      return FileSpreadsheet;
  }
}

export function DashboardHomeView({
  firstName,
  profile,
  planLabel,
  projects,
  projectsLoading,
  completedProjectsCount,
  totalCleanedRows,
  totalIssuesFixed,
  overviewChartPoints,
  billing,
  billingLoading,
  payPerFileJobs,
  onRefreshBilling,
  onOpenPayPerFile,
  onDownloadPayPerFile,
  onOpenStartProject,
  onOpenClearData,
  onOpenSandbox,
  onOpenProjects,
  onOpenProjectWorkspace,
  onOpenPricing,
  onOpenReports,
  formatRelativeTime,
}: DashboardHomeViewProps) {
  const [downloadingJobId, setDownloadingJobId] = useState<string | null>(null);

  const completionRate =
    projects.length > 0 ? Math.round((completedProjectsCount / projects.length) * 100) : 0;

  const recentProjects = projects.slice(0, 5);
  const latestPayPerFileJob = payPerFileJobs[0] || null;
  const recentPayments = (billing?.recentPayments || []).slice(0, 4);
  const payPerFileOffer =
    billing?.payPerFileOffer ?? getPayPerFileOfferForRegion(detectBrowserRegionHint());
  const ppfPriceUsd = payPerFileOffer.priceUsd;
  const isIndiaOffer =
    payPerFileOffer.region === 'IN' && payPerFileOffer.originalPriceUsd !== null;

  const handleQuickDownload = async (job: PayPerFileJobSummary) => {
    setDownloadingJobId(job.id);
    try {
      await onDownloadPayPerFile(
        job.id,
        job.fileType === 'pdf' ? 'pdf' : 'csv',
        job.fileName
      );
    } finally {
      setDownloadingJobId(null);
    }
  };

  const fileQuotaLabel = billing
    ? billing.isPaidPlan
      ? `${billing.dailyFilesUsed}/${billing.dailyFilesLimit ?? (billing.planId === 'day_pass' ? 1 : 2)} daily files${billing.bonusFilesRemaining > 0 ? ` (+${billing.bonusFilesRemaining} bonus)` : ''}`
      : `${billing.monthlyFilesUsed}/${billing.monthlyFilesLimit ?? 1} free file${billing.bonusFilesRemaining > 0 ? ` (+${billing.bonusFilesRemaining} bonus)` : ''}`
    : `${planLabel} plan`;

  return (
    <div className="space-y-6">
      {/* Executive Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Workspace Overview
          </p>
          <h1 className="mt-1 text-2xl sm:text-[28px] font-semibold tracking-tight text-slate-900">
            Welcome back, {firstName}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Upload messy spreadsheets or documents to clean, analyze, and structure data in one workflow.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onOpenSandbox}
            className="min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <FlaskConical className="w-4 h-4 text-slate-500" />
            <span>Test Mode</span>
          </button>
          <button
            type="button"
            onClick={onOpenClearData}
            className="min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Wand2 className="w-4 h-4 text-blue-600" />
            <span>Clear Data</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenPayPerFile()}
            className="min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <CreditCard className="w-4 h-4" />
            <span>Pay ${ppfPriceUsd} &amp; Process One File</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenStartProject('clean')}
            className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Start Project</span>
          </button>
        </div>
      </div>

      {/* Zero Credits Notice */}
      {profile.credits === 0 && (
        <div
          role="status"
          className="rounded-xl bg-amber-50/90 border border-amber-200 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 text-sm text-amber-950">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">No credits remaining for new projects</p>
              <p className="text-xs text-amber-800 mt-0.5">
                Upgrade your plan to unlock additional credits, or practice anytime in free Test Mode.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenPricing}
            className="min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            View Plans
          </button>
        </div>
      )}

      {/* Unified Single-Row 4-Column KPI Strip */}
      <section
        aria-label="Workspace key metrics"
        className="bg-white border border-slate-200 rounded-xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200"
      >
        <div className="p-5">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
              Total Projects
            </p>
            <FolderKanban className="w-4 h-4 text-slate-400" />
          </div>
          <p className="mt-2.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {projects.length.toLocaleString('en-US')}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {projects.filter((p) => p.status === 'active').length} active workspace
            {projects.filter((p) => p.status === 'active').length === 1 ? '' : 's'}
          </p>
        </div>

        <div className="p-5">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
              Completed
            </p>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="mt-2.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {completedProjectsCount.toLocaleString('en-US')}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {completionRate}% completion rate
          </p>
        </div>

        <div className="p-5">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
              Rows Cleaned
            </p>
            <Sparkles className="w-4 h-4 text-blue-600" />
          </div>
          <p className="mt-2.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {totalCleanedRows.toLocaleString('en-US')}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {totalIssuesFixed.toLocaleString('en-US')} issues resolved
          </p>
        </div>

        <div className="p-5">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
              Available Credits
            </p>
            <button
              type="button"
              onClick={onOpenPricing}
              className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
            >
              {planLabel}
            </button>
          </div>
          <p className="mt-2.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {profile.credits.toLocaleString('en-US')}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {fileQuotaLabel}
          </p>
        </div>
      </section>

      {/* Single-File Pay-Per-File Status & Payment History Panel */}
      <section
        aria-label="Single-File One-Time Per File Processing"
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900">
                ${ppfPriceUsd} One-Time Per File Processing
              </h2>
              {isIndiaOffer ? (
                <span className="text-[11px] font-bold font-mono px-2 py-0.5 rounded-md bg-amber-100 text-amber-950 border border-amber-300">
                  SPECIAL OFFER · Original ${payPerFileOffer.originalPriceUsd} → ${ppfPriceUsd}
                </span>
              ) : (
                <span className="text-[11px] font-bold font-mono px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200">
                  ${ppfPriceUsd} per file · 1 File Access
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Pay once, process one file (PDF, CSV &amp; Excel upload/download). Pay again for your next file.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onOpenPayPerFile()}
              className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <CreditCard className="w-3.5 h-3.5" />
              <span>Pay ${ppfPriceUsd} &amp; Process One File</span>
            </button>
            {latestPayPerFileJob &&
              latestPayPerFileJob.paymentStatus === 'paid' &&
              latestPayPerFileJob.processingStatus === 'completed' && (
                <button
                  type="button"
                  disabled={downloadingJobId === latestPayPerFileJob.id}
                  onClick={() => void handleQuickDownload(latestPayPerFileJob)}
                  className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
                >
                  {downloadingJobId === latestPayPerFileJob.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5 text-emerald-600" />
                  )}
                  <span>Download Processed File</span>
                </button>
              )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Latest Job Payment Status + File Processing Status */}
          <div className="lg:col-span-7 rounded-xl bg-slate-50/80 border border-slate-200/80 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-700">
                Latest File Job Status
              </p>
              {payPerFileJobs.length > 0 && (
                <button
                  type="button"
                  onClick={() => onOpenPayPerFile(latestPayPerFileJob?.id)}
                  className="text-xs font-medium text-blue-600 hover:text-blue-700 inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>View All ({payPerFileJobs.length})</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
            </div>

            {latestPayPerFileJob ? (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900 truncate">
                    {latestPayPerFileJob.fileName}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-slate-500">Payment Status:</span>
                    <span
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded-md border ${getPaymentStatusMeta(latestPayPerFileJob.paymentStatus, latestPayPerFileJob.priceUsd).className}`}
                    >
                      {getPaymentStatusMeta(latestPayPerFileJob.paymentStatus, latestPayPerFileJob.priceUsd).label}
                    </span>
                    <span className="text-[11px] text-slate-500">File Processing Status:</span>
                    <span
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded-md border ${getProcessingStatusMeta(latestPayPerFileJob.processingStatus).className}`}
                    >
                      {getProcessingStatusMeta(latestPayPerFileJob.processingStatus).label}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenPayPerFile(latestPayPerFileJob.id)}
                  className="min-h-[34px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-center"
                >
                  {latestPayPerFileJob.paymentStatus !== 'paid'
                    ? `Complete $${latestPayPerFileJob.priceUsd} Payment`
                    : 'Open File'}
                </button>
              </div>
            ) : (
              <div className="text-xs text-slate-500 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span>
                  Payment Status: <strong className="text-slate-700">Ready</strong> · File Processing Status:{' '}
                  <strong className="text-slate-700">Upload a PDF, CSV or Excel file to begin</strong>
                </span>
                <button
                  type="button"
                  onClick={() => onOpenPayPerFile()}
                  className="text-xs font-semibold text-emerald-700 hover:underline whitespace-nowrap self-start sm:self-center cursor-pointer"
                >
                  Upload File →
                </button>
              </div>
            )}
          </div>

          {/* Compact Payment History Preview */}
          <div className="lg:col-span-5 rounded-xl bg-slate-50/80 border border-slate-200/80 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-700">Payment History</p>
              <button
                type="button"
                onClick={() => onOpenPayPerFile()}
                className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
              >
                Full History
              </button>
            </div>
            {recentPayments.length === 0 ? (
              <p className="text-xs text-slate-500">
                No verified payments yet. Completed ${ppfPriceUsd} per-file payments appear here immediately after webhook verification.
              </p>
            ) : (
              <ul className="divide-y divide-slate-200/70 text-xs">
                {recentPayments.map((payment) => (
                  <li key={payment.id} className="py-1.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-800 truncate">
                        {payment.fileName || payment.planName}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 font-mono">
                      <span className="font-semibold text-slate-900">
                        ${Number(payment.amountUsd || 0).toFixed(0)}
                      </span>
                      <span
                        className={`inline-flex items-center gap-0.5 font-sans font-semibold capitalize ${
                          payment.status === 'succeeded'
                            ? 'text-emerald-700'
                            : payment.status === 'failed'
                              ? 'text-rose-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {payment.status === 'succeeded' ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : payment.status === 'failed' ? (
                          <XCircle className="w-3 h-3" />
                        ) : (
                          <Clock className="w-3 h-3" />
                        )}
                        <span>{payment.status}</span>
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>

      {/* Workflow Launchpad (4-Column Hairline Grid) */}
      <section aria-label="Start a workflow" className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Start a Workflow</h2>
            <p className="text-xs text-slate-500">
              Choose a pipeline to upload a file and see instant cleaned, analyzed, and structured output.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenReports}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
          >
            <span>View Reports</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {WORKFLOW_OPTIONS.map((wf) => {
            const Icon = getWorkflowIcon(wf.id);
            return (
              <button
                key={wf.id}
                type="button"
                onClick={() => onOpenStartProject(wf.id)}
                className="group text-left bg-white border border-slate-200 hover:border-blue-300 rounded-xl p-4 transition-colors flex flex-col justify-between cursor-pointer"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="w-8 h-8 rounded-lg bg-slate-100 group-hover:bg-blue-50 text-slate-700 group-hover:text-blue-600 flex items-center justify-center transition-colors">
                      <Icon className="w-4 h-4" />
                    </span>
                    <ArrowUpRight className="w-4 h-4 text-slate-300 group-hover:text-blue-600 transition-colors" />
                  </div>
                  <h3 className="mt-3 text-sm font-semibold text-slate-900">
                    {wf.title}
                  </h3>
                  <p className="mt-1 text-xs text-slate-500 leading-relaxed line-clamp-2">
                    {wf.description}
                  </p>
                </div>
                <p className="mt-3 pt-2.5 border-t border-slate-100 text-[11px] font-medium text-blue-600 group-hover:text-blue-700">
                  Launch pipeline
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Primary Balanced 2-Column Row: Project Overview Chart + Recent Projects */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Project Overview Chart (7 cols) */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Dataset Volume Overview
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Source rows vs. cleaned rows across your recent projects
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-0.5 bg-blue-600 rounded-full" />
                  <span>Cleaned Rows</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-0.5 bg-slate-400 rounded-full" />
                  <span>Source Rows</span>
                </span>
              </div>
            </div>

            {overviewChartPoints.length === 0 ? (
              <div className="my-6 rounded-lg border border-dashed border-slate-200 bg-slate-50/70 p-8 text-center">
                <BarChart3 className="w-7 h-7 text-slate-400 mx-auto" />
                <p className="mt-2.5 text-sm font-medium text-slate-800">
                  No project trends yet
                </p>
                <p className="mt-1 text-xs text-slate-500 max-w-xs mx-auto">
                  Upload your first CSV, Excel, or PDF dataset to track source vs. cleaned row volume.
                </p>
                <button
                  type="button"
                  onClick={() => onOpenStartProject('clean')}
                  className="mt-4 min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Create First Project</span>
                </button>
              </div>
            ) : (
              <div className="mt-4">
                <svg
                  viewBox="0 0 420 170"
                  className="w-full h-52 overflow-visible"
                  role="img"
                  aria-label="Line chart comparing source rows and cleaned rows across recent projects"
                >
                  <defs>
                    <linearGradient id="dashCleanArea" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#2563EB" stopOpacity="0.14" />
                      <stop offset="100%" stopColor="#2563EB" stopOpacity="0" />
                    </linearGradient>
                  </defs>

                  {[30, 62, 95, 128].map((y) => (
                    <line
                      key={y}
                      x1="20"
                      y1={y}
                      x2="404"
                      y2={y}
                      stroke="#E2E8F0"
                      strokeDasharray={y === 128 ? undefined : '3 3'}
                    />
                  ))}

                  {overviewChartPoints.length > 1 && (
                    <path
                      d={`M ${overviewChartPoints[0].x} 128 ${overviewChartPoints
                        .map((pt) => `L ${pt.x} ${pt.cleanY}`)
                        .join(' ')} L ${
                        overviewChartPoints[overviewChartPoints.length - 1].x
                      } 128 Z`}
                      fill="url(#dashCleanArea)"
                    />
                  )}

                  {overviewChartPoints.length > 1 && (
                    <polyline
                      fill="none"
                      stroke="#94A3B8"
                      strokeWidth="2"
                      strokeDasharray="4 3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={overviewChartPoints.map((pt) => `${pt.x},${pt.rawY}`).join(' ')}
                    />
                  )}

                  {overviewChartPoints.length > 1 && (
                    <polyline
                      fill="none"
                      stroke="#2563EB"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={overviewChartPoints.map((pt) => `${pt.x},${pt.cleanY}`).join(' ')}
                    />
                  )}

                  {overviewChartPoints.map((pt) => (
                    <g key={pt.id}>
                      <circle
                        cx={pt.x}
                        cy={pt.rawY}
                        r="3"
                        fill="#FFFFFF"
                        stroke="#64748B"
                        strokeWidth="1.75"
                      >
                        <title>{`${pt.name}: ${pt.rawRows.toLocaleString()} source rows`}</title>
                      </circle>
                      <circle
                        cx={pt.x}
                        cy={pt.cleanY}
                        r="3.75"
                        fill="#FFFFFF"
                        stroke="#2563EB"
                        strokeWidth="2.25"
                      >
                        <title>{`${pt.name}: ${pt.cleanedRows.toLocaleString()} cleaned rows`}</title>
                      </circle>
                      <text
                        x={pt.x}
                        y="150"
                        textAnchor="middle"
                        fontSize="10"
                        fill="#64748B"
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      >
                        {pt.shortLabel}
                      </text>
                    </g>
                  ))}
                </svg>
              </div>
            )}
          </div>

          <div className="pt-3 mt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <span>
              Showing latest {Math.min(projects.length, 7)} project
              {Math.min(projects.length, 7) === 1 ? '' : 's'}
            </span>
            <span className="font-mono tabular-nums text-slate-700 font-medium">
              {totalCleanedRows.toLocaleString('en-US')} total cleaned rows
            </span>
          </div>
        </section>

        {/* Recent Projects Feed (5 cols) */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Recent Projects</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Jump directly back into your active datasets
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenProjects}
                className="text-xs font-medium text-blue-600 hover:text-blue-700 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <span>All</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {projectsLoading ? (
              <div className="divide-y divide-slate-100 mt-2">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="py-3 flex items-center justify-between gap-3 animate-pulse">
                    <div className="space-y-1.5 flex-1">
                      <div className="h-3.5 w-36 bg-slate-200 rounded" />
                      <div className="h-3 w-24 bg-slate-100 rounded" />
                    </div>
                    <div className="h-7 w-14 bg-slate-100 rounded-md" />
                  </div>
                ))}
              </div>
            ) : recentProjects.length === 0 ? (
              <div className="my-6 rounded-lg border border-dashed border-slate-200 bg-slate-50/70 p-7 text-center">
                <FolderKanban className="w-6 h-6 text-slate-400 mx-auto" />
                <p className="mt-2 text-sm font-medium text-slate-800">No projects yet</p>
                <p className="mt-1 text-xs text-slate-500">
                  Start a project to save cleaned spreadsheets and reports.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 mt-1">
                {recentProjects.map((project) => {
                  const wfMeta = getWorkflowMeta(resolveProjectWorkflow(project));
                  const statusColor =
                    project.status === 'completed'
                      ? 'text-emerald-700'
                      : project.status === 'archived'
                        ? 'text-slate-500'
                        : 'text-blue-700';

                  return (
                    <div
                      key={project.id}
                      className="py-3 flex items-center justify-between gap-3 group"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenProjectWorkspace(project.id)}
                        className="min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <p className="text-sm font-medium text-slate-900 group-hover:text-blue-700 truncate transition-colors">
                          {project.name}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                          <span className="truncate">{wfMeta.shortLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {(project.cleanedRowCount || 0).toLocaleString('en-US')} rows
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className={`font-medium capitalize ${statusColor}`}>
                            {project.status}
                          </span>
                        </div>
                      </button>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="hidden sm:inline text-[11px] text-slate-400 whitespace-nowrap">
                          {formatRelativeTime(project.updatedAt)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onOpenProjectWorkspace(project.id)}
                          className="min-h-[32px] px-2.5 py-1 text-xs font-medium text-slate-700 hover:text-blue-700 bg-slate-50 hover:bg-blue-50 border border-slate-200 hover:border-blue-200 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Open
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="pt-3 mt-2 border-t border-slate-100 flex items-center justify-between text-xs">
            <span className="text-slate-500">
              {projects.length} total project{projects.length === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              onClick={onOpenClearData}
              className="font-medium text-slate-700 hover:text-blue-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Open Clear Data</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </section>
      </div>

      {/* Live Subscription & Usage Panel */}
      <UserUsagePanel
        billing={billing}
        loading={billingLoading}
        onRefresh={onRefreshBilling}
        onManageSubscription={onOpenPricing}
      />
    </div>
  );
}
