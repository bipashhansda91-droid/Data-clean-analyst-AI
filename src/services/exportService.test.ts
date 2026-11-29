import { describe, expect, it } from 'vitest';
import { readXlsxToSheets } from '../utils/excelWorkbook';
import {
  buildCsvText,
  buildJsonText,
  generateCsvFile,
  generateExcelFile,
  generateJsonFile,
  generatePdfFile,
  sanitizeExportPayload,
  type ExportPayload,
} from './exportService';
import { buildProfessionalAnalyticsPdf } from './pdfReportBuilder';
import {
  buildBeforeAfterCleaningChart,
  buildTimeTrendSeries,
  parseFlexibleDate,
} from '../utils/dataAnalytics';

const SAMPLE_PAYLOAD: ExportPayload = {
  title: 'Customer Leads Q4',
  description: 'Contains [MISSING] placeholder in notes',
  mode: 'clean',
  status: 'active',
  summary: 'Cleaned 2 rows and replaced MISSING values.',
  columns: ['Full Name', 'City', 'PIN Code'],
  rows: [
    { 'Full Name': 'Ananya Roy', City: 'Kolkata', 'PIN Code': '700001' },
    { 'Full Name': 'Rohan Verma', City: '[MISSING]', 'PIN Code': 'MISSING' },
  ],
  rawRowCount: 3,
  issuesFixedCount: 4,
};

const RICH_ANALYTICS_PAYLOAD: ExportPayload = {
  title: 'Annual Sales & Operations Report',
  description: 'Multi-year revenue and cost dataset',
  mode: 'clean',
  status: 'completed',
  summary: 'Removed duplicates, standardized dates, and verified regional revenue totals.',
  columns: ['OrderDate', 'Region', 'Revenue', 'Cost'],
  rows: [
    { OrderDate: '2025-01-15', Region: 'West', Revenue: '12000', Cost: '7000' },
    { OrderDate: '2025-06-20', Region: 'East', Revenue: '18500', Cost: '9500' },
    { OrderDate: '2025-11-05', Region: 'South', Revenue: '22000', Cost: '11200' },
    { OrderDate: '2026-02-10', Region: 'West', Revenue: '26400', Cost: '13000' },
    { OrderDate: '2026-05-18', Region: 'East', Revenue: '31000', Cost: '15400' },
  ],
  rawRowCount: 7,
  issuesFixedCount: 6,
  includeSummary: true,
  analyticsContext: {
    beforeColumns: ['OrderDate', 'Region', 'Revenue', 'Cost'],
    beforeRows: [
      { OrderDate: '2025-01-15', Region: 'West', Revenue: '12000', Cost: '7000' },
      { OrderDate: '2025-01-15', Region: 'West', Revenue: '12000', Cost: '7000' },
      { OrderDate: '2025-06-20', Region: 'East', Revenue: '', Cost: '9500' },
      { OrderDate: '2025-11-05', Region: 'South', Revenue: '22000', Cost: '' },
    ],
    activeFilterLabel: 'All Regions (5 cleaned orders)',
    selectedChartType: 'bar',
    selectedXColumn: 'Region',
    selectedYColumn: 'Revenue',
    selectedSecondaryYColumn: 'Cost',
    selectedAggregation: 'sum',
    workflowLabel: 'Data Cleaning + Data Analyst',
  },
};

describe('exportService', () => {
  it('sanitizes [MISSING] and MISSING tokens across cells, summary, and description', () => {
    const clean = sanitizeExportPayload(SAMPLE_PAYLOAD);
    expect(clean.rows[1].City).toBe('NA');
    expect(clean.rows[1]['PIN Code']).toBe('NA');
    expect(clean.summary).not.toContain('MISSING');
    expect(clean.description).not.toContain('[MISSING]');
    expect(clean.rows[0].City).toBe('Kolkata');
  });

  it('builds properly escaped CSV text with column order preserved', () => {
    const csv = buildCsvText(
      ['Name', 'Address'],
      [{ Name: 'Priya Das', Address: '12 Park Street, Kolkata 700016' }]
    );
    expect(csv).toContain('Name,Address');
    expect(csv).toContain('"12 Park Street, Kolkata 700016"');
  });

  it('builds ordered pretty-printed JSON output', () => {
    const json = buildJsonText(
      ['City', 'PIN Code'],
      [{ 'PIN Code': '400001', City: 'Mumbai', Extra: 'ignored' }]
    );
    const parsed = JSON.parse(json) as Array<Record<string, string>>;
    expect(parsed).toHaveLength(1);
    expect(Object.keys(parsed[0])).toEqual(['City', 'PIN Code']);
    expect(parsed[0].City).toBe('Mumbai');
    expect(parsed[0]['PIN Code']).toBe('400001');
  });

  it('generates valid CSV, JSON, multi-sheet Excel (.xlsx), and visual PDF blobs with clean filenames', async () => {
    const csvFile = generateCsvFile(SAMPLE_PAYLOAD);
    expect(csvFile.fileName).toBe('customer-leads-q4-cleaned.csv');
    expect(csvFile.blob.size).toBeGreaterThan(0);

    const jsonFile = generateJsonFile(SAMPLE_PAYLOAD);
    expect(jsonFile.fileName).toBe('customer-leads-q4-cleaned.json');
    expect(jsonFile.blob.size).toBeGreaterThan(0);

    const excelFile = await generateExcelFile(RICH_ANALYTICS_PAYLOAD);
    expect(excelFile.fileName).toBe('annual-sales-operations-report-cleaned.xlsx');
    expect(excelFile.blob.size).toBeGreaterThan(0);
    const wb = await readXlsxToSheets(await excelFile.blob.arrayBuffer());
    expect(wb.sheetNames).toContain('Cleaned Data');
    expect(wb.sheetNames).toContain('Report Summary');
    expect(wb.sheetNames).toContain('Column Statistics');
    expect(wb.sheetNames).toContain('Trend Analysis');
    expect(wb.sheetNames).toContain('Key Insights');

    const pdfFile = generatePdfFile(SAMPLE_PAYLOAD);
    expect(pdfFile.fileName).toBe('customer-leads-q4-cleaned.pdf');
    expect(pdfFile.blob.size).toBeGreaterThan(0);
  });

  it('builds a complete multi-page Data Analyst PDF with embedded charts, KPIs, trends, before/after & summary tables', async () => {
    const built = buildProfessionalAnalyticsPdf(RICH_ANALYTICS_PAYLOAD);
    expect(built.pageCount).toBeGreaterThanOrEqual(4);
    expect(built.embeddedChartCount).toBeGreaterThanOrEqual(9);
    expect(built.blob.size).toBeGreaterThan(5000);
    const header = await built.blob.slice(0, 5).text();
    expect(header).toBe('%PDF-');
  });

  it('parses flexible dates and builds real Monthly & Yearly trends plus Before vs After comparison series', () => {
    expect(parseFlexibleDate('2026-03-14')?.getFullYear()).toBe(2026);
    expect(parseFlexibleDate('15/08/2025')?.getMonth()).toBe(7);

    const trends = buildTimeTrendSeries(
      RICH_ANALYTICS_PAYLOAD.columns,
      RICH_ANALYTICS_PAYLOAD.rows,
      { yColumn: 'Revenue', aggregation: 'sum' }
    );
    expect(trends.hasDateColumn).toBe(true);
    expect(trends.monthlySeries.points).toHaveLength(5);
    expect(trends.yearlySeries.points).toHaveLength(2);
    expect(trends.yearlySeries.points[0].label).toBe('2025');
    expect(trends.yearlySeries.points[0].value).toBe(52500);
    expect(trends.yearlySeries.points[1].label).toBe('2026');
    expect(trends.yearlySeries.points[1].value).toBe(57400);

    const beforeAfter = buildBeforeAfterCleaningChart({
      beforeColumns: RICH_ANALYTICS_PAYLOAD.analyticsContext?.beforeColumns,
      beforeRows: RICH_ANALYTICS_PAYLOAD.analyticsContext?.beforeRows,
      afterColumns: RICH_ANALYTICS_PAYLOAD.columns,
      afterRows: RICH_ANALYTICS_PAYLOAD.rows,
      rawRowCount: 7,
      issuesFixedCount: 6,
    });
    const qualityPoint = beforeAfter.points.find((p) => p.label === 'Quality Score');
    expect(qualityPoint).toBeDefined();
    expect((qualityPoint?.secondaryValue ?? 0)).toBeGreaterThan(qualityPoint?.value ?? 0);
  });

  it('handles negative values and Unicode currency symbols cleanly without throwing during PDF generation', async () => {
    const profitLossPayload: ExportPayload = {
      title: 'FY26 Profit & Loss — India ₹ Summary',
      description: 'Includes negative net margin and ₹ currency strings',
      mode: 'clean',
      status: 'completed',
      summary: 'Q1 profit ₹12,500 → Q2 loss -₹3,200 across regions.',
      columns: ['Month', 'Region', 'NetProfit'],
      rows: [
        { Month: '2026-01-10', Region: 'North', NetProfit: '₹12,500' },
        { Month: '2026-02-10', Region: 'South', NetProfit: '-3200' },
        { Month: '2026-03-10', Region: 'West', NetProfit: '₹18,900' },
      ],
      rawRowCount: 4,
      issuesFixedCount: 2,
      includeSummary: true,
    };

    const built = buildProfessionalAnalyticsPdf(profitLossPayload);
    expect(built.pageCount).toBeGreaterThanOrEqual(4);
    expect(built.embeddedChartCount).toBeGreaterThanOrEqual(9);
    const pdfBytes = await built.blob.text();
    expect(pdfBytes.startsWith('%PDF-')).toBe(true);
    expect(pdfBytes).toContain(`/Count ${built.pageCount}`);
  });

  it('embeds real PNG chart images into the PDF binary stream when browser 2D Canvas is available', async () => {
    // Valid 4x4 RGBA PNG data URL generated via fast-png
    const validPngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAD0lEQVR4XmM4gQYYSBcAAKSeMgHhLDXSAAAAAElFTkSuQmCC';

    const noop = () => {};
    const fakeGrad = { addColorStop: noop };
    const fakeCtx = {
      imageSmoothingEnabled: true,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: 'round',
      lineCap: 'round',
      font: '',
      textAlign: 'left',
      textBaseline: 'middle',
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      arc: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      strokeRect: noop,
      fillText: noop,
      measureText: () => ({ width: 50 }),
      save: noop,
      restore: noop,
      clip: noop,
      translate: noop,
      rotate: noop,
      setLineDash: noop,
      createLinearGradient: () => fakeGrad,
    };

    const origDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      createElement: () => ({
        width: 1120,
        height: 500,
        getContext: () => fakeCtx,
        toDataURL: () => validPngDataUrl,
      }),
    };

    try {
      const built = buildProfessionalAnalyticsPdf(RICH_ANALYTICS_PAYLOAD);
      expect(built.embeddedChartCount).toBeGreaterThanOrEqual(10);
      expect(built.pageCount).toBeGreaterThanOrEqual(4);
      const pdfContent = await built.blob.text();
      // jsPDF registers every embedded PNG chart as a /Subtype /Image XObject
      const imageMatches = pdfContent.match(/\/Subtype \/Image/g) || [];
      expect(imageMatches.length).toBeGreaterThanOrEqual(1);
    } finally {
      if (origDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = origDocument;
      }
    }
  });
});


