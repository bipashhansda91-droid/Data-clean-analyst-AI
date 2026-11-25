import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileArchive,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileType2,
  Loader2,
  Share2,
  Table2,
  X,
} from 'lucide-react';
import {
  buildCsvText,
  buildJsonText,
  canShareFileOnDevice,
  downloadExportByFormat,
  generateExportByFormat,
  sanitizeExportPayload,
  shareExportedFile,
  type ExportFormat,
  type ExportPayload,
} from '../services/exportService';

interface ExportPreviewModalProps {
  initialFormat: ExportFormat;
  payload: ExportPayload;
  onClose: () => void;
  onDownloaded: (format: ExportFormat, fileName: string) => void;
}

function columnLetter(index: number): string {
  let n = index;
  let result = '';
  while (n >= 0) {
    result = String.fromCharCode((n % 26) + 65) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}

export function ExportPreviewModal({
  initialFormat,
  payload,
  onClose,
  onDownloaded,
}: ExportPreviewModalProps) {
  const [format, setFormat] = useState<ExportFormat>(initialFormat);
  const [customTitle, setCustomTitle] = useState(payload.title);
  const [includeSummary, setIncludeSummary] = useState(true);
  const [excelSheetTab, setExcelSheetTab] = useState<'data' | 'summary'>('data');
  const [busyFormat, setBusyFormat] = useState<ExportFormat | null>(null);
  const [isSharing, setIsSharing] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const busyRef = useRef(false);

  const effectivePayload: ExportPayload = useMemo(
    () =>
      sanitizeExportPayload({
        ...payload,
        title: customTitle.trim() || payload.title,
        includeSummary,
      }),
    [payload, customTitle, includeSummary]
  );

  const csvPreview = useMemo(
    () => buildCsvText(effectivePayload.columns, effectivePayload.rows),
    [effectivePayload.columns, effectivePayload.rows]
  );

  const jsonPreview = useMemo(
    () => buildJsonText(effectivePayload.columns, effectivePayload.rows),
    [effectivePayload.columns, effectivePayload.rows]
  );

  const supportsNativeShare = useMemo(
    () => canShareFileOnDevice('application/pdf', 'preview.pdf'),
    []
  );

  const handleCopyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      setNotice({ type: 'error', text: 'Clipboard access was blocked by your browser.' });
    }
  };

  const handleDownload = async (targetFormat: ExportFormat) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyFormat(targetFormat);
    setNotice(null);
    try {
      const file = await downloadExportByFormat(targetFormat, effectivePayload);
      setNotice({
        type: 'success',
        text: `Downloaded ${file.fileName} (${effectivePayload.rows.length} rows).`,
      });
      onDownloaded(targetFormat, file.fileName);
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : `Failed to export ${targetFormat.toUpperCase()}.`,
      });
    } finally {
      busyRef.current = false;
      setBusyFormat(null);
    }
  };

  const handleNativeShare = async () => {
    if (busyRef.current || isSharing) return;
    busyRef.current = true;
    setIsSharing(true);
    setNotice(null);
    try {
      const file = await generateExportByFormat(format, effectivePayload);
      const shared = await shareExportedFile(file);
      if (shared) {
        setNotice({ type: 'success', text: `Shared ${file.fileName} via device share sheet.` });
      } else {
        await downloadExportByFormat(format, effectivePayload);
        setNotice({ type: 'success', text: `Downloaded ${file.fileName}.` });
      }
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : 'Unable to share file on this device.',
        });
      }
    } finally {
      busyRef.current = false;
      setIsSharing(false);
    }
  };

  const workflowLabel =
    effectivePayload.mode === 'clean' ? 'AI Data Cleaning' : 'AI Data Entry';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[1px] flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-preview-heading"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="export-preview-heading" className="text-base sm:text-lg font-semibold text-slate-900">
              Preview &amp; Download Cleaned Data
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
              {effectivePayload.rows.length} rows · {effectivePayload.columns.length} columns · Preserves tables, headings &amp; formatting
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export preview"
            className="p-2 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Format Tabs & Document Options */}
        <div className="px-4 sm:px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start overflow-x-auto max-w-full">
            {(
              [
                { id: 'pdf', label: 'PDF Document' },
                { id: 'docx', label: 'Word (DOCX)' },
                { id: 'xlsx', label: 'Excel (XLSX)' },
                { id: 'csv', label: 'CSV File' },
                { id: 'json', label: 'JSON Data' },
                { id: 'zip', label: 'ZIP Bundle' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFormat(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  format === tab.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <input
              type="text"
              aria-label="Export document title"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              maxLength={120}
              placeholder="Document title..."
              className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-blue-600 focus:outline-none sm:w-56"
            />
            {format !== 'csv' && format !== 'json' && (
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={includeSummary}
                  onChange={(e) => setIncludeSummary(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600"
                />
                <span>Include summary &amp; headings</span>
              </label>
            )}
          </div>
        </div>

        {/* Visual Format Preview Viewport */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-slate-100/80">
          {notice && (
            <div
              role={notice.type === 'error' ? 'alert' : 'status'}
              className={`mb-4 p-3 rounded-lg border text-xs sm:text-sm flex items-center justify-between gap-2 ${
                notice.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-700'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              <div className="flex items-center gap-2">
                {notice.type === 'success' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
                <span>{notice.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-xs font-medium underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* PDF & Word DOCX Document Sheet Preview */}
          {(format === 'pdf' || format === 'docx') && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 sm:p-8 max-w-4xl mx-auto">
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-200">
                <div>
                  <h3 className="text-xl sm:text-2xl font-bold text-slate-900">
                    {effectivePayload.title}
                  </h3>
                  <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                    {workflowLabel} · Status: {effectivePayload.status.toUpperCase()} ·{' '}
                    {effectivePayload.rows.length} rows · {effectivePayload.issuesFixedCount} fixes
                  </p>
                </div>
                <span className="text-xs font-mono text-slate-400 whitespace-nowrap shrink-0">
                  {format === 'pdf' ? 'A4 PDF Layout' : 'Word DOCX Layout'}
                </span>
              </div>

              {includeSummary &&
                (effectivePayload.description?.trim() || effectivePayload.summary?.trim()) && (
                  <div className="mt-5 pb-5 border-b border-slate-100">
                    <h4 className="text-xs font-semibold text-slate-900">Summary &amp; Notes</h4>
                    {effectivePayload.description?.trim() && (
                      <p className="mt-1 text-sm text-slate-600">{effectivePayload.description}</p>
                    )}
                    {effectivePayload.summary?.trim() && (
                      <p className="mt-1.5 text-sm text-slate-700 leading-relaxed">
                        {effectivePayload.summary}
                      </p>
                    )}
                  </div>
                )}

              <div className="mt-5">
                <h4 className="text-xs font-semibold text-slate-900 mb-3">
                  Structured Dataset ({effectivePayload.rows.length} rows)
                </h4>
                <div className="overflow-x-auto border border-slate-200 rounded-md">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-900 text-white">
                        {effectivePayload.columns.map((col, colIdx) => (
                          <th
                            key={`${col}-${colIdx}`}
                            className="py-2.5 px-3 font-semibold border-r border-slate-700 last:border-r-0 whitespace-nowrap"
                          >
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {effectivePayload.rows.slice(0, 50).map((row, idx) => (
                        <tr key={idx} className={idx % 2 === 1 ? 'bg-slate-50' : 'bg-white'}>
                          {effectivePayload.columns.map((col, colIdx) => (
                            <td
                              key={`${col}-${colIdx}`}
                              className="py-2 px-3 text-slate-800 border-r border-slate-200 last:border-r-0 align-top"
                            >
                              {row[col] ?? ''}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {effectivePayload.rows.length > 50 && (
                  <p className="mt-2 text-xs text-slate-500 font-mono tabular-nums">
                    Showing first 50 of {effectivePayload.rows.length} rows in preview. All{' '}
                    {effectivePayload.rows.length} rows are included in the downloaded file.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Excel XLSX Workbook Preview */}
          {format === 'xlsx' && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setExcelSheetTab('data')}
                  className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer ${
                    excelSheetTab === 'data'
                      ? 'bg-emerald-700 text-white'
                      : 'text-slate-600 hover:bg-slate-200/70'
                  }`}
                >
                  Sheet 1: Cleaned Data
                </button>
                {includeSummary && (
                  <button
                    type="button"
                    onClick={() => setExcelSheetTab('summary')}
                    className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer ${
                      excelSheetTab === 'summary'
                        ? 'bg-emerald-700 text-white'
                        : 'text-slate-600 hover:bg-slate-200/70'
                    }`}
                  >
                    Sheet 2: Report Summary
                  </button>
                )}
              </div>

              {excelSheetTab === 'data' ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs font-mono">
                    <thead>
                      <tr className="bg-slate-100 border-b border-slate-300 text-slate-500">
                        <th className="py-1.5 px-2.5 border-r border-slate-300 w-10 text-center">
                          #
                        </th>
                        {effectivePayload.columns.map((_, idx) => (
                          <th
                            key={idx}
                            className="py-1.5 px-3 border-r border-slate-300 text-center font-medium"
                          >
                            {columnLetter(idx)}
                          </th>
                        ))}
                      </tr>
                      <tr className="bg-emerald-50 border-b border-slate-300 text-slate-900">
                        <td className="py-2 px-2.5 border-r border-slate-300 text-center text-slate-500">
                          1
                        </td>
                        {effectivePayload.columns.map((col, colIdx) => (
                          <td
                            key={`${col}-${colIdx}`}
                            className="py-2 px-3 border-r border-slate-300 font-semibold whitespace-nowrap"
                          >
                            {col}
                          </td>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {effectivePayload.rows.slice(0, 50).map((row, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          <td className="py-1.5 px-2.5 border-r border-slate-200 text-center text-slate-400 tabular-nums">
                            {idx + 2}
                          </td>
                          {effectivePayload.columns.map((col, colIdx) => (
                            <td
                              key={`${col}-${colIdx}`}
                              className="py-1.5 px-3 border-r border-slate-200 text-slate-800 whitespace-nowrap"
                            >
                              {row[col] ?? ''}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs font-mono">
                    <thead>
                      <tr className="bg-emerald-50 border-b border-slate-300 text-slate-900">
                        <th className="py-2 px-4 border-r border-slate-300 w-44">Field</th>
                        <th className="py-2 px-4">Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {[
                        ['Project Title', effectivePayload.title],
                        ['Workflow', workflowLabel],
                        ['Status', effectivePayload.status],
                        ['Source Rows', String(effectivePayload.rawRowCount)],
                        ['Cleaned Rows', String(effectivePayload.rows.length)],
                        ['Issues Fixed', String(effectivePayload.issuesFixedCount)],
                        ['Description', effectivePayload.description || '—'],
                        ['AI Summary', effectivePayload.summary || '—'],
                      ].map(([k, v]) => (
                        <tr key={k}>
                          <td className="py-2 px-4 border-r border-slate-200 font-semibold text-slate-700">
                            {k}
                          </td>
                          <td className="py-2 px-4 text-slate-800 whitespace-pre-wrap">{v}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Raw CSV Preview */}
          {format === 'csv' && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-600">UTF-8 CSV Output</span>
                <button
                  type="button"
                  onClick={() => void handleCopyText(csvPreview)}
                  className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedCode ? 'Copied' : 'Copy CSV'}</span>
                </button>
              </div>
              <div className="p-4 overflow-x-auto">
                <pre className="font-mono text-xs leading-relaxed text-slate-800 whitespace-pre">
                  {csvPreview}
                </pre>
              </div>
            </div>
          )}

          {/* Raw JSON Preview */}
          {format === 'json' && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-600">Formatted JSON Array ({effectivePayload.rows.length} objects)</span>
                <button
                  type="button"
                  onClick={() => void handleCopyText(jsonPreview)}
                  className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedCode ? 'Copied' : 'Copy JSON'}</span>
                </button>
              </div>
              <div className="p-4 overflow-x-auto">
                <pre className="font-mono text-xs leading-relaxed text-slate-800 whitespace-pre">
                  {jsonPreview}
                </pre>
              </div>
            </div>
          )}

          {/* ZIP Bundle Contents Preview */}
          {format === 'zip' && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 sm:p-6 max-w-3xl mx-auto space-y-4">
              <div className="flex items-start gap-3 pb-4 border-b border-slate-200">
                <div className="w-10 h-10 rounded-lg bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
                  <FileArchive className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    Complete Cleaned Export Bundle (.zip)
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Packages all 5 cleaned formats plus a cleaning summary report into one downloadable archive. Original uploaded files remain untouched.
                  </p>
                </div>
              </div>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
                {[
                  {
                    name: `${(effectivePayload.title || 'dataclean-export').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'dataclean-export'}-cleaned.pdf`,
                    desc: 'Formatted A4 PDF report with headings, summary & structured table',
                  },
                  {
                    name: `${(effectivePayload.title || 'dataclean-export').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'dataclean-export'}-cleaned.docx`,
                    desc: 'Editable Microsoft Word document preserving layout and tables',
                  },
                  {
                    name: `${(effectivePayload.title || 'dataclean-export').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'dataclean-export'}-cleaned.xlsx`,
                    desc: 'Excel workbook with Cleaned Data & Report Summary worksheets',
                  },
                  {
                    name: `${(effectivePayload.title || 'dataclean-export').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'dataclean-export'}-cleaned.csv`,
                    desc: 'UTF-8 CSV file with Excel-compatible BOM',
                  },
                  {
                    name: `${(effectivePayload.title || 'dataclean-export').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'dataclean-export'}-cleaned.json`,
                    desc: 'Pretty-printed UTF-8 JSON array of cleaned records',
                  },
                  {
                    name: 'cleaning-summary.txt',
                    desc: 'Plain-text summary of row counts, columns, and applied fixes',
                  },
                ].map((entry) => (
                  <div key={entry.name} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                    <span className="font-mono font-semibold text-slate-900">{entry.name}</span>
                    <span className="text-slate-500">{entry.desc}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer: Separate Dedicated Download Buttons for Each Format + Mobile Share */}
        <div className="px-4 sm:px-6 py-3 sm:py-4 border-t border-slate-200 bg-white flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          {/* Mobile Primary CTA for Currently Previewed Format */}
          <button
            type="button"
            disabled={busyFormat !== null || isSharing}
            onClick={() => void handleDownload(format)}
            className="sm:hidden w-full min-h-[44px] px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-50 cursor-pointer"
          >
            {busyFormat === format ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            <span>Download {format.toUpperCase()} File</span>
          </button>

          <div className="grid grid-cols-3 sm:flex sm:flex-wrap items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              disabled={busyFormat !== null || isSharing}
              onClick={() => void handleDownload('pdf')}
              className="min-h-[40px] sm:min-h-[42px] px-2.5 sm:px-3.5 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              {busyFormat === 'pdf' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileText className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="sm:hidden">PDF</span>
              <span className="hidden sm:inline">Download PDF</span>
            </button>

            <button
              type="button"
              disabled={busyFormat !== null || isSharing}
              onClick={() => void handleDownload('docx')}
              className="min-h-[40px] sm:min-h-[42px] px-2.5 sm:px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              {busyFormat === 'docx' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileType2 className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="sm:hidden">Word</span>
              <span className="hidden sm:inline">Download Word (.docx)</span>
            </button>

            <button
              type="button"
              disabled={busyFormat !== null || isSharing}
              onClick={() => void handleDownload('xlsx')}
              className="min-h-[40px] sm:min-h-[42px] px-2.5 sm:px-3.5 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              {busyFormat === 'xlsx' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="sm:hidden">Excel</span>
              <span className="hidden sm:inline">Download Excel (.xlsx)</span>
            </button>

            <button
              type="button"
              disabled={busyFormat !== null || isSharing}
              onClick={() => void handleDownload('csv')}
              className="min-h-[40px] sm:min-h-[42px] px-2.5 sm:px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              {busyFormat === 'csv' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Table2 className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="sm:hidden">CSV</span>
              <span className="hidden sm:inline">Download CSV</span>
            </button>

            <button
              type="button"
              disabled={busyFormat !== null || isSharing}
              onClick={() => void handleDownload('json')}
              className="min-h-[40px] sm:min-h-[42px] px-2.5 sm:px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              {busyFormat === 'json' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileJson className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="sm:hidden">JSON</span>
              <span className="hidden sm:inline">Download JSON</span>
            </button>

            <button
              type="button"
              disabled={busyFormat !== null || isSharing}
              onClick={() => void handleDownload('zip')}
              className="min-h-[40px] sm:min-h-[42px] px-2.5 sm:px-3.5 py-2 text-xs font-medium text-white bg-amber-700 hover:bg-amber-800 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              {busyFormat === 'zip' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileArchive className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="sm:hidden">ZIP</span>
              <span className="hidden sm:inline">Download ZIP</span>
            </button>
          </div>

          <div className="flex items-center justify-end gap-2">
            {supportsNativeShare && (
              <button
                type="button"
                disabled={isSharing || busyFormat !== null}
                onClick={() => void handleNativeShare()}
                className="min-h-[40px] sm:min-h-[42px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
              >
                {isSharing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Share2 className="w-3.5 h-3.5" />
                )}
                <span>Share {format.toUpperCase()}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] sm:min-h-[42px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
