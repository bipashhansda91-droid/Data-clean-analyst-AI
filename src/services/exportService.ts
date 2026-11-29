import Papa from 'papaparse';
import {
  buildXlsxArrayBuffer,
  type ExcelSheetDefinition,
} from '../utils/excelWorkbook';
import { auth } from '../firebase';
import { authorizeExportFormat } from './saasService';
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  PageOrientation,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import JSZip from 'jszip';
import {
  buildTimeTrendSeries,
  computeDataQualityScore,
  detectColumnProfiles,
  detectDatasetPatternsAndInsights,
  formatMetricNumber,
} from '../utils/dataAnalytics';
import {
  buildProfessionalAnalyticsPdf,
  type PdfAnalyticsContext,
} from './pdfReportBuilder';
import type { ProjectMode, ProjectStatus } from '../types';

export type ExportFormat = 'pdf' | 'docx' | 'xlsx' | 'csv' | 'zip' | 'json';
export type { PdfAnalyticsContext };

export interface ExportPayload {
  title: string;
  description?: string;
  mode: ProjectMode;
  status: ProjectStatus;
  summary: string;
  columns: string[];
  rows: Record<string, string>[];
  rawRowCount: number;
  issuesFixedCount: number;
  includeSummary?: boolean;
  analyticsContext?: PdfAnalyticsContext;
}

export interface GeneratedExportFile {
  blob: Blob;
  fileName: string;
  mimeType: string;
}

const MISSING_TOKEN_GLOBAL = /\[MISSING\]|\bMISSING\b/g;
const MISSING_BRACKET_GLOBAL = /\[MISSING\]/gi;

export function replaceMissingInText(value: string): string {
  if (!value) return value;
  return value.replace(MISSING_BRACKET_GLOBAL, 'NA').replace(/\bMISSING\b/g, 'NA');
}

export function replaceMissingInCell(value: string): string {
  if (!value) return value;
  if (/^\[?missing\]?$/i.test(value.trim())) {
    return 'NA';
  }
  return replaceMissingInText(value);
}

export function countMissingOccurrences(input: {
  rows: Record<string, string>[];
  columns: string[];
  summary?: string;
  description?: string;
}): number {
  let count = 0;
  for (const row of input.rows) {
    for (const col of input.columns) {
      const val = String(row[col] ?? '');
      if (/^\[?missing\]?$/i.test(val.trim())) {
        count += 1;
      } else {
        const matches = val.replace(MISSING_BRACKET_GLOBAL, '[MISSING]').match(MISSING_TOKEN_GLOBAL);
        if (matches) count += matches.length;
      }
    }
  }
  for (const text of [input.summary || '', input.description || '']) {
    const matches = text.replace(MISSING_BRACKET_GLOBAL, '[MISSING]').match(MISSING_TOKEN_GLOBAL);
    if (matches) count += matches.length;
  }
  return count;
}

export function sanitizeExportPayload(payload: ExportPayload): ExportPayload {
  const sanitizedRows = payload.rows.map((row) => {
    const nextRow: Record<string, string> = {};
    payload.columns.forEach((col) => {
      nextRow[col] = replaceMissingInCell(String(row[col] ?? ''));
    });
    return nextRow;
  });

  return {
    ...payload,
    description: payload.description ? replaceMissingInText(payload.description) : payload.description,
    summary: replaceMissingInText(payload.summary || ''),
    rows: sanitizedRows,
  };
}

function toSafeFileStem(title: string): string {
  const stem = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return stem || 'dataclean-export';
}

function getExportTimestamp(): string {
  return new Date().toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Reliable cross-platform download helper for both Android (Chrome / Samsung Internet / WebView)
 * and Desktop Web browsers. Appends anchor to DOM and delays ObjectURL revocation so Android
 * Download Manager finishes reading the Blob cleanly.
 */
export function triggerCrossPlatformDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';

  document.body.appendChild(anchor);
  anchor.click();

  setTimeout(() => {
    if (anchor.parentNode) {
      anchor.parentNode.removeChild(anchor);
    }
  }, 250);

  // Keep ObjectURL alive for 15 seconds so Android Download Manager never gets interrupted
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 15000);
}

export function canShareFileOnDevice(mimeType: string, fileName: string): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return false;
  }
  if (typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    const probe = new File(['probe'], fileName, { type: mimeType });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export async function shareExportedFile(file: GeneratedExportFile): Promise<boolean> {
  if (!canShareFileOnDevice(file.mimeType, file.fileName)) {
    return false;
  }
  const shareable = new File([file.blob], file.fileName, { type: file.mimeType });
  await navigator.share({
    title: file.fileName,
    files: [shareable],
  });
  return true;
}

// ============================================================================
// 1. Professional Data Analyst PDF Export (Embedded Charts, KPIs & Tables)
// ============================================================================
export function generatePdfFile(rawPayload: ExportPayload): GeneratedExportFile {
  const payload = sanitizeExportPayload(rawPayload);
  if (payload.columns.length === 0) {
    throw new Error('Cannot generate PDF: no structured columns are available to export.');
  }

  const built = buildProfessionalAnalyticsPdf({
    title: payload.title,
    description: payload.description,
    mode: payload.mode,
    status: payload.status,
    summary: payload.summary,
    columns: payload.columns,
    rows: payload.rows,
    rawRowCount: payload.rawRowCount,
    issuesFixedCount: payload.issuesFixedCount,
    includeSummary: payload.includeSummary,
    analyticsContext: payload.analyticsContext,
  });

  return {
    blob: built.blob,
    fileName: `${toSafeFileStem(payload.title)}-cleaned.pdf`,
    mimeType: 'application/pdf',
  };
}

// ============================================================================
// 2. Word DOCX Export (Preserves Headings, Metadata, Summary, & Styled Table)
// ============================================================================
export async function generateDocxFile(rawPayload: ExportPayload): Promise<GeneratedExportFile> {
  const payload = sanitizeExportPayload(rawPayload);
  if (payload.columns.length === 0) {
    throw new Error('Cannot generate Word DOCX: no structured columns are available to export.');
  }
  const isWide = payload.columns.length >= 6;
  const workflowLabel = payload.mode === 'clean' ? 'AI Data Cleaning' : 'AI Data Entry';

  const cellBorder = {
    style: BorderStyle.SINGLE,
    size: 4,
    color: 'CBD5E1',
  };
  const borders = {
    top: cellBorder,
    bottom: cellBorder,
    left: cellBorder,
    right: cellBorder,
  };

  const headerRow = new TableRow({
    tableHeader: true,
    children: payload.columns.map(
      (col) =>
        new TableCell({
          borders,
          shading: {
            type: ShadingType.CLEAR,
            fill: '0F172A',
            color: 'auto',
          },
          margins: { top: 100, bottom: 100, left: 120, right: 120 },
          children: [
            new Paragraph({
              alignment: AlignmentType.LEFT,
              children: [
                new TextRun({
                  text: col,
                  bold: true,
                  color: 'FFFFFF',
                  size: isWide ? 17 : 19,
                  font: 'Calibri',
                }),
              ],
            }),
          ],
        })
    ),
  });

  const dataRows = payload.rows.map(
    (row, rowIdx) =>
      new TableRow({
        children: payload.columns.map(
          (col) =>
            new TableCell({
              borders,
              shading:
                rowIdx % 2 === 1
                  ? { type: ShadingType.CLEAR, fill: 'F8FAFC', color: 'auto' }
                  : undefined,
              margins: { top: 80, bottom: 80, left: 120, right: 120 },
              children: [
                new Paragraph({
                  children: [
                    new TextRun({
                      text: String(row[col] ?? ''),
                      color: '0F172A',
                      size: isWide ? 16 : 18,
                      font: 'Calibri',
                    }),
                  ],
                }),
              ],
            })
        ),
      })
  );

  const sectionChildren: Array<Paragraph | Table> = [
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 120 },
      children: [
        new TextRun({
          text: payload.title || 'DataClean AI Export',
          bold: true,
          color: '0F172A',
          font: 'Calibri',
        }),
      ],
    }),
    new Paragraph({
      spacing: { after: 200 },
      children: [
        new TextRun({
          text: `${workflowLabel}  |  Status: ${payload.status.toUpperCase()}  |  Output Rows: ${payload.rows.length}  |  Fixes Applied: ${payload.issuesFixedCount}  |  Exported: ${getExportTimestamp()}`,
          color: '64748B',
          size: 18,
          font: 'Calibri',
        }),
      ],
    }),
  ];

  if (payload.includeSummary !== false && (payload.description?.trim() || payload.summary?.trim())) {
    sectionChildren.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 120, after: 80 },
        children: [
          new TextRun({
            text: 'Summary & Notes',
            bold: true,
            color: '0F172A',
            font: 'Calibri',
          }),
        ],
      })
    );

    if (payload.description?.trim()) {
      sectionChildren.push(
        new Paragraph({
          spacing: { after: 80 },
          children: [
            new TextRun({
              text: payload.description.trim(),
              color: '334155',
              size: 20,
              font: 'Calibri',
            }),
          ],
        })
      );
    }

    if (payload.summary?.trim()) {
      sectionChildren.push(
        new Paragraph({
          spacing: { after: 200 },
          children: [
            new TextRun({
              text: payload.summary.trim(),
              color: '334155',
              size: 20,
              font: 'Calibri',
            }),
          ],
        })
      );
    }
  }

  sectionChildren.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_2,
      spacing: { before: 120, after: 120 },
      children: [
        new TextRun({
          text: `Structured Dataset (${payload.rows.length} rows)`,
          bold: true,
          color: '0F172A',
          font: 'Calibri',
        }),
      ],
    }),
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [headerRow, ...dataRows],
    })
  );

  const wordDoc = new Document({
    creator: 'DataClean AI',
    title: payload.title || 'DataClean AI Export',
    description: payload.summary || 'Cleaned dataset exported from DataClean AI',
    sections: [
      {
        properties: {
          page: {
            size: {
              orientation: isWide ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
            },
            margin: {
              top: 720,
              right: 720,
              bottom: 720,
              left: 720,
            },
          },
        },
        children: sectionChildren,
      },
    ],
  });

  const blob = await Packer.toBlob(wordDoc);
  return {
    blob,
    fileName: `${toSafeFileStem(payload.title)}-cleaned.docx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  };
}

// ============================================================================
// 3. Excel XLSX Export (Data + Executive Summary + Column Stats + Trends + Insights)
// ============================================================================
export async function generateExcelFile(
  rawPayload: ExportPayload
): Promise<GeneratedExportFile> {
  const payload = sanitizeExportPayload(rawPayload);
  const orderedRows = payload.rows.map((row) => {
    const out: Record<string, string> = {};
    payload.columns.forEach((col) => {
      out[col] = row[col] ?? '';
    });
    return out;
  });

  const sheets: ExcelSheetDefinition[] = [
    {
      name: 'Cleaned Data',
      columns: payload.columns,
      rows: orderedRows,
    },
  ];

  if (payload.includeSummary !== false) {
    const qualityScore = computeDataQualityScore(payload.columns, payload.rows);
    const profiles = detectColumnProfiles(payload.columns, payload.rows);
    const insights = detectDatasetPatternsAndInsights(payload.columns, payload.rows);
    const trends = buildTimeTrendSeries(payload.columns, payload.rows, {
      yColumn: payload.analyticsContext?.selectedYColumn,
      aggregation: payload.analyticsContext?.selectedAggregation,
    });

    const summaryRows = [
      { Field: 'Project Title', Value: payload.title },
      {
        Field: 'Workflow',
        Value:
          payload.analyticsContext?.workflowLabel ||
          (payload.mode === 'clean' ? 'AI Data Cleaning & Analytics' : 'AI Data Entry & Analytics'),
      },
      { Field: 'Status', Value: payload.status },
      { Field: 'Active Filter', Value: payload.analyticsContext?.activeFilterLabel || 'All Records (Unfiltered)' },
      { Field: 'Exported At', Value: getExportTimestamp() },
      { Field: 'Source Rows', Value: String(payload.rawRowCount) },
      { Field: 'Analyzed Rows', Value: String(payload.rows.length) },
      { Field: 'Issues Fixed', Value: String(payload.issuesFixedCount) },
      { Field: 'Data Quality Score', Value: `${qualityScore.score}/100 (${qualityScore.grade})` },
      { Field: 'Completeness', Value: `${qualityScore.completenessScore}%` },
      { Field: 'Uniqueness', Value: `${qualityScore.uniquenessScore}%` },
      { Field: 'Validity', Value: `${qualityScore.validityScore}%` },
      { Field: 'Consistency', Value: `${qualityScore.consistencyScore}%` },
      { Field: 'AI Confidence', Value: `${qualityScore.aiConfidencePercent}% (${qualityScore.aiConfidenceLabel})` },
      { Field: 'Description', Value: payload.description || '' },
      { Field: 'Executive Summary', Value: payload.summary || '' },
    ];
    sheets.push({
      name: 'Report Summary',
      columns: ['Field', 'Value'],
      rows: summaryRows,
      columnWidths: [24, 78],
    });

    if (profiles.length > 0) {
      const statColumns = [
        'Col',
        'Column Name',
        'Type',
        'Populated',
        'Missing',
        'Unique',
        'Total',
        'Average',
        'Median',
        'Min',
        'Max',
        'Outliers',
      ];
      const statRows = profiles.map((p) => ({
        Col: p.excelLetter,
        'Column Name': p.name,
        Type: p.detectedType.toUpperCase(),
        Populated: p.nonEmptyCount,
        Missing: p.missingCount,
        Unique: p.uniqueCount,
        Total: p.sum !== null ? formatMetricNumber(p.sum) : '—',
        Average: p.average !== null ? formatMetricNumber(p.average) : '—',
        Median: p.median !== null ? formatMetricNumber(p.median) : '—',
        Min: p.min !== null ? formatMetricNumber(p.min) : '—',
        Max: p.max !== null ? formatMetricNumber(p.max) : '—',
        Outliers: p.outliersCount,
      }));
      sheets.push({
        name: 'Column Statistics',
        columns: statColumns,
        rows: statRows,
        columnWidths: [6, 22, 12, 11, 10, 10, 14, 14, 14, 12, 12, 10],
      });
    }

    if (trends.monthlySeries.points.length > 0) {
      const trendRows = [
        ...trends.monthlySeries.points.map((pt) => ({
          Series: trends.monthlySeries.title,
          Period: pt.label,
          Value: pt.value,
          Records: pt.count,
          'Share (%)': `${pt.sharePercent}%`,
        })),
        ...trends.yearlySeries.points.map((pt) => ({
          Series: trends.yearlySeries.title,
          Period: pt.label,
          Value: pt.value,
          Records: pt.count,
          'Share (%)': `${pt.sharePercent}%`,
        })),
      ];
      sheets.push({
        name: 'Trend Analysis',
        columns: ['Series', 'Period', 'Value', 'Records', 'Share (%)'],
        rows: trendRows,
        columnWidths: [36, 18, 14, 10, 12],
      });
    }

    if (insights.length > 0) {
      const insightRows = insights.map((ins, idx) => ({
        '#': idx + 1,
        Category: ins.category.toUpperCase(),
        Severity: ins.severity.toUpperCase(),
        Finding: ins.title,
        Details: ins.detail,
      }));
      sheets.push({
        name: 'Key Insights',
        columns: ['#', 'Category', 'Severity', 'Finding', 'Details'],
        rows: insightRows,
        columnWidths: [5, 14, 12, 36, 76],
      });
    }
  }

  const arrayBuffer = await buildXlsxArrayBuffer(sheets);
  const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const blob = new Blob([arrayBuffer], { type: mimeType });

  return {
    blob,
    fileName: `${toSafeFileStem(payload.title)}-cleaned.xlsx`,
    mimeType,
  };
}

// ============================================================================
// 4. CSV Export (UTF-8 with BOM for Excel & Android compatibility)
// ============================================================================
export function buildCsvText(columns: string[], rows: Record<string, string>[]): string {
  if (columns.length === 0 || rows.length === 0) return '';
  return Papa.unparse({ fields: columns, data: rows });
}

export function generateCsvFile(rawPayload: ExportPayload): GeneratedExportFile {
  const payload = sanitizeExportPayload(rawPayload);
  const csv = buildCsvText(payload.columns, payload.rows);
  // Prefix UTF-8 BOM so Excel and Android viewers preserve unicode symbols cleanly
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  return {
    blob,
    fileName: `${toSafeFileStem(payload.title)}-cleaned.csv`,
    mimeType: 'text/csv',
  };
}

// ============================================================================
// 4b. JSON Export (Clean Pretty-Printed UTF-8 Array of Ordered Objects)
// ============================================================================
export function buildJsonText(columns: string[], rows: Record<string, string>[]): string {
  const ordered = rows.map((row) => {
    const obj: Record<string, string> = {};
    columns.forEach((col) => {
      obj[col] = row[col] ?? '';
    });
    return obj;
  });
  return JSON.stringify(ordered, null, 2);
}

export function generateJsonFile(rawPayload: ExportPayload): GeneratedExportFile {
  const payload = sanitizeExportPayload(rawPayload);
  const jsonText = buildJsonText(payload.columns, payload.rows);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8;' });
  return {
    blob,
    fileName: `${toSafeFileStem(payload.title)}-cleaned.json`,
    mimeType: 'application/json',
  };
}

// ============================================================================
// 5. ZIP Bundle Export (Includes Cleaned PDF, DOCX, XLSX, CSV, JSON & Summary)
// ============================================================================
export async function generateZipBundleFile(
  rawPayload: ExportPayload,
  options?: { includePdfDocx?: boolean }
): Promise<GeneratedExportFile> {
  const payload = sanitizeExportPayload(rawPayload);
  if (payload.columns.length === 0) {
    throw new Error('Cannot generate ZIP archive: no structured columns are available to export.');
  }

  const includePdfDocx = options?.includePdfDocx !== false;
  const zip = new JSZip();
  const stem = toSafeFileStem(payload.title);

  const csvFile = generateCsvFile(payload);
  const jsonFile = generateJsonFile(payload);
  const excelFile = await generateExcelFile(payload);

  zip.file(csvFile.fileName, await csvFile.blob.arrayBuffer());
  zip.file(jsonFile.fileName, await jsonFile.blob.arrayBuffer());
  zip.file(excelFile.fileName, await excelFile.blob.arrayBuffer());

  const includedFileNames: string[] = [];
  if (includePdfDocx) {
    const pdfFile = generatePdfFile(payload);
    const docxFile = await generateDocxFile(payload);
    zip.file(pdfFile.fileName, await pdfFile.blob.arrayBuffer());
    zip.file(docxFile.fileName, await docxFile.blob.arrayBuffer());
    includedFileNames.push(pdfFile.fileName, docxFile.fileName);
  }
  includedFileNames.push(excelFile.fileName, csvFile.fileName, jsonFile.fileName);

  const summaryText = [
    `DataClean AI — Cleaned Export Bundle`,
    `====================================`,
    `Project Title: ${payload.title || 'DataClean AI Export'}`,
    `Exported At: ${getExportTimestamp()}`,
    `Rows Exported: ${payload.rows.length}`,
    `Columns (${payload.columns.length}): ${payload.columns.join(', ')}`,
    `Fixes Applied: ${payload.issuesFixedCount}`,
    `Original File Protection: Original uploaded files are never modified.`,
    '',
    'Summary & Cleaning Notes:',
    payload.summary || 'Cleaned dataset generated by DataClean AI.',
    '',
    'Included Files:',
    ...includedFileNames.map((name) => `- ${name}`),
    ...(includePdfDocx
      ? []
      : ['', 'Note: PDF and DOCX report exports require an active Medium, Long, or Very Long plan.']),
  ].join('\n');

  zip.file('cleaning-summary.txt', summaryText);

  const blob = await zip.generateAsync({
    type: 'blob',
    mimeType: 'application/zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  return {
    blob,
    fileName: `${stem}-cleaned-bundle.zip`,
    mimeType: 'application/zip',
  };
}

export async function generateExportByFormat(
  format: ExportFormat,
  payload: ExportPayload,
  options?: { includePdfDocx?: boolean }
): Promise<GeneratedExportFile> {
  switch (format) {
    case 'pdf':
      return generatePdfFile(payload);
    case 'docx':
      return generateDocxFile(payload);
    case 'xlsx':
      return generateExcelFile(payload);
    case 'csv':
      return generateCsvFile(payload);
    case 'json':
      return generateJsonFile(payload);
    case 'zip':
      return generateZipBundleFile(payload, options);
  }
}

export async function downloadExportByFormat(
  format: ExportFormat,
  payload: ExportPayload
): Promise<GeneratedExportFile> {
  let includePdfDocx = true;

  // Server-authoritative entitlement check for paid-only PDF/DOCX exports (Audit Fix 3.4)
  if (format === 'pdf' || format === 'docx' || format === 'zip') {
    if (!auth.currentUser) {
      if (format === 'pdf' || format === 'docx') {
        throw new Error('Please sign in with a verified account to export PDF or Word (DOCX) reports.');
      }
      includePdfDocx = false;
    } else {
      const decision = await authorizeExportFormat(format);
      includePdfDocx = decision.allowPdfDocxExport;
    }
  }

  const generated = await generateExportByFormat(format, payload, { includePdfDocx });
  triggerCrossPlatformDownload(generated.blob, generated.fileName);
  return generated;
}
