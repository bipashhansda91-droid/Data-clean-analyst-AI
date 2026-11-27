import React from 'react';
import {
  Activity,
  AlertTriangle,
  Calendar,
  Clock,
  Cpu,
  CreditCard,
  FileCheck2,
  RefreshCw,
} from 'lucide-react';
import type { UserBillingSnapshot } from '../shared/saasPlans';

interface UserUsagePanelProps {
  billing: UserBillingSnapshot | null;
  loading?: boolean;
  onRefresh?: () => void;
  onManageSubscription: () => void;
}

function formatNum(n: number): string {
  return Number.isFinite(n) ? n.toLocaleString('en-US') : '0';
}

function formatDateLabel(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatTimeShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function percentOf(used: number, limit: number): number {
  if (!limit || limit <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((used / limit) * 100)));
}

function formatActionLabel(action: string): string {
  switch (action) {
    case 'file_upload':
      return 'File Upload & Parse';
    case 'pdf_parse':
      return 'PDF AI Extraction';
    case 'zip_pdf_parse':
      return 'ZIP PDF Extraction';
    case 'ai_clean':
      return 'AI Data Cleaning';
    case 'ai_extract':
      return 'AI Data Entry';
    case 'ai_transform':
      return 'AI Transformation';
    case 'ai_custom_instructions':
      return 'Custom AI Instructions';
    case 'ai_chat_clean':
      return 'AI Chat Cleaning';
    case 'ai_support_chat':
      return 'AI Support Assistant';
    default:
      return action.replace(/_/g, ' ');
  }
}

export function UserUsagePanel({
  billing,
  loading = false,
  onRefresh,
  onManageSubscription,
}: UserUsagePanelProps) {
  if (loading && !billing) {
    return (
      <div className="bg-white border border-indigo-100 rounded-2xl p-6 shadow-2xs animate-pulse space-y-4">
        <div className="h-5 w-52 bg-slate-200 rounded" />
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 bg-slate-100 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (!billing) return null;

  const isDailyMode = billing.isPaidPlan;
  const fileUsed = isDailyMode ? billing.dailyFilesUsed : billing.monthlyFilesUsed;
  const fileLimit = isDailyMode ? (billing.dailyFilesLimit ?? 2) : (billing.monthlyFilesLimit ?? 3);
  const fileRemaining = isDailyMode
    ? (billing.dailyFilesRemaining ?? Math.max(0, fileLimit - fileUsed))
    : (billing.monthlyFilesRemaining ?? Math.max(0, fileLimit - fileUsed));

  const inputPct = percentOf(billing.monthlyInputTokensUsed, billing.monthlyInputTokensLimit);
  const outputPct = percentOf(billing.monthlyOutputTokensUsed, billing.monthlyOutputTokensLimit);
  const filePct = percentOf(fileUsed, fileLimit);

  const statusTone =
    billing.subscriptionStatus === 'active'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : billing.subscriptionStatus === 'canceled'
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-rose-50 text-rose-700 border-rose-200';

  return (
    <div className="space-y-5">
      {/* Suspended Notice */}
      {billing.suspended && (
        <div
          role="alert"
          className="rounded-2xl bg-rose-50 border border-rose-200 p-4 flex items-start gap-3 text-rose-900"
        >
          <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div className="text-xs sm:text-sm">
            <p className="font-bold">Account Processing Suspended</p>
            <p className="mt-0.5 text-rose-800">
              Your account is currently suspended from file uploads and AI processing. Please contact support.
            </p>
          </div>
        </div>
      )}

      {/* Subscription & Live Quotas Card */}
      <div className="bg-white border border-indigo-100 rounded-2xl p-5 sm:p-6 shadow-2xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-base font-bold text-slate-900">
              Subscription &amp; Live Usage Limits
            </h2>
            <span className={`text-xs font-semibold px-2.5 py-0.5 rounded-md border capitalize ${statusTone}`}>
              {billing.subscriptionStatus.replace('_', ' ')}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-slate-600 hover:text-indigo-700 bg-slate-50 hover:bg-indigo-50 border border-slate-200 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            )}
            <button
              type="button"
              onClick={onManageSubscription}
              className="min-h-[36px] px-3.5 py-1.5 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
            >
              <CreditCard className="w-3.5 h-3.5" />
              <span>{billing.planId === 'free' ? 'Upgrade Plan' : 'Manage Subscription'}</span>
            </button>
          </div>
        </div>

        {/* 4 Telemetry Meters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* 1. Plan & Renewal */}
          <div className="rounded-xl bg-slate-50/80 border border-slate-200/80 p-4 flex flex-col justify-between">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Current Subscription
              </p>
              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <p className="text-lg font-extrabold text-slate-900">{billing.planName}</p>
                <span className="text-sm font-mono font-bold text-indigo-700 tabular-nums">
                  ${billing.monthlyPriceUsd}/mo
                </span>
              </div>
            </div>
            <div className="mt-3 pt-2.5 border-t border-slate-200/70 flex items-center justify-between text-[11px] text-slate-600">
              <span className="inline-flex items-center gap-1">
                <Calendar className="w-3 h-3 text-slate-400" />
                Renewal
              </span>
              <span className="font-mono font-semibold text-slate-800">
                {formatDateLabel(billing.renewalDate)}
              </span>
            </div>
          </div>

          {/* 2. Daily / Monthly File Counter */}
          <div className="rounded-xl bg-slate-50/80 border border-slate-200/80 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  {isDailyMode ? 'Daily Files' : 'Monthly Files'}
                </p>
                <FileCheck2 className="w-4 h-4 text-indigo-600" />
              </div>
              <p className="mt-1.5 text-lg font-extrabold font-mono tabular-nums text-slate-900">
                {isDailyMode
                  ? `Daily Files: ${fileUsed}/${fileLimit}`
                  : `Monthly Files: ${fileUsed}/${fileLimit}`}
              </p>
              <div className="mt-2 h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    filePct >= 100 ? 'bg-rose-500' : 'bg-indigo-600'
                  }`}
                  style={{ width: `${filePct}%` }}
                />
              </div>
            </div>
            <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-600">
              <span>
                Remaining:{' '}
                <strong className="font-mono text-slate-900">{fileRemaining}</strong>
              </span>
              <span className="inline-flex items-center gap-1 text-[10px] text-slate-500">
                <Clock className="w-3 h-3" />
                {isDailyMode ? '12:00 AM IST' : 'Monthly reset'}
              </span>
            </div>
          </div>

          {/* 3. Monthly Input Tokens */}
          <div className="rounded-xl bg-slate-50/80 border border-slate-200/80 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Monthly Input Tokens
                </p>
                <Cpu className="w-4 h-4 text-blue-600" />
              </div>
              <p className="mt-1.5 text-lg font-extrabold font-mono tabular-nums text-slate-900">
                {formatNum(billing.monthlyInputTokensRemaining)}
                <span className="text-xs font-normal text-slate-500 ml-1">left</span>
              </p>
              <div className="mt-2 h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    inputPct >= 95 ? 'bg-rose-500' : inputPct >= 80 ? 'bg-amber-500' : 'bg-blue-600'
                  }`}
                  style={{ width: `${inputPct}%` }}
                />
              </div>
            </div>
            <p className="mt-2.5 text-[11px] text-slate-600 font-mono tabular-nums">
              Used {formatNum(billing.monthlyInputTokensUsed)} / {formatNum(billing.monthlyInputTokensLimit)}
            </p>
          </div>

          {/* 4. Monthly Output Tokens */}
          <div className="rounded-xl bg-slate-50/80 border border-slate-200/80 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Monthly Output Tokens
                </p>
                <Activity className="w-4 h-4 text-violet-600" />
              </div>
              <p className="mt-1.5 text-lg font-extrabold font-mono tabular-nums text-slate-900">
                {formatNum(billing.monthlyOutputTokensRemaining)}
                <span className="text-xs font-normal text-slate-500 ml-1">left</span>
              </p>
              <div className="mt-2 h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    outputPct >= 95 ? 'bg-rose-500' : outputPct >= 80 ? 'bg-amber-500' : 'bg-violet-600'
                  }`}
                  style={{ width: `${outputPct}%` }}
                />
              </div>
            </div>
            <p className="mt-2.5 text-[11px] text-slate-600 font-mono tabular-nums">
              Used {formatNum(billing.monthlyOutputTokensUsed)} / {formatNum(billing.monthlyOutputTokensLimit)}
            </p>
          </div>
        </div>

        {/* Recent Usage History (Customer-Safe: File, Action, Input/Output Tokens, Status — ZERO Cost Data) */}
        <div className="pt-2">
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Recent Usage History
            </h3>
            <span className="text-[11px] text-slate-400 font-mono tabular-nums">
              Showing latest {Math.min(billing.recentUsage.length, 8)} events
            </span>
          </div>

          {billing.recentUsage.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 px-4 py-5 text-center text-xs text-slate-500">
              No file processing or AI token usage recorded in this cycle yet. Upload a CSV/Excel file or run AI Cleaning to see real-time usage here.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                    <th className="py-2.5 px-3.5">Operation</th>
                    <th className="py-2.5 px-3">File / Context</th>
                    <th className="py-2.5 px-3 text-right">Input Tokens</th>
                    <th className="py-2.5 px-3 text-right">Output Tokens</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3.5 text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {billing.recentUsage.slice(0, 8).map((ev) => (
                    <tr key={ev.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-3.5 font-semibold text-slate-800 whitespace-nowrap">
                        {formatActionLabel(ev.action)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 max-w-[180px] truncate">
                        {ev.fileName || 'Workspace dataset'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                        {formatNum(ev.inputTokens)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                        {formatNum(ev.outputTokens)}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`font-semibold capitalize ${
                            ev.status === 'completed'
                              ? 'text-emerald-700'
                              : ev.status === 'failed'
                                ? 'text-rose-700'
                                : 'text-amber-700'
                          }`}
                        >
                          {ev.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {formatTimeShort(ev.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
