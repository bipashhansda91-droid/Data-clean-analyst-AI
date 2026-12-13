import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Columns2,
  Download,
  FileSpreadsheet,
  Plus,
  Table2,
} from 'lucide-react';
import {
  computeInstantAnalyticsAndEntry,
  type InstantCleanBundle,
} from '../utils/instantUploadPipeline';
import { computeSideBySideDiff, isMissingCellValue } from '../utils/dataQuality';
import { AnalyticsChartCard } from './AnalyticsChartCard';
import type { CleaningChange } from '../types';
import type { ExportFormat } from '../services/exportService';

export interface InstantUploadMeta {
  fileName: string;
  processedAt: string;
  sourceKind: 'tabular' | 'ai_extracted' | 'structured_text';
  stats: InstantCleanBundle['stats'];
}

interface InstantResultsSuiteProps {
  columns: string[];
  rows: Record<string, string>[];
  originalBaseline: {
    columns: string[];
    rows: Record<string, string>[];
  } | null;
  summary: string;
  changes: CleaningChange[];
  rawRowCount: number;
  issuesFixedCount: number;
  uploadMeta: InstantUploadMeta | null;
  isArchived: boolean;
  exportingFormat: ExportFormat | null;
  onCellFocus: () => void;
  onCellChange: (rowIdx: number, col: string, value: string) => void;
  onAddEntryRecord: (record: Record<string, string>) => void;
  onCompareOriginalVsCleaned: () => void;
  onJumpToFullGrid: () => void;
  onOpenFullAnalyst: () => void;
  onDownload: (format: ExportFormat) => void;
  onOpenExportPreview: () => void;
}

const PREVIEW_ROW_LIMIT = 8;

function formatFieldTypeLabel(type: string): string {
  switch (type) {
    case 'currency':
      return 'Currency';
    case 'number':
      return 'Number';
    case 'date':
      return 'Date';
    case 'email':
      return 'Email';
    case 'phone':
      return 'Phone';
    case 'pin':
      return 'PIN Code';
    case 'category':
      return 'Category';
    default:
      return 'Text';
  }
}

function getInputTypeForField(type: string): string {
  if (type === 'email') return 'email';
  if (type === 'phone') return 'tel';
  return 'text';
}

export function InstantResultsSuite({
  columns,
  rows,
  originalBaseline,
  summary,
  changes,
  rawRowCount,
  issuesFixedCount,
  uploadMeta,
  isArchived,
  exportingFormat,
  onCellFocus,
  onCellChange,
  onAddEntryRecord,
  onCompareOriginalVsCleaned,
  onJumpToFullGrid,
  onOpenFullAnalyst,
  onDownload,
  onOpenExportPreview,
}: InstantResultsSuiteProps) {
  const [cleanSubView, setCleanSubView] = useState<'table' | 'changes'>('table');
  const [entryDraft, setEntryDraft] = useState<Record<string, string>>({});
  const [showAddEntryForm, setShowAddEntryForm] = useState(false);

  const live = useMemo(
    () =>
      computeInstantAnalyticsAndEntry({
        columns,
        rows,
        originalBaseline,
        sourceKind: uploadMeta?.sourceKind || 'tabular',
        fileName: uploadMeta?.fileName,
      }),
    [columns, rows, originalBaseline, uploadMeta?.sourceKind, uploadMeta?.fileName]
  );

  const sideBySideDiff = useMemo(() => {
    if (!originalBaseline || originalBaseline.columns.length === 0 || originalBaseline.rows.length === 0) {
      return null;
    }
    return computeSideBySideDiff(
      originalBaseline.columns,
      originalBaseline.rows,
      columns,
      rows
    );
  }, [originalBaseline, columns, rows]);

  if (columns.length === 0 || rows.length === 0) {
    return null;
  }

  const effectiveOriginalRows = uploadMeta?.stats.originalRows || rawRowCount || rows.length;
  const duplicatesRemoved =
    uploadMeta?.stats.duplicatesRemoved ??
    Math.max(0, effectiveOriginalRows - rows.length);
  const fieldsNormalized =
    uploadMeta?.stats.fieldsNormalized ??
    Math.max(0, issuesFixedCount - duplicatesRemoved);
  const missingFlagged = uploadMeta?.stats.missingFlagged ?? 0;

  const secondaryChart = live.analyst.trendChart || live.analyst.beforeAfterChart;
  const visiblePreviewRows = rows.slice(0, PREVIEW_ROW_LIMIT);

  const handleSubmitEntryDraft = (e: React.FormEvent) => {
    e.preventDefault();
    if (isArchived || columns.length === 0) return;
    const hasValue = columns.some((col) => String(entryDraft[col] ?? '').trim().length > 0);
    if (!hasValue) return;
    const record: Record<string, string> = {};
    for (const col of columns) {
      record[col] = String(entryDraft[col] ?? '').trim();
    }
    onAddEntryRecord(record);
    setEntryDraft({});
    setShowAddEntryForm(false);
  };

  const scrollToAnchor = (anchorId: string) => {
    const el = document.getElementById(anchorId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <section
      aria-label="Instant Clean, Analyst, and Data Entry Results"
      className="bg-white border border-slate-200 rounded-xl overflow-hidden"
    >
      {/* Unified Top Bar */}
      <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base sm:text-lg font-semibold text-slate-900">
            Instant Results — Clean, Analyst &amp; Data Entry
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
            {uploadMeta?.fileName && (
              <>
                <span className="font-medium text-slate-700 truncate max-w-[260px]">
                  {uploadMeta.fileName}
                </span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span className="font-mono tabular-nums">
              {effectiveOriginalRows} → {rows.length} rows
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {columns.length} columns
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums text-emerald-700 font-medium">
              Quality {live.analyst.qualityScore.score}/100
              {live.analyst.scoreDelta > 0 ? ` (+${live.analyst.scoreDelta})` : ''}
            </span>
            {uploadMeta?.processedAt && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">Updated {uploadMeta.processedAt}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => scrollToAnchor('instant-clean-section')}
              className="px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-white hover:text-slate-900 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              01. Clean
            </button>
            <button
              type="button"
              onClick={() => scrollToAnchor('instant-analyst-section')}
              className="px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-white hover:text-slate-900 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              02. Analyst
            </button>
            <button
              type="button"
              onClick={() => scrollToAnchor('instant-entry-section')}
              className="px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-white hover:text-slate-900 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              03. Entry
            </button>
          </div>
          <button
            type="button"
            onClick={onOpenExportPreview}
            className="min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Results</span>
          </button>
        </div>
      </div>

      {/* SECTION 01: CLEANED DATA */}
      <div id="instant-clean-section" className="p-5 sm:p-6 border-b border-slate-200 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm sm:text-base font-semibold text-slate-900">
              01. Cleaned Data Results
            </h3>
            <p className="mt-0.5 text-xs sm:text-sm text-slate-600 leading-relaxed">
              {summary || `Standardized ${rows.length} rows across ${columns.length} columns.`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {originalBaseline && (
              <button
                type="button"
                onClick={onCompareOriginalVsCleaned}
                className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>Compare Before &amp; After</span>
              </button>
            )}
            <button
              type="button"
              onClick={onJumpToFullGrid}
              className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Table2 className="w-3.5 h-3.5" />
              <span>Full Spreadsheet</span>
            </button>
          </div>
        </div>

        {/* Clean Metrics Row */}
        <div className="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-slate-200 bg-slate-50/50">
          <div className="p-3.5">
            <p className="text-xs text-slate-500">Rows (Before → After)</p>
            <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900">
              {effectiveOriginalRows} → {rows.length}
            </p>
          </div>
          <div className="p-3.5">
            <p className="text-xs text-slate-500">Duplicates Removed</p>
            <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900">
              {duplicatesRemoved}
            </p>
          </div>
          <div className="p-3.5">
            <p className="text-xs text-slate-500">Fields Standardized</p>
            <p className="mt-1 text-base font-semibold font-mono tabular-nums text-emerald-700">
              {fieldsNormalized}
              {missingFlagged > 0 ? ` · ${missingFlagged} NA` : ''}
            </p>
          </div>
          <div className="p-3.5">
            <p className="text-xs text-slate-500">Quality Score</p>
            <p className="mt-1 text-base font-semibold font-mono tabular-nums text-blue-700">
              {live.analyst.beforeQualityScore
                ? `${live.analyst.beforeQualityScore.score} → ${live.analyst.qualityScore.score}/100`
                : `${live.analyst.qualityScore.score}/100`}
            </p>
          </div>
        </div>

        {/* Cleaned Table vs. Changes Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setCleanSubView('table')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                cleanSubView === 'table'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Cleaned Preview ({Math.min(rows.length, PREVIEW_ROW_LIMIT)} of {rows.length})
            </button>
            <button
              type="button"
              onClick={() => setCleanSubView('changes')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                cleanSubView === 'changes'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Changes Log ({changes.length})
            </button>
          </div>
          {sideBySideDiff && sideBySideDiff.modifiedCellsCount > 0 && (
            <p className="text-xs text-slate-500 font-mono tabular-nums">
              {sideBySideDiff.modifiedCellsCount} modified cell{sideBySideDiff.modifiedCellsCount === 1 ? '' : 's'} highlighted
            </p>
          )}
        </div>

        {cleanSubView === 'table' ? (
          <div className="border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-3 font-mono font-medium w-10">#</th>
                  {columns.map((col, idx) => (
                    <th
                      key={`clean-col-${col}-${idx}`}
                      className="py-2.5 px-3 font-semibold text-slate-800 whitespace-nowrap"
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {visiblePreviewRows.map((row, rIdx) => (
                  <tr key={`clean-row-${rIdx}`} className="hover:bg-slate-50/70">
                    <td className="py-2 px-3 font-mono tabular-nums text-slate-400">
                      {rIdx + 1}
                    </td>
                    {columns.map((col, cIdx) => {
                      const val = String(row[col] ?? '');
                      const wasModified =
                        sideBySideDiff?.changedAfterCells.has(`${rIdx}::${col}`) ?? false;
                      const isMissing = isMissingCellValue(val, true);
                      return (
                        <td
                          key={`clean-cell-${rIdx}-${cIdx}`}
                          className={`py-2 px-3 whitespace-nowrap max-w-[220px] truncate ${
                            wasModified
                              ? 'bg-emerald-50 text-emerald-900 font-medium'
                              : isMissing
                                ? 'bg-amber-50/60 text-amber-800 font-mono'
                                : 'text-slate-800'
                          }`}
                          title={val}
                        >
                          {val || 'NA'}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : changes.length === 0 ? (
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
            No individual cell edits were required — every uploaded record passed standardization checks.
          </div>
        ) : (
          <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-[260px]">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-3 font-semibold">Row</th>
                  <th className="py-2 px-3 font-semibold">Column</th>
                  <th className="py-2 px-3 font-semibold">Before</th>
                  <th className="py-2 px-3 font-semibold">After</th>
                  <th className="py-2 px-3 font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {changes.slice(0, 25).map((chg, idx) => (
                  <tr key={`chg-${idx}`}>
                    <td className="py-2 px-3 font-mono tabular-nums text-slate-500">
                      #{chg.rowIndex >= 0 ? chg.rowIndex + 1 : 1}
                    </td>
                    <td className="py-2 px-3 font-medium text-slate-800 whitespace-nowrap">
                      {chg.column}
                    </td>
                    <td className="py-2 px-3 font-mono text-rose-700 max-w-[180px] truncate">
                      {chg.before || '(blank)'}
                    </td>
                    <td className="py-2 px-3 font-mono text-emerald-800 font-medium max-w-[180px] truncate">
                      {chg.after || '(removed)'}
                    </td>
                    <td className="py-2 px-3 text-slate-600">{chg.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* SECTION 02: DATA ANALYST */}
      <div id="instant-analyst-section" className="p-5 sm:p-6 border-b border-slate-200 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm sm:text-base font-semibold text-slate-900">
              02. Data Analyst Results
            </h3>
            <p className="mt-0.5 text-xs sm:text-sm text-slate-600">
              {live.analyst.qualityScore.explanation}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenFullAnalyst}
            className="min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>Open Full Analyst Studio</span>
          </button>
        </div>

        {/* Analyst KPI Row */}
        <div className="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-slate-200 bg-slate-50/50">
          {live.analyst.kpis.map((kpi) => (
            <div key={kpi.label} className="p-3.5">
              <p className="text-xs text-slate-500 truncate">{kpi.label}</p>
              <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900 truncate">
                {kpi.value}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500 truncate">{kpi.detail}</p>
            </div>
          ))}
        </div>

        {/* Live Charts Grid */}
        {(live.analyst.primaryChart || secondaryChart) && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {live.analyst.primaryChart && (
              <div className="border border-slate-200 rounded-lg p-4 bg-white">
                <AnalyticsChartCard series={live.analyst.primaryChart} compact />
              </div>
            )}
            {secondaryChart && (
              <div className="border border-slate-200 rounded-lg p-4 bg-white">
                <AnalyticsChartCard series={secondaryChart} compact />
              </div>
            )}
          </div>
        )}

        {/* Key Automated Insights */}
        {live.analyst.insights.length > 0 && (
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs font-medium text-slate-600">
              <span>Automated Dataset Insights</span>
              <span className="font-mono tabular-nums">
                {live.analyst.insights.length} finding{live.analyst.insights.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="divide-y divide-slate-100 bg-white">
              {live.analyst.insights.slice(0, 5).map((item) => (
                <div
                  key={item.id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-baseline justify-between gap-1.5 text-xs"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-900">{item.title}</span>
                    <span className="mx-2 text-slate-300" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-slate-600">{item.detail}</span>
                  </div>
                  <span
                    className={`shrink-0 font-medium ${
                      item.severity === 'warning'
                        ? 'text-amber-700'
                        : item.severity === 'positive'
                          ? 'text-emerald-700'
                          : 'text-slate-500'
                    }`}
                  >
                    {item.severity === 'warning'
                      ? 'Attention'
                      : item.severity === 'positive'
                        ? 'Verified'
                        : 'Insight'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* SECTION 03: STRUCTURED DATA ENTRY */}
      <div id="instant-entry-section" className="p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm sm:text-base font-semibold text-slate-900">
              03. Structured Data Entry Results
            </h3>
            <p className="mt-0.5 text-xs sm:text-sm text-slate-600">{live.entry.summary}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!isArchived && (
              <button
                type="button"
                onClick={() => setShowAddEntryForm((v) => !v)}
                className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{showAddEntryForm ? 'Hide Entry Form' : 'Add Entry Record'}</span>
              </button>
            )}
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => onDownload('xlsx')}
              className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Excel</span>
            </button>
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => onDownload('csv')}
              className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
            >
              <Table2 className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>
          </div>
        </div>

        {/* Inline Structured Data Entry Form */}
        {showAddEntryForm && !isArchived && (
          <form
            onSubmit={handleSubmitEntryDraft}
            className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-900">
                Enter New Structured Record (Updates Clean, Analyst &amp; Spreadsheet Live)
              </p>
              <button
                type="button"
                onClick={() => setShowAddEntryForm(false)}
                className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                Cancel
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {live.entry.fields.slice(0, 12).map((field) => (
                <div key={`draft-${field.name}`}>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    {field.name}{' '}
                    <span className="text-slate-400 font-normal">
                      ({formatFieldTypeLabel(field.detectedType)})
                    </span>
                  </label>
                  <input
                    type={getInputTypeForField(field.detectedType)}
                    value={entryDraft[field.name] ?? ''}
                    onChange={(e) =>
                      setEntryDraft((prev) => ({
                        ...prev,
                        [field.name]: e.target.value,
                      }))
                    }
                    placeholder={field.sampleValue ? `e.g. ${field.sampleValue}` : `Enter ${field.name}`}
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              ))}
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="submit"
                className="min-h-[36px] px-4 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Save Entry Record
              </button>
            </div>
          </form>
        )}

        {/* Detected Field Schema Table */}
        <div className="border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2 px-3 font-mono font-medium w-12">Col</th>
                <th className="py-2 px-3 font-semibold text-slate-800">Field Name</th>
                <th className="py-2 px-3 font-semibold text-slate-800">Detected Type</th>
                <th className="py-2 px-3 font-semibold text-slate-800 text-right">Filled</th>
                <th className="py-2 px-3 font-semibold text-slate-800 text-right">Completeness</th>
                <th className="py-2 px-3 font-semibold text-slate-800">Sample Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {live.entry.fields.map((field) => (
                <tr key={`schema-${field.name}`} className="hover:bg-slate-50/70">
                  <td className="py-2 px-3 font-mono text-slate-400">{field.excelLetter}</td>
                  <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">
                    {field.name}
                  </td>
                  <td className="py-2 px-3 text-slate-600 whitespace-nowrap">
                    {formatFieldTypeLabel(field.detectedType)}
                  </td>
                  <td className="py-2 px-3 font-mono tabular-nums text-slate-700 text-right whitespace-nowrap">
                    {field.filledCount}/{field.filledCount + field.missingCount}
                  </td>
                  <td
                    className={`py-2 px-3 font-mono tabular-nums text-right font-medium whitespace-nowrap ${
                      field.completenessPercent >= 95
                        ? 'text-emerald-700'
                        : field.completenessPercent >= 75
                          ? 'text-amber-700'
                          : 'text-rose-700'
                    }`}
                  >
                    {field.completenessPercent}%
                  </td>
                  <td className="py-2 px-3 text-slate-600 max-w-[220px] truncate" title={field.sampleValue}>
                    {field.sampleValue || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Inline Editable Structured Entry Records */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span>
              Structured Entry Records ({Math.min(rows.length, PREVIEW_ROW_LIMIT)} of {rows.length} shown · click any cell to edit)
            </span>
            <span className="font-mono tabular-nums">
              {live.entry.readyRecordsCount} complete · {live.entry.needsAttentionCount} with missing/NA
            </span>
          </div>
          <div className="border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-3 font-mono font-medium w-10">#</th>
                  {columns.map((col, idx) => (
                    <th
                      key={`entry-col-${col}-${idx}`}
                      className="py-2 px-3 font-semibold text-slate-800 whitespace-nowrap"
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {visiblePreviewRows.map((row, rIdx) => (
                  <tr key={`entry-row-${rIdx}`} className="hover:bg-slate-50/70">
                    <td className="py-1.5 px-3 font-mono tabular-nums text-slate-400">
                      {rIdx + 1}
                    </td>
                    {columns.map((col, cIdx) => {
                      const val = String(row[col] ?? '');
                      return (
                        <td
                          key={`entry-cell-${rIdx}-${cIdx}`}
                          className="p-0 min-w-[120px] max-w-[220px]"
                        >
                          {isArchived ? (
                            <span className="block px-3 py-2 text-slate-700 truncate" title={val}>
                              {val || 'NA'}
                            </span>
                          ) : (
                            <input
                              type="text"
                              value={val}
                              onFocus={onCellFocus}
                              onChange={(e) => onCellChange(rIdx, col, e.target.value)}
                              aria-label={`Row ${rIdx + 1} ${col}`}
                              className="w-full px-3 py-2 text-xs bg-transparent text-slate-800 focus:bg-blue-50/60 focus:outline-none"
                            />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > PREVIEW_ROW_LIMIT && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onJumpToFullGrid}
                className="text-xs font-medium text-blue-700 hover:text-blue-900 underline cursor-pointer"
              >
                View and edit all {rows.length} records in the full spreadsheet below
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
