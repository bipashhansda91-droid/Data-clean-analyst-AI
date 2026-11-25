import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  buildBeforeAfterCleaningChart,
  buildChartSeries,
  buildTimeTrendSeries,
  computeDataQualityScore,
  detectColumnProfiles,
  detectDatasetPatternsAndInsights,
  formatMetricNumber,
  type ChartAggregation,
  type ChartKind,
  type ChartSeriesResult,
} from '../utils/dataAnalytics';
import { analyzeDatasetQuality } from '../utils/dataQuality';
import {
  drawVectorChartFallback,
  renderBarChartImage,
  renderComparisonChartImage,
  renderLineOrAreaChartImage,
  renderPieChartImage,
  renderQualityGaugeImage,
  renderStatisticalChartImage,
  type RenderedChartImage,
} from '../utils/pdfChartRenderer';
import type { ProjectMode, ProjectStatus } from '../types';

export interface PdfAnalyticsContext {
  beforeColumns?: string[];
  beforeRows?: Record<string, string>[];
  activeFilterLabel?: string;
  selectedChartType?: ChartKind;
  selectedXColumn?: string;
  selectedYColumn?: string;
  selectedSecondaryYColumn?: string;
  selectedAggregation?: ChartAggregation;
  baselineQualityScore?: number | null;
  workflowLabel?: string;
}

export interface PdfReportInput {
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

export interface PdfReportBuildResult {
  blob: Blob;
  pageCount: number;
  embeddedChartCount: number;
}

function getReportDateString(): string {
  return new Date().toLocaleString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function pdfSafeText(text: string): string {
  return String(text ?? '')
    .replace(/₹/g, 'Rs.')
    .replace(/€/g, 'EUR ')
    .replace(/£/g, 'GBP ')
    .replace(/→/g, '->')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/[—–]/g, '-')
    .replace(/…/g, '...')
    .replace(/[·]/g, '|')
    .replace(/[•]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
}

function clampText(text: string, maxChars: number): string {
  const clean = pdfSafeText(text).replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 3))}...`;
}

/**
 * Generates a complete, multi-page, professional Blue & White Data Analyst PDF Report
 * with embedded high-resolution chart images, KPI cards, trends, before/after comparison,
 * quality score gauge, statistical charts, summary tables, insights, and executive conclusion.
 */
export function buildProfessionalAnalyticsPdf(input: PdfReportInput): PdfReportBuildResult {
  const { columns, rows } = input;
  if (columns.length === 0) {
    throw new Error('Cannot generate PDF: no structured columns are available to export.');
  }

  const ctx = input.analyticsContext || {};
  const profiles = detectColumnProfiles(columns, rows);
  const qualityScore = computeDataQualityScore(columns, rows);
  const qualityReport = analyzeDatasetQuality(columns, rows, { treatNaAsMissing: true });
  const insights = detectDatasetPatternsAndInsights(columns, rows);

  const numericProfiles = profiles.filter(
    (p) => (p.detectedType === 'number' || p.detectedType === 'currency') && p.sum !== null
  );
  const categoryProfiles = profiles.filter((p) => p.detectedType === 'category' && p.uniqueCount >= 2);

  // Respect user's selected X, Y, Secondary Y & Aggregation when present
  const selectedX =
    ctx.selectedXColumn && columns.includes(ctx.selectedXColumn)
      ? ctx.selectedXColumn
      : categoryProfiles[0]?.name ||
        profiles.find((p) => p.detectedType === 'date')?.name ||
        columns[0];

  const selectedY =
    ctx.selectedYColumn && columns.includes(ctx.selectedYColumn)
      ? ctx.selectedYColumn
      : numericProfiles[0]?.name || '';

  const selectedY2 =
    ctx.selectedSecondaryYColumn && columns.includes(ctx.selectedSecondaryYColumn)
      ? ctx.selectedSecondaryYColumn
      : numericProfiles[1]?.name || '';

  const selectedAgg: ChartAggregation =
    ctx.selectedAggregation || (selectedY ? 'sum' : 'count');

  // Build ALL data-grounded chart series directly from active dataset rows
  const barSeries = buildChartSeries(columns, rows, {
    chartType: 'bar',
    xColumn: selectedX,
    yColumn: selectedAgg === 'count' ? undefined : selectedY || undefined,
    aggregation: selectedAgg,
    maxBuckets: 10,
  });

  const pieX = categoryProfiles[0]?.name || selectedX;
  const pieSeries = buildChartSeries(columns, rows, {
    chartType: 'pie',
    xColumn: pieX,
    yColumn: selectedY || undefined,
    aggregation: selectedY ? 'sum' : 'count',
    maxBuckets: 7,
  });

  const timeTrends = buildTimeTrendSeries(columns, rows, {
    yColumn: selectedY || undefined,
    aggregation: selectedAgg,
  });

  // Dedicated Line Chart (selected dimension or date timeline)
  const lineSeries: ChartSeriesResult = timeTrends.hasDateColumn
    ? {
        ...timeTrends.monthlySeries,
        chartType: 'line',
        title: `Line Chart — ${timeTrends.monthlySeries.yLabel} Progression`,
      }
    : buildChartSeries(columns, rows, {
        chartType: 'line',
        xColumn: selectedX,
        yColumn: selectedAgg === 'count' ? undefined : selectedY || undefined,
        aggregation: selectedAgg,
        maxBuckets: 10,
      });

  // Dedicated Area Chart (filled progression across periods/categories)
  const areaSeries: ChartSeriesResult = {
    ...(timeTrends.yearlySeries.points.length >= 3 ? timeTrends.yearlySeries : timeTrends.monthlySeries),
    chartType: 'area',
    title: timeTrends.hasDateColumn
      ? `Area Chart — ${timeTrends.monthlySeries.yLabel} Volume Over Time`
      : `Area Chart — Cumulative ${timeTrends.monthlySeries.yLabel} Progression`,
  };
  if (areaSeries.points.length < 2 && barSeries.points.length >= 1) {
    areaSeries.points = barSeries.points;
    areaSeries.xLabel = barSeries.xLabel;
    areaSeries.yLabel = barSeries.yLabel;
    areaSeries.totalValue = barSeries.totalValue;
  }

  // Dedicated Before vs After Data Cleaning Comparison Chart
  const beforeAfterSeries = buildBeforeAfterCleaningChart({
    beforeColumns: ctx.beforeColumns,
    beforeRows: ctx.beforeRows,
    afterColumns: columns,
    afterRows: rows,
    rawRowCount: input.rawRowCount,
    issuesFixedCount: input.issuesFixedCount,
    baselineQualityScore: ctx.baselineQualityScore,
  });

  // Optional Dual-Metric Comparison Chart when user selected comparison or 2+ numeric columns exist
  const metricComparisonSeries =
    selectedY && selectedY2 && selectedY !== selectedY2
      ? buildChartSeries(columns, rows, {
          chartType: 'comparison',
          xColumn: selectedX,
          yColumn: selectedY,
          secondaryYColumn: selectedY2,
          aggregation: selectedAgg === 'count' ? 'sum' : selectedAgg,
          maxBuckets: 8,
        })
      : null;

  // Create Portrait A4 document for executive readability (Tables auto-fit cleanly)
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 595.28 pt
  const pageHeight = doc.internal.pageSize.getHeight(); // 841.89 pt
  const marginX = 36;
  const contentW = pageWidth - marginX * 2; // ~523 pt
  const bottomMargin = 46;
  const reportDate = getReportDateString();
  const reportTitle = input.title || 'Smart DataClean AI — Analytics Report';
  const workflowLabel =
    ctx.workflowLabel ||
    (input.mode === 'clean' ? 'Data Cleaning & Analytics' : 'Data Entry & Analytics');

  let cursorY = 0;
  let embeddedChartCount = 0;

  // Paint subtle running top header on pages 2+
  const startNewPage = () => {
    doc.addPage();
    doc.setFillColor(240, 246, 255);
    doc.rect(0, 0, pageWidth, 32, 'F');
    doc.setDrawColor(219, 234, 254);
    doc.setLineWidth(0.75);
    doc.line(0, 32, pageWidth, 32);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 43, 91);
    doc.text('SMART DATACLEAN AI  |  DATA ANALYST REPORT', marginX, 20);

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(100, 116, 139);
    doc.text(clampText(reportTitle, 44), pageWidth - marginX, 20, { align: 'right' });

    cursorY = 48;
  };

  // Atomic space guard: guarantees charts, KPI rows, and headings NEVER slice across pages
  const ensureSpace = (neededHeight: number) => {
    if (cursorY + neededHeight > pageHeight - bottomMargin) {
      startNewPage();
    }
  };

  const drawSectionHeading = (
    numLabel: string,
    title: string,
    subtitle?: string,
    reservedBelowPt = 40
  ) => {
    const safeTitle = pdfSafeText(title);
    const safeSub = subtitle ? pdfSafeText(subtitle) : '';
    const subLines = safeSub ? doc.splitTextToSize(safeSub, contentW) : [];
    const blockH = safeSub ? 20 + subLines.length * 11.5 + 6 : 24;
    ensureSpace(blockH + reservedBelowPt);

    // Blue section number tag + crisp Navy heading
    doc.setFillColor(29, 78, 216);
    doc.roundedRect(marginX, cursorY, 24, 16, 4, 4, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(255, 255, 255);
    doc.text(numLabel, marginX + 12, cursorY + 11, { align: 'center' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.setTextColor(15, 43, 91);
    doc.text(safeTitle, marginX + 32, cursorY + 12);

    cursorY += 20;
    if (safeSub) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.8);
      doc.setTextColor(71, 85, 105);
      doc.text(subLines, marginX, cursorY + 2);
      cursorY += subLines.length * 11.5 + 6;
    } else {
      cursorY += 4;
    }
  };

  // Embed a single full-width high-DPI chart image (or vector fallback in headless Node)
  const embedChartBlock = (
    img: RenderedChartImage | null,
    fallback: {
      title: string;
      points: Array<{ label: string; value: number; secondaryValue?: number }>;
      kind: 'bar' | 'line' | 'area' | 'pie' | 'comparison';
    },
    caption: string,
    targetHeightPt = 225
  ) => {
    const safeCaption = pdfSafeText(caption);
    const captionLines = doc.splitTextToSize(safeCaption, contentW - 8);
    const totalNeeded = targetHeightPt + captionLines.length * 10.5 + 16;
    ensureSpace(totalNeeded);

    let drewImage = false;
    if (img && img.dataUrl) {
      try {
        const aspectRatio = img.heightPx / img.widthPx;
        const drawW = contentW;
        const drawH = Math.min(targetHeightPt, Math.round(drawW * aspectRatio));
        doc.addImage(img.dataUrl, 'PNG', marginX, cursorY, drawW, drawH, undefined, 'FAST');
        cursorY += drawH + 6;
        drewImage = true;
      } catch {
        drewImage = false;
      }
    }

    if (!drewImage) {
      drawVectorChartFallback(
        doc,
        fallback.title,
        fallback.points,
        { x: marginX, y: cursorY, w: contentW, h: targetHeightPt },
        { kind: fallback.kind }
      );
      cursorY += targetHeightPt + 6;
    }
    embeddedChartCount += 1;

    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(captionLines, marginX + 4, cursorY + 4);
    cursorY += captionLines.length * 10.5 + 12;
  };

  // =========================================================================
  // PAGE 1: PROFESSIONAL BLUE & WHITE EXECUTIVE BANNER + KPI DASHBOARD
  // =========================================================================
  // Deep Navy-Blue Executive Header Banner
  doc.setFillColor(15, 43, 91); // #0F2B5B
  doc.rect(0, 0, pageWidth, 108, 'F');
  // Bright Blue Accent Stripe
  doc.setFillColor(37, 99, 235); // #2563EB
  doc.rect(0, 104, pageWidth, 4, 'F');

  // Brand Tagline
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(147, 197, 253);
  doc.text('SMART DATACLEAN AI  |  EXECUTIVE DATA ANALYST REPORT', marginX, 28);

  // Report Main Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(19);
  doc.setTextColor(255, 255, 255);
  const titleLines = doc.splitTextToSize(pdfSafeText(reportTitle), contentW);
  doc.text(titleLines.slice(0, 2), marginX, 52);

  // Metadata Strip in Header
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(219, 234, 254);
  const filterNote = ctx.activeFilterLabel ? `  |  Filter: ${ctx.activeFilterLabel}` : '';
  const metaText = `${workflowLabel}  |  Report Date: ${reportDate}${filterNote}`;
  doc.text(clampText(metaText, 105), marginX, 90);

  cursorY = 124;

  // 1. PROFESSIONAL DASHBOARD KPI CARDS (6-card 3×2 grid)
  drawSectionHeading(
    '01',
    'Executive Dashboard KPIs',
    'Key quantitative metrics calculated directly from the active dataset.'
  );

  const primaryMetricProfile = numericProfiles[0];
  const kpiCards = [
    {
      label: 'TOTAL RECORDS ANALYZED',
      value: rows.length.toLocaleString(),
      sub: `Source rows: ${Math.max(input.rawRowCount, rows.length).toLocaleString()}`,
      accent: [29, 78, 216] as [number, number, number],
    },
    {
      label: 'DATA QUALITY SCORE',
      value: `${qualityScore.score} / 100`,
      sub: `${qualityScore.grade} · Confidence ${qualityScore.aiConfidencePercent}%`,
      accent: [14, 165, 233] as [number, number, number],
    },
    {
      label: 'COMPLETENESS RATE',
      value: `${qualityScore.completenessScore}%`,
      sub: `${qualityReport.missingCellsCount} missing · ${qualityReport.duplicateRowIndices.length} duplicates`,
      accent: [16, 185, 129] as [number, number, number],
    },
    {
      label: 'COLUMNS PROFILED',
      value: String(columns.length),
      sub: `${numericProfiles.length} numeric · ${categoryProfiles.length} categorical`,
      accent: [79, 70, 229] as [number, number, number],
    },
    {
      label: primaryMetricProfile
        ? `TOTAL ${clampText(primaryMetricProfile.name, 16).toUpperCase()}`
        : 'CLEANING FIXES APPLIED',
      value: primaryMetricProfile
        ? formatMetricNumber(primaryMetricProfile.sum ?? 0)
        : input.issuesFixedCount.toLocaleString(),
      sub: primaryMetricProfile
        ? `Avg: ${formatMetricNumber(primaryMetricProfile.average ?? 0)}`
        : `Uniqueness: ${qualityScore.uniquenessScore}%`,
      accent: [37, 99, 235] as [number, number, number],
    },
    {
      label: primaryMetricProfile
        ? `MEDIAN / RANGE (${clampText(primaryMetricProfile.name, 12).toUpperCase()})`
        : 'CLEANED READINESS',
      value: primaryMetricProfile
        ? formatMetricNumber(primaryMetricProfile.median ?? 0)
        : `${qualityScore.validityScore}%`,
      sub: primaryMetricProfile
        ? `${formatMetricNumber(primaryMetricProfile.min ?? 0)} – ${formatMetricNumber(primaryMetricProfile.max ?? 0)}`
        : `Status: ${input.status.toUpperCase()}`,
      accent: [2, 132, 199] as [number, number, number],
    },
  ];

  const cardGap = 10;
  const cardW = (contentW - cardGap * 2) / 3;
  const cardH = 58;

  kpiCards.forEach((card, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const x = marginX + col * (cardW + cardGap);
    const y = cursorY + row * (cardH + 10);

    // Card surface
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(219, 234, 254);
    doc.setLineWidth(0.8);
    doc.roundedRect(x, y, cardW, cardH, 6, 6, 'FD');

    // Top thin accent line
    doc.setFillColor(card.accent[0], card.accent[1], card.accent[2]);
    doc.rect(x + 8, y + 6, 26, 2.5, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text(card.label, x + 10, y + 20);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.setTextColor(15, 43, 91);
    doc.text(clampText(card.value, 18), x + 10, y + 38);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text(clampText(card.sub, 30), x + 10, y + 51);
  });

  cursorY += cardH * 2 + 24;

  // EXECUTIVE SUMMARY BOX
  const execSummaryText = [
    `This Data Analyst Report presents a verified quantitative and visual audit of "${reportTitle}" covering ${rows.length.toLocaleString()} records across ${columns.length} structured columns.`,
    ctx.activeFilterLabel ? `Active Analysis Filter: ${ctx.activeFilterLabel}.` : '',
    `The dataset achieves a composite Data Quality Score of ${qualityScore.score}/100 (${qualityScore.grade}), with ${qualityScore.completenessScore}% completeness, ${qualityScore.uniquenessScore}% uniqueness, and ${qualityScore.validityScore}% format validity.`,
    primaryMetricProfile
      ? `Primary metric "${primaryMetricProfile.name}" totals ${formatMetricNumber(primaryMetricProfile.sum ?? 0)} with an average of ${formatMetricNumber(primaryMetricProfile.average ?? 0)} and median of ${formatMetricNumber(primaryMetricProfile.median ?? 0)}.`
      : '',
    input.summary?.trim() ? clampText(input.summary.trim(), 240) : '',
  ]
    .filter(Boolean)
    .join(' ');

  const execLines = doc.splitTextToSize(pdfSafeText(execSummaryText), contentW - 24);
  const execBoxH = execLines.length * 12 + 30;
  ensureSpace(execBoxH + 12);

  doc.setFillColor(239, 246, 255);
  doc.setDrawColor(191, 219, 254);
  doc.setLineWidth(0.9);
  doc.roundedRect(marginX, cursorY, contentW, execBoxH, 7, 7, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(29, 78, 216);
  doc.text('EXECUTIVE SUMMARY', marginX + 12, cursorY + 16);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(30, 41, 59);
  doc.text(execLines, marginX + 12, cursorY + 30);
  cursorY += execBoxH + 16;

  // 2. DATA QUALITY SCORE VISUALIZATION (Atomic heading + chart so heading never orphans)
  drawSectionHeading(
    '02',
    'Data Quality Score Visualization',
    'Radial readiness gauge and 5-pillar diagnostic breakdown (Completeness, Uniqueness, Validity, Consistency, AI Confidence).',
    225
  );
  const qualityGaugeImg = renderQualityGaugeImage(qualityScore, ctx.baselineQualityScore);
  embedChartBlock(
    qualityGaugeImg,
    {
      title: `Data Quality Score: ${qualityScore.score}/100 (${qualityScore.grade})`,
      points: [
        { label: 'Complete', value: qualityScore.completenessScore },
        { label: 'Unique', value: qualityScore.uniquenessScore },
        { label: 'Valid', value: qualityScore.validityScore },
        { label: 'Consistent', value: qualityScore.consistencyScore },
        { label: 'Confidence', value: qualityScore.aiConfidencePercent },
      ],
      kind: 'bar',
    },
    qualityScore.explanation,
    185
  );

  // =========================================================================
  // 03. BAR CHART (Respects Selected Analysis)
  // =========================================================================
  drawSectionHeading(
    '03',
    'Bar Chart Analysis',
    `Grouped bar breakdown of ${barSeries.yLabel} by ${barSeries.xLabel} (reflects current analysis selection).`,
    275
  );
  embedChartBlock(
    renderBarChartImage(barSeries),
    { title: barSeries.title, points: barSeries.points, kind: 'bar' },
    `Top segment: "${barSeries.points[0]?.label || 'N/A'}" (${formatMetricNumber(barSeries.points[0]?.value ?? 0)}, ${barSeries.points[0]?.sharePercent ?? 0}% share of displayed total ${formatMetricNumber(barSeries.totalValue)}).`,
    235
  );

  // =========================================================================
  // 04. PIE CHART (Proportional Share)
  // =========================================================================
  drawSectionHeading(
    '04',
    'Pie Chart - Proportional Share Distribution',
    `Relative segment contribution of ${pieSeries.yLabel} across "${pieSeries.xLabel}".`,
    265
  );
  embedChartBlock(
    renderPieChartImage(pieSeries),
    { title: pieSeries.title, points: pieSeries.points, kind: 'pie' },
    `Displays exact percentage share and absolute values across ${pieSeries.points.length} leading segments of "${pieSeries.xLabel}".`,
    225
  );

  // =========================================================================
  // 05. LINE CHART & 06. AREA CHART
  // =========================================================================
  drawSectionHeading(
    '05',
    'Line Chart - Trend Trajectory',
    `Continuous progression of ${lineSeries.yLabel} across ${lineSeries.xLabel}.`,
    262
  );
  embedChartBlock(
    renderLineOrAreaChartImage(lineSeries, 'line'),
    { title: lineSeries.title, points: lineSeries.points, kind: 'line' },
    `Plots ${lineSeries.points.length} ordered data points highlighting peaks, dips, and overall momentum.`,
    222
  );

  drawSectionHeading(
    '06',
    'Area Chart - Volume & Progression Envelope',
    `Shaded area visualization emphasizing magnitude and cumulative volume across ${areaSeries.xLabel}.`,
    262
  );
  embedChartBlock(
    renderLineOrAreaChartImage(areaSeries, 'area'),
    { title: areaSeries.title, points: areaSeries.points, kind: 'area' },
    `Shaded area emphasizes total volume accumulation (${formatMetricNumber(areaSeries.totalValue)} across plotted points).`,
    222
  );

  // =========================================================================
  // 07. MONTHLY AND YEARLY TREND CHARTS
  // =========================================================================
  drawSectionHeading(
    '07',
    'Monthly & Yearly Trend Analysis',
    timeTrends.hasDateColumn
      ? `Chronological monthly and yearly/quarterly trends aggregated directly from date column "${timeTrends.dateColumnName}".`
      : 'Sequential segment trends and cumulative progression computed directly from record order (no date column detected).',
    258
  );
  embedChartBlock(
    renderLineOrAreaChartImage(timeTrends.monthlySeries, 'line'),
    {
      title: timeTrends.monthlySeries.title,
      points: timeTrends.monthlySeries.points,
      kind: 'line',
    },
    timeTrends.hasDateColumn
      ? `Monthly breakdown across ${timeTrends.monthlySeries.points.length} active calendar month(s) from "${timeTrends.dateColumnName}".`
      : `Sequential segment breakdown across ${timeTrends.monthlySeries.points.length} ordered record groups.`,
    218
  );

  embedChartBlock(
    renderBarChartImage(timeTrends.yearlySeries),
    {
      title: timeTrends.yearlySeries.title,
      points: timeTrends.yearlySeries.points,
      kind: 'bar',
    },
    timeTrends.hasDateColumn
      ? `Macro-period comparison (${timeTrends.yearlySeries.xLabel} totals) summarizing long-horizon performance.`
      : `Cumulative progression curve illustrating total accumulation across the full dataset.`,
    218
  );

  // =========================================================================
  // 08. DATA CLEANING BEFORE VS AFTER CHART
  // =========================================================================
  drawSectionHeading(
    '08',
    'Data Cleaning - Before vs. After Impact',
    `Comparison of dataset quality dimensions before and after Smart DataClean AI processing (${input.issuesFixedCount} tracked fixes).`,
    265
  );
  embedChartBlock(
    renderComparisonChartImage(beforeAfterSeries, {
      primaryColor: '#94A3B8',
      secondaryColor: '#1D4ED8',
      valueSuffix: '%',
      maxAxisOverride: 115,
    }),
    {
      title: beforeAfterSeries.title,
      points: beforeAfterSeries.points,
      kind: 'comparison',
    },
    `Compares Before Cleaning (slate) against After Cleaning (cobalt blue) across Quality Score, Completeness, Uniqueness, Validity, and Consistency.`,
    225
  );

  // =========================================================================
  // 09. STATISTICAL ANALYSIS CHART (+ optional Multi-Metric Comparison)
  // =========================================================================
  drawSectionHeading(
    '09',
    'Statistical Analysis Visualization',
    numericProfiles.length > 0
      ? `Min-Max spread, Mean (Average), and Median distribution across ${numericProfiles.length} numeric column(s).`
      : 'Completeness vs. Uniqueness statistical health profile across dataset columns.',
    260
  );
  embedChartBlock(
    renderStatisticalChartImage(profiles),
    {
      title: 'Statistical Analysis Summary',
      points:
        numericProfiles.length > 0
          ? numericProfiles.slice(0, 7).map((p) => ({
              label: p.name,
              value: p.average ?? 0,
              secondaryValue: p.median ?? 0,
            }))
          : profiles.slice(0, 7).map((p) => ({
              label: p.name,
              value: p.nonEmptyCount,
              secondaryValue: p.uniqueCount,
            })),
      kind: 'comparison',
    },
    numericProfiles.length > 0
      ? "Visualizes central tendency (Mean & Median) within each column's observed Min-Max range to reveal skew and outliers."
      : 'Compares populated cell rate against distinct value diversity across each dataset column.',
    220
  );

  if (metricComparisonSeries && metricComparisonSeries.points.length > 0) {
    embedChartBlock(
      renderComparisonChartImage(metricComparisonSeries, {
        primaryColor: '#1D4ED8',
        secondaryColor: '#0EA5E9',
      }),
      {
        title: metricComparisonSeries.title,
        points: metricComparisonSeries.points,
        kind: 'comparison',
      },
      `Direct multi-metric comparison of "${selectedY}" vs. "${selectedY2}" grouped by "${selectedX}".`,
      215
    );
  }

  // =========================================================================
  // 10. KEY FINDINGS & AI-GENERATED INSIGHTS
  // =========================================================================
  drawSectionHeading(
    '10',
    'Key Findings & Data-Grounded Insights',
    'Automated analytical findings derived strictly from observed statistical calculations.'
  );

  insights.slice(0, 10).forEach((ins) => {
    const detailLines = doc.splitTextToSize(pdfSafeText(ins.detail), contentW - 28);
    const boxH = detailLines.length * 11 + 26;
    ensureSpace(boxH + 8);

    const isWarn = ins.severity === 'warning';
    const isPos = ins.severity === 'positive';
    doc.setFillColor(isWarn ? 255 : isPos ? 236 : 248, isWarn ? 251 : isPos ? 253 : 250, isWarn ? 235 : isPos ? 245 : 252);
    doc.setDrawColor(isWarn ? 253 : isPos ? 167 : 219, isWarn ? 230 : isPos ? 243 : 234, isWarn ? 138 : isPos ? 208 : 254);
    doc.setLineWidth(0.75);
    doc.roundedRect(marginX, cursorY, contentW, boxH, 5, 5, 'FD');

    // Category title
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.2);
    doc.setTextColor(isWarn ? 180 : isPos ? 4 : 15, isWarn ? 83 : isPos ? 120 : 43, isWarn ? 9 : isPos ? 87 : 91);
    doc.text(pdfSafeText(ins.title), marginX + 12, cursorY + 14);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.4);
    doc.setTextColor(51, 65, 85);
    doc.text(detailLines, marginX + 12, cursorY + 26);

    cursorY += boxH + 7;
  });

  // =========================================================================
  // 11. DATA SUMMARY TABLES (Column Statistics + Structured Dataset)
  // =========================================================================
  drawSectionHeading(
    '11',
    'Column Statistical Summary Table',
    'Complete per-column data types, uniqueness, missing counts, totals, averages, medians, and min/max bounds.',
    80
  );

  autoTable(doc, {
    startY: cursorY,
    head: [['Col', 'Column Name', 'Type', 'Unique', 'Missing', 'Total', 'Average', 'Min - Max']],
    body: profiles.map((p) => [
      p.excelLetter,
      pdfSafeText(p.name),
      p.detectedType.toUpperCase(),
      p.uniqueCount.toLocaleString(),
      String(p.missingCount),
      p.sum !== null ? formatMetricNumber(p.sum) : '-',
      p.average !== null ? formatMetricNumber(p.average) : '-',
      p.min !== null && p.max !== null
        ? `${formatMetricNumber(p.min)} - ${formatMetricNumber(p.max)}`
        : '-',
    ]),
    margin: { left: marginX, right: marginX, top: 44, bottom: bottomMargin },
    styles: {
      font: 'helvetica',
      fontSize: 8,
      cellPadding: 4.5,
      textColor: [15, 23, 42],
      lineColor: [219, 234, 254],
      lineWidth: 0.5,
    },
    headStyles: {
      fillColor: [15, 43, 91],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    alternateRowStyles: {
      fillColor: [240, 246, 255],
    },
    didDrawPage: () => {
      // Running header handled globally at end for consistency
    },
  });

  const lastTableY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
  cursorY = (lastTableY ?? cursorY) + 18;

  // Structured Dataset Records Table
  const maxTableRows = 120;
  const displayRows = rows.slice(0, maxTableRows);
  drawSectionHeading(
    '12',
    'Structured Dataset Table',
    rows.length > maxTableRows
      ? `Showing first ${maxTableRows} of ${rows.length.toLocaleString()} records (download Excel Report for all rows).`
      : `Complete active dataset (${rows.length.toLocaleString()} records across ${columns.length} columns).`,
    80
  );

  autoTable(doc, {
    startY: cursorY,
    head: [columns.map((c) => pdfSafeText(c))],
    body: displayRows.map((r) => columns.map((c) => pdfSafeText(String(r[c] ?? '')))),
    margin: { left: marginX, right: marginX, top: 44, bottom: bottomMargin },
    styles: {
      font: 'helvetica',
      fontSize: columns.length >= 7 ? 7 : 8,
      cellPadding: 4,
      textColor: [15, 23, 42],
      lineColor: [226, 232, 240],
      lineWidth: 0.45,
      overflow: 'linebreak',
      valign: 'top',
    },
    headStyles: {
      fillColor: [29, 78, 216],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
  });

  const datasetEndY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
  cursorY = (datasetEndY ?? cursorY) + 18;

  // =========================================================================
  // 13. EXECUTIVE CONCLUSION & RECOMMENDED NEXT STEPS
  // =========================================================================
  const recommendations: string[] = [];
  if (qualityReport.duplicateRowIndices.length > 0) {
    recommendations.push(
      `Deduplicate ${qualityReport.duplicateRowIndices.length} remaining duplicate row(s) before financial rollups or downstream BI imports.`
    );
  }
  if (qualityReport.missingCellsCount > 0) {
    recommendations.push(
      `Review ${qualityReport.missingCellsCount} missing cell(s) across ${qualityReport.missingRowsCount} row(s) using the Missing Data Fixer.`
    );
  }
  const outlierCols = numericProfiles.filter((p) => p.outliersCount > 0);
  if (outlierCols.length > 0) {
    recommendations.push(
      `Audit statistical outliers detected in ${outlierCols.map((c) => `"${c.name}" (${c.outliersCount})`).join(', ')} to separate true extreme records from entry errors.`
    );
  }
  if (recommendations.length === 0) {
    recommendations.push(
      'Dataset passes all completeness, uniqueness, and formatting checks with zero critical anomalies — ready for executive presentation and downstream reporting.'
    );
  }

  const conclusionParagraph =
    `Overall, "${reportTitle}" achieved a verified Data Quality Score of ${qualityScore.score}/100 (${qualityScore.grade}) across ${rows.length.toLocaleString()} records. ` +
    `Every visual chart, KPI, and summary metric in this report was generated directly from your uploaded dataset with zero fabricated estimates.`;

  const conclusionLines = doc.splitTextToSize(pdfSafeText(conclusionParagraph), contentW - 24);
  const recLinesList = recommendations.map((rec) =>
    doc.splitTextToSize(pdfSafeText(`- ${rec}`), contentW - 28)
  );
  const recHeight = recLinesList.reduce((acc, lines) => acc + lines.length * 11 + 4, 0);
  const conclusionBoxH = conclusionLines.length * 11.5 + recHeight + 46;

  ensureSpace(conclusionBoxH + 24);
  doc.setFillColor(15, 43, 91);
  doc.roundedRect(marginX, cursorY, contentW, conclusionBoxH, 7, 7, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(255, 255, 255);
  doc.text('EXECUTIVE CONCLUSION & RECOMMENDED ACTIONS', marginX + 14, cursorY + 18);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(219, 234, 254);
  doc.text(conclusionLines, marginX + 14, cursorY + 33);

  let recY = cursorY + 35 + conclusionLines.length * 11.5 + 4;
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(8.5);
  recLinesList.forEach((lines) => {
    doc.text(lines, marginX + 16, recY);
    recY += lines.length * 11 + 4;
  });

  // =========================================================================
  // FINAL PASS: RUNNING HEADERS (PAGES 2+) & PAGE NUMBERS ON EVERY PAGE
  // =========================================================================
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    if (p > 1) {
      doc.setFillColor(240, 246, 255);
      doc.rect(0, 0, pageWidth, 32, 'F');
      doc.setDrawColor(219, 234, 254);
      doc.setLineWidth(0.75);
      doc.line(0, 32, pageWidth, 32);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(15, 43, 91);
      doc.text('SMART DATACLEAN AI  |  DATA ANALYST REPORT', marginX, 20);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(100, 116, 139);
      doc.text(clampText(reportTitle, 44), pageWidth - marginX, 20, { align: 'right' });
    }

    // Crisp footer hairline + report date + Page X of N
    doc.setDrawColor(219, 234, 254);
    doc.setLineWidth(0.7);
    doc.line(marginX, pageHeight - 32, pageWidth - marginX, pageHeight - 32);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(pdfSafeText(`Smart DataClean AI  |  Generated ${reportDate}`), marginX, pageHeight - 18);

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(29, 78, 216);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 18, {
      align: 'right',
    });
  }

  return {
    blob: doc.output('blob'),
    pageCount: totalPages,
    embeddedChartCount,
  };
}
