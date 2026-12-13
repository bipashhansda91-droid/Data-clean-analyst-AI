import Papa from 'papaparse';
import {
  analyzeDatasetQuality,
  isMissingCellValue,
  parseTabularTextPreview,
  runLocalDeterministicClean,
} from './dataQuality';
import {
  buildBeforeAfterCleaningChart,
  buildChartSeries,
  buildTimeTrendSeries,
  computeDataQualityScore,
  detectColumnProfiles,
  detectDatasetPatternsAndInsights,
  formatMetricNumber,
  type ChartSeriesResult,
  type ColumnProfile,
  type DataQualityScoreBreakdown,
  type DatasetInsightItem,
  type DetectedColumnType,
} from './dataAnalytics';
import type { CleaningChange } from '../types';

export interface InstantCleanOptions {
  deduplicate?: boolean;
  standardizeDates?: boolean;
  normalizeContacts?: boolean;
  fixCasing?: boolean;
  flagMissing?: boolean;
}

export interface InstantEntryFieldSchema {
  name: string;
  excelLetter: string;
  detectedType: DetectedColumnType;
  filledCount: number;
  missingCount: number;
  completenessPercent: number;
  sampleValue: string;
}

export interface InstantAnalystKpi {
  label: string;
  value: string;
  detail: string;
}

export interface InstantAnalystBundle {
  qualityScore: DataQualityScoreBreakdown;
  beforeQualityScore: DataQualityScoreBreakdown | null;
  scoreDelta: number;
  profiles: ColumnProfile[];
  insights: DatasetInsightItem[];
  primaryChart: ChartSeriesResult | null;
  trendChart: ChartSeriesResult | null;
  beforeAfterChart: ChartSeriesResult | null;
  kpis: InstantAnalystKpi[];
}

export interface InstantEntryBundle {
  sourceKind: 'tabular' | 'ai_extracted' | 'structured_text';
  recordCount: number;
  readyRecordsCount: number;
  needsAttentionCount: number;
  fields: InstantEntryFieldSchema[];
  summary: string;
}

export interface InstantCleanBundle {
  columns: string[];
  rows: Record<string, string>[];
  summary: string;
  changes: CleaningChange[];
  stats: {
    originalRows: number;
    cleanedRows: number;
    duplicatesRemoved: number;
    fieldsNormalized: number;
    missingFlagged: number;
    totalFixes: number;
  };
}

export interface InstantUploadPipelineResult {
  fileName: string;
  processedAt: string;
  originalBaseline: {
    columns: string[];
    rows: Record<string, string>[];
  } | null;
  cleaned: InstantCleanBundle;
  analyst: InstantAnalystBundle;
  entry: InstantEntryBundle;
  combinedSummary: string;
}

const MAX_AUTO_CLEAN_ROWS = 200;
const MAX_AUTO_COLUMNS = 30;

const EMAIL_FIND_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const PHONE_FIND_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3,5}\)?[\s.-]?)\d{3,5}[\s.-]?\d{4}/;
const DATE_FIND_RE =
  /\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})\b/;
const CURRENCY_FIND_RE = /(?:[₹$€£¥]\s*[\d,]+(?:\.\d{1,2})?|\b[\d,]+(?:\.\d{1,2})?\s*(?:INR|USD|EUR|GBP|Rs\.?)\b)/i;
const PIN_FIND_RE = /\b[1-9]\d{5}\b/;

function sanitizeHeaderName(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .replace(/^[-*•\d.)\s]+/, '')
    .replace(/[:\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return `Field ${fallbackIndex + 1}`;
  return cleaned.slice(0, 60);
}

/**
 * Deterministically extracts structured Data Entry records from unstructured text
 * (PDFs, Word docs, notes, emails, invoices) when no spreadsheet table was present.
 */
export function extractStructuredEntryFromText(
  rawText: string,
  fileName?: string
): {
  columns: string[];
  rows: Record<string, string>[];
  summary: string;
} {
  const text = String(rawText || '').trim();
  if (!text) {
    return { columns: [], rows: [], summary: 'No readable text found for structured entry.' };
  }

  // 1. Check if rawText is actually tabular CSV/TSV
  const tabular = parseTabularTextPreview(text);
  if (tabular.columns.length >= 2 && tabular.rows.length > 0) {
    return {
      columns: tabular.columns.slice(0, MAX_AUTO_COLUMNS),
      rows: tabular.rows.slice(0, MAX_AUTO_CLEAN_ROWS),
      summary: `Structured ${Math.min(tabular.rows.length, MAX_AUTO_CLEAN_ROWS)} tabular entry records across ${Math.min(tabular.columns.length, MAX_AUTO_COLUMNS)} fields.`,
    };
  }

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { columns: [], rows: [], summary: 'No non-empty lines found for structured entry.' };
  }

  // 2. Try parsing Key: Value structured blocks (invoices, forms, contact cards, CRM notes)
  const kvLineRegex = /^([A-Za-z][A-Za-z0-9\s/_#().-]{1,36})\s*[:\-–—]\s*(.+)$/;
  const kvMatches = lines.filter((line) => kvLineRegex.test(line));

  if (kvMatches.length >= 2 && kvMatches.length / lines.length >= 0.45) {
    const records: Record<string, string>[] = [];
    const columnOrder: string[] = [];
    const columnSet = new Set<string>();
    let current: Record<string, string> = {};

    const rawBlocks = text.split(/\r?\n\s*\r?\n/);
    if (rawBlocks.length > 1) {
      for (const block of rawBlocks) {
        const blockLines = block
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const rec: Record<string, string> = {};
        for (const bl of blockLines) {
          const m = bl.match(kvLineRegex);
          if (!m) continue;
          const key = sanitizeHeaderName(m[1], columnOrder.length);
          const val = m[2].trim();
          if (!columnSet.has(key) && columnOrder.length < MAX_AUTO_COLUMNS) {
            columnSet.add(key);
            columnOrder.push(key);
          }
          if (columnSet.has(key)) {
            rec[key] = rec[key] ? `${rec[key]}; ${val}` : val;
          }
        }
        if (Object.keys(rec).length > 0) {
          records.push(rec);
        }
        if (records.length >= MAX_AUTO_CLEAN_ROWS) break;
      }
    } else {
      for (const line of lines) {
        const m = line.match(kvLineRegex);
        if (!m) continue;
        const key = sanitizeHeaderName(m[1], columnOrder.length);
        const val = m[2].trim();
        if (key in current && Object.keys(current).length >= 2) {
          records.push(current);
          current = {};
          if (records.length >= MAX_AUTO_CLEAN_ROWS) break;
        }
        if (!columnSet.has(key) && columnOrder.length < MAX_AUTO_COLUMNS) {
          columnSet.add(key);
          columnOrder.push(key);
        }
        if (columnSet.has(key)) {
          current[key] = val;
        }
      }
      if (Object.keys(current).length > 0 && records.length < MAX_AUTO_CLEAN_ROWS) {
        records.push(current);
      }
    }

    if (columnOrder.length >= 2 && records.length > 0) {
      const normalizedRows = records.map((rec) => {
        const row: Record<string, string> = {};
        for (const col of columnOrder) {
          row[col] = rec[col] ?? '';
        }
        return row;
      });
      return {
        columns: columnOrder,
        rows: normalizedRows,
        summary: `Extracted ${normalizedRows.length} structured key-value entry record${normalizedRows.length === 1 ? '' : 's'} across ${columnOrder.length} fields${fileName ? ` from "${fileName}"` : ''}.`,
      };
    }
  }

  // 3. Fallback: parse each meaningful line into a structured Data Entry record
  //    and automatically pull out detected Email, Phone, Date, Amount, and PIN Code entities.
  const limitedLines = lines.slice(0, MAX_AUTO_CLEAN_ROWS);
  const extractedItems = limitedLines.map((line, idx) => {
    const cleanLine = line.replace(/^[-*•\d.)]+\s+/, '').trim();
    const email = cleanLine.match(EMAIL_FIND_RE)?.[0] || '';
    const date = cleanLine.match(DATE_FIND_RE)?.[0] || '';
    const amount = cleanLine.match(CURRENCY_FIND_RE)?.[0] || '';
    const phone = cleanLine.match(PHONE_FIND_RE)?.[0] || '';
    const pin = cleanLine.match(PIN_FIND_RE)?.[0] || '';
    return {
      entryId: `ENT-${String(idx + 1).padStart(3, '0')}`,
      recordText: cleanLine.slice(0, 260),
      email,
      phone,
      date,
      amount,
      pin,
    };
  });

  const hasEmail = extractedItems.some((item) => Boolean(item.email));
  const hasPhone = extractedItems.some((item) => Boolean(item.phone));
  const hasDate = extractedItems.some((item) => Boolean(item.date));
  const hasAmount = extractedItems.some((item) => Boolean(item.amount));
  const hasPin = extractedItems.some((item) => Boolean(item.pin));

  const columns: string[] = ['Entry ID', 'Record'];
  if (hasEmail) columns.push('Email');
  if (hasPhone) columns.push('Phone');
  if (hasDate) columns.push('Date');
  if (hasAmount) columns.push('Amount');
  if (hasPin) columns.push('PIN Code');

  const rows: Record<string, string>[] = extractedItems.map((item) => {
    const row: Record<string, string> = {
      'Entry ID': item.entryId,
      Record: item.recordText,
    };
    if (hasEmail) row.Email = item.email;
    if (hasPhone) row.Phone = item.phone;
    if (hasDate) row.Date = item.date;
    if (hasAmount) row.Amount = item.amount;
    if (hasPin) row['PIN Code'] = item.pin;
    return row;
  });

  return {
    columns,
    rows,
    summary: `Structured ${rows.length} entry record${rows.length === 1 ? '' : 's'} across ${columns.length} detected field${columns.length === 1 ? '' : 's'}${fileName ? ` from "${fileName}"` : ''}.`,
  };
}

function serializeTableToCsv(columns: string[], rows: Record<string, string>[]): string {
  const safeRows = rows.slice(0, MAX_AUTO_CLEAN_ROWS).map((row) => {
    const out: Record<string, string> = {};
    for (const col of columns) {
      out[col] = String(row[col] ?? '');
    }
    return out;
  });
  return Papa.unparse({ fields: columns, data: safeRows });
}

/**
 * Computes live Analyst + Data Entry bundles for any current dataset snapshot,
 * keeping all three same-page sections synchronized after upload or inline edits.
 */
export function computeInstantAnalyticsAndEntry(input: {
  columns: string[];
  rows: Record<string, string>[];
  originalBaseline?: { columns: string[]; rows: Record<string, string>[] } | null;
  sourceKind?: 'tabular' | 'ai_extracted' | 'structured_text';
  fileName?: string;
}): {
  analyst: InstantAnalystBundle;
  entry: InstantEntryBundle;
} {
  const { columns, rows, originalBaseline = null, sourceKind = 'tabular', fileName } = input;

  const qualityScore = computeDataQualityScore(columns, rows);
  const beforeQualityScore =
    originalBaseline && originalBaseline.columns.length > 0 && originalBaseline.rows.length > 0
      ? computeDataQualityScore(originalBaseline.columns, originalBaseline.rows)
      : null;
  const scoreDelta = beforeQualityScore ? qualityScore.score - beforeQualityScore.score : 0;

  const profiles = detectColumnProfiles(columns, rows);
  const insights = detectDatasetPatternsAndInsights(columns, rows);
  const report = analyzeDatasetQuality(columns, rows, { treatNaAsMissing: false });

  const numericProfiles = profiles.filter(
    (p) => (p.detectedType === 'number' || p.detectedType === 'currency') && p.sum !== null
  );
  const primaryNumeric = numericProfiles[0] || null;
  const primaryCategory =
    profiles.find((p) => p.detectedType === 'category' && p.uniqueCount >= 2) ||
    profiles.find((p) => p.detectedType === 'date' && p.uniqueCount >= 2) ||
    profiles[0] ||
    null;

  const primaryChart =
    rows.length > 0 && primaryCategory
      ? buildChartSeries(columns, rows, {
          chartType: 'bar',
          xColumn: primaryCategory.name,
          yColumn: primaryNumeric?.name,
          aggregation: primaryNumeric ? 'sum' : 'count',
          maxBuckets: 8,
        })
      : null;

  const trendBundle = rows.length > 0 ? buildTimeTrendSeries(columns, rows) : null;
  const trendChart = trendBundle?.monthlySeries ?? null;

  const beforeAfterChart =
    originalBaseline && originalBaseline.columns.length > 0 && originalBaseline.rows.length > 0
      ? buildBeforeAfterCleaningChart({
          beforeColumns: originalBaseline.columns,
          beforeRows: originalBaseline.rows,
          afterColumns: columns,
          afterRows: rows,
          rawRowCount: originalBaseline.rows.length,
          issuesFixedCount: Math.max(0, originalBaseline.rows.length - rows.length),
          baselineQualityScore: beforeQualityScore?.score ?? null,
        })
      : null;

  const kpis: InstantAnalystKpi[] = [
    {
      label: 'Quality Score',
      value: `${qualityScore.score}/100`,
      detail:
        scoreDelta > 0
          ? `${qualityScore.grade} (+${scoreDelta} after clean)`
          : qualityScore.grade,
    },
    {
      label: 'Data Completeness',
      value: `${qualityScore.completenessScore}%`,
      detail: `${rows.length} rows · ${columns.length} columns`,
    },
  ];

  if (primaryNumeric && primaryNumeric.sum !== null && primaryNumeric.average !== null) {
    kpis.push({
      label: `Total ${primaryNumeric.name}`,
      value: formatMetricNumber(primaryNumeric.sum),
      detail: `Avg ${formatMetricNumber(primaryNumeric.average)} · Max ${formatMetricNumber(primaryNumeric.max ?? 0)}`,
    });
  } else if (primaryCategory && primaryCategory.topValues[0]) {
    const top = primaryCategory.topValues[0];
    kpis.push({
      label: `Top ${primaryCategory.name}`,
      value: top.value.length > 18 ? `${top.value.slice(0, 17)}…` : top.value,
      detail: `${top.count} records (${top.sharePercent}%)`,
    });
  } else {
    kpis.push({
      label: 'Unique Records',
      value: `${qualityScore.uniquenessScore}%`,
      detail: `${report.exactDuplicateRows + report.nearDuplicateRows} duplicates remaining`,
    });
  }

  const totalOutliers = numericProfiles.reduce((acc, p) => acc + p.outliersCount, 0);
  kpis.push({
    label: totalOutliers > 0 ? 'Numeric Outliers' : 'Entry Readiness',
    value:
      totalOutliers > 0
        ? String(totalOutliers)
        : `${Math.max(0, rows.length - report.missingRowsCount)}/${rows.length}`,
    detail:
      totalOutliers > 0
        ? `Detected across ${numericProfiles.length} numeric col${numericProfiles.length === 1 ? '' : 's'}`
        : 'Complete structured rows',
  });

  // Build Data Entry Schema & Readiness summary
  const fields: InstantEntryFieldSchema[] = profiles.map((p) => {
    const total = p.nonEmptyCount + p.missingCount;
    const completenessPercent = total > 0 ? Math.round((p.nonEmptyCount / total) * 100) : 100;
    return {
      name: p.name,
      excelLetter: p.excelLetter,
      detectedType: p.detectedType,
      filledCount: p.nonEmptyCount,
      missingCount: p.missingCount,
      completenessPercent,
      sampleValue: p.sampleValues[0] || '',
    };
  });

  let readyRecordsCount = 0;
  for (const row of rows) {
    const hasBlank = columns.some((col) => isMissingCellValue(row[col], true));
    if (!hasBlank) readyRecordsCount += 1;
  }
  const needsAttentionCount = Math.max(0, rows.length - readyRecordsCount);

  const entrySummary =
    rows.length > 0
      ? `${rows.length} structured data entry record${rows.length === 1 ? '' : 's'} mapped across ${columns.length} typed field${columns.length === 1 ? '' : 's'}${fileName ? ` from "${fileName}"` : ''} (${readyRecordsCount} complete, ${needsAttentionCount} flagged for optional review).`
      : 'No structured entry records yet. Upload a file or add your first record below.';

  return {
    analyst: {
      qualityScore,
      beforeQualityScore,
      scoreDelta,
      profiles,
      insights,
      primaryChart,
      trendChart,
      beforeAfterChart,
      kpis,
    },
    entry: {
      sourceKind,
      recordCount: rows.length,
      readyRecordsCount,
      needsAttentionCount,
      fields,
      summary: entrySummary,
    },
  };
}

/**
 * Runs the unified post-upload pipeline automatically:
 * 1) Entry extraction (tabular or unstructured text/PDF/DOCX -> structured records)
 * 2) Automated Data Cleaning (deduplication, casing, contact/date/PIN standardization, NA flagging)
 * 3) Live Data Analyst (KPIs, quality score lift, column profiles, charts, and automated insights)
 */
export async function runInstantUploadPipeline(
  input: {
    fileName: string;
    fileType: string;
    rawText: string;
    parsedColumns: string[];
    parsedRows: Record<string, string>[];
    cleanOptions?: InstantCleanOptions;
  },
  aiExtractor?: (rawText: string) => Promise<{
    columns: string[];
    rows: Record<string, string>[];
    summary: string;
  } | null>
): Promise<InstantUploadPipelineResult> {
  const { fileName, rawText, cleanOptions } = input;
  const processedAt = new Date().toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });

  let sourceCols = (input.parsedColumns || []).slice(0, MAX_AUTO_COLUMNS);
  let sourceRows = (input.parsedRows || []).slice(0, MAX_AUTO_CLEAN_ROWS);
  let sourceKind: 'tabular' | 'ai_extracted' | 'structured_text' = 'tabular';

  // If parser returned no tabular rows, automatically extract structured records (AI first, deterministic fallback)
  if ((sourceCols.length === 0 || sourceRows.length === 0) && rawText.trim()) {
    const parsedFromText = parseTabularTextPreview(rawText);
    if (parsedFromText.columns.length >= 2 && parsedFromText.rows.length > 0) {
      sourceCols = parsedFromText.columns.slice(0, MAX_AUTO_COLUMNS);
      sourceRows = parsedFromText.rows.slice(0, MAX_AUTO_CLEAN_ROWS);
      sourceKind = 'tabular';
    } else {
      let aiExtracted: {
        columns: string[];
        rows: Record<string, string>[];
        summary: string;
      } | null = null;
      if (aiExtractor) {
        try {
          aiExtracted = await aiExtractor(rawText);
        } catch {
          aiExtracted = null;
        }
      }

      if (aiExtracted && aiExtracted.columns.length > 0 && aiExtracted.rows.length > 0) {
        sourceCols = aiExtracted.columns.slice(0, MAX_AUTO_COLUMNS);
        sourceRows = aiExtracted.rows.slice(0, MAX_AUTO_CLEAN_ROWS);
        sourceKind = 'ai_extracted';
      } else {
        const structured = extractStructuredEntryFromText(rawText, fileName);
        sourceCols = structured.columns.slice(0, MAX_AUTO_COLUMNS);
        sourceRows = structured.rows.slice(0, MAX_AUTO_CLEAN_ROWS);
        sourceKind = 'structured_text';
      }
    }
  }

  if (sourceCols.length === 0 || sourceRows.length === 0) {
    const emptySnapshot = computeInstantAnalyticsAndEntry({
      columns: [],
      rows: [],
      originalBaseline: null,
      sourceKind,
      fileName,
    });
    return {
      fileName,
      processedAt,
      originalBaseline: null,
      cleaned: {
        columns: [],
        rows: [],
        summary: `Uploaded "${fileName}", but no structured records were detected automatically.`,
        changes: [],
        stats: {
          originalRows: 0,
          cleanedRows: 0,
          duplicatesRemoved: 0,
          fieldsNormalized: 0,
          missingFlagged: 0,
          totalFixes: 0,
        },
      },
      analyst: emptySnapshot.analyst,
      entry: emptySnapshot.entry,
      combinedSummary: `Uploaded "${fileName}", but no structured rows were found.`,
    };
  }

  // Snapshot original baseline BEFORE cleaning so Before vs. After diff is always accurate
  const originalBaseline = {
    columns: [...sourceCols],
    rows: sourceRows.map((r) => ({ ...r })),
  };

  // Run deterministic auto-cleaning immediately
  const csvForClean = serializeTableToCsv(originalBaseline.columns, originalBaseline.rows);
  const localClean = runLocalDeterministicClean(csvForClean, {
    deduplicate: cleanOptions?.deduplicate ?? true,
    standardizeDates: cleanOptions?.standardizeDates ?? true,
    normalizeContacts: cleanOptions?.normalizeContacts ?? true,
    fixCasing: cleanOptions?.fixCasing ?? true,
    flagMissing: cleanOptions?.flagMissing ?? true,
  });

  const cleanedColumns = localClean.columns.length > 0 ? localClean.columns : originalBaseline.columns;
  const cleanedRows = localClean.rows.length > 0 ? localClean.rows : originalBaseline.rows;
  const totalFixes =
    localClean.stats.duplicatesRemoved +
    localClean.stats.fieldsNormalized +
    localClean.stats.missingFlagged;

  const { analyst, entry } = computeInstantAnalyticsAndEntry({
    columns: cleanedColumns,
    rows: cleanedRows,
    originalBaseline,
    sourceKind,
    fileName,
  });

  const cleanSummary =
    totalFixes > 0
      ? `Cleaned "${fileName}": ${originalBaseline.rows.length} → ${cleanedRows.length} rows (${localClean.stats.duplicatesRemoved} duplicate${localClean.stats.duplicatesRemoved === 1 ? '' : 's'} removed, ${localClean.stats.fieldsNormalized} field${localClean.stats.fieldsNormalized === 1 ? '' : 's'} standardized, ${localClean.stats.missingFlagged} missing marked NA).`
      : `Verified "${fileName}": ${cleanedRows.length} structured rows across ${cleanedColumns.length} columns — already clean and ready for analysis and data entry.`;

  const combinedSummary = `${cleanSummary} Quality score: ${analyst.qualityScore.score}/100 (${analyst.qualityScore.grade}). ${entry.recordCount} structured Data Entry records ready.`;

  return {
    fileName,
    processedAt,
    originalBaseline,
    cleaned: {
      columns: cleanedColumns,
      rows: cleanedRows,
      summary: cleanSummary,
      changes: localClean.changes,
      stats: {
        originalRows: originalBaseline.rows.length,
        cleanedRows: cleanedRows.length,
        duplicatesRemoved: localClean.stats.duplicatesRemoved,
        fieldsNormalized: localClean.stats.fieldsNormalized,
        missingFlagged: localClean.stats.missingFlagged,
        totalFixes,
      },
    },
    analyst,
    entry,
    combinedSummary,
  };
}
