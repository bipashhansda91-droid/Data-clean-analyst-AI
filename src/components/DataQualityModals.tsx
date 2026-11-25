import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CopyX,
  FileWarning,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  findDuplicateNameGroups,
  suggestMissingCellFixes,
  type DatasetQualityReport,
} from '../utils/dataQuality';

interface DuplicateReviewModalProps {
  columns: string[];
  rows: Record<string, string>[];
  qualityReport: DatasetQualityReport;
  onClose: () => void;
  onConfirmRemove: (rowIndicesToRemove: number[]) => Promise<void> | void;
}

export function DuplicateReviewModal({
  columns,
  rows,
  qualityReport,
  onClose,
  onConfirmRemove,
}: DuplicateReviewModalProps) {
  const duplicateNameGroups = useMemo(
    () => findDuplicateNameGroups(columns, rows),
    [columns, rows]
  );

  // Merge exact/near-duplicate row indices and additional duplicate-name row indices
  const [selectedToRemove, setSelectedToRemove] = useState<Set<number>>(() => {
    const initial = new Set<number>(qualityReport.duplicateRowIndices);
    // Also pre-select subsequent rows of duplicate-name groups only if they weren't already covered
    // Let users explicitly toggle any candidate before confirming!
    for (const grp of duplicateNameGroups) {
      for (let i = 1; i < grp.rowIndices.length; i++) {
        initial.add(grp.rowIndices[i]);
      }
    }
    return initial;
  });
  const [isApplying, setIsApplying] = useState(false);

  // Build unified review groups (exact & near duplicates first, then any extra name-only duplicates)
  const reviewGroups = useMemo(() => {
    const coveredIndices = new Set<number>();
    const list: Array<{
      id: string;
      badge: string;
      title: string;
      keptRowIndex: number;
      duplicateRowIndices: number[];
    }> = [];

    qualityReport.duplicateGroups.forEach((grp, idx) => {
      if (grp.rowIndices.length < 2) return;
      grp.rowIndices.forEach((r) => coveredIndices.add(r));
      list.push({
        id: `dup-${idx}`,
        badge: grp.matchType === 'exact' ? 'Exact Duplicate' : 'Matching Email / Phone',
        title: `Group #${idx + 1} · ${grp.rowIndices.length} matching records`,
        keptRowIndex: grp.rowIndices[0],
        duplicateRowIndices: grp.rowIndices.slice(1),
      });
    });

    duplicateNameGroups.forEach((ng, idx) => {
      const remaining = ng.rowIndices.filter((r) => !coveredIndices.has(r));
      if (remaining.length < 2) return;
      list.push({
        id: `name-dup-${idx}`,
        badge: `Duplicate ${ng.nameColumn}`,
        title: `Same ${ng.nameColumn}: "${ng.displayName}" (${remaining.length} rows)`,
        keptRowIndex: remaining[0],
        duplicateRowIndices: remaining.slice(1),
      });
    });

    return list;
  }, [qualityReport.duplicateGroups, duplicateNameGroups]);

  const previewCols = columns.slice(0, 5);

  const toggleRow = (rowIdx: number) => {
    setSelectedToRemove((prev) => {
      const next = new Set(prev);
      if (next.has(rowIdx)) {
        next.delete(rowIdx);
      } else {
        next.add(rowIdx);
      }
      return next;
    });
  };

  const handleConfirm = async () => {
    if (selectedToRemove.size === 0 || isApplying) return;
    setIsApplying(true);
    try {
      await onConfirmRemove(Array.from(selectedToRemove).sort((a, b) => a - b));
      onClose();
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dup-review-title"
    >
      <div className="bg-white border border-slate-200 rounded-2xl max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4 bg-gradient-to-r from-blue-50/70 to-white">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
              <CopyX className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id="dup-review-title" className="text-base sm:text-lg font-bold text-slate-900">
                Duplicate Remover — Review Before Removal
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
                Inspect every duplicate row and duplicate name below. Uncheck any record you want to keep; removal can be undone anytime.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close duplicate review"
            className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 bg-slate-50/60">
          {reviewGroups.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
              <CheckCircle2 className="w-9 h-9 text-emerald-600 mx-auto" />
              <p className="text-base font-semibold text-slate-900">No duplicate records found</p>
              <p className="text-xs sm:text-sm text-slate-500">
                Every row in this dataset is unique across names, emails, phone numbers, and full row signatures.
              </p>
            </div>
          ) : (
            reviewGroups.map((group) => {
              const keptRow = rows[group.keptRowIndex] || {};
              return (
                <div
                  key={group.id}
                  className="bg-white border border-slate-200 rounded-xl overflow-hidden"
                >
                  <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-900">{group.title}</span>
                    <span className="font-medium text-rose-700">{group.badge}</span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-100 text-slate-500">
                          <th className="py-2 px-3 w-28">Action</th>
                          <th className="py-2 px-3 w-14 font-mono">Row</th>
                          {previewCols.map((col) => (
                            <th key={col} className="py-2 px-3 whitespace-nowrap">
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {/* Kept Primary Row */}
                        <tr className="bg-emerald-50/40">
                          <td className="py-2.5 px-3 font-medium text-emerald-800 whitespace-nowrap">
                            Keep Primary
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500">
                            #{group.keptRowIndex + 1}
                          </td>
                          {previewCols.map((col) => (
                            <td
                              key={`kept-${group.keptRowIndex}-${col}`}
                              className="py-2.5 px-3 text-slate-900 font-medium whitespace-nowrap max-w-[180px] truncate"
                            >
                              {keptRow[col] || '—'}
                            </td>
                          ))}
                        </tr>

                        {/* Duplicate Candidates */}
                        {group.duplicateRowIndices.map((dupIdx) => {
                          const dupRow = rows[dupIdx] || {};
                          const isChecked = selectedToRemove.has(dupIdx);
                          return (
                            <tr
                              key={`dup-row-${dupIdx}`}
                              className={isChecked ? 'bg-rose-50/60' : 'bg-white'}
                            >
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={() => toggleRow(dupIdx)}
                                    className="w-4 h-4 rounded border-slate-300 text-rose-600 focus:ring-rose-600"
                                  />
                                  <span
                                    className={`font-medium ${
                                      isChecked ? 'text-rose-700' : 'text-slate-600'
                                    }`}
                                  >
                                    {isChecked ? 'Remove' : 'Keep'}
                                  </span>
                                </label>
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500">
                                #{dupIdx + 1}
                              </td>
                              {previewCols.map((col) => (
                                <td
                                  key={`dup-${dupIdx}-${col}`}
                                  className={`py-2.5 px-3 whitespace-nowrap max-w-[180px] truncate ${
                                    isChecked ? 'text-rose-900 line-through' : 'text-slate-700'
                                  }`}
                                >
                                  {dupRow[col] || '—'}
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="px-5 sm:px-6 py-4 border-t border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs sm:text-sm text-slate-600 tabular-nums">
            <strong className="text-slate-900 font-mono">{selectedToRemove.size}</strong> duplicate{' '}
            {selectedToRemove.size === 1 ? 'row' : 'rows'} selected for removal ·{' '}
            <strong className="text-slate-900 font-mono">
              {Math.max(0, rows.length - selectedToRemove.size)}
            </strong>{' '}
            rows will remain
          </p>
          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              disabled={isApplying}
              onClick={onClose}
              className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={selectedToRemove.size === 0 || isApplying}
              onClick={() => void handleConfirm()}
              className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <AlertTriangle className="w-4 h-4" />
              <span>
                {isApplying
                  ? 'Removing...'
                  : `Confirm & Remove (${selectedToRemove.size})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface MissingDataFixerModalProps {
  columns: string[];
  rows: Record<string, string>[];
  onClose: () => void;
  onApplyApprovedFixes: (
    fixes: Array<{ rowIndex: number; column: string; value: string }>
  ) => Promise<void> | void;
}

export function MissingDataFixerModal({
  columns,
  rows,
  onClose,
  onApplyApprovedFixes,
}: MissingDataFixerModalProps) {
  const suggestions = useMemo(() => suggestMissingCellFixes(columns, rows), [columns, rows]);

  const [valuesById, setValuesById] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const s of suggestions) {
      map[s.id] = s.suggestedValue;
    }
    return map;
  });

  const [approvedIds, setApprovedIds] = useState<Set<string>>(
    () => new Set(suggestions.map((s) => s.id))
  );
  const [filterKind, setFilterKind] = useState<'all' | 'name' | 'address' | 'pin' | 'city' | 'other'>('all');
  const [isApplying, setIsApplying] = useState(false);

  const counts = useMemo(() => {
    const c = { name: 0, address: 0, pin: 0, city: 0, other: 0 };
    for (const s of suggestions) {
      c[s.fieldKind] += 1;
    }
    return c;
  }, [suggestions]);

  const visibleSuggestions = useMemo(
    () =>
      filterKind === 'all'
        ? suggestions
        : suggestions.filter((s) => s.fieldKind === filterKind),
    [suggestions, filterKind]
  );

  const toggleApproved = (id: string) => {
    setApprovedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleApply = async () => {
    if (approvedIds.size === 0 || isApplying) return;
    setIsApplying(true);
    try {
      const payload = suggestions
        .filter((s) => approvedIds.has(s.id))
        .map((s) => ({
          rowIndex: s.rowIndex,
          column: s.column,
          value: (valuesById[s.id] ?? s.suggestedValue).trim() || 'NA',
        }));
      await onApplyApprovedFixes(payload);
      onClose();
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="missing-fixer-title"
    >
      <div className="bg-white border border-slate-200 rounded-2xl max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4 bg-gradient-to-r from-blue-50/70 to-white">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <FileWarning className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id="missing-fixer-title" className="text-base sm:text-lg font-bold text-slate-900">
                Missing Data Fixer — Review &amp; Approve Corrections
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
                Empty cells across Names, Addresses, PIN codes, and other columns. Unknown values are never invented—approve safe extracted values, mark as NA, or type verified info.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close missing data fixer"
            className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Summary Filter Strip */}
        <div className="px-5 sm:px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg overflow-x-auto max-w-full">
            {(
              [
                { id: 'all', label: `All (${suggestions.length})` },
                { id: 'name', label: `Names (${counts.name})` },
                { id: 'address', label: `Addresses (${counts.address})` },
                { id: 'pin', label: `PIN Codes (${counts.pin})` },
                { id: 'city', label: `Cities (${counts.city})` },
                { id: 'other', label: `Other (${counts.other})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterKind(tab.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                  filterKind === tab.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1.5 text-xs text-blue-800 font-medium">
            <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
            <span>Zero fabricated data guarantee</span>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-slate-50/50">
          {suggestions.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
              <CheckCircle2 className="w-9 h-9 text-emerald-600 mx-auto" />
              <p className="text-base font-semibold text-slate-900">No missing values detected</p>
              <p className="text-xs sm:text-sm text-slate-500">
                All cells across names, addresses, PIN codes, and other columns contain values.
              </p>
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs sm:text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                      <th className="py-2.5 px-3 w-14">Approve</th>
                      <th className="py-2.5 px-3 w-16 font-mono">Row</th>
                      <th className="py-2.5 px-3">Column</th>
                      <th className="py-2.5 px-3">Suggested / Approved Value</th>
                      <th className="py-2.5 px-3">Verification Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleSuggestions.map((s) => {
                      const isApproved = approvedIds.has(s.id);
                      return (
                        <tr
                          key={s.id}
                          className={isApproved ? 'bg-blue-50/30' : 'opacity-65'}
                        >
                          <td className="py-2.5 px-3">
                            <input
                              type="checkbox"
                              checked={isApproved}
                              onChange={() => toggleApproved(s.id)}
                              aria-label={`Approve fix for row ${s.rowIndex + 1} column ${s.column}`}
                              className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 cursor-pointer"
                            />
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500">
                            #{s.rowIndex + 1}
                          </td>
                          <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">
                            {s.column}
                          </td>
                          <td className="py-2.5 px-3 min-w-[170px]">
                            <input
                              type="text"
                              value={valuesById[s.id] ?? ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setValuesById((prev) => ({ ...prev, [s.id]: val }));
                                if (!approvedIds.has(s.id)) {
                                  setApprovedIds((prev) => new Set(prev).add(s.id));
                                }
                              }}
                              className="w-full px-2.5 py-1.5 text-xs sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-blue-600 focus:outline-none"
                            />
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-600">
                            {s.suggestionSource === 'extracted_from_row' ? (
                              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                                <span>{s.explanation}</span>
                              </span>
                            ) : (
                              <span>{s.explanation}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <div className="px-5 sm:px-6 py-4 border-t border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs sm:text-sm text-slate-600 tabular-nums">
            <span>
              <strong className="text-slate-900 font-mono">{approvedIds.size}</strong> of{' '}
              <strong className="text-slate-900 font-mono">{suggestions.length}</strong> corrections approved
            </span>
            {suggestions.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  setApprovedIds(
                    approvedIds.size === suggestions.length
                      ? new Set()
                      : new Set(suggestions.map((s) => s.id))
                  )
                }
                className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
              >
                {approvedIds.size === suggestions.length ? 'Unselect All' : 'Select All'}
              </button>
            )}
          </div>
          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              disabled={isApplying}
              onClick={onClose}
              className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={approvedIds.size === 0 || isApplying}
              onClick={() => void handleApply()}
              className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <Check className="w-4 h-4" />
              <span>
                {isApplying ? 'Applying...' : `Apply Approved Fixes (${approvedIds.size})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
