import React from 'react';
import { CheckCircle2, Sparkles } from 'lucide-react';

interface CombinedWorkflowStepperProps {
  hasDataset: boolean;
  hasPendingReview: boolean;
  hasAppliedClean: boolean;
  isViewingAnalyst: boolean;
  isFinalApproved: boolean;
  baselineScore?: number | null;
  currentScore: number;
  onJumpToSection: (section: 'upload' | 'clean' | 'analyst' | 'grid' | 'export') => void;
}

const NINE_STEPS = [
  { num: 1, label: 'Upload Dataset', section: 'upload' as const },
  { num: 2, label: 'Analyze Original', section: 'analyst' as const },
  { num: 3, label: 'Detect & Suggest', section: 'clean' as const },
  { num: 4, label: 'Review & Approve', section: 'clean' as const },
  { num: 5, label: 'Clean Approved', section: 'clean' as const },
  { num: 6, label: 'Analyze Cleaned', section: 'analyst' as const },
  { num: 7, label: 'Charts & Insights', section: 'analyst' as const },
  { num: 8, label: 'Final Preview', section: 'grid' as const },
  { num: 9, label: 'Edit & Download', section: 'export' as const },
];

export function CombinedWorkflowStepper({
  hasDataset,
  hasPendingReview,
  hasAppliedClean,
  isViewingAnalyst,
  isFinalApproved,
  baselineScore,
  currentScore,
  onJumpToSection,
}: CombinedWorkflowStepperProps) {
  const activeStep = !hasDataset
    ? 1
    : isFinalApproved
      ? 9
      : hasAppliedClean && isViewingAnalyst
        ? 7
        : hasAppliedClean
          ? 8
          : hasPendingReview
            ? 4
            : 3;

  return (
    <div className="bg-gradient-to-r from-[#eef3ff] via-[#f5f3ff] to-white border border-indigo-200 rounded-2xl p-4 sm:p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-indigo-600 shrink-0" />
          <h2 className="text-xs sm:text-sm font-bold text-slate-900">
            Data Cleaning + Data Analyst — 9-Step Guided Pipeline
          </h2>
        </div>
        {hasDataset && (
          <span className="text-[11px] font-mono font-semibold text-indigo-700">
            Quality Score:{' '}
            {typeof baselineScore === 'number' && baselineScore !== currentScore
              ? `${baselineScore} → ${currentScore}/100`
              : `${currentScore}/100`}{' '}
            · Original file preserved
          </span>
        )}
      </div>

      <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-1.5">
        {NINE_STEPS.map((st) => {
          const done = st.num < activeStep || (isFinalApproved && st.num === 9);
          const current = st.num === activeStep && !done;
          return (
            <button
              key={st.num}
              type="button"
              onClick={() => onJumpToSection(st.section)}
              className={`p-2 rounded-xl border text-left transition-all cursor-pointer ${
                done
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : current
                    ? 'bg-gradient-to-br from-blue-600 to-indigo-600 border-indigo-600 text-white shadow-xs'
                    : 'bg-white border-slate-200 text-slate-600 hover:border-indigo-300'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono font-bold">
                  {st.num < 10 ? `0${st.num}` : st.num}
                </span>
                {done && <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />}
              </div>
              <p className="mt-1 text-[10px] font-semibold leading-tight line-clamp-2">
                {st.label}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
}
