import React, { useMemo, useRef, useState } from 'react';
import {
  Calculator,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  GitMerge,
  Layers,
  Loader2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  computeDataQualityScore,
  generateExcelFormulas,
  mergeTabularDatasets,
} from '../utils/dataAnalytics';
import { parseTabularTextPreview, runLocalDeterministicClean } from '../utils/dataQuality';
import { uploadAndParseFile } from '../services/fileService';
import { downloadExportByFormat, type ExportFormat } from '../services/exportService';
import type { ProjectMode, ProjectStatus } from '../types';

interface LoadedTabularFile {
  id: string;
  name: string;
  columns: string[];
  rows: Record<string, string>[];
}

interface BatchCleanedItem {
  id: string;
  name: string;
  originalRows: number;
  cleanedRows: number;
  duplicatesRemoved: number;
  fieldsNormalized: number;
  beforeScore: number;
  afterScore: number;
  columns: string[];
  rows: Record<string, string>[];
  summary: string;
}

interface SmartToolsPanelProps {
  projectName: string;
  projectMode: ProjectMode;
  projectStatus: ProjectStatus;
  columns: string[];
  rows: Record<string, string>[];
  summary: string;
  isArchived: boolean;
  onLoadMergedDataset: (merged: {
    columns: string[];
    rows: Record<string, string>[];
    summary: string;
  }) => void;
  onStatusMessage: (msg: { type: 'success' | 'error'; text: string }) => void;
}

export function SmartToolsPanel({
  projectName,
  projectMode,
  projectStatus,
  columns,
  rows,
  summary,
  isArchived,
  onLoadMergedDataset,
  onStatusMessage,
}: SmartToolsPanelProps) {
  const [toolTab, setToolTab] = useState<'formulas' | 'merge' | 'batch' | 'export'>('formulas');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Multiple File Merge state
  const [mergeFiles, setMergeFiles] = useState<LoadedTabularFile[]>([]);
  const [mergeMode, setMergeMode] = useState<'append' | 'join'>('append');
  const [joinKey, setJoinKey] = useState('');
  const [isParsingMerge, setIsParsingMerge] = useState(false);
  const mergeInputRef = useRef<HTMLInputElement>(null);

  // Batch Processing state
  const [batchItems, setBatchItems] = useState<BatchCleanedItem[]>([]);
  const [isRunningBatch, setIsRunningBatch] = useState(false);
  const batchInputRef = useRef<HTMLInputElement>(null);

  // Export Customization state
  const [selectedExportCols, setSelectedExportCols] = useState<string[]>(columns);
  const [customFileName, setCustomFileName] = useState(projectName);
  const [includeSummarySheet, setIncludeSummarySheet] = useState(true);
  const [exportingFmt, setExportingFmt] = useState<ExportFormat | null>(null);

  // Keep selected export columns synced if table schema changes
  const activeExportCols = useMemo(() => {
    const valid = selectedExportCols.filter((c) => columns.includes(c));
    return valid.length > 0 ? valid : columns;
  }, [selectedExportCols, columns]);

  const formulas = useMemo(() => generateExcelFormulas(columns, rows), [columns, rows]);

  const sharedJoinKeys = useMemo(() => {
    if (mergeFiles.length < 2) return [];
    const firstCols = new Set(mergeFiles[0].columns);
    return mergeFiles[0].columns.filter((col) =>
      mergeFiles.slice(1).every((f) => f.columns.includes(col))
    ).filter((c) => firstCols.has(c));
  }, [mergeFiles]);

  const parseUploadedSpreadsheet = async (file: File): Promise<LoadedTabularFile> => {
    const ext = file.name.toLowerCase();
    if (ext.endsWith('.csv') || ext.endsWith('.tsv') || ext.endsWith('.txt')) {
      const text = await file.text();
      const parsed = parseTabularTextPreview(text);
      if (parsed.columns.length === 0 || parsed.rows.length === 0) {
        throw new Error(`Could not detect tabular rows in "${file.name}".`);
      }
      return {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: file.name,
        columns: parsed.columns,
        rows: parsed.rows,
      };
    }

    const parsedResp = await uploadAndParseFile(file);
    const parsed = parseTabularTextPreview(parsedResp.extractedText || '');
    if (parsed.columns.length === 0 || parsed.rows.length === 0) {
      throw new Error(`No structured spreadsheet rows found inside "${file.name}".`);
    }
    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: file.name,
      columns: parsed.columns,
      rows: parsed.rows,
    };
  };

  const handleCopyFormula = async (id: string, formula: string) => {
    try {
      await navigator.clipboard.writeText(formula);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      onStatusMessage({ type: 'error', text: 'Clipboard copy not available in this browser.' });
    }
  };

  const handleMergeFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files || []);
    e.target.value = '';
    if (fileList.length === 0) return;

    setIsParsingMerge(true);
    try {
      const loaded: LoadedTabularFile[] = [];
      for (const f of fileList.slice(0, 6)) {
        const parsed = await parseUploadedSpreadsheet(f);
        loaded.push(parsed);
      }
      setMergeFiles((prev) => {
        const next = [...prev, ...loaded];
        if (next.length >= 2 && !joinKey) {
          const common = next[0].columns.find((c) => next[1].columns.includes(c));
          if (common) setJoinKey(common);
        }
        return next;
      });
      onStatusMessage({
        type: 'success',
        text: `Added ${loaded.length} file${loaded.length === 1 ? '' : 's'} to Multiple File Merge queue.`,
      });
    } catch (err) {
      onStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to parse file for merge.',
      });
    } finally {
      setIsParsingMerge(false);
    }
  };

  const handleIncludeCurrentWorkspace = () => {
    if (columns.length === 0 || rows.length === 0) return;
    setMergeFiles((prev) => [
      {
        id: `current-${Date.now()}`,
        name: `${projectName} (Current Workspace)`,
        columns: [...columns],
        rows: rows.map((r) => ({ ...r })),
      },
      ...prev,
    ]);
  };

  const handleExecuteMerge = () => {
    try {
      const result = mergeTabularDatasets(
        mergeFiles,
        mergeMode,
        mergeMode === 'join' ? joinKey || sharedJoinKeys[0] : undefined
      );
      onLoadMergedDataset({
        columns: result.columns,
        rows: result.rows,
        summary: result.summary,
      });
      onStatusMessage({ type: 'success', text: result.summary });
    } catch (err) {
      onStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Merge failed.',
      });
    }
  };

  const handleBatchFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files || []);
    e.target.value = '';
    if (fileList.length === 0) return;

    setIsRunningBatch(true);
    try {
      const results: BatchCleanedItem[] = [];
      for (const f of fileList.slice(0, 8)) {
        const loaded = await parseUploadedSpreadsheet(f);
        const beforeScore = computeDataQualityScore(loaded.columns, loaded.rows).score;
        const csvLines = [
          loaded.columns.join(','),
          ...loaded.rows.map((r) =>
            loaded.columns
              .map((c) => `"${String(r[c] ?? '').replace(/"/g, '""')}"`)
              .join(',')
          ),
        ].join('\n');
        const cleaned = runLocalDeterministicClean(csvLines, {
          deduplicate: true,
          standardizeDates: true,
          normalizeContacts: true,
          fixCasing: true,
          flagMissing: true,
        });
        const afterScore = computeDataQualityScore(cleaned.columns, cleaned.rows).score;
        results.push({
          id: loaded.id,
          name: loaded.name,
          originalRows: cleaned.stats.originalRows,
          cleanedRows: cleaned.stats.cleanedRows,
          duplicatesRemoved: cleaned.stats.duplicatesRemoved,
          fieldsNormalized: cleaned.stats.fieldsNormalized,
          beforeScore,
          afterScore,
          columns: cleaned.columns,
          rows: cleaned.rows,
          summary: cleaned.summary,
        });
      }
      setBatchItems((prev) => [...results, ...prev]);
      onStatusMessage({
        type: 'success',
        text: `Batch processed ${results.length} file${results.length === 1 ? '' : 's'}. Review scores and download cleaned outputs below.`,
      });
    } catch (err) {
      onStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Batch processing failed.',
      });
    } finally {
      setIsRunningBatch(false);
    }
  };

  const handleDownloadCustomExport = async (format: ExportFormat) => {
    if (activeExportCols.length === 0 || rows.length === 0 || exportingFmt) return;
    setExportingFmt(format);
    try {
      const filteredRows = rows.map((r) => {
        const obj: Record<string, string> = {};
        activeExportCols.forEach((c) => {
          obj[c] = r[c] ?? '';
        });
        return obj;
      });
      const file = await downloadExportByFormat(format, {
        title: customFileName.trim() || projectName,
        mode: projectMode,
        status: projectStatus,
        summary,
        columns: activeExportCols,
        rows: filteredRows,
        rawRowCount: rows.length,
        issuesFixedCount: 0,
        includeSummary: includeSummarySheet,
      });
      onStatusMessage({
        type: 'success',
        text: `Downloaded custom export ${file.fileName} (${activeExportCols.length} selected columns, ${rows.length} rows).`,
      });
    } catch (err) {
      onStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Custom export failed.',
      });
    } finally {
      setExportingFmt(null);
    }
  };

  return (
    <div className="bg-white border border-indigo-100 rounded-2xl overflow-hidden shadow-2xs">
      {/* Tool Switcher Bar */}
      <div className="px-5 py-3.5 border-b border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-indigo-600" />
          <h3 className="text-sm font-bold text-slate-900">Smart AI Data Tools</h3>
        </div>
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-white border border-indigo-100 rounded-xl">
          {(
            [
              { id: 'formulas', label: 'Excel Formulas', icon: Calculator },
              { id: 'merge', label: 'Merge Files', icon: GitMerge },
              { id: 'batch', label: 'Batch Clean', icon: Layers },
              { id: 'export', label: 'Custom Export', icon: SlidersHorizontal },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setToolTab(t.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  toolTab === t.id
                    ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="p-5">
        {/* 1. EXCEL FORMULA ASSISTANT */}
        {toolTab === 'formulas' && (
          <div className="space-y-4">
            <div>
              <h4 className="text-sm font-bold text-slate-900">Excel Formula Assistant</h4>
              <p className="text-xs text-slate-500 mt-0.5">
                Ready-to-paste Excel formulas mapped to your exact column letters (A–Z) with live values calculated from your current dataset.
              </p>
            </div>

            {formulas.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">
                Load or enter at least 1 row in your workspace to generate Excel formulas automatically.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {formulas.map((item) => (
                  <div
                    key={item.id}
                    className="p-3.5 rounded-xl border border-indigo-100 bg-slate-50/60 flex flex-col justify-between gap-2.5"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-bold text-slate-900">{item.title}</p>
                        <span className="px-2 py-0.5 text-[11px] font-mono font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md">
                          = {item.evaluatedPreview}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-slate-600">{item.purpose}</p>
                    </div>
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-900 text-sky-200 font-mono text-xs">
                      <code className="truncate">{item.formula}</code>
                      <button
                        type="button"
                        onClick={() => void handleCopyFormula(item.id, item.formula)}
                        className="px-2 py-1 text-[11px] font-sans font-semibold text-white bg-white/15 hover:bg-white/25 rounded inline-flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        {copiedId === item.id ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-300" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 2. MULTIPLE FILE MERGE */}
        {toolTab === 'merge' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900">Multiple File Merge</h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  Combine 2 or more Excel/CSV spreadsheets by appending rows or joining on a shared key column.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={mergeInputRef}
                  type="file"
                  multiple
                  accept=".csv,.tsv,.xlsx,.xls"
                  onChange={(e) => void handleMergeFilesSelected(e)}
                  className="hidden"
                />
                {columns.length > 0 && rows.length > 0 && (
                  <button
                    type="button"
                    onClick={handleIncludeCurrentWorkspace}
                    className="px-3 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 rounded-lg cursor-pointer"
                  >
                    + Add Current Table
                  </button>
                )}
                <button
                  type="button"
                  disabled={isParsingMerge || isArchived}
                  onClick={() => mergeInputRef.current?.click()}
                  className="px-3.5 py-1.5 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {isParsingMerge ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span>Upload Excel/CSV Files</span>
                </button>
              </div>
            </div>

            {mergeFiles.length > 0 && (
              <div className="space-y-3">
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                  {mergeFiles.map((mf, i) => (
                    <div
                      key={mf.id}
                      className="px-3.5 py-2.5 bg-white flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-6 h-6 rounded-lg bg-blue-50 text-blue-700 font-mono font-bold flex items-center justify-center shrink-0">
                          {i + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900 truncate">{mf.name}</p>
                          <p className="text-[11px] text-slate-500 font-mono">
                            {mf.rows.length} rows · {mf.columns.length} cols ({mf.columns.slice(0, 4).join(', ')}
                            {mf.columns.length > 4 ? '…' : ''})
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setMergeFiles((prev) => prev.filter((item) => item.id !== mf.id))}
                        className="p-1.5 text-slate-400 hover:text-red-600 cursor-pointer"
                        aria-label={`Remove ${mf.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setMergeMode('append')}
                      className={`px-3 py-1 text-xs font-semibold rounded-md cursor-pointer ${
                        mergeMode === 'append' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      Append Rows (Stack)
                    </button>
                    <button
                      type="button"
                      onClick={() => setMergeMode('join')}
                      className={`px-3 py-1 text-xs font-semibold rounded-md cursor-pointer ${
                        mergeMode === 'join' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      Join on Shared Key
                    </button>
                  </div>

                  {mergeMode === 'join' && (
                    <select
                      aria-label="Shared key column"
                      value={joinKey}
                      onChange={(e) => setJoinKey(e.target.value)}
                      className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800"
                    >
                      {sharedJoinKeys.length === 0 ? (
                        <option value="">No common column name found</option>
                      ) : (
                        sharedJoinKeys.map((k) => (
                          <option key={k} value={k}>
                            Key: {k}
                          </option>
                        ))
                      )}
                    </select>
                  )}

                  <button
                    type="button"
                    disabled={mergeFiles.length < 2 || isArchived || (mergeMode === 'join' && sharedJoinKeys.length === 0)}
                    onClick={handleExecuteMerge}
                    className="min-h-[36px] px-4 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <GitMerge className="w-3.5 h-3.5" />
                    <span>Merge into Workspace ({mergeFiles.length} Files)</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 3. BATCH PROCESSING */}
        {toolTab === 'batch' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900">Batch File Processing</h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  Upload up to 8 Excel/CSV files at once to clean duplicates, fix formatting, score quality, and export each cleaned result manually.
                </p>
              </div>
              <div>
                <input
                  ref={batchInputRef}
                  type="file"
                  multiple
                  accept=".csv,.tsv,.xlsx,.xls"
                  onChange={(e) => void handleBatchFilesSelected(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={isRunningBatch}
                  onClick={() => batchInputRef.current?.click()}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-violet-600 hover:brightness-110 rounded-xl inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {isRunningBatch ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Layers className="w-3.5 h-3.5" />
                  )}
                  <span>Select Multiple Files to Batch Clean</span>
                </button>
              </div>
            </div>

            {batchItems.length > 0 && (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {batchItems.map((item) => (
                  <div
                    key={item.id}
                    className="p-3.5 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 truncate">{item.name}</p>
                      <p className="mt-0.5 text-slate-600 font-mono tabular-nums">
                        Rows: {item.originalRows} → {item.cleanedRows} · Dups removed: {item.duplicatesRemoved} · Quality:{' '}
                        <strong className="text-emerald-700">
                          {item.beforeScore} → {item.afterScore}/100
                        </strong>
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          void downloadExportByFormat('xlsx', {
                            title: `${item.name.replace(/\.[^.]+$/, '')}-batch`,
                            mode: 'clean',
                            status: 'completed',
                            summary: item.summary,
                            columns: item.columns,
                            rows: item.rows,
                            rawRowCount: item.originalRows,
                            issuesFixedCount: item.duplicatesRemoved + item.fieldsNormalized,
                          })
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span>Excel</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void downloadExportByFormat('csv', {
                            title: `${item.name.replace(/\.[^.]+$/, '')}-batch`,
                            mode: 'clean',
                            status: 'completed',
                            summary: item.summary,
                            columns: item.columns,
                            rows: item.rows,
                            rawRowCount: item.originalRows,
                            issuesFixedCount: item.duplicatesRemoved + item.fieldsNormalized,
                          })
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>CSV</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 4. EXPORT CUSTOMIZATION */}
        {toolTab === 'export' && (
          <div className="space-y-4">
            <div>
              <h4 className="text-sm font-bold text-slate-900">Custom Export Builder</h4>
              <p className="text-xs text-slate-500 mt-0.5">
                Choose the exact columns, filename, and summary sheet before downloading manually.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="custom-export-name" className="block text-xs font-semibold text-slate-700 mb-1">
                  Export File Name
                </label>
                <input
                  id="custom-export-name"
                  type="text"
                  value={customFileName}
                  onChange={(e) => setCustomFileName(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:bg-white focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="flex items-end">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer pb-2">
                  <input
                    type="checkbox"
                    checked={includeSummarySheet}
                    onChange={(e) => setIncludeSummarySheet(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-indigo-600"
                  />
                  <span>Include AI Summary &amp; Metadata header/sheet (PDF &amp; Excel)</span>
                </label>
              </div>
            </div>

            {columns.length > 0 && (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-slate-700">
                    Included Columns ({activeExportCols.length} / {columns.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedExportCols(columns)}
                    className="text-xs font-semibold text-indigo-600 hover:underline cursor-pointer"
                  >
                    Select All
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {columns.map((col) => {
                    const checked = activeExportCols.includes(col);
                    return (
                      <button
                        key={col}
                        type="button"
                        onClick={() => {
                          setSelectedExportCols((prev) => {
                            const base = prev.length > 0 ? prev : columns;
                            if (base.includes(col)) {
                              if (base.length <= 1) return base;
                              return base.filter((c) => c !== col);
                            }
                            return [...base, col];
                          });
                        }}
                        className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                          checked
                            ? 'bg-indigo-50 border-indigo-300 text-indigo-800'
                            : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'
                        }`}
                      >
                        {checked ? '✓ ' : '+ '}
                        {col}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
              {(['xlsx', 'csv', 'pdf', 'docx', 'json'] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  disabled={rows.length === 0 || exportingFmt !== null}
                  onClick={() => void handleDownloadCustomExport(fmt)}
                  className="min-h-[38px] px-3.5 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-indigo-600 hover:text-white rounded-xl inline-flex items-center gap-1.5 transition-colors disabled:opacity-40 cursor-pointer"
                >
                  {exportingFmt === fmt ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>Download {fmt.toUpperCase()}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
