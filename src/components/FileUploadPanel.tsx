import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  File as FileIcon,
  FileArchive,
  FileJson,
  FileSpreadsheet,
  FileText,
  Lock,
  MapPin,
  RotateCcw,
  Sparkles,
  Trash2,
  UploadCloud,
  Wand2,
  X,
} from 'lucide-react';
import {
  formatFileSize,
  uploadAndParseFile,
  validateUploadFile,
} from '../services/fileService';
import {
  deleteProjectFileRecord,
  saveProjectFileRecord,
} from '../services/firestoreService';
import { isRetryableApiError } from '../utils/apiError';
import { isMissingCellValue, parseTabularTextPreview } from '../utils/dataQuality';
import type { ParsedFileResponse, ProjectFile } from '../types';

interface FileUploadPanelProps {
  projectId: string;
  ownerId: string;
  isArchived: boolean;
  files: ProjectFile[];
  isCleaning: boolean;
  onFileExtracted: (parsed: ParsedFileResponse, fileId: string) => Promise<void> | void;
  onCleanFile: (file: ProjectFile) => Promise<void> | void;
  onLoadFileToEditor: (file: ProjectFile) => void;
  onSelectForCustomInstructions?: (file: ProjectFile) => void;
  onCreateCityPinColumns?: (file: ProjectFile) => void;
}

const ACCEPT_ATTR =
  '.pdf,.doc,.docx,.txt,.csv,.xlsx,.xls,.json,.zip,application/pdf,text/plain,text/csv,application/json,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/zip,application/x-zip-compressed';

function formatShortDate(ts: ProjectFile['createdAt']): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  return ts.toDate().toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getFileIcon(type: ProjectFile['fileType']) {
  if (type === 'csv' || type === 'xlsx') {
    return <FileSpreadsheet className="w-4 h-4 text-emerald-700 shrink-0" />;
  }
  if (type === 'json') {
    return <FileJson className="w-4 h-4 text-indigo-600 shrink-0" />;
  }
  if (type === 'pdf') {
    return <FileText className="w-4 h-4 text-red-600 shrink-0" />;
  }
  if (type === 'doc' || type === 'docx') {
    return <FileText className="w-4 h-4 text-blue-700 shrink-0" />;
  }
  if (type === 'zip') {
    return <FileArchive className="w-4 h-4 text-amber-700 shrink-0" />;
  }
  return <FileIcon className="w-4 h-4 text-slate-600 shrink-0" />;
}

export function FileUploadPanel({
  projectId,
  ownerId,
  isArchived,
  files,
  isCleaning,
  onFileExtracted,
  onCleanFile,
  onLoadFileToEditor,
  onSelectForCustomInstructions,
  onCreateCityPinColumns,
}: FileUploadPanelProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadStage, setUploadStage] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadErrorRetryable, setUploadErrorRetryable] = useState(false);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<ProjectFile | null>(null);
  const [previewTab, setPreviewTab] = useState<'table' | 'text' | 'document'>('table');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Keep transient local object URLs for in-session PDF visual preview (private to user's browser)
  const localObjectUrlsRef = useRef<Record<string, string>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadInFlightRef = useRef(false);
  const lastFailedFileRef = useRef<File | null>(null);

  useEffect(() => {
    const urls = localObjectUrlsRef.current;
    return () => {
      Object.values(urls).forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  const handleSelectedFile = async (file: File | undefined) => {
    if (!file || isArchived || uploadInFlightRef.current) return;

    setUploadError(null);
    setUploadErrorRetryable(false);
    setUploadSuccess(null);

    const validationError = validateUploadFile(file);
    if (validationError) {
      setUploadError(validationError);
      return;
    }

    uploadInFlightRef.current = true;
    setUploadProgress(5);
    setUploadStage(`Validating ${file.name}...`);

    try {
      const parsed = await uploadAndParseFile(file, (pct, stage) => {
        setUploadProgress(pct);
        setUploadStage(stage);
      });

      setUploadStage('Saving private file record to project...');
      const fileId = await saveProjectFileRecord(projectId, ownerId, parsed, 'uploaded');

      if (parsed.fileType === 'pdf') {
        localObjectUrlsRef.current[fileId] = URL.createObjectURL(file);
      }

      lastFailedFileRef.current = null;
      await onFileExtracted(parsed, fileId);
      setUploadSuccess(
        `${parsed.fileName} (${formatFileSize(parsed.fileSize)}) uploaded — Clean, Analyst, and Data Entry results are displayed below.`
      );
    } catch (err) {
      const retryable = isRetryableApiError(err);
      lastFailedFileRef.current = retryable ? file : null;
      setUploadErrorRetryable(retryable);
      setUploadError(
        err instanceof Error ? err.message : 'Unable to upload and process this file.'
      );
    } finally {
      uploadInFlightRef.current = false;
      setTimeout(() => {
        setUploadProgress(null);
        setUploadStage('');
      }, 450);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (isArchived || uploadProgress !== null) return;
    const dropped = e.dataTransfer.files?.[0];
    void handleSelectedFile(dropped);
  };

  const handleDelete = async (file: ProjectFile) => {
    if (deletingId) return;
    setDeletingId(file.id);
    setUploadError(null);
    try {
      await deleteProjectFileRecord(projectId, file.id);
      if (localObjectUrlsRef.current[file.id]) {
        URL.revokeObjectURL(localObjectUrlsRef.current[file.id]);
        delete localObjectUrlsRef.current[file.id];
      }
      if (previewFile?.id === file.id) {
        setPreviewFile(null);
      }
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Could not delete the file record.'
      );
    } finally {
      setDeletingId(null);
    }
  };

  const activePdfUrl = previewFile ? localObjectUrlsRef.current[previewFile.id] : undefined;
  const previewTable = previewFile?.extractedText
    ? parseTabularTextPreview(previewFile.extractedText)
    : { columns: [], rows: [] };
  const hasPreviewTable = previewTable.columns.length > 0 && previewTable.rows.length > 0;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Project File Uploads & Document Extraction
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Supports PDF, DOC, DOCX, XLSX, CSV, JSON, TXT, and ZIP archives up to 10 MB · Original files are never modified
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 text-xs text-slate-500 shrink-0">
          <Lock className="w-3.5 h-3.5 text-slate-400" />
          <span>Private &amp; Read-Only Originals</span>
        </div>
      </div>

      {/* Drag & Drop Zone + File Picker */}
      {!isArchived && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (uploadProgress === null) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`rounded-xl border-2 border-dashed p-5 sm:p-6 transition-colors text-center ${
            isDragging
              ? 'border-blue-600 bg-blue-50/60'
              : 'border-slate-300 bg-slate-50/70 hover:bg-slate-50'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPT_ATTR}
            onChange={(e) => {
              const selected = e.target.files?.[0];
              void handleSelectedFile(selected);
              e.target.value = '';
            }}
            className="hidden"
          />

          <div className="flex flex-col items-center">
            <div className="w-10 h-10 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-blue-600">
              <UploadCloud className="w-5 h-5" />
            </div>
            <p className="mt-3 text-sm font-medium text-slate-900">
              Drag and drop a document here, or choose from your device
            </p>
            <p className="mt-1 text-xs text-slate-500">
              PDF · Word (DOC, DOCX) · Excel (XLSX, XLS) · CSV · JSON · TXT · ZIP Archive · Max 10 MB
            </p>
            <button
              type="button"
              disabled={uploadProgress !== null}
              onClick={() => fileInputRef.current?.click()}
              className="mt-4 min-h-[42px] px-4 py-2 text-xs sm:text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              {uploadProgress !== null ? 'Uploading & Extracting...' : 'Choose File'}
            </button>
          </div>

          {/* Live Upload & Extraction Progress Bar */}
          {uploadProgress !== null && (
            <div className="mt-5 max-w-md mx-auto text-left">
              <div className="flex items-center justify-between text-xs text-slate-600 mb-1.5">
                <span className="truncate pr-2">{uploadStage}</span>
                <span className="font-mono tabular-nums font-semibold text-slate-900">
                  {uploadProgress}%
                </span>
              </div>
              <div className="h-2 w-full bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-all duration-200"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {uploadError && (
        <div
          role="alert"
          className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex flex-wrap items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 flex-1 min-w-[200px]">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{uploadError}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {uploadErrorRetryable && lastFailedFileRef.current && (
              <button
                type="button"
                disabled={uploadProgress !== null}
                onClick={() => void handleSelectedFile(lastFailedFileRef.current || undefined)}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Retry Now</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setUploadError(null);
                setUploadErrorRetryable(false);
              }}
              className="text-xs font-medium underline shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {uploadSuccess && (
        <div
          role="status"
          className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800 flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{uploadSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setUploadSuccess(null)}
            className="text-xs font-medium underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Uploaded Files List */}
      {files.length > 0 && (
        <div className="border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs font-medium text-slate-600">
            <span>Attached Project Files</span>
            <span className="font-mono tabular-nums">
              {files.length} {files.length === 1 ? 'file' : 'files'}
            </span>
          </div>

          <div className="divide-y divide-slate-100">
            {files.map((file) => (
              <div
                key={file.id}
                className="px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3 hover:bg-slate-50/70"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="mt-0.5">{getFileIcon(file.fileType)}</div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{file.fileName}</p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono uppercase">{file.fileType}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatFileSize(file.fileSize)}</span>
                      {file.extractedRowCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {file.extractedRowCount} rows
                          </span>
                        </>
                      )}
                      {file.sheetNames.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {file.sheetNames.length}{' '}
                            {file.fileType === 'zip'
                              ? file.sheetNames.length === 1
                                ? 'inner file'
                                : 'inner files'
                              : file.sheetNames.length === 1
                                ? 'sheet'
                                : 'sheets'}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          file.status === 'cleaned'
                            ? 'text-emerald-700 font-medium'
                            : 'text-blue-700 font-medium'
                        }
                      >
                        {file.status === 'cleaned' ? 'AI Cleaned' : 'Extracted'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatShortDate(file.createdAt)}</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0 pl-7 md:pl-0">
                  <button
                    type="button"
                    onClick={() => {
                      const parsed = file.extractedText
                        ? parseTabularTextPreview(file.extractedText)
                        : { columns: [], rows: [] };
                      setPreviewFile(file);
                      setPreviewTab(
                        parsed.columns.length > 0 && parsed.rows.length > 0 ? 'table' : 'text'
                      );
                    }}
                    className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Preview</span>
                  </button>
                  {!isArchived && (
                    <>
                      {onCreateCityPinColumns && (
                        <button
                          type="button"
                          disabled={isCleaning}
                          onClick={() => onCreateCityPinColumns(file)}
                          className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                        >
                          <MapPin className="w-3.5 h-3.5" />
                          <span>City &amp; PIN Columns</span>
                        </button>
                      )}
                      {onSelectForCustomInstructions && (
                        <button
                          type="button"
                          disabled={isCleaning}
                          onClick={() => onSelectForCustomInstructions(file)}
                          className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                          <span>Custom Rules</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onLoadFileToEditor(file)}
                        className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
                      >
                        Load Text
                      </button>
                      <button
                        type="button"
                        disabled={isCleaning}
                        onClick={() => void onCleanFile(file)}
                        className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>AI Clean</span>
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(deletingId)}
                        onClick={() => void handleDelete(file)}
                        aria-label={`Remove ${file.fileName}`}
                        className="min-h-[38px] min-w-[38px] p-2 text-slate-400 hover:text-red-600 rounded-lg hover:bg-red-50 transition-colors inline-flex items-center justify-center disabled:opacity-40 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* File Preview Modal */}
      {previewFile && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="file-preview-title"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-3xl w-full max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h3
                  id="file-preview-title"
                  className="text-base font-semibold text-slate-900 truncate"
                >
                  {previewFile.fileName}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                  {previewFile.fileType.toUpperCase()} · {formatFileSize(previewFile.fileSize)}
                  {previewFile.extractedRowCount > 0
                    ? ` · ${previewFile.extractedRowCount} rows`
                    : ''}
                  {previewFile.sheetNames.length > 0
                    ? ` · Sheets: ${previewFile.sheetNames.join(', ')}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewFile(null)}
                aria-label="Close file preview"
                className="p-2 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {(hasPreviewTable || activePdfUrl) && (
              <div className="px-6 pt-3 border-b border-slate-100 bg-slate-50/70">
                <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg mb-3">
                  {hasPreviewTable && (
                    <button
                      type="button"
                      onClick={() => setPreviewTab('table')}
                      className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer ${
                        previewTab === 'table'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Table Preview ({previewTable.rows.length} rows)
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setPreviewTab('text')}
                    className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer ${
                      previewTab === 'text'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Extracted Text &amp; CSV
                  </button>
                  {activePdfUrl && (
                    <button
                      type="button"
                      onClick={() => setPreviewTab('document')}
                      className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer ${
                        previewTab === 'document'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Original PDF Preview
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-slate-50">
              {previewTab === 'table' && hasPreviewTable ? (
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="overflow-x-auto max-h-[52vh]">
                    <table className="min-w-full text-left text-xs border-collapse">
                      <thead className="bg-slate-100 sticky top-0 z-10 border-b border-slate-200">
                        <tr>
                          <th className="px-3 py-2 font-mono text-[11px] font-semibold text-slate-500 border-r border-slate-200 w-10">
                            #
                          </th>
                          {previewTable.columns.map((col) => (
                            <th
                              key={col}
                              className="px-3 py-2 font-semibold text-slate-800 whitespace-nowrap border-r border-slate-200 last:border-r-0"
                            >
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {previewTable.rows.slice(0, 100).map((row, idx) => (
                          <tr key={idx} className="hover:bg-blue-50/40">
                            <td className="px-3 py-1.5 font-mono text-[11px] text-slate-400 border-r border-slate-100">
                              {idx + 1}
                            </td>
                            {previewTable.columns.map((col) => {
                              const val = row[col] ?? '';
                              const missing = isMissingCellValue(val, true);
                              return (
                                <td
                                  key={col}
                                  className={`px-3 py-1.5 whitespace-nowrap border-r border-slate-100 last:border-r-0 ${
                                    missing
                                      ? 'bg-amber-50/70 text-amber-800 italic'
                                      : 'text-slate-700'
                                  }`}
                                >
                                  {val || 'Missing'}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : previewTab === 'document' && activePdfUrl ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg bg-white border border-slate-200 text-xs text-slate-600">
                    <span>
                      On some Android mobile browsers, inline PDF frames may not render. You can download the original PDF or view Extracted Text.
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <a
                        href={activePdfUrl}
                        download={previewFile.fileName}
                        className="px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md whitespace-nowrap"
                      >
                        Save Original PDF
                      </a>
                      <button
                        type="button"
                        onClick={() => setPreviewTab('text')}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap cursor-pointer"
                      >
                        View Extracted Text
                      </button>
                    </div>
                  </div>
                  <iframe
                    src={activePdfUrl}
                    title={`PDF preview of ${previewFile.fileName}`}
                    className="w-full h-[50vh] rounded-lg border border-slate-200 bg-white"
                  />
                </div>
              ) : (
                <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-slate-800 bg-white border border-slate-200 rounded-lg p-4">
                  {previewFile.extractedText || 'No readable text preview was stored for this file.'}
                </pre>
              )}
            </div>

            <div className="px-6 py-3.5 border-t border-slate-200 bg-white flex flex-wrap items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setPreviewFile(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Close
              </button>
              {!isArchived && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      onLoadFileToEditor(previewFile);
                      setPreviewFile(null);
                    }}
                    className="px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                  >
                    Load into Workspace
                  </button>
                  <button
                    type="button"
                    disabled={isCleaning}
                    onClick={() => {
                      const target = previewFile;
                      setPreviewFile(null);
                      void onCleanFile(target);
                    }}
                    className="px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Run AI Cleaning</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
