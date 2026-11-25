import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  Gauge,
  Info,
  Loader2,
  PieChart,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Table2,
  TrendingUp,
} from 'lucide-react';
import {
  buildBeforeAfterCleaningChart,
  buildChartSeries,
  buildTimeTrendSeries,
  computeDataQualityScore,
  detectColumnProfiles,
  detectDatasetPatternsAndInsights,
  formatMetricNumber,
  type ChartAggregation,
  type ChartKind,
} from '../utils/dataAnalytics';
import { AnalyticsChartCard } from './AnalyticsChartCard';
import { downloadExportByFormat, type ExportFormat } from '../services/exportService';
import type { ProjectMode, ProjectStatus } from '../types';

interface DataAnalystPanelProps {
  projectName: string;
  projectMode: ProjectMode;
  projectStatus: ProjectStatus;
  columns: string[];
  rows: Record<string, string>[];
  beforeColumns?: string[];
  beforeRows?: Record<string, string>[];
  rawRowCount?: number;
  issuesFixedCount?: number;
  workflowLabel?: string;
  baselineScore?: number | null;
  onStatusMessage?: (msg: { type: 'success' | 'error'; text: string }) => void;
}

export function DataAnalystPanel({
  projectName,
  projectMode,
  projectStatus,
  columns,
  rows,
  beforeColumns,
  beforeRows,
  rawRowCount,
  issuesFixedCount = 0,
  workflowLabel,
  baselineScore,
  onStatusMessage,
}: DataAnalystPanelProps) {
  // Active analysis filters (respected by both live charts and PDF/Excel report exports)
  const [filterColumn, setFilterColumn] = useState<string>('');
  const [filterValue, setFilterValue] = useState<string>('');
  const [searchTerm, setSearchTerm] = useState<string>('');

  useEffect(() => {
    if (filterColumn && !columns.includes(filterColumn)) {
      setFilterColumn('');
      setFilterValue('');
    }
  }, [columns, filterColumn]);

  const filterColumnOptions = useMemo(() => {
    if (!filterColumn || !columns.includes(filterColumn)) return [];
    const seen = new Set<string>();
    for (const r of rows) {
      const val = String(r[filterColumn] ?? '').trim();
      if (val) seen.add(val);
      if (seen.size >= 80) break;
    }
    return Array.from(seen).sort((a, b) => a.localeCompare(b));
  }, [columns, rows, filterColumn]);

  const filteredRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return rows.filter((r) => {
      if (filterColumn && filterValue) {
        if (String(r[filterColumn] ?? '').trim() !== filterValue) return false;
      }
      if (q) {
        const hit = columns.some((c) => String(r[c] ?? '').toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });
  }, [rows, columns, filterColumn, filterValue, searchTerm]);

  const hasActiveFilter = Boolean((filterColumn && filterValue) || searchTerm.trim());
  const activeFilterLabel = useMemo(() => {
    const parts: string[] = [];
    if (filterColumn && filterValue) parts.push(`${filterColumn} = "${filterValue}"`);
    if (searchTerm.trim()) parts.push(`Search: "${searchTerm.trim()}"`);
    if (parts.length === 0) return '';
    return `${parts.join(' · ')} (${filteredRows.length} of ${rows.length} rows)`;
  }, [filterColumn, filterValue, searchTerm, filteredRows.length, rows.length]);

  const profiles = useMemo(() => detectColumnProfiles(columns, filteredRows), [columns, filteredRows]);
  const qualityScore = useMemo(() => computeDataQualityScore(columns, filteredRows), [columns, filteredRows]);
  const insights = useMemo(() => detectDatasetPatternsAndInsights(columns, filteredRows), [columns, filteredRows]);

  const numericProfiles = useMemo(
    () =>
      profiles.filter(
        (p) => (p.detectedType === 'number' || p.detectedType === 'currency') && p.sum !== null
      ),
    [profiles]
  );

  const defaultX = useMemo(
    () =>
      profiles.find((p) => p.detectedType === 'category' || p.detectedType === 'date')?.name ||
      columns[0] ||
      '',
    [profiles, columns]
  );
  const defaultY = numericProfiles[0]?.name || '';
  const defaultY2 = numericProfiles[1]?.name || '';

  const [chartType, setChartType] = useState<ChartKind>('bar');
  const [xColumn, setXColumn] = useState(defaultX);
  const [yColumn, setYColumn] = useState(defaultY);
  const [secondaryYColumn, setSecondaryYColumn] = useState(defaultY2);
  const [aggregation, setAggregation] = useState<ChartAggregation>(defaultY ? 'sum' : 'count');
  const [exportingFormat, setExportingFormat] = useState<ExportFormat | null>(null);

  useEffect(() => {
    if (!columns.includes(xColumn)) {
      setXColumn(defaultX);
    }
    if (yColumn && !columns.includes(yColumn)) {
      setYColumn(defaultY);
    }
    if (secondaryYColumn && !columns.includes(secondaryYColumn)) {
      setSecondaryYColumn(defaultY2);
    }
  }, [columns, defaultX, defaultY, defaultY2, xColumn, yColumn, secondaryYColumn]);

  const primaryChart = useMemo(
    () =>
      buildChartSeries(columns, filteredRows, {
        chartType,
        xColumn: xColumn || defaultX,
        yColumn: aggregation === 'count' ? undefined : yColumn || defaultY,
        secondaryYColumn: chartType === 'comparison' ? secondaryYColumn || defaultY2 : undefined,
        aggregation,
        maxBuckets: 10,
      }),
    [columns, filteredRows, chartType, xColumn, defaultX, yColumn, defaultY, secondaryYColumn, defaultY2, aggregation]
  );

  // Secondary Pie Distribution Chart for dashboard richness
  const distributionChart = useMemo(() => {
    const catCol =
      profiles.find((p) => p.detectedType === 'category' && p.uniqueCount >= 2)?.name ||
      columns[0] ||
      '';
    if (!catCol || filteredRows.length === 0) return null;
    return buildChartSeries(columns, filteredRows, {
      chartType: 'pie',
      xColumn: catCol,
      yColumn: defaultY || undefined,
      aggregation: defaultY ? 'sum' : 'count',
      maxBuckets: 6,
    });
  }, [columns, filteredRows, profiles, defaultY]);

  // Monthly & Yearly Trend Charts (live preview & embedded in PDF)
  const timeTrends = useMemo(
    () =>
      buildTimeTrendSeries(columns, filteredRows, {
        yColumn: yColumn || defaultY || undefined,
        aggregation,
      }),
    [columns, filteredRows, yColumn, defaultY, aggregation]
  );

  // Before vs After Data Cleaning comparison chart
  const beforeAfterChart = useMemo(
    () =>
      buildBeforeAfterCleaningChart({
        beforeColumns,
        beforeRows,
        afterColumns: columns,
        afterRows: filteredRows,
        rawRowCount: rawRowCount ?? rows.length,
        issuesFixedCount,
        baselineQualityScore: baselineScore,
      }),
    [beforeColumns, beforeRows, columns, filteredRows, rawRowCount, rows.length, issuesFixedCount, baselineScore]
  );

  const handleExportAnalyticsReport = async (format: 'pdf' | 'xlsx' | 'csv') => {
    if (columns.length === 0 || filteredRows.length === 0 || exportingFormat) return;
    setExportingFormat(format);
    try {
      const reportSummaryLines = [
        `Analytical Report — ${projectName}`,
        activeFilterLabel ? `Active Filter: ${activeFilterLabel}` : '',
        `Rows: ${filteredRows.length} | Columns: ${columns.length} | Data Quality Score: ${qualityScore.score}/100 (${qualityScore.grade}) | AI Confidence: ${qualityScore.aiConfidencePercent}% (${qualityScore.aiConfidenceLabel})`,
        ...insights.slice(0, 6).map((ins, i) => `${i + 1}. ${ins.title}: ${ins.detail}`),
      ]
        .filter(Boolean)
        .join('\n');

      const file = await downloadExportByFormat(format, {
        title: `${projectName}-analytics-report`,
        description: `Data Analyst Report (${filteredRows.length} rows analyzed, Quality Score ${qualityScore.score}/100)`,
        mode: projectMode,
        status: projectStatus,
        summary: reportSummaryLines,
        columns,
        rows: filteredRows,
        rawRowCount: rawRowCount ?? rows.length,
        issuesFixedCount,
        includeSummary: true,
        analyticsContext: {
          beforeColumns,
          beforeRows,
          activeFilterLabel: activeFilterLabel || undefined,
          selectedChartType: chartType,
          selectedXColumn: xColumn || defaultX,
          selectedYColumn: yColumn || defaultY,
          selectedSecondaryYColumn: secondaryYColumn || defaultY2,
          selectedAggregation: aggregation,
          baselineQualityScore: baselineScore,
          workflowLabel: workflowLabel || 'Data Analyst Report',
        },
      });
      onStatusMessage?.({
        type: 'success',
        text:
          format === 'pdf'
            ? `Downloaded Full Visual PDF Report ${file.fileName} with embedded high-resolution charts, KPIs, trends & summary tables (${filteredRows.length} rows).`
            : format === 'xlsx'
              ? `Downloaded Excel Analytical Report ${file.fileName} with Data, Summary, Column Statistics, Trends & Insights sheets (${filteredRows.length} rows).`
              : `Downloaded CSV export ${file.fileName} (${filteredRows.length} rows).`,
      });
    } catch (err) {
      onStatusMessage?.({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to export analytical report.',
      });
    } finally {
      setExportingFormat(null);
    }
  };

  if (columns.length === 0 || rows.length === 0) {
    return (
      <div className="bg-white border border-indigo-100 rounded-2xl p-8 text-center space-y-2">
        <BarChart3 className="w-10 h-10 text-indigo-300 mx-auto" />
        <h3 className="text-base font-bold text-slate-900">Upload or Enter Data to Run Analysis</h3>
        <p className="text-xs sm:text-sm text-slate-500 max-w-md mx-auto">
          The AI Data Analyst automatically calculates exact column totals, averages, min/max, medians, Data Quality Score (0–100), interactive charts, and data-grounded business insights as soon as your dataset is loaded.
        </p>
      </div>
    );
  }

  const scoreDelta =
    typeof baselineScore === 'number' ? qualityScore.score - baselineScore : null;

  return (
    <div className="space-y-6">
      {/* Active Analysis Filter Bar (respected live by charts AND Full PDF / Excel exports) */}
      <div className="bg-white border border-blue-100 rounded-2xl p-4 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 shrink-0">
            <Filter className="w-3.5 h-3.5 text-blue-600" />
            <span>Filter Analysis:</span>
          </div>

          <select
            aria-label="Filter by column"
            value={filterColumn}
            onChange={(e) => {
              setFilterColumn(e.target.value);
              setFilterValue('');
            }}
            className="min-h-[36px] px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:bg-white focus:border-blue-600 focus:outline-none"
          >
            <option value="">All Columns</option>
            {columns.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          {filterColumn && (
            <select
              aria-label="Filter by value"
              value={filterValue}
              onChange={(e) => setFilterValue(e.target.value)}
              className="min-h-[36px] px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:bg-white focus:border-blue-600 focus:outline-none max-w-[200px]"
            >
              <option value="">All values in {filterColumn}</option>
              {filterColumnOptions.map((val) => (
                <option key={val} value={val}>
                  {val}
                </option>
              ))}
            </select>
          )}

          <div className="relative flex-1 min-w-[160px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filter records by keyword..."
              className="w-full min-h-[36px] pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-blue-600 focus:outline-none"
            />
          </div>

          {hasActiveFilter && (
            <button
              type="button"
              onClick={() => {
                setFilterColumn('');
                setFilterValue('');
                setSearchTerm('');
              }}
              className="min-h-[36px] px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 rounded-lg inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          )}
        </div>

        <div className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
          Analyzing <strong className="text-slate-900">{filteredRows.length.toLocaleString()}</strong> of{' '}
          {rows.length.toLocaleString()} rows
        </div>
      </div>

      {filteredRows.length === 0 ? (
        <div className="bg-white border border-amber-200 rounded-2xl p-8 text-center space-y-2">
          <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto" />
          <h3 className="text-sm font-bold text-slate-900">No rows match the active filter</h3>
          <p className="text-xs text-slate-500">
            Clear or adjust the filter above to display charts and export your PDF or Excel report.
          </p>
        </div>
      ) : (
        <>
          {/* Top Row: Data Quality Score (0–100) + AI Confidence + Professional Report Exports */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Data Quality Score Card */}
            <div className="lg:col-span-5 bg-white border border-blue-100 rounded-2xl p-5 shadow-2xs space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white flex items-center justify-center shrink-0">
                    <Gauge className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Data Quality Score</h3>
                    <p className="text-[11px] text-slate-500">Computed from active dataset rows</p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-2xl font-extrabold font-mono tabular-nums text-blue-700 leading-none">
                    {qualityScore.score}
                    <span className="text-sm font-semibold text-slate-400">/100</span>
                  </p>
                  <p className="mt-1 text-[11px] font-semibold text-emerald-700">
                    {qualityScore.grade}
                    {scoreDelta !== null && scoreDelta !== 0
                      ? ` (${scoreDelta > 0 ? '+' : ''}${scoreDelta} vs raw)`
                      : ''}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                {[
                  { label: 'Complete', val: qualityScore.completenessScore },
                  { label: 'Unique', val: qualityScore.uniquenessScore },
                  { label: 'Valid', val: qualityScore.validityScore },
                  { label: 'Consistent', val: qualityScore.consistencyScore },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="px-2.5 py-2 rounded-xl bg-slate-50 border border-slate-100 text-center"
                  >
                    <p className="text-[10px] font-medium text-slate-500">{item.label}</p>
                    <p className="text-xs font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                      {item.val}%
                    </p>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">{qualityScore.explanation}</p>
            </div>

            {/* AI Confidence & Key Counts */}
            <div className="lg:col-span-4 bg-white border border-blue-100 rounded-2xl p-5 shadow-2xs flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">AI Confidence Indicator</h3>
                    <p className="text-[11px] text-slate-500">{qualityScore.aiConfidenceLabel}</p>
                  </div>
                </div>
                <span className="text-xl font-extrabold font-mono tabular-nums text-emerald-700">
                  {qualityScore.aiConfidencePercent}%
                </span>
              </div>

              <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-emerald-500 to-blue-600 rounded-full"
                  style={{ width: `${qualityScore.aiConfidencePercent}%` }}
                />
              </div>

              <div className="grid grid-cols-3 gap-2 text-center pt-1">
                <div className="p-2 rounded-xl bg-blue-50/70">
                  <p className="text-[10px] text-slate-500">Rows</p>
                  <p className="text-sm font-bold font-mono tabular-nums text-slate-900">
                    {filteredRows.length.toLocaleString()}
                  </p>
                </div>
                <div className="p-2 rounded-xl bg-indigo-50/70">
                  <p className="text-[10px] text-slate-500">Columns</p>
                  <p className="text-sm font-bold font-mono tabular-nums text-slate-900">
                    {columns.length}
                  </p>
                </div>
                <div className="p-2 rounded-xl bg-sky-50/70">
                  <p className="text-[10px] text-slate-500">Numeric</p>
                  <p className="text-sm font-bold font-mono tabular-nums text-slate-900">
                    {numericProfiles.length}
                  </p>
                </div>
              </div>
            </div>

            {/* Professional Report Export Card (Download Full PDF Report + Download Excel Report) */}
            <div className="lg:col-span-3 bg-gradient-to-br from-[#eff6ff] via-[#f5f8ff] to-white border border-blue-200 rounded-2xl p-5 shadow-2xs flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-blue-700">
                  <Download className="w-4 h-4 shrink-0" />
                  <h3 className="text-sm font-bold text-slate-900">Analytical Reports</h3>
                </div>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  Includes embedded Bar, Pie, Line, Area, Trend, Before/After &amp; Quality charts.
                </p>
              </div>
              <div className="space-y-2">
                <button
                  type="button"
                  disabled={exportingFormat !== null}
                  onClick={() => void handleExportAnalyticsReport('pdf')}
                  className="w-full min-h-[40px] px-3.5 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-700 to-blue-600 hover:from-blue-800 hover:to-blue-700 rounded-xl shadow-xs inline-flex items-center justify-center gap-2 whitespace-nowrap transition-all disabled:opacity-50 cursor-pointer"
                >
                  {exportingFormat === 'pdf' ? (
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  ) : (
                    <FileText className="w-4 h-4 shrink-0" />
                  )}
                  <span>Download Full PDF Report</span>
                </button>

                <button
                  type="button"
                  disabled={exportingFormat !== null}
                  onClick={() => void handleExportAnalyticsReport('xlsx')}
                  className="w-full min-h-[40px] px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-white border border-emerald-300 hover:bg-emerald-50 rounded-xl inline-flex items-center justify-center gap-2 whitespace-nowrap transition-all disabled:opacity-50 cursor-pointer"
                >
                  {exportingFormat === 'xlsx' ? (
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  ) : (
                    <FileSpreadsheet className="w-4 h-4 shrink-0" />
                  )}
                  <span>Download Excel Report</span>
                </button>

                <button
                  type="button"
                  disabled={exportingFormat !== null}
                  onClick={() => void handleExportAnalyticsReport('csv')}
                  className="w-full py-1 text-[11px] font-medium text-slate-600 hover:text-blue-700 inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {exportingFormat === 'csv' ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Table2 className="w-3 h-3" />
                  )}
                  <span>Export CSV Table</span>
                </button>
              </div>
            </div>
          </div>

          {/* Interactive Dashboard Builder (Bar / Line / Area / Pie / Comparison) */}
          <div className="bg-white border border-blue-100 rounded-2xl p-5 shadow-2xs space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center shrink-0">
                  <PieChart className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-bold text-slate-900">
                    Interactive Dashboard &amp; Chart Builder
                  </h3>
                  <p className="text-xs text-slate-500">
                    Selected dimensions &amp; filters carry directly into your Full PDF and Excel reports.
                  </p>
                </div>
              </div>

              <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl self-start">
                {(
                  [
                    { id: 'bar', label: 'Bar' },
                    { id: 'line', label: 'Line' },
                    { id: 'area', label: 'Area' },
                    { id: 'pie', label: 'Pie' },
                    { id: 'comparison', label: 'Comparison' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setChartType(opt.id)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors cursor-pointer ${
                      chartType === opt.id
                        ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Chart Axis Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label htmlFor="analyst-x-col" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Group / X-Axis Column
                </label>
                <select
                  id="analyst-x-col"
                  value={xColumn}
                  onChange={(e) => setXColumn(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
                >
                  {columns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="analyst-agg" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Metric Calculation
                </label>
                <select
                  id="analyst-agg"
                  value={aggregation}
                  onChange={(e) => setAggregation(e.target.value as ChartAggregation)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
                >
                  <option value="sum" disabled={numericProfiles.length === 0}>
                    Sum (Total)
                  </option>
                  <option value="average" disabled={numericProfiles.length === 0}>
                    Average (Mean)
                  </option>
                  <option value="count">Row Count</option>
                </select>
              </div>

              <div>
                <label htmlFor="analyst-y-col" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Primary Metric Column
                </label>
                <select
                  id="analyst-y-col"
                  disabled={aggregation === 'count' || numericProfiles.length === 0}
                  value={yColumn}
                  onChange={(e) => setYColumn(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none disabled:opacity-50"
                >
                  {numericProfiles.length === 0 ? (
                    <option value="">No numeric columns (using Count)</option>
                  ) : (
                    numericProfiles.map((p) => (
                      <option key={p.name} value={p.name}>
                        {p.name}
                      </option>
                    ))
                  )}
                </select>
              </div>

              {chartType === 'comparison' && (
                <div>
                  <label htmlFor="analyst-y2-col" className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Compare Against Column
                  </label>
                  <select
                    id="analyst-y2-col"
                    disabled={numericProfiles.length < 2}
                    value={secondaryYColumn}
                    onChange={(e) => setSecondaryYColumn(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none disabled:opacity-50"
                  >
                    {numericProfiles.length < 2 ? (
                      <option value="">Need 2+ numeric columns</option>
                    ) : (
                      numericProfiles.map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
              <div className={distributionChart && chartType !== 'pie' ? 'xl:col-span-7' : 'xl:col-span-12'}>
                <AnalyticsChartCard series={primaryChart} />
              </div>
              {distributionChart && chartType !== 'pie' && (
                <div className="xl:col-span-5">
                  <AnalyticsChartCard series={distributionChart} compact />
                </div>
              )}
            </div>
          </div>

          {/* Monthly & Yearly Trends + Data Cleaning Before vs. After Preview */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <AnalyticsChartCard
              series={{ ...timeTrends.monthlySeries, chartType: 'area' }}
              compact
            />
            <AnalyticsChartCard series={timeTrends.yearlySeries} compact />
            <AnalyticsChartCard series={beforeAfterChart} compact />
          </div>

          {/* Verified Data Insights (Plain Language, Zero Fabrication) */}
          <div className="bg-white border border-blue-100 rounded-2xl p-5 shadow-2xs space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-blue-600" />
                <h3 className="text-sm sm:text-base font-bold text-slate-900">
                  Verified Data Insights &amp; Patterns
                </h3>
              </div>
              <span className="text-[11px] font-mono text-slate-500">
                100% computed from active rows
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {insights.map((ins) => (
                <div
                  key={ins.id}
                  className={`p-3.5 rounded-xl border flex items-start gap-3 ${
                    ins.severity === 'warning'
                      ? 'bg-amber-50/70 border-amber-200'
                      : ins.severity === 'positive'
                        ? 'bg-emerald-50/60 border-emerald-200'
                        : 'bg-slate-50/80 border-slate-200'
                  }`}
                >
                  <span className="mt-0.5 shrink-0">
                    {ins.severity === 'warning' ? (
                      <AlertTriangle className="w-4 h-4 text-amber-600" />
                    ) : ins.severity === 'positive' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    ) : ins.category === 'trend' ? (
                      <TrendingUp className="w-4 h-4 text-blue-600" />
                    ) : (
                      <Info className="w-4 h-4 text-blue-600" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs sm:text-sm font-bold text-slate-900">{ins.title}</p>
                    <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">{ins.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Automatic Column Profiling & Exact Statistics Table */}
          <div className="bg-white border border-blue-100 rounded-2xl overflow-hidden shadow-2xs">
            <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm sm:text-base font-bold text-slate-900">
                  Automatic Column Type Detection &amp; Statistical Summary
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Exact totals, averages, minimums, maximums, medians, unique counts, and missing counts per column.
                </p>
              </div>
              <span className="text-xs font-mono text-blue-700 font-semibold">
                {profiles.length} columns profiled
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="py-2.5 px-3.5">Col</th>
                    <th className="py-2.5 px-3.5">Column Name</th>
                    <th className="py-2.5 px-3.5">Detected Type</th>
                    <th className="py-2.5 px-3.5 text-right">Unique</th>
                    <th className="py-2.5 px-3.5 text-right">Missing</th>
                    <th className="py-2.5 px-3.5 text-right">Total (Sum)</th>
                    <th className="py-2.5 px-3.5 text-right">Average</th>
                    <th className="py-2.5 px-3.5 text-right">Min / Max</th>
                    <th className="py-2.5 px-3.5">Top Value / Sample</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {profiles.map((p) => (
                    <tr key={p.name} className="hover:bg-blue-50/30">
                      <td className="py-2.5 px-3.5 font-mono font-bold text-blue-700">
                        {p.excelLetter}
                      </td>
                      <td className="py-2.5 px-3.5 font-semibold text-slate-900 whitespace-nowrap">
                        {p.name}
                      </td>
                      <td className="py-2.5 px-3.5 text-[11px] font-semibold uppercase text-blue-700">
                        {p.detectedType}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-slate-700">
                        {p.uniqueCount.toLocaleString()}
                      </td>
                      <td
                        className={`py-2.5 px-3.5 text-right font-mono tabular-nums ${
                          p.missingCount > 0 ? 'text-amber-700 font-bold' : 'text-slate-500'
                        }`}
                      >
                        {p.missingCount}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {p.sum !== null ? formatMetricNumber(p.sum) : '—'}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-slate-700">
                        {p.average !== null ? formatMetricNumber(p.average) : '—'}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {p.min !== null && p.max !== null
                          ? `${formatMetricNumber(p.min)} – ${formatMetricNumber(p.max)}`
                          : '—'}
                      </td>
                      <td className="py-2.5 px-3.5 text-slate-600 max-w-[200px] truncate">
                        {p.topValues[0]
                          ? `${p.topValues[0].value} (${p.topValues[0].count})`
                          : p.sampleValues[0] || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
