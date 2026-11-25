import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BarChart3,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Loader2,
  Rows3,
  Sparkles,
} from 'lucide-react';
import { downloadExportByFormat } from '../services/exportService';
import type { DataProject, UserProfile } from '../types';

interface StatisticsViewProps {
  user: UserProfile;
  projects: DataProject[];
  onOpenProject: (projectId: string) => void;
  onGoToExportCenter: () => void;
  onCreateProject: () => void;
}

type DateRangeFilter = 'all' | '30d' | '7d';

export function StatisticsView({
  user,
  projects,
  onOpenProject,
  onGoToExportCenter,
  onCreateProject,
}: StatisticsViewProps) {
  const [range, setRange] = useState<DateRangeFilter>('all');
  const [downloadingFmt, setDownloadingFmt] = useState<'pdf' | 'xlsx' | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const filteredProjects = useMemo(() => {
    if (range === 'all') return projects;
    const cutoff = Date.now() - (range === '7d' ? 7 : 30) * 86_400_000;
    return projects.filter((p) => {
      const ts = p.updatedAt?.toMillis?.() ?? p.createdAt?.toMillis?.() ?? 0;
      return ts === 0 || ts >= cutoff;
    });
  }, [projects, range]);

  const stats = useMemo(() => {
    const totalRawRows = filteredProjects.reduce((acc, p) => acc + (p.rawRowCount || 0), 0);
    const totalCleanedRows = filteredProjects.reduce((acc, p) => acc + (p.cleanedRowCount || 0), 0);
    const totalFixes = filteredProjects.reduce((acc, p) => acc + (p.issuesFixedCount || 0), 0);
    const rowsRemoved = Math.max(0, totalRawRows - totalCleanedRows);
    const emptyCellsCount = filteredProjects.reduce((acc, p) => {
      const rows = p.cleanedRows || [];
      const cols = p.columns || [];
      let blanks = 0;
      for (const r of rows) {
        for (const c of cols) {
          if (!String(r[c] ?? '').trim()) blanks += 1;
        }
      }
      return acc + blanks;
    }, 0);

    const activeCount = filteredProjects.filter((p) => p.status === 'active').length;
    const completedCount = filteredProjects.filter((p) => p.status === 'completed').length;
    const archivedCount = filteredProjects.filter((p) => p.status === 'archived').length;
    const cleanModeCount = filteredProjects.filter((p) => p.mode === 'clean').length;
    const extractModeCount = filteredProjects.filter((p) => p.mode === 'extract').length;
    const maxProjectRows = Math.max(
      1,
      ...filteredProjects.map((p) => Math.max(p.rawRowCount || 0, p.cleanedRowCount || 0))
    );

    const denominator = Math.max(1, totalCleanedRows + rowsRemoved + emptyCellsCount);
    const cleanPct =
      totalCleanedRows === 0 && totalRawRows === 0
        ? 0
        : Math.min(100, Math.round((totalCleanedRows / denominator) * 100));

    return {
      totalRawRows,
      totalCleanedRows,
      totalFixes,
      rowsRemoved,
      emptyCellsCount,
      activeCount,
      completedCount,
      archivedCount,
      cleanModeCount,
      extractModeCount,
      maxProjectRows,
      cleanPct,
    };
  }, [filteredProjects]);

  const chartProjects = useMemo(() => filteredProjects.slice(0, 6).reverse(), [filteredProjects]);

  const handleDownloadSummaryReport = async (format: 'pdf' | 'xlsx') => {
    if (downloadingFmt || filteredProjects.length === 0) return;
    setDownloadingFmt(format);
    setExportNotice(null);
    try {
      const columns = ['Project Name', 'Mode', 'Status', 'Source Rows', 'Cleaned Rows', 'Fixes Applied'];
      const rows = filteredProjects.map((p) => ({
        'Project Name': p.name,
        Mode: p.mode === 'clean' ? 'AI Data Cleaning' : 'AI Data Entry',
        Status: p.status.charAt(0).toUpperCase() + p.status.slice(1),
        'Source Rows': String(p.rawRowCount || 0),
        'Cleaned Rows': String(p.cleanedRowCount || 0),
        'Fixes Applied': String(p.issuesFixedCount || 0),
      }));

      const rangeLabel =
        range === '7d' ? 'Last 7 Days' : range === '30d' ? 'Last 30 Days' : 'All Time';

      const res = await downloadExportByFormat(format, {
        title: `Smart-DataClean-AI-Analytics-Report-${range}`,
        description: `Analytics summary for ${user.displayName} (${filteredProjects.length} projects)`,
        mode: 'clean',
        status: 'completed',
        columns,
        rows,
        rawRowCount: stats.totalRawRows,
        issuesFixedCount: stats.totalFixes,
        summary: `Total Source Rows: ${stats.totalRawRows.toLocaleString()}, Cleaned Records: ${stats.totalCleanedRows.toLocaleString()}, Fixes Applied: ${stats.totalFixes.toLocaleString()}.`,
        includeSummary: true,
        analyticsContext: {
          activeFilterLabel: `Date Range: ${rangeLabel} (${filteredProjects.length} projects)`,
          selectedXColumn: 'Project Name',
          selectedYColumn: 'Cleaned Rows',
          selectedSecondaryYColumn: 'Source Rows',
          selectedAggregation: 'sum',
          workflowLabel: 'Portfolio Data Analyst Report',
        },
      });
      setExportNotice(`Downloaded ${res.fileName} (${filteredProjects.length} project records).`);
    } catch (err) {
      setExportNotice(
        err instanceof Error ? err.message : 'Unable to generate summary report right now.'
      );
    } finally {
      setDownloadingFmt(null);
    }
  };

  // SVG Donut ring geometry
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const totalRingParts = Math.max(1, stats.totalCleanedRows + stats.totalFixes + stats.emptyCellsCount);
  const cleanedArc = (stats.totalCleanedRows / totalRingParts) * circumference;
  const fixesArc = (stats.totalFixes / totalRingParts) * circumference;
  const missingArc = (stats.emptyCellsCount / totalRingParts) * circumference;

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-600 to-violet-600 text-white flex items-center justify-center shadow-sm shadow-indigo-600/20 shrink-0 mt-0.5">
            <BarChart3 className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
              Data Cleaning Reports
            </h1>
            <p className="mt-0.5 text-sm text-slate-600">
              View detailed reports and real-time quality insights computed from your Firestore projects.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Filter report time range"
            value={range}
            onChange={(e) => setRange(e.target.value as DateRangeFilter)}
            className="min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-medium bg-white border border-indigo-200 rounded-xl text-slate-700 focus:border-indigo-600 focus:outline-none cursor-pointer"
          >
            <option value="all">All Time</option>
            <option value="30d">Last 30 Days</option>
            <option value="7d">Last 7 Days</option>
          </select>

          <button
            type="button"
            disabled={filteredProjects.length === 0 || Boolean(downloadingFmt)}
            onClick={() => void handleDownloadSummaryReport('pdf')}
            className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-gradient-to-r from-blue-700 to-blue-600 hover:from-blue-800 hover:to-blue-700 rounded-xl shadow-xs inline-flex items-center gap-2 whitespace-nowrap disabled:opacity-50 cursor-pointer"
          >
            {downloadingFmt === 'pdf' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FileText className="w-4 h-4" />
            )}
            <span>Download Full PDF Report</span>
          </button>

          <button
            type="button"
            disabled={filteredProjects.length === 0 || Boolean(downloadingFmt)}
            onClick={() => void handleDownloadSummaryReport('xlsx')}
            className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-semibold text-emerald-800 bg-white border border-emerald-300 hover:bg-emerald-50 rounded-xl inline-flex items-center gap-2 whitespace-nowrap disabled:opacity-50 cursor-pointer"
          >
            {downloadingFmt === 'xlsx' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FileSpreadsheet className="w-4 h-4" />
            )}
            <span>Download Excel Report</span>
          </button>
        </div>
      </div>

      {exportNotice && (
        <div
          role="status"
          className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs sm:text-sm text-emerald-900 flex items-center justify-between gap-3"
        >
          <span>{exportNotice}</span>
          <button
            type="button"
            onClick={() => setExportNotice(null)}
            className="text-xs font-semibold underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Top 4 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-indigo-100/90 rounded-2xl p-5 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Rows3 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500">Total Source Rows</p>
              <p className="text-2xl font-extrabold font-mono tabular-nums text-slate-900">
                {stats.totalRawRows.toLocaleString()}
              </p>
            </div>
          </div>
          <p className="mt-2.5 text-xs text-slate-500 tabular-nums">
            Across {filteredProjects.length} {filteredProjects.length === 1 ? 'project' : 'projects'}
          </p>
        </div>

        <div className="bg-white border border-indigo-100/90 rounded-2xl p-5 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500">Issues Fixed</p>
              <p className="text-2xl font-extrabold font-mono tabular-nums text-slate-900">
                {stats.totalFixes.toLocaleString()}
              </p>
            </div>
          </div>
          <p className="mt-2.5 text-xs text-emerald-700 font-medium tabular-nums">
            {stats.rowsRemoved.toLocaleString()} duplicate / empty rows trimmed
          </p>
        </div>

        <div className="bg-white border border-indigo-100/90 rounded-2xl p-5 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-violet-50 text-violet-600 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500">Remaining Blanks</p>
              <p className="text-2xl font-extrabold font-mono tabular-nums text-slate-900">
                {stats.emptyCellsCount.toLocaleString()}
              </p>
            </div>
          </div>
          <p className="mt-2.5 text-xs text-slate-500 tabular-nums">
            {stats.activeCount} active · {stats.archivedCount} archived
          </p>
        </div>

        <div className="bg-white border border-indigo-100/90 rounded-2xl p-5 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500">Cleaned Records</p>
              <p className="text-2xl font-extrabold font-mono tabular-nums text-indigo-700">
                {stats.totalCleanedRows.toLocaleString()}
              </p>
            </div>
          </div>
          <p className="mt-2.5 text-xs text-indigo-700 font-medium tabular-nums">
            {stats.completedCount} completed projects · {user.totalProjectsCreated} lifetime
          </p>
        </div>
      </div>

      {/* 3-Panel Analytics Row: Data Insights Donut + Before/After Bar Chart + Report Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Data Insights Donut Chart */}
        <div className="lg:col-span-4 bg-white border border-indigo-100/90 rounded-2xl p-5 shadow-xs flex flex-col justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">Data Insights</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Composition of cleaned rows, applied fixes, and blank cells
            </p>
          </div>

          <div className="my-5 flex items-center justify-center gap-5">
            <div className="relative w-32 h-32 shrink-0">
              <svg viewBox="0 0 128 128" className="w-full h-full -rotate-90" aria-label="Data quality donut chart">
                <circle
                  cx="64"
                  cy="64"
                  r={radius}
                  fill="none"
                  stroke="#eef2ff"
                  strokeWidth="14"
                />
                {stats.totalCleanedRows > 0 && (
                  <circle
                    cx="64"
                    cy="64"
                    r={radius}
                    fill="none"
                    stroke="#2563eb"
                    strokeWidth="14"
                    strokeDasharray={`${cleanedArc} ${circumference}`}
                    strokeDashoffset={0}
                    strokeLinecap="round"
                  />
                )}
                {stats.totalFixes > 0 && (
                  <circle
                    cx="64"
                    cy="64"
                    r={radius}
                    fill="none"
                    stroke="#7c3aed"
                    strokeWidth="14"
                    strokeDasharray={`${fixesArc} ${circumference}`}
                    strokeDashoffset={-cleanedArc}
                  />
                )}
                {stats.emptyCellsCount > 0 && (
                  <circle
                    cx="64"
                    cy="64"
                    r={radius}
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth="14"
                    strokeDasharray={`${missingArc} ${circumference}`}
                    strokeDashoffset={-(cleanedArc + fixesArc)}
                  />
                )}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                <span className="text-xl font-extrabold font-mono tabular-nums text-slate-900">
                  {stats.cleanPct}%
                </span>
                <span className="text-[11px] font-medium text-slate-500">Cleaned</span>
              </div>
            </div>

            <div className="space-y-2.5 text-xs min-w-0">
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 text-slate-600">
                  <span className="w-2.5 h-2.5 rounded-full bg-blue-600 shrink-0" />
                  <span>Cleaned</span>
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-900">
                  {stats.totalCleanedRows.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 text-slate-600">
                  <span className="w-2.5 h-2.5 rounded-full bg-violet-600 shrink-0" />
                  <span>Fixes</span>
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-900">
                  {stats.totalFixes.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 text-slate-600">
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
                  <span>Blanks</span>
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-900">
                  {stats.emptyCellsCount.toLocaleString()}
                </span>
              </div>
            </div>
          </div>

          <div className="pt-3.5 border-t border-slate-100 grid grid-cols-2 gap-2.5 text-xs">
            <div className="px-3 py-2 rounded-xl bg-blue-50/70 border border-blue-100 flex items-center justify-between">
              <span className="text-blue-800 font-medium inline-flex items-center gap-1">
                <FileSpreadsheet className="w-3.5 h-3.5" /> Clean
              </span>
              <span className="font-mono font-bold tabular-nums text-slate-900">
                {stats.cleanModeCount}
              </span>
            </div>
            <div className="px-3 py-2 rounded-xl bg-violet-50/70 border border-violet-100 flex items-center justify-between">
              <span className="text-violet-800 font-medium inline-flex items-center gap-1">
                <FileText className="w-3.5 h-3.5" /> Entry
              </span>
              <span className="font-mono font-bold tabular-nums text-slate-900">
                {stats.extractModeCount}
              </span>
            </div>
          </div>
        </div>

        {/* Data Visualization: Before vs After Grouped Bar Chart */}
        <div className="lg:col-span-5 bg-white border border-indigo-100/90 rounded-2xl p-5 shadow-xs flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-900">Data Visualization</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Source rows vs. cleaned rows across recent projects
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] font-medium text-slate-600 shrink-0">
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-indigo-200" /> Before
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-blue-600" /> After
              </span>
            </div>
          </div>

          {chartProjects.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center py-8 text-center">
              <p className="text-sm font-semibold text-slate-800">No project data in this range</p>
              <p className="mt-1 text-xs text-slate-500 max-w-xs">
                Upload a CSV or Excel file to see live Before vs. After row comparisons here.
              </p>
            </div>
          ) : (
            <div className="mt-4">
              <svg viewBox="0 0 360 170" className="w-full h-44" role="img" aria-label="Before and After row counts chart">
                {[0, 1, 2, 3].map((step) => {
                  const y = 20 + step * 38;
                  return (
                    <line
                      key={step}
                      x1="8"
                      y1={y}
                      x2="352"
                      y2={y}
                      stroke="#e2e8f0"
                      strokeDasharray="3 3"
                    />
                  );
                })}
                {chartProjects.map((proj, idx) => {
                  const slotWidth = 340 / Math.max(1, chartProjects.length);
                  const centerX = 14 + idx * slotWidth + slotWidth / 2;
                  const rawH = Math.max(
                    6,
                    Math.round(((proj.rawRowCount || 0) / stats.maxProjectRows) * 112)
                  );
                  const cleanH = Math.max(
                    6,
                    Math.round(((proj.cleanedRowCount || 0) / stats.maxProjectRows) * 112)
                  );
                  const label =
                    proj.name.length > 9 ? `${proj.name.slice(0, 8)}…` : proj.name;
                  return (
                    <g key={proj.id}>
                      <rect
                        x={centerX - 15}
                        y={134 - rawH}
                        width="13"
                        height={rawH}
                        rx="4"
                        fill="#c7d2fe"
                      >
                        <title>{`${proj.name} — Before: ${proj.rawRowCount} rows`}</title>
                      </rect>
                      <rect
                        x={centerX + 2}
                        y={134 - cleanH}
                        width="13"
                        height={cleanH}
                        rx="4"
                        fill="#2563eb"
                      >
                        <title>{`${proj.name} — After: ${proj.cleanedRowCount} rows`}</title>
                      </rect>
                      <text
                        x={centerX}
                        y="156"
                        textAnchor="middle"
                        fontSize="10"
                        fill="#64748b"
                      >
                        {label}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          )}
        </div>

        {/* Report Preview & Export Card */}
        <div className="lg:col-span-3 bg-gradient-to-br from-[#f4f7ff] via-white to-[#f5f3ff] border border-indigo-100 rounded-2xl p-5 shadow-xs flex flex-col justify-between text-center">
          <div>
            <h2 className="text-base font-bold text-slate-900">Report Preview</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Export your real cleaning summary
            </p>
          </div>

          <div className="my-5 flex flex-col items-center">
            <div className="w-16 h-16 rounded-2xl bg-white border border-indigo-100 shadow-xs flex items-center justify-center text-indigo-600">
              <FileText className="w-8 h-8" />
            </div>
            <p className="mt-3 text-sm font-bold text-slate-900">
              {filteredProjects.length > 0 ? 'Your report is ready!' : 'No projects yet'}
            </p>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              {filteredProjects.length > 0
                ? `${filteredProjects.length} projects · ${stats.totalCleanedRows.toLocaleString()} cleaned rows`
                : 'Create a project to generate downloadable analytics'}
            </p>
          </div>

          <div className="space-y-2">
            <button
              type="button"
              disabled={filteredProjects.length === 0 || Boolean(downloadingFmt)}
              onClick={() => void handleDownloadSummaryReport('xlsx')}
              className="w-full min-h-[40px] px-3.5 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 rounded-xl inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {downloadingFmt === 'xlsx' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-3.5 h-3.5" />
              )}
              <span>Export Excel Summary</span>
            </button>
            <button
              type="button"
              onClick={onGoToExportCenter}
              className="w-full min-h-[38px] px-3.5 py-2 text-xs font-semibold text-indigo-700 bg-white border border-indigo-200 hover:bg-indigo-50 rounded-xl cursor-pointer"
            >
              Open Export Center →
            </button>
          </div>
        </div>
      </div>

      {/* Per-Project Breakdown */}
      <div className="bg-white border border-indigo-100/90 rounded-2xl p-5 sm:p-6 shadow-xs">
        <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-bold text-slate-900">Rows Cleaned by Project</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Click any project bar to open its data cleaning workspace directly
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            {filteredProjects.length} {filteredProjects.length === 1 ? 'project' : 'projects'}
          </span>
        </div>

        {filteredProjects.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <Archive className="w-8 h-8 text-slate-300" />
            <p className="mt-3 text-sm font-semibold text-slate-900">No project statistics yet</p>
            <p className="mt-1 text-xs text-slate-500 max-w-sm">
              Upload a CSV, Excel, or PDF file and run Smart Data Cleaning to populate your analytics.
            </p>
            <button
              type="button"
              onClick={onCreateProject}
              className="mt-4 min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 rounded-xl cursor-pointer"
            >
              Create First Project
            </button>
          </div>
        ) : (
          <div className="mt-4 space-y-2.5 max-h-[360px] overflow-y-auto pr-1">
            {filteredProjects.slice(0, 12).map((proj) => {
              const widthPct = Math.max(
                4,
                Math.round(((proj.cleanedRowCount || 0) / stats.maxProjectRows) * 100)
              );
              return (
                <button
                  key={proj.id}
                  type="button"
                  onClick={() => onOpenProject(proj.id)}
                  className="w-full text-left p-3 rounded-xl hover:bg-indigo-50/40 border border-transparent hover:border-indigo-100 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-3 text-xs sm:text-sm">
                    <span className="font-semibold text-slate-900 truncate">{proj.name}</span>
                    <span className="font-mono tabular-nums text-slate-600 shrink-0">
                      <strong className="text-slate-900">{proj.cleanedRowCount}</strong> rows ·{' '}
                      <strong className="text-emerald-700">{proj.issuesFixedCount}</strong> fixes
                    </span>
                  </div>
                  <div className="mt-2 h-2 w-full bg-indigo-50 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-blue-600 via-indigo-500 to-violet-500"
                      style={{ width: `${widthPct}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
