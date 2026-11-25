import React, { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import {
  CheckCircle2,
  Download,
  Eye,
  FileArchive,
  FileSpreadsheet,
  FileText,
  FileType2,
  Loader2,
  Lock,
  Table2,
} from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { formatFileSize } from '../services/fileService';
import {
  downloadExportByFormat,
  type ExportFormat,
  type ExportPayload,
} from '../services/exportService';
import { ExportPreviewModal } from './ExportPreviewModal';
import type { DataProject, ProjectFile } from '../types';

interface ExportCenterViewProps {
  projects: DataProject[];
  onOpenProject: (projectId: string) => void;
  onCreateProject: () => void;
}

interface DownloadConfirmation {
  id: string;
  projectName: string;
  fileName: string;
  format: ExportFormat;
  rowCount: number;
  time: string;
}

export function ExportCenterView({
  projects,
  onOpenProject,
  onCreateProject,
}: ExportCenterViewProps) {
  const exportableProjects = useMemo(
    () => projects.filter((p) => (p.cleanedRows?.length || 0) > 0 && (p.columns?.length || 0) > 0),
    [projects]
  );

  const [selectedProjectId, setSelectedProjectId] = useState<string>(
    () => exportableProjects[0]?.id || ''
  );
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [previewState, setPreviewState] = useState<{
    project: DataProject;
    format: ExportFormat;
  } | null>(null);
  const [confirmations, setConfirmations] = useState<DownloadConfirmation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [originalFiles, setOriginalFiles] = useState<ProjectFile[]>([]);
  const [expandedFileId, setExpandedFileId] = useState<string | null>(null);

  const activeProject =
    exportableProjects.find((p) => p.id === selectedProjectId) || exportableProjects[0] || null;

  useEffect(() => {
    if (!activeProject || !auth.currentUser) {
      setOriginalFiles([]);
      setExpandedFileId(null);
      return;
    }

    const filesQuery = query(
      collection(db, 'projects', activeProject.id, 'files'),
      where('ownerId', '==', activeProject.ownerId)
    );
    const unsub = onSnapshot(
      filesQuery,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as ProjectFile);
        list.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
        setOriginalFiles(list);
      },
      (err) => {
        if (!auth.currentUser) return;
        try {
          handleFirestoreError(err, OperationType.LIST, `projects/${activeProject.id}/files`);
        } catch {
          setOriginalFiles([]);
        }
      }
    );

    return () => unsub();
  }, [activeProject]);

  const buildPayload = (proj: DataProject): ExportPayload => ({
    title: proj.name,
    description: proj.description,
    mode: proj.mode,
    status: proj.status,
    summary: proj.cleaningSummary,
    columns: proj.columns || [],
    rows: proj.cleanedRows || [],
    rawRowCount: proj.rawRowCount || proj.cleanedRows?.length || 0,
    issuesFixedCount: proj.issuesFixedCount || 0,
    includeSummary: true,
  });

  const handleDownload = async (proj: DataProject, format: ExportFormat) => {
    const key = `${proj.id}-${format}`;
    if (downloadingKey) return;
    setDownloadingKey(key);
    setError(null);
    try {
      const result = await downloadExportByFormat(format, buildPayload(proj));
      setConfirmations((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          projectName: proj.name,
          fileName: result.fileName,
          format,
          rowCount: proj.cleanedRows.length,
          time: new Date().toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
          }),
        },
        ...prev.slice(0, 7),
      ]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Unable to export ${format.toUpperCase()} right now.`
      );
    } finally {
      setDownloadingKey(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Export Center</h1>
          <p className="mt-1 text-sm text-slate-600">
            Download cleaned Excel spreadsheets, CSV datasets, PDF reports, Word documents, JSON, or ZIP bundles. Original uploaded files always remain preserved read-only.
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-800 bg-indigo-50 border border-indigo-100 px-3 py-2 rounded-xl self-start sm:self-auto">
          <Lock className="w-3.5 h-3.5 text-indigo-600" />
          <span>Original Files Preserved</span>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700 flex items-center justify-between gap-3"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-xs font-medium underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Latest Download Confirmation Banner */}
      {confirmations.length > 0 && (
        <div
          role="status"
          className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            <div className="text-sm text-emerald-900">
              <p className="font-semibold">
                Download Confirmed: {confirmations[0].fileName}
              </p>
              <p className="text-xs text-emerald-800 mt-0.5 tabular-nums">
                Exported {confirmations[0].rowCount} cleaned rows from &ldquo;{confirmations[0].projectName}&rdquo; as{' '}
                {confirmations[0].format.toUpperCase()} at {confirmations[0].time}.
              </p>
            </div>
          </div>
        </div>
      )}

      {exportableProjects.length === 0 ? (
        <div className="bg-white border border-blue-100 rounded-2xl p-10 text-center space-y-3 shadow-xs">
          <Download className="w-9 h-9 text-blue-500 mx-auto" />
          <h2 className="text-base font-bold text-slate-900">No cleaned datasets ready to export</h2>
          <p className="text-sm text-slate-500 max-w-md mx-auto">
            Upload a file and run Smart Data Cleaning or AI Data Entry inside any project to unlock instant Excel, CSV, and PDF exports here.
          </p>
          <button
            type="button"
            onClick={onCreateProject}
            className="mt-2 min-h-[42px] px-4 py-2 text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 rounded-xl shadow-xs cursor-pointer"
          >
            Upload File &amp; Start Project
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Project Picker List */}
          <div className="lg:col-span-5 bg-white border border-indigo-100 rounded-2xl overflow-hidden shadow-xs">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">Ready Projects</h2>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {exportableProjects.length} available
              </span>
            </div>
            <div className="divide-y divide-slate-100 max-h-[460px] overflow-y-auto">
              {exportableProjects.map((proj) => {
                const isSelected = activeProject?.id === proj.id;
                return (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() => setSelectedProjectId(proj.id)}
                    className={`w-full text-left px-5 py-3.5 transition-colors cursor-pointer ${
                      isSelected ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-slate-900 truncate">{proj.name}</p>
                      <span
                        className={`text-xs font-medium capitalize shrink-0 ${
                          proj.status === 'completed'
                            ? 'text-emerald-700'
                            : proj.status === 'archived'
                              ? 'text-slate-500'
                              : 'text-blue-700'
                        }`}
                      >
                        {proj.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                      {proj.cleanedRows.length} rows · {proj.columns.length} columns ·{' '}
                      {proj.issuesFixedCount} fixes
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Active Project Export Actions & Preview */}
          {activeProject && (
            <div className="lg:col-span-7 bg-white border border-indigo-100 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b border-slate-100">
                <div className="min-w-0">
                  <h2 className="text-lg font-bold text-slate-900 truncate">
                    {activeProject.name}
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                    {activeProject.cleanedRows.length} cleaned rows · {activeProject.columns.length}{' '}
                    columns · {activeProject.issuesFixedCount} fixes applied
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenProject(activeProject.id)}
                  className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap cursor-pointer"
                >
                  Open Workspace →
                </button>
              </div>

              {/* Primary Export Format Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {(
                  [
                    {
                      format: 'xlsx' as const,
                      title: 'Excel (.xlsx)',
                      desc: 'Formatted workbook with auto-sized columns',
                      icon: FileSpreadsheet,
                      accent: 'text-emerald-700 bg-emerald-50 border-emerald-200 hover:bg-emerald-100',
                    },
                    {
                      format: 'csv' as const,
                      title: 'CSV (.csv)',
                      desc: 'UTF-8 spreadsheet compatible with any tool',
                      icon: Table2,
                      accent: 'text-blue-700 bg-blue-50 border-blue-200 hover:bg-blue-100',
                    },
                    {
                      format: 'pdf' as const,
                      title: 'PDF Report (.pdf)',
                      desc: 'Clean printable report with data summary',
                      icon: FileText,
                      accent: 'text-rose-700 bg-rose-50 border-rose-200 hover:bg-rose-100',
                    },
                  ] as const
                ).map((opt) => {
                  const Icon = opt.icon;
                  const isBusy = downloadingKey === `${activeProject.id}-${opt.format}`;
                  return (
                    <button
                      key={opt.format}
                      type="button"
                      disabled={Boolean(downloadingKey)}
                      onClick={() => void handleDownload(activeProject, opt.format)}
                      className={`p-4 rounded-xl border text-left transition-colors disabled:opacity-50 cursor-pointer ${opt.accent}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        {isBusy ? (
                          <Loader2 className="w-5 h-5 animate-spin" />
                        ) : (
                          <Icon className="w-5 h-5" />
                        )}
                        <Download className="w-4 h-4 opacity-70" />
                      </div>
                      <p className="mt-3 text-sm font-bold text-slate-900">{opt.title}</p>
                      <p className="mt-1 text-xs text-slate-600 leading-snug">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>

              {/* Additional Formats + Preview */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { format: 'docx' as const, label: 'Word (.docx)', icon: FileType2 },
                      { format: 'json' as const, label: 'JSON', icon: FileText },
                      { format: 'zip' as const, label: 'ZIP Bundle', icon: FileArchive },
                    ] as const
                  ).map((extra) => {
                    const Icon = extra.icon;
                    const isBusy = downloadingKey === `${activeProject.id}-${extra.format}`;
                    return (
                      <button
                        key={extra.format}
                        type="button"
                        disabled={Boolean(downloadingKey)}
                        onClick={() => void handleDownload(activeProject, extra.format)}
                        className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Icon className="w-3.5 h-3.5" />
                        )}
                        <span>{extra.label}</span>
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => setPreviewState({ project: activeProject, format: 'pdf' })}
                  className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Full Export Preview</span>
                </button>
              </div>

              {/* Quick Table Preview (First 4 Rows) */}
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-600">
                  Data Snapshot (First {Math.min(4, activeProject.cleanedRows.length)} of{' '}
                  {activeProject.cleanedRows.length} rows)
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-slate-500">
                        {activeProject.columns.slice(0, 5).map((col) => (
                          <th key={col} className="py-2 px-3 whitespace-nowrap">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeProject.cleanedRows.slice(0, 4).map((row, idx) => (
                        <tr key={idx}>
                          {activeProject.columns.slice(0, 5).map((col) => (
                            <td
                              key={`${idx}-${col}`}
                              className="py-2 px-3 text-slate-800 whitespace-nowrap max-w-[160px] truncate"
                            >
                              {row[col] || '—'}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              {/* Preserved Original Uploaded Files (Read-Only) */}
              <div className="border border-blue-100 rounded-xl overflow-hidden bg-blue-50/20">
                <div className="px-3.5 py-2.5 bg-blue-50/70 border-b border-blue-100 flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-blue-900 inline-flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-blue-600" />
                    <span>Preserved Original Uploaded Files</span>
                  </span>
                  <span className="font-mono tabular-nums text-blue-700">
                    {originalFiles.length} {originalFiles.length === 1 ? 'file' : 'files'}
                  </span>
                </div>
                {originalFiles.length === 0 ? (
                  <p className="px-3.5 py-3 text-xs text-slate-500">
                    No raw file attachments stored on this project (dataset entered via text or sample). Any uploaded files are always preserved read-only here.
                  </p>
                ) : (
                  <div className="divide-y divide-blue-100/80 bg-white">
                    {originalFiles.map((file) => {
                      const isExpanded = expandedFileId === file.id;
                      return (
                        <div key={file.id} className="px-3.5 py-2.5 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-slate-900 truncate">
                                {file.fileName}
                              </p>
                              <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                                {file.fileType.toUpperCase()} · {formatFileSize(file.fileSize)} ·{' '}
                                {file.extractedRowCount} rows · Read-Only Original
                              </p>
                            </div>
                            {file.extractedText && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedFileId(isExpanded ? null : file.id)
                                }
                                className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                {isExpanded ? 'Hide Original' : 'Preview Original'}
                              </button>
                            )}
                          </div>
                          {isExpanded && file.extractedText && (
                            <pre className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] font-mono text-slate-700 max-h-36 overflow-auto whitespace-pre-wrap">
                              {file.extractedText.slice(0, 1800)}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {previewState && (
        <ExportPreviewModal
          payload={buildPayload(previewState.project)}
          initialFormat={previewState.format}
          onClose={() => setPreviewState(null)}
          onDownloaded={(format, fileName) => {
            setConfirmations((prev) => [
              {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                projectName: previewState.project.name,
                fileName,
                format,
                rowCount: previewState.project.cleanedRows.length,
                time: new Date().toLocaleTimeString('en-US', {
                  hour: '2-digit',
                  minute: '2-digit',
                }),
              },
              ...prev.slice(0, 7),
            ]);
          }}
        />
      )}
    </div>
  );
}
