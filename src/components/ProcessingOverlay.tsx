import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import { formatFileSize } from '../services/fileService';
import type { ProcessingProgressState } from '../utils/processingRunner';

interface ProcessingOverlayProps {
  state: ProcessingProgressState;
  onRetry?: () => void;
  onDismissError?: () => void;
}

export function ProcessingOverlay({
  state,
  onRetry,
  onDismissError,
}: ProcessingOverlayProps) {
  if (!state.active && !state.error) return null;

  const isError = Boolean(state.error);
  const elapsedSec = (state.elapsedMs / 1000).toFixed(1);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-live="polite"
      aria-label={state.title}
    >
      <div className="bg-white border border-indigo-100 rounded-2xl shadow-2xl max-w-md w-full overflow-hidden">
        {/* Top Gradient Header */}
        <div
          className={`px-6 py-4 text-white flex items-center justify-between gap-3 ${
            isError
              ? 'bg-gradient-to-r from-rose-600 to-red-600'
              : 'bg-gradient-to-r from-[#1d39b8] via-[#3751e0] to-[#7c3aed]'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              {isError ? (
                <AlertTriangle className="w-5 h-5 text-white" />
              ) : (
                <Sparkles className="w-5 h-5 text-sky-200 animate-pulse" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold truncate">{state.title}</h2>
              <p className="text-xs text-blue-100 truncate">
                {isError
                  ? 'Processing paused — your original file is preserved'
                  : `Real-time processing · ${elapsedSec}s elapsed`}
              </p>
            </div>
          </div>
          {isError && onDismissError && (
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Close error dialog"
              className="p-1.5 rounded-lg hover:bg-white/15 text-white cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="p-6 space-y-5">
          {/* File Metadata Pill */}
          {state.fileName && (
            <div className="px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                <FileSpreadsheet className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-slate-900 truncate">{state.fileName}</p>
                <p className="text-[11px] font-mono text-slate-500">
                  {state.fileSizeBytes ? formatFileSize(state.fileSizeBytes) : 'Active dataset'} ·{' '}
                  {isError ? 'Failed safely' : 'Original file protected'}
                </p>
              </div>
            </div>
          )}

          {isError ? (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-800 leading-relaxed">
                {state.error}
              </div>
              <div className="flex items-center justify-end gap-2">
                {onDismissError && (
                  <button
                    type="button"
                    onClick={onDismissError}
                    className="min-h-[40px] px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl cursor-pointer"
                  >
                    Back
                  </button>
                )}
                {onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Retry Safely</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Smooth Progress Bar */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-indigo-700">
                    {state.stages[state.currentStageIndex]?.label || 'Processing...'}
                  </span>
                  <span className="font-mono font-bold tabular-nums text-slate-700">
                    {state.percent}%
                  </span>
                </div>
                <div className="h-2.5 w-full bg-indigo-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 rounded-full transition-all duration-200"
                    style={{ width: `${Math.max(8, state.percent)}%` }}
                  />
                </div>
              </div>

              {/* Meaningful Live Stage Checklist */}
              <ol className="space-y-2.5">
                {state.stages.map((stage, idx) => {
                  const isDone = idx < state.currentStageIndex || state.percent >= 100;
                  const isCurrent = idx === state.currentStageIndex && state.percent < 100;
                  return (
                    <li
                      key={stage.id}
                      className={`flex items-start gap-3 px-3 py-2 rounded-xl border transition-colors ${
                        isCurrent
                          ? 'bg-indigo-50/80 border-indigo-200'
                          : isDone
                            ? 'bg-emerald-50/50 border-emerald-100'
                            : 'bg-white border-slate-100 opacity-60'
                      }`}
                    >
                      <span className="mt-0.5 shrink-0">
                        {isDone ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        ) : isCurrent ? (
                          <Loader2 className="w-4 h-4 text-indigo-600 animate-spin" />
                        ) : (
                          <span className="w-4 h-4 rounded-full border-2 border-slate-300 inline-block" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <p
                          className={`text-xs font-semibold ${
                            isCurrent
                              ? 'text-indigo-950'
                              : isDone
                                ? 'text-emerald-900'
                                : 'text-slate-600'
                          }`}
                        >
                          {stage.label}
                        </p>
                        <p className="text-[11px] text-slate-500">{stage.detail}</p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
