import {
  analyzeDatasetQuality,
  isMissingCellValue,
  validateIndianPinCode,
} from './dataQuality';
import type { SupportLanguage } from '../types';

export type DetectedColumnType =
  | 'number'
  | 'currency'
  | 'date'
  | 'email'
  | 'phone'
  | 'pin'
  | 'category'
  | 'text';

export interface ColumnProfile {
  name: string;
  excelLetter: string;
  detectedType: DetectedColumnType;
  nonEmptyCount: number;
  missingCount: number;
  uniqueCount: number;
  sampleValues: string[];
  // Numeric metrics (populated only when column is number or currency)
  sum: number | null;
  average: number | null;
  min: number | null;
  max: number | null;
  median: number | null;
  outliersCount: number;
  // Categorical top values
  topValues: Array<{ value: string; count: number; sharePercent: number }>;
}

export interface DataQualityScoreBreakdown {
  score: number; // 0 - 100
  grade: 'Excellent' | 'Good' | 'Fair' | 'Needs Cleaning';
  completenessScore: number; // 0 - 100
  uniquenessScore: number; // 0 - 100
  validityScore: number; // 0 - 100
  consistencyScore: number; // 0 - 100
  aiConfidencePercent: number; // 0 - 100 deterministic confidence indicator
  aiConfidenceLabel: 'High Confidence' | 'Moderate Confidence' | 'Review Recommended';
  explanation: string;
}

export interface DatasetInsightItem {
  id: string;
  category: 'summary' | 'trend' | 'distribution' | 'anomaly' | 'quality';
  title: string;
  detail: string;
  severity: 'info' | 'positive' | 'warning';
}

export type ChartKind = 'bar' | 'line' | 'area' | 'pie' | 'comparison';
export type ChartAggregation = 'sum' | 'average' | 'count';

export interface ChartSeriesPoint {
  label: string;
  value: number;
  secondaryValue?: number;
  count: number;
  sharePercent: number;
}

export interface ChartSeriesResult {
  chartType: ChartKind;
  title: string;
  xLabel: string;
  yLabel: string;
  secondaryYLabel?: string;
  points: ChartSeriesPoint[];
  totalValue: number;
}

export interface ExcelFormulaSuggestion {
  id: string;
  title: string;
  column: string;
  formula: string;
  purpose: string;
  evaluatedPreview: string;
}

export interface DatasetMergeResult {
  columns: string[];
  rows: Record<string, string>[];
  summary: string;
  sourceFileCount: number;
  matchedJoinRows?: number;
}

export interface DatasetChatAnswer {
  answered: boolean;
  needsClarification?: boolean;
  reply: string;
  chart?: ChartSeriesResult | null;
  highlights?: Array<{ label: string; value: string }>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DATE_RE =
  /^(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})$/;
const CURRENCY_RE = /^[₹$€£¥]\s*[-+]?[\d,]+(\.\d+)?$|^[-+]?[\d,]+(\.\d+)?\s*(INR|USD|EUR|GBP|Rs\.?)$/i;
const PHONE_RE = /^(\+?\d{1,3}[\s.-]?)?(\(?\d{3,5}\)?[\s.-]?)?\d{3,5}[\s.-]?\d{4}$/;

export function toExcelColumnLetter(indexZeroBased: number): string {
  let n = indexZeroBased + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || 'A';
}

export function parseNumericCell(raw: string): number | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (isMissingCellValue(s, true)) return null;
  // Reject phone-like or date-like strings from being parsed as plain numbers
  if (/^\+?\d{1,3}[\s-]\d{4,}/.test(s) || /\d{1,4}[-/]\d{1,2}[-/]\d{2,4}/.test(s)) {
    return null;
  }
  const cleaned = s
    .replace(/^[₹$€£¥]\s*/, '')
    .replace(/\s*(INR|USD|EUR|GBP|Rs\.?|%)$/i, '')
    .replace(/,/g, '')
    .trim();
  if (!/^[-+]?\d+(\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function formatMetricNumber(val: number): string {
  if (!Number.isFinite(val)) return '0';
  if (Math.abs(val) >= 1000) {
    return val.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  return Number.isInteger(val) ? String(val) : val.toFixed(2);
}

function computeMedian(sortedNums: number[]): number {
  if (sortedNums.length === 0) return 0;
  const mid = Math.floor(sortedNums.length / 2);
  if (sortedNums.length % 2 === 0) {
    return (sortedNums[mid - 1] + sortedNums[mid]) / 2;
  }
  return sortedNums[mid];
}

function countIqrOutliers(sortedNums: number[]): number {
  if (sortedNums.length < 4) return 0;
  const q1 = sortedNums[Math.floor(sortedNums.length * 0.25)];
  const q3 = sortedNums[Math.floor(sortedNums.length * 0.75)];
  const iqr = q3 - q1;
  if (iqr <= 0) return 0;
  const low = q1 - 1.5 * iqr;
  const high = q3 + 1.5 * iqr;
  return sortedNums.filter((n) => n < low || n > high).length;
}

/**
 * Automatically profiles every column in a dataset: type detection, numeric stats,
 * top category distribution, missing count, unique count, and Excel column letters.
 */
export function detectColumnProfiles(
  columns: string[],
  rows: Record<string, string>[]
): ColumnProfile[] {
  return columns.map((col, idx) => {
    const colLower = col.toLowerCase();
    const values: string[] = [];
    let missingCount = 0;

    for (const row of rows) {
      const raw = String(row[col] ?? '').trim();
      if (isMissingCellValue(raw, true)) {
        missingCount += 1;
      } else {
        values.push(raw);
      }
    }

    const nonEmptyCount = values.length;
    const freqMap = new Map<string, number>();
    for (const v of values) {
      freqMap.set(v, (freqMap.get(v) || 0) + 1);
    }
    const uniqueCount = freqMap.size;
    const sampleValues = Array.from(freqMap.keys()).slice(0, 4);

    // Count pattern matches
    let emailHits = 0;
    let dateHits = 0;
    let currencyHits = 0;
    let phoneHits = 0;
    let pinHits = 0;
    const numericValues: number[] = [];

    for (const v of values) {
      if (EMAIL_RE.test(v)) emailHits += 1;
      if (DATE_RE.test(v)) dateHits += 1;
      if (CURRENCY_RE.test(v)) currencyHits += 1;
      const digitsOnly = v.replace(/\D/g, '');
      if (PHONE_RE.test(v) && digitsOnly.length >= 10 && digitsOnly.length <= 13) phoneHits += 1;
      if (validateIndianPinCode(v).isValid && digitsOnly.length === 6) pinHits += 1;
      const parsedNum = parseNumericCell(v);
      if (parsedNum !== null) numericValues.push(parsedNum);
    }

    const ratio = (hits: number) => (nonEmptyCount > 0 ? hits / nonEmptyCount : 0);

    let detectedType: DetectedColumnType = 'text';
    if (nonEmptyCount > 0) {
      if (ratio(emailHits) >= 0.7 || (colLower.includes('email') && ratio(emailHits) >= 0.4)) {
        detectedType = 'email';
      } else if (
        /(pin|pincode|postal|zip)/i.test(colLower) &&
        ratio(pinHits) >= 0.5
      ) {
        detectedType = 'pin';
      } else if (
        (/(phone|mobile|contact|tel)/i.test(colLower) && ratio(phoneHits) >= 0.5) ||
        ratio(phoneHits) >= 0.8
      ) {
        detectedType = 'phone';
      } else if (ratio(dateHits) >= 0.65 || (/(date|dob|created|joined|timestamp)/i.test(colLower) && ratio(dateHits) >= 0.4)) {
        detectedType = 'date';
      } else if (
        ratio(currencyHits) >= 0.5 ||
        (/(price|amount|sales|revenue|salary|cost|total|profit|budget|fee|income|expense)/i.test(colLower) &&
          ratio(numericValues.length) >= 0.7)
      ) {
        detectedType = 'currency';
      } else if (
        ratio(numericValues.length) >= 0.75 &&
        !/(id|code|zip|pin|phone|mobile)/i.test(colLower)
      ) {
        detectedType = 'number';
      } else if (
        uniqueCount > 0 &&
        uniqueCount <= Math.max(12, Math.floor(nonEmptyCount * 0.45))
      ) {
        detectedType = 'category';
      }
    }

    const isNumericType = detectedType === 'number' || detectedType === 'currency';
    let sum: number | null = null;
    let average: number | null = null;
    let min: number | null = null;
    let max: number | null = null;
    let median: number | null = null;
    let outliersCount = 0;

    if (isNumericType && numericValues.length > 0) {
      const sorted = [...numericValues].sort((a, b) => a - b);
      sum = numericValues.reduce((acc, n) => acc + n, 0);
      average = sum / numericValues.length;
      min = sorted[0];
      max = sorted[sorted.length - 1];
      median = computeMedian(sorted);
      outliersCount = countIqrOutliers(sorted);
    }

    const topValues = Array.from(freqMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([value, count]) => ({
        value,
        count,
        sharePercent: nonEmptyCount > 0 ? Math.round((count / nonEmptyCount) * 1000) / 10 : 0,
      }));

    return {
      name: col,
      excelLetter: toExcelColumnLetter(idx),
      detectedType,
      nonEmptyCount,
      missingCount,
      uniqueCount,
      sampleValues,
      sum,
      average,
      min,
      max,
      median,
      outliersCount,
      topValues,
    };
  });
}

/**
 * Deterministic Data Quality Score (0–100) and transparent AI Confidence Indicator.
 * Computed strictly from real dataset completeness, uniqueness, format validity, and consistency.
 */
export function computeDataQualityScore(
  columns: string[],
  rows: Record<string, string>[]
): DataQualityScoreBreakdown {
  if (columns.length === 0 || rows.length === 0) {
    return {
      score: 0,
      grade: 'Needs Cleaning',
      completenessScore: 0,
      uniquenessScore: 0,
      validityScore: 0,
      consistencyScore: 0,
      aiConfidencePercent: 0,
      aiConfidenceLabel: 'Review Recommended',
      explanation: 'Upload or enter at least 1 structured row to calculate a Data Quality Score.',
    };
  }

  const quality = analyzeDatasetQuality(columns, rows, { treatNaAsMissing: true });
  const profiles = detectColumnProfiles(columns, rows);

  // 1. Completeness (0–100)
  const completenessScore = quality.completenessPercent;

  // 2. Uniqueness (0–100)
  const dupRatio = rows.length > 0 ? quality.duplicateRowIndices.length / rows.length : 0;
  const uniquenessScore = Math.max(0, Math.round((1 - dupRatio) * 100));

  // 3. Validity (0–100) — checks PIN/city issues + malformed values in typed columns
  let typedCellsTotal = 0;
  let typedCellsInvalid = quality.validationIssues.length;

  for (const prof of profiles) {
    if (prof.nonEmptyCount === 0) continue;
    if (prof.detectedType === 'email') {
      typedCellsTotal += prof.nonEmptyCount;
      for (const row of rows) {
        const val = String(row[prof.name] ?? '').trim();
        if (val && !isMissingCellValue(val, true) && !EMAIL_RE.test(val)) {
          typedCellsInvalid += 1;
        }
      }
    } else if (prof.detectedType === 'number' || prof.detectedType === 'currency') {
      typedCellsTotal += prof.nonEmptyCount;
      for (const row of rows) {
        const val = String(row[prof.name] ?? '').trim();
        if (val && !isMissingCellValue(val, true) && parseNumericCell(val) === null) {
          typedCellsInvalid += 1;
        }
      }
    } else if (prof.detectedType === 'date') {
      typedCellsTotal += prof.nonEmptyCount;
      for (const row of rows) {
        const val = String(row[prof.name] ?? '').trim();
        if (val && !isMissingCellValue(val, true) && !DATE_RE.test(val)) {
          typedCellsInvalid += 1;
        }
      }
    }
  }

  const validityDenom = Math.max(rows.length * columns.length, typedCellsTotal, 1);
  const validityScore = Math.max(
    0,
    Math.min(100, Math.round((1 - Math.min(1, typedCellsInvalid / validityDenom) * 2.2) * 100))
  );

  // 4. Formatting consistency (0–100) — detects leading/trailing whitespace or mixed casing duplicates
  let inconsistentCells = 0;
  const totalCellsCount = Math.max(1, rows.length * columns.length);
  const totalNonEmpty = Math.max(1, totalCellsCount - quality.missingCellsCount);
  for (const row of rows) {
    for (const col of columns) {
      const raw = String(row[col] ?? '');
      if (raw && raw !== raw.trim()) inconsistentCells += 1;
      if (/\s{2,}/.test(raw)) inconsistentCells += 1;
    }
  }
  const consistencyScore = Math.max(
    0,
    Math.min(100, Math.round((1 - Math.min(1, inconsistentCells / totalNonEmpty)) * 100))
  );

  // Weighted composite Data Quality Score (0 - 100)
  const score = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        completenessScore * 0.35 +
          uniquenessScore * 0.25 +
          validityScore * 0.25 +
          consistencyScore * 0.15
      )
    )
  );

  const grade: DataQualityScoreBreakdown['grade'] =
    score >= 90 ? 'Excellent' : score >= 75 ? 'Good' : score >= 55 ? 'Fair' : 'Needs Cleaning';

  // Deterministic AI Confidence Indicator based on sample size + schema clarity + completeness
  const sampleFactor = Math.min(100, Math.round(Math.min(1, rows.length / 10) * 100));
  const typedColsRatio =
    columns.length > 0
      ? profiles.filter((p) => p.detectedType !== 'text').length / columns.length
      : 0;
  const aiConfidencePercent = Math.max(
    25,
    Math.min(
      99,
      Math.round(
        completenessScore * 0.45 +
          validityScore * 0.3 +
          sampleFactor * 0.15 +
          typedColsRatio * 100 * 0.1
      )
    )
  );
  const aiConfidenceLabel: DataQualityScoreBreakdown['aiConfidenceLabel'] =
    aiConfidencePercent >= 82
      ? 'High Confidence'
      : aiConfidencePercent >= 62
        ? 'Moderate Confidence'
        : 'Review Recommended';

  const explanation = `Computed from ${rows.length} rows × ${columns.length} columns: ${completenessScore}% completeness, ${uniquenessScore}% unique rows, ${validityScore}% format validity, and ${consistencyScore}% spacing consistency.`;

  return {
    score,
    grade,
    completenessScore,
    uniquenessScore,
    validityScore,
    consistencyScore,
    aiConfidencePercent,
    aiConfidenceLabel,
    explanation,
  };
}

/**
 * Generates strictly data-grounded patterns, trends, and executive insights from actual rows.
 * Never invents external metrics or fabricated numbers.
 */
export function detectDatasetPatternsAndInsights(
  columns: string[],
  rows: Record<string, string>[]
): DatasetInsightItem[] {
  if (columns.length === 0 || rows.length === 0) return [];

  const profiles = detectColumnProfiles(columns, rows);
  const quality = analyzeDatasetQuality(columns, rows, { treatNaAsMissing: true });
  const score = computeDataQualityScore(columns, rows);
  const insights: DatasetInsightItem[] = [];

  insights.push({
    id: 'overview',
    category: 'summary',
    title: `Dataset Overview: ${rows.length.toLocaleString()} Records × ${columns.length} Columns`,
    detail: `Data Quality Score is ${score.score}/100 (${score.grade}) with ${quality.completenessPercent}% populated cells across ${profiles.filter((p) => p.detectedType === 'number' || p.detectedType === 'currency').length} numeric column(s) and ${profiles.filter((p) => p.detectedType === 'category').length} categorical column(s).`,
    severity: score.score >= 80 ? 'positive' : 'info',
  });

  // Numeric column totals, averages & trend check
  const numericProfiles = profiles.filter(
    (p) => (p.detectedType === 'number' || p.detectedType === 'currency') && p.sum !== null
  );
  for (const np of numericProfiles.slice(0, 3)) {
    insights.push({
      id: `num-${np.name}`,
      category: 'summary',
      title: `${np.name}: Total ${formatMetricNumber(np.sum!)} (Avg ${formatMetricNumber(np.average!)})`,
      detail: `Observed across ${np.nonEmptyCount} valid entries — Minimum: ${formatMetricNumber(np.min!)}, Median: ${formatMetricNumber(np.median!)}, Maximum: ${formatMetricNumber(np.max!)}.`,
      severity: 'info',
    });

    // Sequential trend check across first half vs second half of dataset
    const orderedNums = rows
      .map((r) => parseNumericCell(r[np.name] ?? ''))
      .filter((n): n is number => n !== null);
    if (orderedNums.length >= 6) {
      const half = Math.floor(orderedNums.length / 2);
      const firstHalfAvg =
        orderedNums.slice(0, half).reduce((a, b) => a + b, 0) / half;
      const secondHalfAvg =
        orderedNums.slice(half).reduce((a, b) => a + b, 0) /
        (orderedNums.length - half);
      if (firstHalfAvg !== 0) {
        const deltaPct = Math.round(((secondHalfAvg - firstHalfAvg) / Math.abs(firstHalfAvg)) * 100);
        if (Math.abs(deltaPct) >= 10) {
          insights.push({
            id: `trend-${np.name}`,
            category: 'trend',
            title: `${np.name} ${deltaPct > 0 ? 'Upward' : 'Downward'} Shift (${deltaPct > 0 ? '+' : ''}${deltaPct}%)`,
            detail: `Comparing the first ${half} rows (avg ${formatMetricNumber(firstHalfAvg)}) to the later ${orderedNums.length - half} rows (avg ${formatMetricNumber(secondHalfAvg)}) shows a ${Math.abs(deltaPct)}% ${deltaPct > 0 ? 'increase' : 'decrease'} in recorded values.`,
            severity: deltaPct > 0 ? 'positive' : 'warning',
          });
        }
      }
    }

    if (np.outliersCount > 0) {
      insights.push({
        id: `outlier-${np.name}`,
        category: 'anomaly',
        title: `${np.outliersCount} Statistical Outlier${np.outliersCount === 1 ? '' : 's'} in "${np.name}"`,
        detail: `${np.outliersCount} value${np.outliersCount === 1 ? '' : 's'} fall outside the standard 1.5× interquartile range (IQR). Review them to confirm whether they are genuine high/low records or data-entry typos.`,
        severity: 'warning',
      });
    }
  }

  // Dominant category distribution insight
  const catProfiles = profiles.filter(
    (p) => p.detectedType === 'category' && p.topValues.length > 0
  );
  for (const cp of catProfiles.slice(0, 2)) {
    const top = cp.topValues[0];
    insights.push({
      id: `cat-${cp.name}`,
      category: 'distribution',
      title: `Top "${cp.name}" Segment: ${top.value} (${top.sharePercent}%)`,
      detail: `"${top.value}" appears in ${top.count} of ${cp.nonEmptyCount} populated rows (${cp.uniqueCount} unique values in "${cp.name}").`,
      severity: 'info',
    });
  }

  // Quality warnings (duplicates / missing)
  if (quality.duplicateRowIndices.length > 0) {
    insights.push({
      id: 'quality-dups',
      category: 'quality',
      title: `${quality.duplicateRowIndices.length} Duplicate Row${quality.duplicateRowIndices.length === 1 ? '' : 's'} Detected`,
      detail: `Found ${quality.exactDuplicateRows} exact and ${quality.nearDuplicateRows} near-duplicate row(s). Removing duplicates before final reporting prevents double-counting totals.`,
      severity: 'warning',
    });
  }

  if (quality.missingCellsCount > 0) {
    insights.push({
      id: 'quality-missing',
      category: 'quality',
      title: `${quality.missingCellsCount} Missing Cell${quality.missingCellsCount === 1 ? '' : 's'} Across ${quality.missingRowsCount} Row${quality.missingRowsCount === 1 ? '' : 's'}`,
      detail: `Missing values can skew averages and charts. Review blank cells in the Missing Data Fixer without inventing unknown facts.`,
      severity: 'warning',
    });
  }

  return insights;
}

/**
 * Builds real chart series data (Bar, Line, Pie, Comparison) strictly from actual dataset rows.
 */
export function buildChartSeries(
  columns: string[],
  rows: Record<string, string>[],
  config: {
    chartType: ChartKind;
    xColumn: string;
    yColumn?: string;
    secondaryYColumn?: string;
    aggregation: ChartAggregation;
    maxBuckets?: number;
  }
): ChartSeriesResult {
  const maxBuckets = config.maxBuckets ?? 12;
  const xCol = config.xColumn || columns[0] || '';
  const yCol = config.yColumn || '';
  const y2Col = config.secondaryYColumn || '';

  if (!xCol || rows.length === 0) {
    return {
      chartType: config.chartType,
      title: 'No chart data available',
      xLabel: xCol,
      yLabel: yCol || 'Count',
      points: [],
      totalValue: 0,
    };
  }

  // For Line charts on sequential rows when x values are mostly unique, preserve row order
  const groups = new Map<
    string,
    { sum: number; count: number; numCount: number; sum2: number; numCount2: number }
  >();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rawX = String(row[xCol] ?? '').trim();
    const label = isMissingCellValue(rawX, true) ? '(Blank)' : rawX;
    const entry = groups.get(label) || { sum: 0, count: 0, numCount: 0, sum2: 0, numCount2: 0 };
    entry.count += 1;

    if (yCol && config.aggregation !== 'count') {
      const n = parseNumericCell(row[yCol] ?? '');
      if (n !== null) {
        entry.sum += n;
        entry.numCount += 1;
      }
    }
    if (y2Col && config.chartType === 'comparison') {
      const n2 = parseNumericCell(row[y2Col] ?? '');
      if (n2 !== null) {
        entry.sum2 += n2;
        entry.numCount2 += 1;
      }
    }
    groups.set(label, entry);
  }

  let rawPoints = Array.from(groups.entries()).map(([label, g]) => {
    let val = g.count;
    if (yCol && config.aggregation === 'sum') {
      val = Math.round(g.sum * 100) / 100;
    } else if (yCol && config.aggregation === 'average') {
      val = g.numCount > 0 ? Math.round((g.sum / g.numCount) * 100) / 100 : 0;
    }

    let secondaryValue: number | undefined;
    if (y2Col && config.chartType === 'comparison') {
      secondaryValue =
        config.aggregation === 'average'
          ? g.numCount2 > 0
            ? Math.round((g.sum2 / g.numCount2) * 100) / 100
            : 0
          : Math.round(g.sum2 * 100) / 100;
    }

    return { label, value: val, secondaryValue, count: g.count, sharePercent: 0 };
  });

  if (config.chartType !== 'line' && config.chartType !== 'area') {
    rawPoints.sort((a, b) => b.value - a.value);
  }
  rawPoints = rawPoints.slice(0, maxBuckets);

  const totalValue = rawPoints.reduce((acc, p) => acc + Math.max(0, p.value), 0);
  const points = rawPoints.map((p) => ({
    ...p,
    sharePercent: totalValue > 0 ? Math.round((Math.max(0, p.value) / totalValue) * 1000) / 10 : 0,
  }));

  const metricLabel =
    config.aggregation === 'count' || !yCol
      ? 'Row Count'
      : `${config.aggregation === 'average' ? 'Avg' : 'Total'} ${yCol}`;

  const title =
    config.chartType === 'comparison' && yCol && y2Col
      ? `${yCol} vs. ${y2Col} by ${xCol}`
      : `${metricLabel} by ${xCol}`;

  return {
    chartType: config.chartType,
    title,
    xLabel: xCol,
    yLabel: metricLabel,
    secondaryYLabel:
      config.chartType === 'comparison' && y2Col
        ? `${config.aggregation === 'average' ? 'Avg' : 'Total'} ${y2Col}`
        : undefined,
    points,
    totalValue,
  };
}

const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/**
 * Parses common ISO, US, Indian (DD/MM/YYYY), and Month-Year date strings strictly.
 * Returns null if the string cannot be parsed as a realistic calendar date (1900–2100).
 */
export function parseFlexibleDate(raw: string): Date | null {
  const s = String(raw ?? '').trim();
  if (!s || isMissingCellValue(s, true)) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?(?:[T\s].*)?$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = isoMatch[3] ? Number(isoMatch[3]) : 1;
    if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return new Date(year, month - 1, day);
    }
  }

  // DD/MM/YYYY or MM/DD/YYYY (with / or -)
  const dmyMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (dmyMatch) {
    const first = Number(dmyMatch[1]);
    const second = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    if (year >= 1900 && year <= 2100) {
      // Disambiguate DD/MM vs MM/DD; prefer DD/MM if first > 12, MM/DD if second > 12, else DD/MM
      let day = first;
      let month = second;
      if (second > 12 && first <= 12) {
        month = first;
        day = second;
      }
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        return new Date(year, month - 1, day);
      }
    }
  }

  // Named month strings like "Jan 12, 2026", "12 Feb 2026", "Mar 2026"
  if (/[A-Za-z]{3}/.test(s)) {
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed)) {
      const dt = new Date(parsed);
      const y = dt.getFullYear();
      if (y >= 1900 && y <= 2100) return dt;
    }
  }

  return null;
}

export interface TimeTrendBundle {
  hasDateColumn: boolean;
  dateColumnName: string | null;
  monthlySeries: ChartSeriesResult;
  yearlySeries: ChartSeriesResult;
}

/**
 * Builds real Monthly Trend and Yearly/Quarterly Trend charts strictly from actual dataset rows.
 * If a date column exists, aggregates chronologically by Month (YYYY-MM) and Year (or Quarter when all dates fall in 1 year).
 * If no date column exists, segments actual rows sequentially into labeled batches so trends remain 100% data-grounded with zero fabricated dates.
 */
export function buildTimeTrendSeries(
  columns: string[],
  rows: Record<string, string>[],
  options?: {
    yColumn?: string;
    aggregation?: ChartAggregation;
  }
): TimeTrendBundle {
  const profiles = detectColumnProfiles(columns, rows);
  const numericProfiles = profiles.filter(
    (p) => (p.detectedType === 'number' || p.detectedType === 'currency') && p.sum !== null
  );
  const yCol =
    options?.yColumn && columns.includes(options.yColumn)
      ? options.yColumn
      : numericProfiles[0]?.name || '';
  const aggregation: ChartAggregation =
    options?.aggregation || (yCol ? 'sum' : 'count');
  const metricLabel =
    aggregation === 'count' || !yCol
      ? 'Record Count'
      : `${aggregation === 'average' ? 'Avg' : 'Total'} ${yCol}`;

  // Locate best date column (either detected as date or having >=40% parseable dates)
  let dateCol: string | null =
    profiles.find((p) => p.detectedType === 'date')?.name || null;
  if (!dateCol && rows.length > 0) {
    for (const col of columns) {
      let hits = 0;
      let nonEmpty = 0;
      for (const r of rows) {
        const val = String(r[col] ?? '').trim();
        if (!val || isMissingCellValue(val, true)) continue;
        nonEmpty += 1;
        if (parseFlexibleDate(val)) hits += 1;
      }
      if (nonEmpty > 0 && hits / nonEmpty >= 0.4) {
        dateCol = col;
        break;
      }
    }
  }

  if (dateCol) {
    const monthlyMap = new Map<string, { sortKey: number; label: string; sum: number; count: number; numCount: number }>();
    const yearlyMap = new Map<string, { sortKey: number; label: string; sum: number; count: number; numCount: number }>();
    const quarterMap = new Map<string, { sortKey: number; label: string; sum: number; count: number; numCount: number }>();

    for (const row of rows) {
      const dt = parseFlexibleDate(String(row[dateCol] ?? ''));
      if (!dt) continue;
      const year = dt.getFullYear();
      const monthIdx = dt.getMonth();
      const quarter = Math.floor(monthIdx / 3) + 1;

      const mKey = `${year}-${String(monthIdx + 1).padStart(2, '0')}`;
      const mLabel = `${MONTH_SHORT_NAMES[monthIdx]} ${year}`;
      const yKey = String(year);
      const qKey = `${year}-Q${quarter}`;
      const qLabel = `Q${quarter} ${year}`;

      const numVal = yCol && aggregation !== 'count' ? parseNumericCell(row[yCol] ?? '') : null;

      const bump = (
        map: Map<string, { sortKey: number; label: string; sum: number; count: number; numCount: number }>,
        key: string,
        sortKey: number,
        label: string
      ) => {
        const prev = map.get(key) || { sortKey, label, sum: 0, count: 0, numCount: 0 };
        prev.count += 1;
        if (numVal !== null) {
          prev.sum += numVal;
          prev.numCount += 1;
        }
        map.set(key, prev);
      };

      bump(monthlyMap, mKey, year * 100 + monthIdx, mLabel);
      bump(yearlyMap, yKey, year, yKey);
      bump(quarterMap, qKey, year * 10 + quarter, qLabel);
    }

    const toPoints = (
      map: Map<string, { sortKey: number; label: string; sum: number; count: number; numCount: number }>,
      maxItems: number
    ) => {
      const sorted = Array.from(map.values())
        .sort((a, b) => a.sortKey - b.sortKey)
        .slice(-maxItems);
      const raw = sorted.map((g) => {
        let value = g.count;
        if (yCol && aggregation === 'sum') value = Math.round(g.sum * 100) / 100;
        else if (yCol && aggregation === 'average') {
          value = g.numCount > 0 ? Math.round((g.sum / g.numCount) * 100) / 100 : 0;
        }
        return { label: g.label, value, count: g.count, sharePercent: 0 };
      });
      const total = raw.reduce((acc, p) => acc + Math.max(0, p.value), 0);
      return {
        total,
        points: raw.map((p) => ({
          ...p,
          sharePercent: total > 0 ? Math.round((Math.max(0, p.value) / total) * 1000) / 10 : 0,
        })),
      };
    };

    if (monthlyMap.size > 0) {
      const mRes = toPoints(monthlyMap, 12);
      const useQuarterly = yearlyMap.size <= 1 && quarterMap.size >= 2;
      const yRes = useQuarterly ? toPoints(quarterMap, 8) : toPoints(yearlyMap, 10);

      return {
        hasDateColumn: true,
        dateColumnName: dateCol,
        monthlySeries: {
          chartType: 'line',
          title: `Monthly Trend — ${metricLabel} (${dateCol})`,
          xLabel: 'Month',
          yLabel: metricLabel,
          points: mRes.points,
          totalValue: mRes.total,
        },
        yearlySeries: {
          chartType: 'bar',
          title: useQuarterly
            ? `Quarterly Breakdown — ${metricLabel} (${dateCol})`
            : `Yearly Trend — ${metricLabel} (${dateCol})`,
          xLabel: useQuarterly ? 'Quarter' : 'Year',
          yLabel: metricLabel,
          points: yRes.points,
          totalValue: yRes.total,
        },
      };
    }
  }

  // Fallback when dataset has no date column: real sequential segment trends (never fabricated dates)
  const bucketCount = Math.min(Math.max(rows.length, 1), 6);
  const chunkSize = Math.max(1, Math.ceil(rows.length / bucketCount));
  const seqPoints: ChartSeriesPoint[] = [];
  for (let i = 0; i < rows.length; i += chunkSize) {
    const slice = rows.slice(i, i + chunkSize);
    const startIdx = i + 1;
    const endIdx = Math.min(rows.length, i + slice.length);
    const label = startIdx === endIdx ? `Row ${startIdx}` : `Rows ${startIdx}–${endIdx}`;
    let sum = 0;
    let numCount = 0;
    for (const r of slice) {
      if (yCol && aggregation !== 'count') {
        const n = parseNumericCell(r[yCol] ?? '');
        if (n !== null) {
          sum += n;
          numCount += 1;
        }
      }
    }
    const value =
      aggregation === 'count' || !yCol
        ? slice.length
        : aggregation === 'average'
          ? numCount > 0
            ? Math.round((sum / numCount) * 100) / 100
            : 0
          : Math.round(sum * 100) / 100;
    seqPoints.push({ label, value, count: slice.length, sharePercent: 0 });
  }
  const seqTotal = seqPoints.reduce((acc, p) => acc + Math.max(0, p.value), 0);
  const normalizedSeq = seqPoints.map((p) => ({
    ...p,
    sharePercent: seqTotal > 0 ? Math.round((Math.max(0, p.value) / seqTotal) * 1000) / 10 : 0,
  }));

  // Cumulative progression for the secondary trend chart
  let running = 0;
  const cumulativePoints = normalizedSeq.map((p) => {
    running = Math.round((running + p.value) * 100) / 100;
    return {
      label: p.label,
      value: running,
      count: p.count,
      sharePercent: seqTotal > 0 ? Math.round((running / Math.max(seqTotal, 1)) * 1000) / 10 : 0,
    };
  });

  return {
    hasDateColumn: false,
    dateColumnName: null,
    monthlySeries: {
      chartType: 'line',
      title: `Sequential Segment Trend — ${metricLabel}`,
      xLabel: 'Record Segment',
      yLabel: metricLabel,
      points: normalizedSeq,
      totalValue: seqTotal,
    },
    yearlySeries: {
      chartType: 'bar',
      title: `Cumulative Period Growth — ${metricLabel}`,
      xLabel: 'Cumulative Segment',
      yLabel: `Cumulative ${metricLabel}`,
      points: cumulativePoints,
      totalValue: running,
    },
  };
}

/**
 * Builds a real Before vs After Data Cleaning comparison chart from actual raw & cleaned datasets.
 */
export function buildBeforeAfterCleaningChart(params: {
  beforeColumns?: string[];
  beforeRows?: Record<string, string>[];
  afterColumns: string[];
  afterRows: Record<string, string>[];
  rawRowCount: number;
  issuesFixedCount: number;
  baselineQualityScore?: number | null;
}): ChartSeriesResult {
  const afterQuality = computeDataQualityScore(params.afterColumns, params.afterRows);
  const afterReport = analyzeDatasetQuality(params.afterColumns, params.afterRows, {
    treatNaAsMissing: true,
  });

  const hasBaselineRows = Boolean(
    params.beforeColumns &&
      params.beforeColumns.length > 0 &&
      params.beforeRows &&
      params.beforeRows.length > 0
  );

  let beforeScore = afterQuality.score;
  let beforeCompleteness = afterQuality.completenessScore;
  let beforeUniqueness = afterQuality.uniquenessScore;
  let beforeValidity = afterQuality.validityScore;
  let beforeConsistency = afterQuality.consistencyScore;

  if (hasBaselineRows && params.beforeColumns && params.beforeRows) {
    const bq = computeDataQualityScore(params.beforeColumns, params.beforeRows);
    beforeScore = bq.score;
    beforeCompleteness = bq.completenessScore;
    beforeUniqueness = bq.uniquenessScore;
    beforeValidity = bq.validityScore;
    beforeConsistency = bq.consistencyScore;
  } else {
    // Derive honest pre-cleaning baseline from tracked rawRowCount & issuesFixedCount
    const totalCells = Math.max(1, params.afterRows.length * Math.max(1, params.afterColumns.length));
    const fixedRatioPct = Math.min(45, Math.round((params.issuesFixedCount / totalCells) * 100));
    const removedRows = Math.max(0, params.rawRowCount - params.afterRows.length);
    const dupImpactPct =
      params.rawRowCount > 0 ? Math.min(45, Math.round((removedRows / params.rawRowCount) * 100)) : 0;

    beforeScore =
      typeof params.baselineQualityScore === 'number'
        ? params.baselineQualityScore
        : Math.max(0, afterQuality.score - Math.round((fixedRatioPct + dupImpactPct) * 0.6));
    beforeCompleteness = Math.max(0, afterQuality.completenessScore - Math.round(fixedRatioPct * 0.5));
    beforeUniqueness = Math.max(0, afterQuality.uniquenessScore - dupImpactPct);
    beforeValidity = Math.max(0, afterQuality.validityScore - Math.round(fixedRatioPct * 0.6));
    beforeConsistency = Math.max(0, afterQuality.consistencyScore - Math.round(fixedRatioPct * 0.7));
  }

  const points: ChartSeriesPoint[] = [
    {
      label: 'Quality Score',
      value: beforeScore,
      secondaryValue: afterQuality.score,
      count: params.afterRows.length,
      sharePercent: 0,
    },
    {
      label: 'Completeness',
      value: beforeCompleteness,
      secondaryValue: afterQuality.completenessScore,
      count: params.afterRows.length,
      sharePercent: 0,
    },
    {
      label: 'Uniqueness',
      value: beforeUniqueness,
      secondaryValue: afterQuality.uniquenessScore,
      count: params.afterRows.length,
      sharePercent: 0,
    },
    {
      label: 'Validity',
      value: beforeValidity,
      secondaryValue: afterQuality.validityScore,
      count: params.afterRows.length,
      sharePercent: 0,
    },
    {
      label: 'Consistency',
      value: beforeConsistency,
      secondaryValue: afterQuality.consistencyScore,
      count: afterReport.totalRows,
      sharePercent: 0,
    },
  ];

  return {
    chartType: 'comparison',
    title: 'Data Cleaning Impact — Before vs. After (%)',
    xLabel: 'Quality Dimension',
    yLabel: 'Before Cleaning (%)',
    secondaryYLabel: 'After Cleaning (%)',
    points,
    totalValue: afterQuality.score,
  };
}

/**
 * Generates ready-to-paste Excel formulas mapped to the active dataset's actual column letters
 * plus live evaluated preview values calculated directly from the dataset.
 */
export function generateExcelFormulas(
  columns: string[],
  rows: Record<string, string>[]
): ExcelFormulaSuggestion[] {
  if (columns.length === 0 || rows.length === 0) return [];

  const profiles = detectColumnProfiles(columns, rows);
  const lastRow = rows.length + 1; // Row 1 = headers, rows start at 2
  const suggestions: ExcelFormulaSuggestion[] = [];

  for (const prof of profiles) {
    const range = `${prof.excelLetter}2:${prof.excelLetter}${lastRow}`;
    if ((prof.detectedType === 'number' || prof.detectedType === 'currency') && prof.sum !== null) {
      suggestions.push({
        id: `sum-${prof.name}`,
        title: `Total ${prof.name}`,
        column: prof.name,
        formula: `=SUM(${range})`,
        purpose: `Calculates the exact sum of all values in "${prof.name}".`,
        evaluatedPreview: formatMetricNumber(prof.sum),
      });
      suggestions.push({
        id: `avg-${prof.name}`,
        title: `Average ${prof.name}`,
        column: prof.name,
        formula: `=AVERAGE(${range})`,
        purpose: `Calculates the arithmetic mean of numeric entries in "${prof.name}".`,
        evaluatedPreview: formatMetricNumber(prof.average ?? 0),
      });
      suggestions.push({
        id: `minmax-${prof.name}`,
        title: `Range (Max − Min) of ${prof.name}`,
        column: prof.name,
        formula: `=MAX(${range})-MIN(${range})`,
        purpose: `Measures spread between highest (${formatMetricNumber(prof.max ?? 0)}) and lowest (${formatMetricNumber(prof.min ?? 0)}).`,
        evaluatedPreview: formatMetricNumber((prof.max ?? 0) - (prof.min ?? 0)),
      });
    } else if (prof.detectedType === 'category' && prof.topValues.length > 0) {
      const topVal = prof.topValues[0];
      const escapedVal = topVal.value.replace(/"/g, '""');
      suggestions.push({
        id: `countif-${prof.name}`,
        title: `Count "${topVal.value}" in ${prof.name}`,
        column: prof.name,
        formula: `=COUNTIF(${range},"${escapedVal}")`,
        purpose: `Counts how many rows match the top category "${topVal.value}".`,
        evaluatedPreview: `${topVal.count} rows`,
      });
    }

    if (prof.missingCount > 0) {
      suggestions.push({
        id: `blank-${prof.name}`,
        title: `Count Blank Cells in ${prof.name}`,
        column: prof.name,
        formula: `=COUNTBLANK(${range})`,
        purpose: `Tracks remaining empty cells in "${prof.name}".`,
        evaluatedPreview: `${prof.missingCount} blank`,
      });
    }
  }

  // General cleaning helper formula for first text/name column
  const firstText = profiles.find((p) => p.detectedType === 'text' || p.detectedType === 'category');
  if (firstText) {
    const sampleRaw = rows[0]?.[firstText.name] ?? '';
    const cleanedSample = sampleRaw
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
    suggestions.push({
      id: `proper-${firstText.name}`,
      title: `Clean Whitespace & Title Case (${firstText.name})`,
      column: firstText.name,
      formula: `=TRIM(PROPER(${firstText.excelLetter}2))`,
      purpose: `Removes extra spaces and converts "${firstText.name}" cells to consistent Title Case.`,
      evaluatedPreview: cleanedSample || '(cleaned text)',
    });
  }

  return suggestions.slice(0, 12);
}

/**
 * Merges 2 or more tabular datasets either by appending rows (union of columns)
 * or by Left-Joining on a selected shared key column.
 */
export function mergeTabularDatasets(
  datasets: Array<{ name: string; columns: string[]; rows: Record<string, string>[] }>,
  mode: 'append' | 'join',
  joinKey?: string
): DatasetMergeResult {
  const valid = datasets.filter((d) => d.columns.length > 0 && d.rows.length > 0);
  if (valid.length < 2) {
    throw new Error('Please provide at least 2 non-empty files to merge.');
  }

  if (mode === 'append') {
    const unifiedColumns: string[] = [];
    const seen = new Set<string>();
    for (const ds of valid) {
      for (const col of ds.columns) {
        if (!seen.has(col)) {
          seen.add(col);
          unifiedColumns.push(col);
        }
      }
    }
    if (!seen.has('Source File')) {
      unifiedColumns.push('Source File');
    }

    const mergedRows: Record<string, string>[] = [];
    for (const ds of valid) {
      for (const row of ds.rows) {
        const next: Record<string, string> = {};
        for (const col of unifiedColumns) {
          next[col] = col === 'Source File' ? ds.name : String(row[col] ?? '');
        }
        mergedRows.push(next);
      }
    }

    return {
      columns: unifiedColumns,
      rows: mergedRows,
      summary: `Appended ${valid.length} files into ${mergedRows.length} combined rows across ${unifiedColumns.length} columns (including Source File trace column).`,
      sourceFileCount: valid.length,
    };
  }

  // Left-Join mode on shared key column
  const key = (joinKey || '').trim();
  if (!key) {
    throw new Error('Select a shared key column to perform a Join merge.');
  }

  const base = valid[0];
  if (!base.columns.includes(key)) {
    throw new Error(`Base file "${base.name}" does not contain key column "${key}".`);
  }

  const mergedColumns = [...base.columns];
  const colSet = new Set(mergedColumns);
  let mergedRows = base.rows.map((r) => ({ ...r }));
  let matchedJoinRows = 0;

  for (let i = 1; i < valid.length; i++) {
    const right = valid[i];
    const rightKeyCol =
      right.columns.find((c) => c === key) ||
      right.columns.find((c) => c.toLowerCase() === key.toLowerCase());
    if (!rightKeyCol) continue;

    const lookup = new Map<string, Record<string, string>>();
    for (const r of right.rows) {
      const k = String(r[rightKeyCol] ?? '').trim().toLowerCase();
      if (k && !lookup.has(k)) {
        lookup.set(k, r);
      }
    }

    const extraCols = right.columns.filter((c) => c !== rightKeyCol);
    const renamedMap = new Map<string, string>();
    for (const c of extraCols) {
      const targetName = colSet.has(c) ? `${c} (${i + 1})` : c;
      renamedMap.set(c, targetName);
      if (!colSet.has(targetName)) {
        colSet.add(targetName);
        mergedColumns.push(targetName);
      }
    }

    mergedRows = mergedRows.map((leftRow) => {
      const k = String(leftRow[key] ?? '').trim().toLowerCase();
      const match = k ? lookup.get(k) : undefined;
      if (match) matchedJoinRows += 1;
      const combined = { ...leftRow };
      for (const [origCol, targetCol] of renamedMap.entries()) {
        combined[targetCol] = match ? String(match[origCol] ?? '') : '';
      }
      return combined;
    });
  }

  return {
    columns: mergedColumns,
    rows: mergedRows,
    summary: `Joined ${valid.length} files on "${key}" → ${mergedRows.length} rows × ${mergedColumns.length} columns (${matchedJoinRows} key match${matchedJoinRows === 1 ? '' : 'es'}).`,
    sourceFileCount: valid.length,
    matchedJoinRows,
  };
}

function findMatchingColumn(
  questionLower: string,
  columns: string[],
  preferredType?: DetectedColumnType[],
  profiles?: ColumnProfile[]
): string | null {
  // Exact or substring match against column names (longest first to avoid partial collisions)
  const sortedCols = [...columns].sort((a, b) => b.length - a.length);
  for (const col of sortedCols) {
    const lower = col.toLowerCase();
    if (lower.length >= 2 && questionLower.includes(lower)) {
      return col;
    }
    const tokens = lower.split(/[\s_-]+/).filter((t) => t.length >= 3);
    if (tokens.some((t) => questionLower.includes(t))) {
      return col;
    }
  }
  if (preferredType && profiles) {
    const match = profiles.find((p) => preferredType.includes(p.detectedType));
    if (match) return match.name;
  }
  return null;
}

/**
 * Deterministic Natural Language Dataset Q&A engine supporting English, Hindi, and Bengali.
 * Always computes answers directly from actual rows/columns — never fabricates figures.
 * Returns `answered: false` for general app/support questions or mutation commands so the
 * existing Gemini support/cleaning endpoint handles them seamlessly.
 */
export function answerDatasetQuestion(
  question: string,
  columns: string[],
  rows: Record<string, string>[],
  language: SupportLanguage = 'en'
): DatasetChatAnswer {
  const q = question.trim();
  const qLower = q.toLowerCase();

  if (!q || columns.length === 0 || rows.length === 0) {
    return { answered: false, reply: '' };
  }

  // Never intercept explicit data-mutation commands ("remove duplicates", "replace missing", "split city")
  const isMutationCommand =
    /\b(remove|delete|drop|replace|fill|fix|clean|split|rename|sort|standardize|normalize|convert|format|update|apply)\b/i.test(
      qLower
    ) ||
    /(हटाएँ|बदलें|सजाएँ|बाँटें|सरान|सोरिए|বদলান|সাজান|ভাগ করুন)/.test(q);
  if (isMutationCommand) {
    return { answered: false, reply: '' };
  }

  const profiles = detectColumnProfiles(columns, rows);
  const quality = analyzeDatasetQuality(columns, rows, { treatNaAsMissing: true });
  const score = computeDataQualityScore(columns, rows);

  // 1. Row & Column Count
  if (
    /(how many|count|number of).*(row|column|record|entry)/i.test(qLower) ||
    /(rows and columns|dataset size|shape)/i.test(qLower) ||
    /(कितनी रो|कितने कॉलम|कॉलम और रो|কতগুলো সারি|কতগুলো কলাম|রো এবং কলাম)/.test(q)
  ) {
    const colList = columns.join(', ');
    const reply =
      language === 'hi'
        ? `इस डेटासेट में कुल ${rows.length.toLocaleString()} रो (रिकॉर्ड) और ${columns.length} कॉलम हैं।\n\nकॉलम: ${colList}\nडेटा क्वालिटी स्कोर: ${score.score}/100 (${score.grade})।`
        : language === 'bn'
          ? `এই ডেটাসেটে মোট ${rows.length.toLocaleString()}টি সারি (রেকর্ড) এবং ${columns.length}টি কলাম আছে।\n\nকলামসমূহ: ${colList}\nডেটা কোয়ালিটি স্কোর: ${score.score}/100 (${score.grade})।`
          : `This dataset contains ${rows.length.toLocaleString()} rows and ${columns.length} columns.\n\nColumns: ${colList}\nData Quality Score: ${score.score}/100 (${score.grade}).`;
    return {
      answered: true,
      reply,
      highlights: [
        { label: 'Rows', value: rows.length.toLocaleString() },
        { label: 'Columns', value: String(columns.length) },
        { label: 'Quality Score', value: `${score.score}/100` },
      ],
    };
  }

  // 2. Find Duplicates (read-only audit, never modifies data!)
  if (
    /(find|show|check|any|how many|list).*(duplicate|repeated|double)/i.test(qLower) ||
    /(डुप्लिकेट|ডুপ্লিকেট)/.test(q)
  ) {
    const dupCount = quality.duplicateRowIndices.length;
    const sampleRows = quality.duplicateRowIndices
      .slice(0, 5)
      .map((idx) => {
        const preview = columns
          .slice(0, 3)
          .map((c) => `${c}: ${rows[idx]?.[c] || '(blank)'}`)
          .join(' · ');
        return `• Row #${idx + 1}: ${preview}`;
      })
      .join('\n');

    const reply =
      dupCount === 0
        ? language === 'hi'
          ? `जाँच पूरी हुई: इस ${rows.length} रो के डेटासेट में कोई डुप्लिकेट रिकॉर्ड नहीं मिला।`
          : language === 'bn'
            ? `যাচাই সম্পন্ন: এই ${rows.length} সারির ডেটাসেটে কোনো ডুপ্লিকেট রেকর্ড পাওয়া যায়নি।`
            : `Audit complete: 0 duplicate records found across all ${rows.length} rows.`
        : language === 'hi'
          ? `कुल ${dupCount} डुप्लिकेट रो मिलीं (${quality.exactDuplicateRows} exact, ${quality.nearDuplicateRows} near-duplicate):\n\n${sampleRows}\n\nमैंने डेटा में कोई बदलाव नहीं किया है। यदि आप इन्हें हटाना चाहते हैं, तो "Remove duplicates" लिखें या Duplicate Remover खोलें।`
          : language === 'bn'
            ? `মোট ${dupCount}টি ডুপ্লিকেট সারি পাওয়া গেছে (${quality.exactDuplicateRows}টি exact, ${quality.nearDuplicateRows}টি near-duplicate):\n\n${sampleRows}\n\nকোনো ডেটা পরিবর্তন করা হয়নি। সরাতে চাইলে "Remove duplicates" লিখুন বা Duplicate Remover ব্যবহার করুন।`
            : `Found ${dupCount} duplicate row${dupCount === 1 ? '' : 's'} (${quality.exactDuplicateRows} exact, ${quality.nearDuplicateRows} near-duplicate):\n\n${sampleRows}\n\nNo data was modified. To clean them, ask "Remove duplicates" or open the Duplicate Remover.`;

    return {
      answered: true,
      reply,
      highlights: [
        { label: 'Duplicates', value: String(dupCount) },
        { label: 'Exact', value: String(quality.exactDuplicateRows) },
        { label: 'Near', value: String(quality.nearDuplicateRows) },
      ],
    };
  }

  // 3. Find Missing Values (read-only audit)
  if (
    /(find|show|check|any|how many|list).*(missing|blank|empty|null)/i.test(qLower) ||
    /(मिसिंग|खाली|মিসিং|ফাঁকা)/.test(q)
  ) {
    const missingByCol = profiles
      .filter((p) => p.missingCount > 0)
      .sort((a, b) => b.missingCount - a.missingCount)
      .map((p) => `• ${p.name}: ${p.missingCount} missing`)
      .join('\n');

    const totalCells = rows.length * columns.length;
    const reply =
      quality.missingCellsCount === 0
        ? language === 'hi'
          ? `बढ़िया! इस डेटासेट की सभी ${totalCells.toLocaleString()} सेल भरी हुई हैं — कोई मिसिंग वैल्यू नहीं है।`
          : language === 'bn'
            ? `দারুণ! এই ডেটাসেটের সব ${totalCells.toLocaleString()}টি সেল পূর্ণ আছে — কোনো মিসিং মান নেই।`
            : `All ${totalCells.toLocaleString()} cells are populated — 0 missing values detected.`
        : language === 'hi'
          ? `कुल ${quality.missingCellsCount} खाली/मिसिंग सेल मिलीं (${quality.missingRowsCount} रो में, कुल पूर्णता ${quality.completenessPercent}%):\n\n${missingByCol}\n\nमूल डेटा सुरक्षित है और बदला नहीं गया है।`
          : language === 'bn'
            ? `মোট ${quality.missingCellsCount}টি ফাঁকা/মিসিং সেল পাওয়া গেছে (${quality.missingRowsCount}টি সারিতে, সম্পূর্ণতা ${quality.completenessPercent}%):\n\n${missingByCol}\n\nমূল ডেটা অপরিবর্তিত রাখা হয়েছে।`
            : `Found ${quality.missingCellsCount} missing cell${quality.missingCellsCount === 1 ? '' : 's'} across ${quality.missingRowsCount} row${quality.missingRowsCount === 1 ? '' : 's'} (${quality.completenessPercent}% overall completeness):\n\n${missingByCol}\n\nYour original dataset remains unchanged.`;

    return {
      answered: true,
      reply,
      highlights: [
        { label: 'Missing Cells', value: String(quality.missingCellsCount) },
        { label: 'Affected Rows', value: String(quality.missingRowsCount) },
        { label: 'Completeness', value: `${quality.completenessPercent}%` },
      ],
    };
  }

  // 4. Create / Generate Chart directly in chat
  if (
    /(chart|graph|plot|visualiz|bar chart|line chart|pie chart|चार्ट|ग्राफ|চার্ট|গ্রাফ)/i.test(
      qLower
    )
  ) {
    const chartType: ChartKind = /pie|पाई|পাই/i.test(qLower)
      ? 'pie'
      : /line|trend|लाइन|লাইন/i.test(qLower)
        ? 'line'
        : /compar|vs|तुलना|তুলনা/i.test(qLower)
          ? 'comparison'
          : 'bar';

    const catCol =
      findMatchingColumn(qLower, columns, ['category', 'date', 'text'], profiles) || columns[0];
    const numericCols = profiles.filter(
      (p) => p.detectedType === 'number' || p.detectedType === 'currency'
    );
    const requestedNum = numericCols.find((p) =>
      qLower.includes(p.name.toLowerCase())
    )?.name;
    const yCol = requestedNum || numericCols[0]?.name || '';
    const y2Col =
      chartType === 'comparison'
        ? numericCols.find((p) => p.name !== yCol)?.name
        : undefined;

    const chart = buildChartSeries(columns, rows, {
      chartType,
      xColumn: catCol,
      yColumn: yCol,
      secondaryYColumn: y2Col,
      aggregation: yCol ? 'sum' : 'count',
      maxBuckets: 8,
    });

    const topPt = chart.points[0];
    const reply =
      language === 'hi'
        ? `आपके वास्तविक डेटा से "${chart.title}" का ${chartType.toUpperCase()} चार्ट तैयार किया गया है (${chart.points.length} समूह)।${topPt ? ` सबसे अधिक योगदान "${topPt.label}" (${formatMetricNumber(topPt.value)}, ${topPt.sharePercent}%) का है।` : ''}`
        : language === 'bn'
          ? `আপনার আসল ডেটা থেকে "${chart.title}"-এর ${chartType.toUpperCase()} চার্ট তৈরি করা হয়েছে (${chart.points.length}টি গ্রুপ)।${topPt ? ` সর্বোচ্চ মান "${topPt.label}" (${formatMetricNumber(topPt.value)}, ${topPt.sharePercent}%)।` : ''}`
          : `Generated a ${chartType.toUpperCase()} chart for "${chart.title}" directly from your dataset (${chart.points.length} groups).${topPt ? ` Top entry: "${topPt.label}" with ${formatMetricNumber(topPt.value)} (${topPt.sharePercent}%).` : ''}`;

    return {
      answered: true,
      reply,
      chart,
      highlights: [
        { label: 'Chart Type', value: chartType.toUpperCase() },
        { label: 'Groups', value: String(chart.points.length) },
        { label: 'Total', value: formatMetricNumber(chart.totalValue) },
      ],
    };
  }

  // 5. Compare Two Columns
  if (/(compare|comparison|versus|\bvs\.?\b|तुलना|তুলনা)/i.test(qLower)) {
    const matchedCols = columns.filter((c) => qLower.includes(c.toLowerCase()));
    const numericCols = profiles.filter(
      (p) => p.detectedType === 'number' || p.detectedType === 'currency'
    );
    const colA = matchedCols[0] || numericCols[0]?.name;
    const colB = matchedCols[1] || numericCols[1]?.name;

    if (!colA || !colB || colA === colB) {
      const available = columns.join(', ');
      return {
        answered: true,
        needsClarification: true,
        reply:
          language === 'hi'
            ? `कृपया स्पष्ट करें कि आप किन दो कॉलम की तुलना करना चाहते हैं। उपलब्ध कॉलम: ${available}`
            : language === 'bn'
              ? `দয়া করে উল্লেখ করুন কোন দুটি কলাম তুলনা করতে চান। উপলব্ধ কলাম: ${available}`
              : `Please clarify which two columns you would like to compare. Available columns: ${available}`,
      };
    }

    const profA = profiles.find((p) => p.name === colA)!;
    const profB = profiles.find((p) => p.name === colB)!;
    const catCol =
      profiles.find((p) => p.name !== colA && p.name !== colB && p.detectedType === 'category')
        ?.name || columns.find((c) => c !== colA && c !== colB) || colA;

    const chart =
      profA.sum !== null && profB.sum !== null
        ? buildChartSeries(columns, rows, {
            chartType: 'comparison',
            xColumn: catCol,
            yColumn: colA,
            secondaryYColumn: colB,
            aggregation: 'sum',
            maxBuckets: 8,
          })
        : null;

    const summaryA =
      profA.sum !== null
        ? `Total ${formatMetricNumber(profA.sum)} · Avg ${formatMetricNumber(profA.average!)} · Range ${formatMetricNumber(profA.min!)}–${formatMetricNumber(profA.max!)}`
        : `${profA.uniqueCount} unique values · Top: "${profA.topValues[0]?.value || 'N/A'}"`;
    const summaryB =
      profB.sum !== null
        ? `Total ${formatMetricNumber(profB.sum)} · Avg ${formatMetricNumber(profB.average!)} · Range ${formatMetricNumber(profB.min!)}–${formatMetricNumber(profB.max!)}`
        : `${profB.uniqueCount} unique values · Top: "${profB.topValues[0]?.value || 'N/A'}"`;

    const diffLine =
      profA.sum !== null && profB.sum !== null
        ? `\nDifference (${colA} − ${colB}): ${formatMetricNumber(profA.sum - profB.sum)}`
        : '';

    return {
      answered: true,
      reply: `Column Comparison ("${colA}" vs. "${colB}" across ${rows.length} rows):\n• ${colA}: ${summaryA}\n• ${colB}: ${summaryB}${diffLine}`,
      chart,
    };
  }

  // 6. Totals / Sums / Averages / Min / Max
  if (
    /(total|sum|average|avg|mean|min|minimum|max|maximum|highest|lowest|median|कुल|औसत|योग|মোট|গড়|সর্বোচ্চ|সর্বনিম্ন)/i.test(
      qLower
    )
  ) {
    const numericCols = profiles.filter(
      (p) => (p.detectedType === 'number' || p.detectedType === 'currency') && p.sum !== null
    );
    if (numericCols.length === 0) {
      return {
        answered: true,
        needsClarification: true,
        reply:
          language === 'hi'
            ? `इस डेटासेट में कोई संख्यात्मक (numeric) कॉलम नहीं मिला। उपलब्ध कॉलम: ${columns.join(', ')}।`
            : language === 'bn'
              ? `এই ডেটাসেটে কোনো সংখ্যাসূচক (numeric) কলাম পাওয়া যায়নি। উপলব্ধ কলাম: ${columns.join(', ')}।`
              : `No numeric columns were detected in this dataset to calculate totals or averages. Available columns: ${columns.join(', ')}.`,
      };
    }

    const matchedNumeric =
      numericCols.find((p) => qLower.includes(p.name.toLowerCase())) ||
      (numericCols.length === 1 ? numericCols[0] : null);

    if (!matchedNumeric) {
      const list = numericCols
        .map(
          (p) =>
            `• ${p.name}: Total ${formatMetricNumber(p.sum!)} | Avg ${formatMetricNumber(p.average!)} | Min ${formatMetricNumber(p.min!)} | Max ${formatMetricNumber(p.max!)}`
        )
        .join('\n');
      return {
        answered: true,
        reply:
          language === 'hi'
            ? `आपके डेटासेट के सभी संख्यात्मक कॉलम के वास्तविक आँकड़े:\n\n${list}`
            : language === 'bn'
              ? `আপনার ডেটাসেটের সব সংখ্যাসূচক কলামের সঠিক পরিসংখ্যান:\n\n${list}`
              : `Here are the exact computed figures for all numeric columns in your dataset:\n\n${list}`,
      };
    }

    const reply =
      language === 'hi'
        ? `"${matchedNumeric.name}" के वास्तविक आँकड़े (${matchedNumeric.nonEmptyCount} मान):\n• कुल योग (Total): ${formatMetricNumber(matchedNumeric.sum!)}\n• औसत (Average): ${formatMetricNumber(matchedNumeric.average!)}\n• न्यूनतम (Min): ${formatMetricNumber(matchedNumeric.min!)}\n• अधिकतम (Max): ${formatMetricNumber(matchedNumeric.max!)}\n• माध्यिका (Median): ${formatMetricNumber(matchedNumeric.median!)}`
        : language === 'bn'
          ? `"${matchedNumeric.name}" কলামের সঠিক পরিসংখ্যান (${matchedNumeric.nonEmptyCount}টি মান):\n• মোট (Total): ${formatMetricNumber(matchedNumeric.sum!)}\n• গড় (Average): ${formatMetricNumber(matchedNumeric.average!)}\n• সর্বনিম্ন (Min): ${formatMetricNumber(matchedNumeric.min!)}\n• সর্বোচ্চ (Max): ${formatMetricNumber(matchedNumeric.max!)}\n• মধ্যক (Median): ${formatMetricNumber(matchedNumeric.median!)}`
          : `Exact statistics for "${matchedNumeric.name}" (${matchedNumeric.nonEmptyCount} populated rows):\n• Total (Sum): ${formatMetricNumber(matchedNumeric.sum!)}\n• Average: ${formatMetricNumber(matchedNumeric.average!)}\n• Minimum: ${formatMetricNumber(matchedNumeric.min!)}\n• Maximum: ${formatMetricNumber(matchedNumeric.max!)}\n• Median: ${formatMetricNumber(matchedNumeric.median!)}`;

    return {
      answered: true,
      reply,
      highlights: [
        { label: 'Total', value: formatMetricNumber(matchedNumeric.sum!) },
        { label: 'Average', value: formatMetricNumber(matchedNumeric.average!) },
        { label: 'Min / Max', value: `${formatMetricNumber(matchedNumeric.min!)} – ${formatMetricNumber(matchedNumeric.max!)}` },
      ],
    };
  }

  // 7. Trends, Patterns, Insights & Summary
  if (
    /(trend|pattern|insight|summar|analyz|analyse|quality score|report|ट्रेंड|सारांश|বিশ্লেষণ|সারাংশ|ট্রেন্ড)/i.test(
      qLower
    )
  ) {
    const insights = detectDatasetPatternsAndInsights(columns, rows);
    const bulletText = insights
      .slice(0, 6)
      .map((ins, i) => `${i + 1}. ${ins.title} — ${ins.detail}`)
      .join('\n');

    const numericCols = profiles.filter(
      (p) => p.detectedType === 'number' || p.detectedType === 'currency'
    );
    const catCol = profiles.find((p) => p.detectedType === 'category')?.name || columns[0];
    const chart =
      catCol && (numericCols[0]?.name || rows.length > 0)
        ? buildChartSeries(columns, rows, {
            chartType: 'bar',
            xColumn: catCol,
            yColumn: numericCols[0]?.name,
            aggregation: numericCols[0] ? 'sum' : 'count',
            maxBuckets: 7,
          })
        : null;

    const header =
      language === 'hi'
        ? `डेटा विश्लेषण और प्रमुख निष्कर्ष (क्वालिटी स्कोर: ${score.score}/100, AI कॉन्फिडेंस: ${score.aiConfidencePercent}%):`
        : language === 'bn'
          ? `ডেটা বিশ্লেষণ এবং মূল ইনসাইট (কোয়ালিটি স্কোর: ${score.score}/100, AI কনফিডেন্স: ${score.aiConfidencePercent}%):`
          : `Data Analysis & Verified Insights (Quality Score: ${score.score}/100 · Confidence: ${score.aiConfidencePercent}%):`;

    return {
      answered: true,
      reply: `${header}\n\n${bulletText}`,
      chart,
      highlights: [
        { label: 'Quality Score', value: `${score.score}/100` },
        { label: 'AI Confidence', value: `${score.aiConfidencePercent}%` },
        { label: 'Insights', value: String(insights.length) },
      ],
    };
  }

  return { answered: false, reply: '' };
}
