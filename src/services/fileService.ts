import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { auth } from '../firebase';
import { BLUEPRINT_LIMITS, type ParsedFileResponse } from '../types';
import {
  ApiRequestError,
  computeClientRetryDelayMs,
  parseRetryAfterHeaderSeconds,
} from '../utils/apiError';
import { categorizeHttpError, interceptHttpError } from '../api/client';
import { triggerCrossPlatformDownload } from './exportService';

const activeFileUploads = new Set<string>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function validateUploadFile(file: File): string | null {
  if (!file) return 'Please select a file to upload.';
  if (file.size === 0) return `"${file.name}" is empty (0 bytes). Please choose a valid file.`;
  if (file.size > BLUEPRINT_LIMITS.MAX_FILE_SIZE_BYTES) {
    return `"${file.name}" is ${formatFileSize(file.size)}, which exceeds the 10 MB maximum limit.`;
  }

  const lower = file.name.toLowerCase();
  const hasAllowedExt = BLUEPRINT_LIMITS.ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
  if (!hasAllowedExt) {
    return `"${file.name}" is not a supported file format. Allowed formats: PDF, DOC, DOCX, TXT, CSV, XLSX, XLS, JSON, ZIP.`;
  }

  return null;
}

const UTF8_ENCODER = new TextEncoder();

function truncateUtf8Bytes(value: string, maxBytes: number): string {
  const str = String(value ?? '');
  if (UTF8_ENCODER.encode(str).length <= maxBytes) {
    return str;
  }
  let low = 0;
  let high = str.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (UTF8_ENCODER.encode(str.slice(0, mid)).length <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return str.slice(0, low);
}

function replaceMissingInText(value: string): string {
  return value.replace(/\[MISSING\]/gi, 'NA').replace(/\bMISSING\b/g, 'NA');
}

function replaceMissingInCell(value: string): string {
  const trimmed = value.trim();
  if (/^\[?missing\]?$/i.test(trimmed)) {
    return 'NA';
  }
  return replaceMissingInText(value);
}

function formatLocalCellValue(cell: unknown): string {
  if (cell === null || cell === undefined) return '';
  if (cell instanceof Date && !Number.isNaN(cell.getTime())) {
    const y = cell.getFullYear();
    const m = String(cell.getMonth() + 1).padStart(2, '0');
    const d = String(cell.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return replaceMissingInCell(String(cell));
}

function deduplicateLocalColumns(rawColumns: unknown[], maxCols = 30): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (let i = 0; i < rawColumns.length && out.length < maxCols; i++) {
    const cleaned = truncateUtf8Bytes(String(rawColumns[i] ?? '').trim() || `Column_${i + 1}`, 74);
    const count = seen.get(cleaned) || 0;
    seen.set(cleaned, count + 1);
    const uniqueName = count === 0 ? cleaned : `${cleaned} (${count + 1})`;
    out.push(truncateUtf8Bytes(uniqueName, 80));
  }
  return out;
}

function flattenLocalJsonObject(
  obj: Record<string, unknown>,
  prefix = '',
  out: Record<string, string> = {}
): Record<string, string> {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v === null || v === undefined) {
      out[key] = '';
    } else if (Array.isArray(v)) {
      out[key] = v
        .map((item) => (typeof item === 'object' && item !== null ? JSON.stringify(item) : String(item)))
        .join(', ');
    } else if (typeof v === 'object') {
      flattenLocalJsonObject(v as Record<string, unknown>, key, out);
    } else {
      out[key] = replaceMissingInCell(String(v));
    }
  }
  return out;
}

function tryParseDelimitedLocalText(text: string): {
  columns: string[];
  rows: Record<string, string>[];
} {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    return { columns: [], rows: [] };
  }
  const delimiter = lines[0].includes('\t')
    ? '\t'
    : lines[0].includes('|')
      ? '|'
      : lines[0].includes(',')
        ? ','
        : '';
  if (!delimiter) {
    return { columns: [], rows: [] };
  }
  const parsed = Papa.parse<string[]>(text, {
    delimiter,
    skipEmptyLines: true,
  });
  const matrix = (parsed.data || []).filter(
    (row) => Array.isArray(row) && row.some((cell) => String(cell ?? '').trim() !== '')
  );
  if (matrix.length < 2 || matrix[0].length < 2) {
    return { columns: [], rows: [] };
  }
  const columns = deduplicateLocalColumns(matrix[0], BLUEPRINT_LIMITS.MAX_COLUMNS);
  const rows = matrix.slice(1, BLUEPRINT_LIMITS.MAX_CLEANED_ROWS + 1).map((r) => {
    const rec: Record<string, string> = {};
    columns.forEach((col, idx) => {
      rec[col] = formatLocalCellValue(r[idx]);
    });
    return rec;
  });
  return { columns, rows };
}

function isLocallyParseableFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return (
    lower.endsWith('.csv') ||
    lower.endsWith('.xlsx') ||
    lower.endsWith('.xls') ||
    lower.endsWith('.txt') ||
    lower.endsWith('.json')
  );
}

/**
 * Verified client-side parser fallback for CSV, Excel (XLSX/XLS), TXT, and JSON files.
 * Guarantees spreadsheet and text project creation succeeds even if the backend parser
 * endpoint is temporarily unreachable or intercepted by a static/proxy HTML response.
 */
export async function parseFileLocallyFallback(file: File): Promise<ParsedFileResponse | null> {
  const lower = file.name.toLowerCase();
  const safeName = (file.name || 'uploaded-file').slice(0, BLUEPRINT_LIMITS.FILE_NAME_MAX);

  if (lower.endsWith('.csv') || lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    const isCsv = lower.endsWith('.csv');
    const fileType = isCsv ? 'csv' : 'xlsx';
    let workbook: XLSX.WorkBook;

    try {
      if (isCsv) {
        const rawText = (await file.text()).replace(/^\uFEFF/, '');
        if (!rawText.trim()) {
          throw new ApiRequestError('The uploaded CSV file is empty.', {
            status: 400,
            code: 'BAD_REQUEST',
            retryable: false,
            attempts: 1,
          });
        }
        workbook = XLSX.read(rawText, { type: 'string', cellDates: true });
      } else {
        const arrayBuffer = await file.arrayBuffer();
        workbook = XLSX.read(new Uint8Array(arrayBuffer), { type: 'array', cellDates: true });
      }
    } catch (parseErr) {
      if (parseErr instanceof ApiRequestError) throw parseErr;
      throw new ApiRequestError(
        `Could not read "${safeName}". The spreadsheet may be corrupted or password-protected.`,
        {
          status: 400,
          code: 'BAD_REQUEST',
          retryable: false,
          attempts: 1,
        }
      );
    }

    const sheetNames = (workbook.SheetNames || []).slice(0, BLUEPRINT_LIMITS.MAX_SHEETS);
    if (sheetNames.length === 0) {
      throw new ApiRequestError('The spreadsheet file contains no readable worksheets.', {
        status: 400,
        code: 'BAD_REQUEST',
        retryable: false,
        attempts: 1,
      });
    }

    let primarySheet = workbook.Sheets[sheetNames[0]];
    let nonEmptyMatrix: unknown[][] = [];
    for (const sName of sheetNames) {
      const candidateSheet = workbook.Sheets[sName];
      const candidateMatrix = XLSX.utils.sheet_to_json<unknown[]>(candidateSheet, {
        header: 1,
        defval: '',
        raw: true,
      });
      const filtered = candidateMatrix.filter(
        (row) => Array.isArray(row) && row.some((cell) => String(cell ?? '').trim() !== '')
      );
      if (filtered.length > 0) {
        primarySheet = candidateSheet;
        nonEmptyMatrix = filtered;
        break;
      }
    }

    let columns: string[] = [];
    let rows: Record<string, string>[] = [];

    if (nonEmptyMatrix.length > 0) {
      columns = deduplicateLocalColumns(nonEmptyMatrix[0], BLUEPRINT_LIMITS.MAX_COLUMNS);
      rows = nonEmptyMatrix.slice(1, BLUEPRINT_LIMITS.MAX_CLEANED_ROWS + 1).map((r) => {
        const rec: Record<string, string> = {};
        columns.forEach((col, idx) => {
          rec[col] = formatLocalCellValue(r[idx]);
        });
        return rec;
      });
    }

    const rawCsv = XLSX.utils.sheet_to_csv(primarySheet, { blankrows: false });
    const cleanedCsvLines = rawCsv
      .split(/\r?\n/)
      .filter((line) => line.replace(/,/g, '').trim().length > 0)
      .join('\n');
    const extractedText = truncateUtf8Bytes(
      replaceMissingInText(cleanedCsvLines),
      BLUEPRINT_LIMITS.EXTRACTED_TEXT_MAX
    );
    const extractedRowCount = Math.max(0, nonEmptyMatrix.length - 1);

    return {
      fileName: safeName,
      fileType,
      mimeType: (
        file.type ||
        (isCsv
          ? 'text/csv'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      ).slice(0, BLUEPRINT_LIMITS.MIME_TYPE_MAX),
      fileSize: file.size,
      sheetNames,
      extractedText,
      columns,
      rows,
      extractedRowCount,
      summary: `Parsed ${fileType.toUpperCase()} file "${safeName}" (${sheetNames.length} sheet${sheetNames.length === 1 ? '' : 's'}, ${extractedRowCount} data rows, ${columns.length} columns).`,
    };
  }

  if (lower.endsWith('.txt')) {
    const rawText = (await file.text()).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
    const text = truncateUtf8Bytes(replaceMissingInText(rawText), BLUEPRINT_LIMITS.EXTRACTED_TEXT_MAX);
    if (!text) {
      throw new ApiRequestError('The uploaded TXT file is empty.', {
        status: 400,
        code: 'BAD_REQUEST',
        retryable: false,
        attempts: 1,
      });
    }
    const table = tryParseDelimitedLocalText(text);
    return {
      fileName: safeName,
      fileType: 'txt',
      mimeType: (file.type || 'text/plain').slice(0, BLUEPRINT_LIMITS.MIME_TYPE_MAX),
      fileSize: file.size,
      sheetNames: [],
      extractedText: text,
      columns: table.columns,
      rows: table.rows,
      extractedRowCount: table.rows.length,
      summary:
        table.rows.length > 0
          ? `Extracted ${table.rows.length} structured rows (${table.columns.length} columns) and readable text from "${safeName}".`
          : `Extracted ${text.split('\n').length} lines of readable text from "${safeName}".`,
    };
  }

  if (lower.endsWith('.json')) {
    const rawStr = (await file.text()).replace(/^\uFEFF/, '').trim();
    if (!rawStr) {
      throw new ApiRequestError('The uploaded JSON file is empty.', {
        status: 400,
        code: 'BAD_REQUEST',
        retryable: false,
        attempts: 1,
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawStr);
    } catch {
      const ndLines = rawStr
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (ndLines.length >= 2) {
        try {
          parsed = ndLines.map((line) => JSON.parse(line));
        } catch {
          throw new ApiRequestError(
            'Invalid JSON syntax. Please check commas, quotes, or brackets and try again.',
            { status: 400, code: 'BAD_REQUEST', retryable: false, attempts: 1 }
          );
        }
      } else {
        throw new ApiRequestError(
          'Invalid JSON syntax. Please check commas, quotes, or brackets and try again.',
          { status: 400, code: 'BAD_REQUEST', retryable: false, attempts: 1 }
        );
      }
    }

    let records: Record<string, string>[] = [];
    if (Array.isArray(parsed)) {
      records = parsed.map((item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? flattenLocalJsonObject(item as Record<string, unknown>)
          : { Value: formatLocalCellValue(item) }
      );
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      const nestedArrayKey = Object.keys(obj).find((k) => Array.isArray(obj[k]));
      if (nestedArrayKey && Array.isArray(obj[nestedArrayKey])) {
        records = (obj[nestedArrayKey] as unknown[]).map((item) =>
          item && typeof item === 'object' && !Array.isArray(item)
            ? flattenLocalJsonObject(item as Record<string, unknown>)
            : { Value: formatLocalCellValue(item) }
        );
      } else {
        records = [flattenLocalJsonObject(obj)];
      }
    } else {
      records = [{ Value: formatLocalCellValue(parsed) }];
    }

    const colSet: string[] = [];
    for (const rec of records.slice(0, BLUEPRINT_LIMITS.MAX_CLEANED_ROWS)) {
      for (const key of Object.keys(rec)) {
        if (!colSet.includes(key)) {
          colSet.push(key);
        }
      }
    }
    const columns = deduplicateLocalColumns(colSet, BLUEPRINT_LIMITS.MAX_COLUMNS);
    const rows = records.slice(0, BLUEPRINT_LIMITS.MAX_CLEANED_ROWS).map((rec) => {
      const row: Record<string, string> = {};
      columns.forEach((col, idx) => {
        const origKey = colSet[idx] ?? col;
        row[col] = rec[origKey] ?? '';
      });
      return row;
    });

    const csvText =
      columns.length > 0 && rows.length > 0
        ? Papa.unparse({ fields: columns, data: rows })
        : rawStr;

    return {
      fileName: safeName,
      fileType: 'json',
      mimeType: 'application/json',
      fileSize: file.size,
      sheetNames: [],
      extractedText: truncateUtf8Bytes(replaceMissingInText(csvText), BLUEPRINT_LIMITS.EXTRACTED_TEXT_MAX),
      columns,
      rows,
      extractedRowCount: records.length,
      summary: `Parsed JSON file "${safeName}" (${records.length} record${records.length === 1 ? '' : 's'}, ${columns.length} columns).`,
    };
  }

  return null;
}

interface UploadXhrResult {
  status: number;
  contentType: string;
  isJson: boolean;
  isHtml: boolean;
  responseSnippet: string;
  data: {
    error?: string;
    code?: string;
    retryable?: boolean;
    retryAfterSeconds?: number;
  } & Partial<ParsedFileResponse>;
  retryAfterSeconds?: number;
}

function normalizeServerParsedFile(
  data: UploadXhrResult['data'],
  file: File
): ParsedFileResponse | null {
  const hasPayloadData =
    typeof data.fileName === 'string' && data.fileName.trim().length > 0
      ? true
      : typeof data.extractedText === 'string' ||
        Array.isArray(data.rows) ||
        Array.isArray(data.columns);

  if (!hasPayloadData) {
    return null;
  }

  const lower = file.name.toLowerCase();
  const inferredType: ParsedFileResponse['fileType'] = lower.endsWith('.pdf')
    ? 'pdf'
    : lower.endsWith('.docx')
      ? 'docx'
      : lower.endsWith('.doc')
        ? 'doc'
        : lower.endsWith('.txt')
          ? 'txt'
          : lower.endsWith('.json')
            ? 'json'
            : lower.endsWith('.zip')
              ? 'zip'
              : lower.endsWith('.csv')
                ? 'csv'
                : 'xlsx';

  return {
    fileName: (data.fileName || file.name || 'uploaded-file').slice(0, BLUEPRINT_LIMITS.FILE_NAME_MAX),
    fileType: data.fileType || inferredType,
    mimeType: (data.mimeType || file.type || 'application/octet-stream').slice(
      0,
      BLUEPRINT_LIMITS.MIME_TYPE_MAX
    ),
    fileSize: typeof data.fileSize === 'number' ? data.fileSize : file.size,
    sheetNames: Array.isArray(data.sheetNames) ? data.sheetNames : [],
    extractedText: typeof data.extractedText === 'string' ? data.extractedText : '',
    columns: Array.isArray(data.columns) ? data.columns : [],
    rows: Array.isArray(data.rows) ? data.rows : [],
    extractedRowCount:
      typeof data.extractedRowCount === 'number'
        ? data.extractedRowCount
        : Array.isArray(data.rows)
          ? data.rows.length
          : 0,
    summary:
      typeof data.summary === 'string' && data.summary.trim()
        ? data.summary
        : `Parsed file "${file.name}".`,
  };
}

function sendUploadXhr(
  file: File,
  token: string,
  idempotencyKey: string,
  onProgress?: (percent: number, stage: string) => void
): Promise<UploadXhrResult> {
  const formData = new FormData();
  formData.append('file', file);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files/parse', true);
    xhr.withCredentials = true;
    xhr.timeout = 120000;
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.setRequestHeader('X-Client-Retry-Managed', '1');
    xhr.setRequestHeader('X-Request-Idempotency-Key', idempotencyKey);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        const uploadPct = Math.round((event.loaded / event.total) * 60);
        onProgress(
          uploadPct,
          `Uploading ${file.name} (${Math.round((event.loaded / event.total) * 100)}%)...`
        );
      }
    };

    xhr.upload.onload = () => {
      if (onProgress) {
        const lowerName = file.name.toLowerCase();
        const stageText = lowerName.endsWith('.pdf')
          ? 'Extracting readable text & tables from PDF...'
          : lowerName.endsWith('.zip')
            ? 'Unpacking ZIP archive and extracting inner documents...'
            : lowerName.endsWith('.json')
              ? 'Parsing JSON records into structured table...'
              : 'Extracting structured content from document...';
        onProgress(75, stageText);
      }
    };

    xhr.onerror = () => {
      reject(
        new ApiRequestError(
          'Network error while uploading file. Your selected file is preserved—check your connection and click Retry Now.',
          {
            status: 0,
            code: 'NETWORK_ERROR',
            retryable: true,
            attempts: 1,
          }
        )
      );
    };

    xhr.ontimeout = () => {
      reject(
        new ApiRequestError(
          'File extraction timed out (504). Your file is preserved—click Retry Now or split large PDFs into fewer pages.',
          {
            status: 504,
            code: 'GATEWAY_TIMEOUT',
            retryable: true,
            attempts: 1,
          }
        )
      );
    };

    xhr.onload = () => {
      const contentType = (xhr.getResponseHeader('Content-Type') || '').toLowerCase();
      const rawText = xhr.responseText || '';
      const trimmed = rawText.trim();
      const responseSnippet = trimmed.slice(0, 200);
      const isHtml =
        contentType.includes('text/html') || /^\s*<(?:!doctype|html)\b/i.test(responseSnippet);

      let data: UploadXhrResult['data'] = {};
      let isJson = false;
      if (trimmed && !isHtml) {
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && typeof parsed === 'object') {
            data = parsed as UploadXhrResult['data'];
            isJson = true;
          }
        } catch {
          isJson = false;
        }
      }

      const headerRetryAfter = parseRetryAfterHeaderSeconds(xhr.getResponseHeader('Retry-After'));
      const retryAfterSeconds =
        headerRetryAfter ??
        (typeof data.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined);

      resolve({
        status: xhr.status,
        contentType,
        isJson,
        isHtml,
        responseSnippet,
        data,
        retryAfterSeconds,
      });
    };

    if (onProgress) onProgress(5, `Preparing ${file.name}...`);
    xhr.send(formData);
  });
}

/**
 * Uploads a file privately to /api/files/parse with Firebase ID token authentication,
 * automatic 401 token refresh, max 3 automatic retries for 503/504 with exponential backoff
 * + random jitter + Retry-After support, in-flight deduplication, and verified local fallback
 * parsing for CSV/Excel/TXT/JSON if the parser endpoint returns an unexpected HTML/non-JSON 200.
 */
export async function uploadAndParseFile(
  file: File,
  onProgress?: (percent: number, stage: string) => void
): Promise<ParsedFileResponse> {
  const validationError = validateUploadFile(file);
  if (validationError) {
    throw new ApiRequestError(validationError, {
      status: 400,
      code: 'BAD_REQUEST',
      retryable: false,
      attempts: 0,
    });
  }

  const user = auth.currentUser;
  if (!user) {
    throw new ApiRequestError('Please sign in to upload and extract files.', {
      status: 401,
      code: 'UNAUTHORIZED',
      retryable: false,
      attempts: 0,
    });
  }

  const uploadKey = `${file.name}:${file.size}:${file.lastModified}`;
  if (activeFileUploads.has(uploadKey)) {
    throw new ApiRequestError(
      `"${file.name}" is already being uploaded and processed. Please wait for it to finish.`,
      {
        status: 429,
        code: 'DUPLICATE_REQUEST',
        retryable: false,
        attempts: 0,
      }
    );
  }

  const maxRetries = 3;
  const canParseLocally = isLocallyParseableFile(file.name);
  const uploadIdempotencyKey = `upload_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  activeFileUploads.add(uploadKey);

  try {
    let lastError: ApiRequestError | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let result: UploadXhrResult;
      try {
        let token = await user.getIdToken(false);
        result = await sendUploadXhr(file, token, uploadIdempotencyKey, onProgress);

        if (result.status === 401) {
          token = await user.getIdToken(true);
          result = await sendUploadXhr(file, token, uploadIdempotencyKey, onProgress);
        }
      } catch (xhrErr) {
        const apiErr =
          xhrErr instanceof ApiRequestError
            ? xhrErr
            : new ApiRequestError(
                xhrErr instanceof Error ? xhrErr.message : 'Network error while uploading file.',
                { status: 0, code: 'NETWORK_ERROR', retryable: true, attempts: attempt + 1 }
              );
        lastError = apiErr;

        if (apiErr.retryable && attempt < maxRetries) {
          const delayMs = computeClientRetryDelayMs(attempt + 1);
          const delaySec = Math.max(1, Math.round(delayMs / 1000));
          onProgress?.(
            75,
            `Connection issue while extracting ${file.name}. Retrying automatically in ${delaySec}s (retry ${attempt + 1} of ${maxRetries})...`
          );
          await sleep(delayMs);
          continue;
        }

        if (canParseLocally) {
          onProgress?.(85, `Backend unreachable — parsing ${file.name} securely in browser...`);
          const localResult = await parseFileLocallyFallback(file);
          if (localResult) {
            onProgress?.(100, 'Extraction complete.');
            return localResult;
          }
        }
        throw apiErr;
      }

      // 1. Valid 2xx JSON response from /api/files/parse
      if (result.status >= 200 && result.status < 300 && result.isJson) {
        const normalized = normalizeServerParsedFile(result.data, file);
        if (normalized) {
          if (onProgress) onProgress(100, 'Extraction complete.');
          return normalized;
        }
      }

      // 2. Unexpected 2xx non-JSON / HTML / incomplete response (e.g., SPA index.html or proxy redirect)
      if (result.status >= 200 && result.status < 300) {
        if (canParseLocally) {
          onProgress?.(85, `Parsing ${file.name} locally for reliable extraction...`);
          const localResult = await parseFileLocallyFallback(file);
          if (localResult) {
            onProgress?.(100, 'Extraction complete.');
            return localResult;
          }
        }

        const diagnosticMessage = result.isHtml
          ? 'The file parser endpoint (/api/files/parse) returned an HTML page instead of extracted JSON data. Your preview session may have redirected or the backend API is restarting. Your selected file and inputs are preserved—please refresh the page or click Retry Now.'
          : 'The file parser returned an empty or incomplete response without extracted file data. Your selected file and inputs are preserved—please click Retry Now.';

        throw interceptHttpError(
          result.status,
          {
            error: diagnosticMessage,
            code: 'INVALID_RESPONSE',
            retryable: true,
          },
          {
            endpoint: '/api/files/parse',
            retryAfterSeconds: result.retryAfterSeconds,
            attempts: attempt + 1,
          }
        );
      }

      // 3. Server returned 404 (e.g., static preview without backend) — safely fallback for CSV/Excel/TXT/JSON
      if (result.status === 404 && canParseLocally) {
        onProgress?.(85, `Parsing ${file.name} locally...`);
        const localResult = await parseFileLocallyFallback(file);
        if (localResult) {
          onProgress?.(100, 'Extraction complete.');
          return localResult;
        }
      }

      const apiErr = categorizeHttpError(result.status, result.data, {
        endpoint: '/api/files/parse',
        retryAfterSeconds: result.retryAfterSeconds,
        attempts: attempt + 1,
      });
      lastError = apiErr;

      const shouldAutoRetry =
        (result.status === 503 || result.status === 504) && result.data?.retryable !== false;
      if (shouldAutoRetry && attempt < maxRetries) {
        const delayMs = computeClientRetryDelayMs(attempt + 1, result.retryAfterSeconds);
        const delaySec = Math.max(1, Math.round(delayMs / 1000));
        onProgress?.(
          75,
          result.status === 503
            ? `AI model experiencing high demand (503). Retrying automatically in ${delaySec}s (retry ${attempt + 1} of ${maxRetries})...`
            : `Document extraction timed out (504). Retrying automatically in ${delaySec}s (retry ${attempt + 1} of ${maxRetries})...`
        );
        await sleep(delayMs);
        continue;
      }

      throw interceptHttpError(result.status, result.data, {
        endpoint: '/api/files/parse',
        retryAfterSeconds: result.retryAfterSeconds,
        attempts: attempt + 1,
      });
    }

    throw (
      lastError ||
      interceptHttpError(503, undefined, {
        endpoint: '/api/files/parse',
        attempts: maxRetries + 1,
      })
    );
  } finally {
    activeFileUploads.delete(uploadKey);
  }
}

export function exportRowsToCsv(
  columns: string[],
  rows: Record<string, string>[],
  baseName: string
): void {
  if (columns.length === 0 || rows.length === 0) return;
  const csv = Papa.unparse({ fields: columns, data: rows });
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const fileName = `${baseName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'dataclean-export'}-cleaned.csv`;
  triggerCrossPlatformDownload(blob, fileName);
}

export function exportRowsToExcel(
  columns: string[],
  rows: Record<string, string>[],
  baseName: string
): void {
  if (columns.length === 0 || rows.length === 0) return;

  const orderedRows = rows.map((row) => {
    const out: Record<string, string> = {};
    columns.forEach((col) => {
      out[col] = row[col] ?? '';
    });
    return out;
  });

  const worksheet = XLSX.utils.json_to_sheet(orderedRows, { header: columns });
  worksheet['!cols'] = columns.map((col) => {
    const maxCellLen = orderedRows.reduce(
      (max, r) => Math.max(max, String(r[col] || '').length),
      col.length
    );
    return { wch: Math.min(Math.max(maxCellLen + 3, 12), 48) };
  });

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Cleaned Data');
  const arrayBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([arrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const safeFile = `${baseName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'dataclean-export'}-cleaned.xlsx`;
  triggerCrossPlatformDownload(blob, safeFile);
}
