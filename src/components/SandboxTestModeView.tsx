import React, { useMemo, useRef, useState } from 'react';
import { buildXlsxArrayBuffer, readXlsxToSheets } from '../utils/excelWorkbook';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Coins,
  Columns2,
  Download,
  FileSpreadsheet,
  FlaskConical,
  Info,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Table2,
  Undo2,
  Upload,
} from 'lucide-react';
import {
  analyzeDatasetQuality,
  computeSideBySideDiff,
  findDuplicateNameGroups,
  isMissingCellValue,
  parseTabularTextPreview,
  standardizeDatasetRecords,
  suggestMissingCellFixes,
  type MissingCellSuggestion,
} from '../utils/dataQuality';
import { downloadExportByFormat, type ExportFormat } from '../services/exportService';
import type { UserProfile } from '../types';

interface SandboxTestModeViewProps {
  user: UserProfile;
}

interface TestDataset {
  fileName: string;
  fileType: 'csv' | 'xlsx';
  columns: string[];
  rows: Record<string, string>[];
}

const INITIAL_MOCK_CREDITS = 10;

const SAMPLE_TEST_CSV = `Full Name,Email,Phone,Address,City,PIN Code
  rahul   hansda ,Rahul.Hansda@ACME.COM,9876543210,"12 park street, kolkata 700016",,
Rahul Hansda,rahul.hansda@acme.com,+91 98765-43210,"12 park street, kolkata 700016",Kolkata,700016
PRIYA DAS,priya@example.com,091234-56789,"44 BANDRA WEST, MUMBAI 400050",mumbai,PIN - 400050
,anita@example.com,9988776655,,Delhi,110001
suman  roy,suman.roy@company.in,9830011223,"78 salt lake sector 5, kolkata 700091",kolkata,700091`;

async function parseWorkbookToDataset(buffer: ArrayBuffer, fileName: string): Promise<TestDataset> {
  const parsed = await readXlsxToSheets(buffer, 20);
  const firstSheetName = parsed.sheetNames[0];
  if (!firstSheetName) {
    throw new Error('This Excel workbook does not contain any readable worksheets.');
  }
  const rawMatrix = (parsed.sheets[firstSheetName] || []).filter(
    (row) => Array.isArray(row) && row.some((cell) => String(cell ?? '').trim() !== '')
  );

  if (rawMatrix.length < 2) {
    throw new Error('Excel sheet must contain a header row and at least 1 data row.');
  }

  const headers = (rawMatrix[0] || []).map((cell, idx) => {
    const label = String(cell ?? '').trim();
    return label || `Column ${idx + 1}`;
  });

  const rows: Record<string, string>[] = [];
  for (let r = 1; r < rawMatrix.length; r++) {
    const rawRow = rawMatrix[r] || [];
    const obj: Record<string, string> = {};
    let hasAnyValue = false;
    headers.forEach((col, cIdx) => {
      const val = String(rawRow[cIdx] ?? '').trim();
      if (val) hasAnyValue = true;
      obj[col] = val;
    });
    if (hasAnyValue) {
      rows.push(obj);
    }
  }

  if (rows.length === 0) {
    throw new Error('No populated data rows were found inside this Excel file.');
  }

  return {
    fileName,
    fileType: 'xlsx',
    columns: headers,
    rows: rows.slice(0, 200),
  };
}

export function SandboxTestModeView({ user }: SandboxTestModeViewProps) {
  const realCredits = user.credits;
  const [mockCreditsBefore, setMockCreditsBefore] = useState(INITIAL_MOCK_CREDITS);
  const [mockCreditsAfter, setMockCreditsAfter] = useState(INITIAL_MOCK_CREDITS);
  const [testRunCompleted, setTestRunCompleted] = useState(false);

  const [originalData, setOriginalData] = useState<TestDataset | null>(null);
  const [cleanedData, setCleanedData] = useState<{
    columns: string[];
    rows: Record<string, string>[];
    duplicatesRemoved: number;
    missingFixed: number;
    cellsStandardized: number;
    summary: string;
  } | null>(null);

  const [selectedDupIndices, setSelectedDupIndices] = useState<Set<number>>(new Set());
  const [approvedMissingKeys, setApprovedMissingKeys] = useState<Set<string>>(new Set());
  const [customMissingValues, setCustomMissingValues] = useState<Record<string, string>>({});
  const [applyStandardization, setApplyStandardization] = useState(true);

  const [exportingFormat, setExportingFormat] = useState<ExportFormat | null>(null);
  const [statusNotice, setStatusNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Run deterministic duplicate, missing-value, and standardization diagnostics on uploaded test file
  const diagnostics = useMemo(() => {
    if (!originalData) return null;
    const qualityReport = analyzeDatasetQuality(originalData.columns, originalData.rows, {
      treatNaAsMissing: false,
    });
    const duplicateNameGroups = findDuplicateNameGroups(originalData.columns, originalData.rows);
    const missingSuggestions = suggestMissingCellFixes(originalData.columns, originalData.rows);
    const standardizationPreview = standardizeDatasetRecords(
      originalData.columns,
      originalData.rows
    );

    const candidateDupSet = new Set<number>(qualityReport.duplicateRowIndices);
    for (const grp of duplicateNameGroups) {
      for (let i = 1; i < grp.rowIndices.length; i++) {
        candidateDupSet.add(grp.rowIndices[i]);
      }
    }

    return {
      qualityReport,
      duplicateNameGroups,
      candidateDupIndices: Array.from(candidateDupSet).sort((a, b) => a - b),
      missingSuggestions,
      standardizationPreview,
    };
  }, [originalData]);

  const sideBySideDiff = useMemo(() => {
    if (!originalData || !cleanedData) return null;
    return computeSideBySideDiff(
      originalData.columns,
      originalData.rows,
      cleanedData.columns,
      cleanedData.rows
    );
  }, [originalData, cleanedData]);

  const initializeDataset = (dataset: TestDataset) => {
    const quality = analyzeDatasetQuality(dataset.columns, dataset.rows, {
      treatNaAsMissing: false,
    });
    const nameGroups = findDuplicateNameGroups(dataset.columns, dataset.rows);
    const dupSet = new Set<number>(quality.duplicateRowIndices);
    for (const grp of nameGroups) {
      for (let i = 1; i < grp.rowIndices.length; i++) {
        dupSet.add(grp.rowIndices[i]);
      }
    }
    const suggestions = suggestMissingCellFixes(dataset.columns, dataset.rows);
    const missingKeys = new Set<string>();
    const missingVals: Record<string, string> = {};
    for (const s of suggestions) {
      const key = `${s.rowIndex}::${s.column}`;
      missingKeys.add(key);
      missingVals[key] = s.suggestedValue;
    }

    setOriginalData(dataset);
    setCleanedData(null);
    setSelectedDupIndices(dupSet);
    setApprovedMissingKeys(missingKeys);
    setCustomMissingValues(missingVals);
    setApplyStandardization(true);
    setStatusNotice({
      type: 'success',
      text: `Loaded "${dataset.fileName}" (${dataset.rows.length} rows, ${dataset.columns.length} columns) in Test Mode — detected ${dupSet.size} duplicate row(s) and ${suggestions.length} missing value(s). 0 real credits used.`,
    });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const lowerName = file.name.toLowerCase();
    const isCsv = lowerName.endsWith('.csv');
    const isExcel = lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls');

    if (!isCsv && !isExcel) {
      setStatusNotice({
        type: 'error',
        text: 'Please upload a sample CSV (.csv) or Excel (.xlsx / .xls) file for Test Mode.',
      });
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      setStatusNotice({
        type: 'error',
        text: 'Test file must be 10 MB or smaller.',
      });
      return;
    }

    try {
      if (isCsv) {
        const text = await file.text();
        const parsed = parseTabularTextPreview(text);
        if (parsed.columns.length === 0 || parsed.rows.length === 0) {
          throw new Error('Could not detect valid CSV headers and data rows in this file.');
        }
        initializeDataset({
          fileName: file.name,
          fileType: 'csv',
          columns: parsed.columns,
          rows: parsed.rows.slice(0, 200),
        });
      } else {
        const arrayBuf = await file.arrayBuffer();
        const parsed = await parseWorkbookToDataset(arrayBuf, file.name);
        initializeDataset(parsed);
      }
    } catch (err) {
      setStatusNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to read test file.',
      });
    }
  };

  const handleLoadSampleCsv = () => {
    const parsed = parseTabularTextPreview(SAMPLE_TEST_CSV);
    initializeDataset({
      fileName: 'sample_customer_leads.csv',
      fileType: 'csv',
      columns: parsed.columns,
      rows: parsed.rows,
    });
  };

  const handleLoadSampleExcel = async () => {
    try {
      const parsed = parseTabularTextPreview(SAMPLE_TEST_CSV);
      const buf = await buildXlsxArrayBuffer([
        {
          name: 'TestLeads',
          columns: parsed.columns,
          rows: parsed.rows,
        },
      ]);
      const loaded = await parseWorkbookToDataset(buf, 'sample_customer_leads.xlsx');
      initializeDataset(loaded);
    } catch (err) {
      setStatusNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to build sample Excel workbook.',
      });
    }
  };

  const toggleDuplicateRow = (idx: number) => {
    setSelectedDupIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const toggleMissingFix = (s: MissingCellSuggestion) => {
    const key = `${s.rowIndex}::${s.column}`;
    setApprovedMissingKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleRunSandboxCleaning = () => {
    if (!originalData || !diagnostics) return;
    if (mockCreditsAfter < 1) {
      setStatusNotice({
        type: 'error',
        text: 'Mock credits reached 0. Click "Reset Sandbox" to restore 10 mock test credits (real credits are never touched).',
      });
      return;
    }

    // 1. Apply approved missing-value corrections on kept rows (using original indices first)
    const workingRows = originalData.rows.map((r) => ({ ...r }));
    let missingFixed = 0;
    for (const s of diagnostics.missingSuggestions) {
      if (selectedDupIndices.has(s.rowIndex)) continue;
      const key = `${s.rowIndex}::${s.column}`;
      if (approvedMissingKeys.has(key)) {
        const chosen = (customMissingValues[key] ?? s.suggestedValue).trim() || 'NA';
        workingRows[s.rowIndex][s.column] = chosen;
        missingFixed += 1;
      }
    }

    // 2. Remove confirmed duplicate rows
    const dedupedRows = workingRows.filter((_, idx) => !selectedDupIndices.has(idx));
    const duplicatesRemoved = originalData.rows.length - dedupedRows.length;

    // 3. Apply standardization if enabled
    let finalRows = dedupedRows;
    let cellsStandardized = 0;
    if (applyStandardization) {
      const stdResult = standardizeDatasetRecords(originalData.columns, dedupedRows);
      finalRows = stdResult.rows;
      cellsStandardized = stdResult.stats.totalCellsModified;
    }

    const prevMock = mockCreditsAfter;
    const nextMock = Math.max(0, prevMock - 1);
    setMockCreditsBefore(prevMock);
    setMockCreditsAfter(nextMock);
    setTestRunCompleted(true);

    const summary = `Test Mode cleaned "${originalData.fileName}": removed ${duplicatesRemoved} duplicate row(s), fixed ${missingFixed} missing cell(s), and standardized ${cellsStandardized} field(s). Real account credits unchanged (${realCredits} → ${realCredits}).`;

    setCleanedData({
      columns: [...originalData.columns],
      rows: finalRows,
      duplicatesRemoved,
      missingFixed,
      cellsStandardized,
      summary,
    });

    setStatusNotice({
      type: 'success',
      text: `${summary} Review the Before & After Preview below and download Excel or CSV.`,
    });
  };

  const handleUndoSandboxCleaning = () => {
    if (!cleanedData) return;
    setCleanedData(null);
    setStatusNotice({
      type: 'success',
      text: 'Undid sandbox cleaning preview. Original uploaded test data is intact and your real account balance was never modified.',
    });
  };

  const handleResetSandbox = () => {
    setMockCreditsBefore(INITIAL_MOCK_CREDITS);
    setMockCreditsAfter(INITIAL_MOCK_CREDITS);
    setTestRunCompleted(false);
    setOriginalData(null);
    setCleanedData(null);
    setSelectedDupIndices(new Set());
    setApprovedMissingKeys(new Set());
    setCustomMissingValues({});
    setStatusNotice({
      type: 'success',
      text: `Sandbox reset to ${INITIAL_MOCK_CREDITS} mock credits. Real account credits remain ${realCredits} (0 deducted).`,
    });
  };

  const handleDownloadCleaned = async (format: 'xlsx' | 'csv') => {
    if (!originalData || !cleanedData || exportingFormat) return;
    setExportingFormat(format);
    try {
      const baseName = originalData.fileName.replace(/\.[^.]+$/, '') || 'cleaned_test_data';
      const fileName = await downloadExportByFormat(format, {
        title: `${baseName}_cleaned_test`,
        description: 'Cleaned in Smart DataClean AI Test Mode (Sandbox — 0 real credits used)',
        mode: 'clean',
        status: 'completed',
        summary: cleanedData.summary,
        columns: cleanedData.columns,
        rows: cleanedData.rows,
        rawRowCount: originalData.rows.length,
        issuesFixedCount:
          cleanedData.duplicatesRemoved +
          cleanedData.missingFixed +
          cleanedData.cellsStandardized,
      });
      setStatusNotice({
        type: 'success',
        text: `Downloaded cleaned ${format.toUpperCase()} file: "${fileName}". Original file and production database remain untouched.`,
      });
    } catch (err) {
      setStatusNotice({
        type: 'error',
        text: err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()} file.`,
      });
    } finally {
      setExportingFormat(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Isolation Guarantee */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700">
            <FlaskConical className="w-4 h-4" />
            <span>Safe Sandbox Test Mode · Zero Real Credits Deducted</span>
          </div>
          <h1 className="mt-1 text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
            Data Cleaning Test Mode
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Upload any CSV or Excel file to test duplicate detection, missing-value fixes, Before &amp; After diff preview, and cleaned file downloads using mock credits — with zero writes to your production Firestore database.
          </p>
        </div>

        <button
          type="button"
          onClick={handleResetSandbox}
          className="self-start sm:self-auto min-h-[40px] px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Reset Sandbox</span>
        </button>
      </div>

      {/* Exact Credit Breakdown & Pricing Explanation */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white border border-emerald-200 rounded-2xl p-4 sm:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-emerald-800 uppercase tracking-wide">
              Real Account Credits
            </span>
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold font-mono tabular-nums text-slate-900">
            {realCredits} → {realCredits}
          </p>
          <p className="mt-1 text-xs text-emerald-700 font-medium">
            0 real credits deducted · Production DB untouched
          </p>
        </div>

        <div className="bg-white border border-blue-200 rounded-2xl p-4 sm:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-blue-800 uppercase tracking-wide">
              Sandbox Mock Credits
            </span>
            <Coins className="w-4 h-4 text-blue-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold font-mono tabular-nums text-blue-700">
            {testRunCompleted ? `${mockCreditsBefore} → ${mockCreditsAfter}` : `${mockCreditsAfter} available`}
          </p>
          <p className="mt-1 text-xs text-slate-600">
            {testRunCompleted
              ? 'Simulated 1 mock credit for this test cleaning run'
              : '1 mock credit simulated per sandbox cleaning run'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700 uppercase tracking-wide">
              Production Credit Cost
            </span>
            <Info className="w-4 h-4 text-blue-600" />
          </div>
          <p className="mt-2 text-lg font-bold text-slate-900">
            1 Credit per New Project
          </p>
          <p className="mt-1 text-xs text-slate-600 leading-relaxed">
            In production, creating a project deducts <strong>1 credit</strong> once. Cleaning, deduplication, missing fixes, and exports inside that project cost <strong>0 extra credits</strong>.
          </p>
        </div>
      </div>

      {statusNotice && (
        <div
          role={statusNotice.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-xl border text-xs sm:text-sm flex items-center justify-between gap-3 ${
            statusNotice.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span>{statusNotice.text}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="text-xs font-semibold underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Step 1: Upload Test CSV / Excel File */}
      <div className="bg-white border border-blue-100 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              1. Upload One Sample CSV or Excel File
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Processed 100% in your browser — never uploaded to production Firestore or billed to your account.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.xlsx,.xls"
              onChange={(e) => void handleFileChange(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-sky-500 hover:from-blue-700 hover:to-sky-600 rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Upload CSV / Excel</span>
            </button>
            <button
              type="button"
              onClick={handleLoadSampleCsv}
              className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-xl whitespace-nowrap cursor-pointer"
            >
              Load Sample CSV
            </button>
            <button
              type="button"
              onClick={handleLoadSampleExcel}
              className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-xl whitespace-nowrap cursor-pointer"
            >
              Load Sample Excel (.xlsx)
            </button>
          </div>
        </div>

        {originalData && diagnostics && (
          <div className="pt-3 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <p className="text-slate-500">Test File</p>
              <p className="mt-1 font-semibold text-slate-900 truncate" title={originalData.fileName}>
                {originalData.fileName}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <p className="text-slate-500">Rows / Columns</p>
              <p className="mt-1 font-mono font-bold tabular-nums text-slate-900">
                {originalData.rows.length} rows · {originalData.columns.length} cols
              </p>
            </div>
            <div className="p-3 rounded-xl bg-rose-50/70 border border-rose-200">
              <p className="text-rose-700">Duplicate Rows Found</p>
              <p className="mt-1 font-mono font-bold tabular-nums text-rose-800">
                {diagnostics.candidateDupIndices.length}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200">
              <p className="text-amber-800">Missing Values Found</p>
              <p className="mt-1 font-mono font-bold tabular-nums text-amber-900">
                {diagnostics.missingSuggestions.length}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Step 2, 3, 4: Detected Duplicates, Missing Values & Suggested Corrections */}
      {originalData && diagnostics && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Duplicates Panel */}
          <div className="bg-white border border-blue-100 rounded-2xl p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                <h3 className="text-sm font-bold text-slate-900">
                  2. Detected Duplicate Records ({diagnostics.candidateDupIndices.length})
                </h3>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {selectedDupIndices.size} selected to remove
              </span>
            </div>

            {diagnostics.candidateDupIndices.length === 0 ? (
              <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                No duplicate rows detected in this file.
              </p>
            ) : (
              <div className="space-y-2 max-h-[240px] overflow-y-auto">
                {diagnostics.candidateDupIndices.map((rowIdx) => {
                  const row = originalData.rows[rowIdx] || {};
                  const checked = selectedDupIndices.has(rowIdx);
                  return (
                    <label
                      key={rowIdx}
                      className={`flex items-start gap-3 p-3 rounded-xl border text-xs cursor-pointer transition-colors ${
                        checked
                          ? 'bg-rose-50/80 border-rose-200'
                          : 'bg-slate-50 border-slate-200'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleDuplicateRow(rowIdx)}
                        className="mt-0.5 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-slate-900">
                          Row #{rowIdx + 1}{' '}
                          <span className="text-[11px] font-medium text-rose-700">
                            (Duplicate candidate)
                          </span>
                        </p>
                        <p className="mt-0.5 text-slate-600 truncate">
                          {originalData.columns
                            .slice(0, 4)
                            .map((c) => `${c}: ${row[c] || '(blank)'}`)
                            .join(' · ')}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {/* Missing Values & Safe Suggested Corrections Panel */}
          <div className="bg-white border border-blue-100 rounded-2xl p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-600 shrink-0" />
                <h3 className="text-sm font-bold text-slate-900">
                  3. Missing Values &amp; Suggested Corrections ({diagnostics.missingSuggestions.length})
                </h3>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {approvedMissingKeys.size} approved
              </span>
            </div>

            {diagnostics.missingSuggestions.length === 0 ? (
              <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                No missing or empty cells detected.
              </p>
            ) : (
              <div className="space-y-2 max-h-[240px] overflow-y-auto">
                {diagnostics.missingSuggestions.map((s) => {
                  const key = `${s.rowIndex}::${s.column}`;
                  const checked = approvedMissingKeys.has(key);
                  const val = customMissingValues[key] ?? s.suggestedValue;
                  return (
                    <div
                      key={key}
                      className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                        checked
                          ? 'bg-amber-50/70 border-amber-200'
                          : 'bg-slate-50 border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <label className="inline-flex items-center gap-2 font-semibold text-slate-900 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleMissingFix(s)}
                            className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                          />
                          <span>
                            Row #{s.rowIndex + 1} · {s.column}
                          </span>
                        </label>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                            s.suggestionSource === 'extracted_from_row'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {s.suggestionSource === 'extracted_from_row'
                            ? 'Verified from Row'
                            : 'Safe Placeholder (No Guessing)'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600">{s.explanation}</p>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-slate-500 shrink-0">Suggested fix:</span>
                        <input
                          type="text"
                          value={val}
                          onChange={(e) =>
                            setCustomMissingValues((prev) => ({
                              ...prev,
                              [key]: e.target.value,
                            }))
                          }
                          className="flex-1 px-2.5 py-1 text-xs font-mono bg-white border border-slate-300 rounded-md text-slate-900 focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Standardization Preview & Run Sandbox Cleaning Trigger */}
      {originalData && diagnostics && (
        <div className="bg-white border border-blue-100 rounded-2xl p-5 shadow-xs space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={applyStandardization}
                onChange={(e) => setApplyStandardization(e.target.checked)}
                className="mt-1 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <div>
                <p className="text-sm font-bold text-slate-900">
                  4. Apply Formatting &amp; Standardization ({diagnostics.standardizationPreview.stats.totalCellsModified} suggested cell fixes)
                </p>
                <p className="text-xs text-slate-600">
                  Trims extra whitespace, applies Title Case to names/addresses/cities, formats phones to +91 standard, and cleans 6-digit PIN codes.
                </p>
              </div>
            </label>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {cleanedData && (
                <button
                  type="button"
                  onClick={handleUndoSandboxCleaning}
                  className="min-h-[42px] px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>Undo Cleaning</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleRunSandboxCleaning}
                className="min-h-[42px] px-5 py-2 text-xs sm:text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-sky-500 hover:from-blue-700 hover:to-sky-600 rounded-xl shadow-xs inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
              >
                <Check className="w-4 h-4" />
                <span>Run Test Cleaning (1 Mock Credit · 0 Real)</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Step 5 & 6: Before & After Preview + Download Cleaned File */}
      {originalData && cleanedData && sideBySideDiff && (
        <div className="bg-white border border-emerald-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <div className="flex items-center gap-2 text-emerald-700 text-xs font-semibold">
                <Columns2 className="w-4 h-4" />
                <span>5. Before &amp; After Preview · All Modified Cells Highlighted</span>
              </div>
              <h2 className="mt-1 text-base font-bold text-slate-900">
                Original ({originalData.rows.length} rows) vs. Cleaned ({cleanedData.rows.length} rows)
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">{cleanedData.summary}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={exportingFormat !== null}
                onClick={() => void handleDownloadCleaned('xlsx')}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                {exportingFormat === 'xlsx' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                )}
                <span>Download Cleaned Excel (.xlsx)</span>
              </button>
              <button
                type="button"
                disabled={exportingFormat !== null}
                onClick={() => void handleDownloadCleaned('csv')}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-blue-800 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                {exportingFormat === 'csv' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Table2 className="w-3.5 h-3.5" />
                )}
                <span>Download Cleaned CSV (.csv)</span>
              </button>
            </div>
          </div>

          {/* Color Legend */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-200 border border-emerald-500 inline-block" />
              <span>Green = modified cleaned cell ({sideBySideDiff.modifiedCellsCount})</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-amber-100 border border-amber-400 inline-block" />
              <span>Amber = original value changed</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-rose-100 border border-rose-400 inline-block" />
              <span>Rose = removed duplicate row ({sideBySideDiff.removedRowsCount})</span>
            </span>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Before Table */}
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-3.5 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-700">Before (Original File)</span>
                <span className="font-mono tabular-nums text-slate-500">
                  {originalData.rows.length} rows
                </span>
              </div>
              <div className="overflow-x-auto max-h-[340px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="py-2 px-2.5 font-mono w-10">#</th>
                      {originalData.columns.map((col, idx) => (
                        <th key={`sb-${col}-${idx}`} className="py-2 px-2.5 font-semibold whitespace-nowrap">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {originalData.rows.map((row, rIdx) => {
                      const isRemoved = sideBySideDiff.removedBeforeRowIndices.has(rIdx);
                      return (
                        <tr
                          key={rIdx}
                          className={
                            isRemoved
                              ? 'bg-rose-50/90 text-rose-700'
                              : rIdx % 2 === 1
                                ? 'bg-slate-50/50'
                                : 'bg-white'
                          }
                        >
                          <td className="py-1.5 px-2.5 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                            {rIdx + 1}
                            {isRemoved && (
                              <span className="ml-1 text-[10px] font-semibold text-rose-600">
                                DEL
                              </span>
                            )}
                          </td>
                          {originalData.columns.map((col, cIdx) => {
                            const val = row[col] ?? '';
                            const isChangedOrig = sideBySideDiff.changedBeforeCells.has(
                              `${rIdx}::${col}`
                            );
                            const missing = isMissingCellValue(val, true);
                            return (
                              <td
                                key={`sb-${col}-${cIdx}`}
                                className={`py-1.5 px-2.5 whitespace-nowrap max-w-[180px] truncate ${
                                  isRemoved
                                    ? 'line-through text-rose-700'
                                    : isChangedOrig
                                      ? 'bg-amber-100/80 text-amber-950 font-medium'
                                      : missing
                                        ? 'bg-red-50/70 text-red-700 font-mono'
                                        : 'text-slate-600'
                                }`}
                                title={val}
                              >
                                {val || '(blank)'}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* After Table */}
            <div className="border border-emerald-200 rounded-xl overflow-hidden">
              <div className="px-3.5 py-2 bg-emerald-50 border-b border-emerald-200 flex items-center justify-between text-xs">
                <span className="font-semibold text-emerald-900">After (Cleaned File)</span>
                <span className="font-mono tabular-nums text-emerald-700">
                  {cleanedData.rows.length} rows
                </span>
              </div>
              <div className="overflow-x-auto max-h-[340px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-900 text-white">
                    <tr>
                      <th className="py-2 px-2.5 font-mono w-8">#</th>
                      {cleanedData.columns.map((col, idx) => (
                        <th key={`sa-${col}-${idx}`} className="py-2 px-2.5 font-semibold whitespace-nowrap">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {cleanedData.rows.map((row, rIdx) => {
                      const beforeIdx = sideBySideDiff.afterToBeforeIndex.get(rIdx);
                      const origRow =
                        beforeIdx !== undefined ? originalData.rows[beforeIdx] : undefined;
                      return (
                        <tr key={rIdx} className={rIdx % 2 === 1 ? 'bg-slate-50/50' : 'bg-white'}>
                          <td className="py-1.5 px-2.5 font-mono tabular-nums text-slate-400">
                            {rIdx + 1}
                          </td>
                          {cleanedData.columns.map((col, cIdx) => {
                            const val = row[col] ?? '';
                            const changed = sideBySideDiff.changedAfterCells.has(`${rIdx}::${col}`);
                            const prevVal = origRow ? String(origRow[col] ?? '') : '';
                            return (
                              <td
                                key={`sa-${col}-${cIdx}`}
                                className={`py-1.5 px-2.5 whitespace-nowrap max-w-[180px] truncate ${
                                  changed
                                    ? 'bg-emerald-100/85 text-emerald-950 font-semibold ring-1 ring-inset ring-emerald-300/80'
                                    : 'text-slate-800'
                                }`}
                                title={
                                  changed && origRow
                                    ? `Was: ${prevVal || '(empty)'} → Now: ${val || '(empty)'}`
                                    : val
                                }
                              >
                                {val}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Credit Audit Confirmation Footer */}
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-emerald-800 font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                Test complete · Real Credits Before: <strong className="font-mono">{realCredits}</strong> → After:{' '}
                <strong className="font-mono">{realCredits}</strong> (0 deducted) · Mock Credits:{' '}
                <strong className="font-mono">
                  {mockCreditsBefore} → {mockCreditsAfter}
                </strong>
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-slate-500">
              <Download className="w-3.5 h-3.5" />
              <span>Production Firestore untouched</span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
