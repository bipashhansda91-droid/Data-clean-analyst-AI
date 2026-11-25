import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  answerDatasetQuestion,
  buildChartSeries,
  computeDataQualityScore,
  detectColumnProfiles,
  detectDatasetPatternsAndInsights,
  generateExcelFormulas,
  mergeTabularDatasets,
  toExcelColumnLetter,
} from './dataAnalytics';
import {
  encodeWorkflowDescription,
  mapWorkflowToFirestoreMode,
  resolveProjectWorkflow,
  stripWorkflowTag,
} from './workflowTypes';
import {
  MIN_PROCESSING_DURATION_MS,
  runWithMinProcessingStages,
} from './processingRunner';

const SAMPLE_COLUMNS = ['Name', 'Region', 'Email', 'PIN', 'OrderDate', 'Sales', 'Cost'];

const SAMPLE_ROWS: Record<string, string>[] = [
  {
    Name: 'Rahul Sharma',
    Region: 'West',
    Email: 'rahul@example.com',
    PIN: '400001',
    OrderDate: '2026-01-05',
    Sales: '₹1,200',
    Cost: '700',
  },
  {
    Name: 'Priya Das',
    Region: 'East',
    Email: 'priya@example.com',
    PIN: '700001',
    OrderDate: '2026-01-12',
    Sales: '₹1,800',
    Cost: '900',
  },
  {
    Name: 'Amit Verma',
    Region: 'West',
    Email: 'amit@example.com',
    PIN: '400001',
    OrderDate: '2026-01-18',
    Sales: '₹2,400',
    Cost: '1100',
  },
  {
    Name: 'Sneha Roy',
    Region: 'East',
    Email: 'sneha@example.com',
    PIN: '700002',
    OrderDate: '2026-01-25',
    Sales: '₹3,000',
    Cost: '1500',
  },
  {
    Name: 'Rahul Sharma',
    Region: 'West',
    Email: 'rahul@example.com',
    PIN: '400001',
    OrderDate: '2026-01-05',
    Sales: '₹1,200',
    Cost: '700',
  },
  {
    Name: 'Kiran Nair',
    Region: 'South',
    Email: '',
    PIN: '560001',
    OrderDate: '2026-02-02',
    Sales: '₹3,600',
    Cost: '1800',
  },
];

describe('dataAnalytics — column detection, quality scoring & real calculations', () => {
  it('maps Excel column letters accurately beyond Z', () => {
    expect(toExcelColumnLetter(0)).toBe('A');
    expect(toExcelColumnLetter(25)).toBe('Z');
    expect(toExcelColumnLetter(26)).toBe('AA');
    expect(toExcelColumnLetter(27)).toBe('AB');
  });

  it('detects column types and computes exact numeric aggregates without fabrication', () => {
    const profiles = detectColumnProfiles(SAMPLE_COLUMNS, SAMPLE_ROWS);
    const byName = Object.fromEntries(profiles.map((p) => [p.name, p]));

    expect(byName.Email.detectedType).toBe('email');
    expect(byName.Email.missingCount).toBe(1);
    expect(byName.PIN.detectedType).toBe('pin');
    expect(byName.OrderDate.detectedType).toBe('date');
    expect(byName.Sales.detectedType).toBe('currency');
    expect(byName.Cost.detectedType).toBe('currency');
    expect(byName.Region.detectedType).toBe('category');

    // Exact sum of Sales: 1200 + 1800 + 2400 + 3000 + 1200 + 3600 = 13200
    expect(byName.Sales.sum).toBe(13200);
    expect(byName.Sales.average).toBe(2200);
    expect(byName.Sales.min).toBe(1200);
    expect(byName.Sales.max).toBe(3600);
    // Sorted Sales: [1200, 1200, 1800, 2400, 3000, 3600] -> median = (1800+2400)/2 = 2100
    expect(byName.Sales.median).toBe(2100);
    expect(byName.Sales.excelLetter).toBe('F');
  });

  it('improves Data Quality Score (0-100) after removing duplicates and filling missing values', () => {
    const messyScore = computeDataQualityScore(SAMPLE_COLUMNS, SAMPLE_ROWS);
    expect(messyScore.score).toBeGreaterThanOrEqual(0);
    expect(messyScore.score).toBeLessThan(100);
    expect(messyScore.aiConfidencePercent).toBeGreaterThanOrEqual(0);
    expect(messyScore.aiConfidencePercent).toBeLessThanOrEqual(100);

    const cleanedRows = SAMPLE_ROWS.filter((_, idx) => idx !== 4).map((r) => ({
      ...r,
      Email: r.Email || 'kiran@example.com',
    }));
    const cleanScore = computeDataQualityScore(SAMPLE_COLUMNS, cleanedRows);
    expect(cleanScore.score).toBeGreaterThan(messyScore.score);
    expect(cleanScore.completenessScore).toBe(100);
    expect(cleanScore.uniquenessScore).toBe(100);
  });

  it('produces verified insights reflecting actual duplicate, missing, and trend data', () => {
    const insights = detectDatasetPatternsAndInsights(SAMPLE_COLUMNS, SAMPLE_ROWS);
    expect(insights.length).toBeGreaterThan(0);
    const combinedText = insights.map((i) => `${i.title} ${i.detail}`).join(' ');
    expect(combinedText).toContain('6');
    expect(combinedText).toMatch(/duplicate/i);
    expect(combinedText).toMatch(/missing/i);
  });

  it('builds Bar, Pie, Line, and Comparison chart series with exact sums', () => {
    const bar = buildChartSeries(SAMPLE_COLUMNS, SAMPLE_ROWS, {
      chartType: 'bar',
      xColumn: 'Region',
      yColumn: 'Sales',
      aggregation: 'sum',
    });
    expect(bar.points.length).toBe(3);
    // West: 1200 + 2400 + 1200 = 4800, East: 1800 + 3000 = 4800, South: 3600
    expect(bar.totalValue).toBe(13200);
    const south = bar.points.find((p) => p.label === 'South');
    expect(south?.value).toBe(3600);

    const comparison = buildChartSeries(SAMPLE_COLUMNS, SAMPLE_ROWS, {
      chartType: 'comparison',
      xColumn: 'Region',
      yColumn: 'Sales',
      secondaryYColumn: 'Cost',
      aggregation: 'sum',
    });
    expect(comparison.secondaryYLabel).toContain('Cost');
    const compSouth = comparison.points.find((p) => p.label === 'South');
    expect(compSouth?.value).toBe(3600);
    expect(compSouth?.secondaryValue).toBe(1800);
  });

  it('generates Excel formulas with real column letters and evaluated values', () => {
    const formulas = generateExcelFormulas(SAMPLE_COLUMNS, SAMPLE_ROWS);
    expect(formulas.length).toBeGreaterThan(0);
    const sumSales = formulas.find((f) => f.formula.includes('=SUM(F2:F7)'));
    expect(sumSales).toBeDefined();
    expect(sumSales?.evaluatedPreview).toContain('13,200');
  });

  it('merges datasets cleanly in both append and join-on-key modes', () => {
    const appended = mergeTabularDatasets(
      [
        { name: 'jan.csv', columns: ['ID', 'Sales'], rows: [{ ID: '1', Sales: '100' }] },
        { name: 'feb.csv', columns: ['ID', 'Sales', 'Region'], rows: [{ ID: '2', Sales: '200', Region: 'East' }] },
      ],
      'append'
    );
    expect(appended.rows).toHaveLength(2);
    expect(appended.columns).toEqual(['ID', 'Sales', 'Region', 'Source File']);

    const joined = mergeTabularDatasets(
      [
        { name: 'customers.csv', columns: ['ID', 'Name'], rows: [{ ID: '1', Name: 'Rahul' }, { ID: '2', Name: 'Priya' }] },
        { name: 'orders.csv', columns: ['ID', 'Amount'], rows: [{ ID: '1', Amount: '500' }] },
      ],
      'join',
      'ID'
    );
    expect(joined.rows).toHaveLength(2);
    expect(joined.matchedJoinRows).toBe(1);
    expect(joined.rows[0].Amount).toBe('500');
    expect(joined.rows[1].Amount).toBe('');
  });
});

describe('answerDatasetQuestion — EN/HI/BN dataset chat & zero fabrication', () => {
  it('answers exact row and column counts in English, Hindi, and Bengali', () => {
    const en = answerDatasetQuestion('How many rows and columns are in this file?', SAMPLE_COLUMNS, SAMPLE_ROWS, 'en');
    expect(en.answered).toBe(true);
    expect(en.reply).toContain('6');
    expect(en.reply).toContain('7');

    const hi = answerDatasetQuestion('इस डेटा में कितनी रो और कॉलम हैं?', SAMPLE_COLUMNS, SAMPLE_ROWS, 'hi');
    expect(hi.answered).toBe(true);
    expect(hi.reply).toContain('6');

    const bn = answerDatasetQuestion('এই ডেটাতে কতগুলো সারি এবং কলাম আছে?', SAMPLE_COLUMNS, SAMPLE_ROWS, 'bn');
    expect(bn.answered).toBe(true);
    expect(bn.reply).toContain('6');
  });

  it('finds exact duplicates and missing values without altering data', () => {
    const dup = answerDatasetQuestion('Find duplicate rows in this dataset', SAMPLE_COLUMNS, SAMPLE_ROWS, 'en');
    expect(dup.answered).toBe(true);
    expect(dup.reply).toContain('1');

    const miss = answerDatasetQuestion('Find missing values', SAMPLE_COLUMNS, SAMPLE_ROWS, 'en');
    expect(miss.answered).toBe(true);
    expect(miss.reply).toContain('Email');
  });

  it('computes totals/averages and creates inline charts when asked', () => {
    const totals = answerDatasetQuestion('Show totals and averages for Sales', SAMPLE_COLUMNS, SAMPLE_ROWS, 'en');
    expect(totals.answered).toBe(true);
    expect(totals.reply).toContain('13,200');
    expect(totals.reply).toContain('2,200');

    const chart = answerDatasetQuestion('Create a bar chart of Sales by Region', SAMPLE_COLUMNS, SAMPLE_ROWS, 'en');
    expect(chart.answered).toBe(true);
    expect(chart.chart).toBeDefined();
    expect(chart.chart?.chartType).toBe('bar');
    expect(chart.chart?.points.length).toBe(3);
  });

  it('does NOT intercept explicit data-mutation commands so Gemini proposal flow handles approval', () => {
    const mutation = answerDatasetQuestion(
      'Remove duplicate rows from the current dataset and keep the cleanest records.',
      SAMPLE_COLUMNS,
      SAMPLE_ROWS,
      'en'
    );
    expect(mutation.answered).toBe(false);
  });
});

describe('workflowTypes — backward-compatible 4-workflow encoding', () => {
  it('round-trips all four workflows safely inside Firestore description', () => {
    for (const wf of ['entry', 'clean', 'analyst', 'clean_analyst'] as const) {
      const encoded = encodeWorkflowDescription(wf, 'Q1 Sales Analysis');
      expect(stripWorkflowTag(encoded)).toBe('Q1 Sales Analysis');
      const resolved = resolveProjectWorkflow({
        mode: mapWorkflowToFirestoreMode(wf),
        description: encoded,
      });
      expect(resolved).toBe(wf);
    }
  });

  it('preserves backward compatibility for legacy untagged projects', () => {
    expect(resolveProjectWorkflow({ mode: 'clean', description: 'Legacy project' })).toBe('clean');
    expect(resolveProjectWorkflow({ mode: 'extract', description: 'Legacy PDF extract' })).toBe('entry');
  });
});

describe('runWithMinProcessingStages — minimum 5-second real concurrent runner', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('enforces at least 5000ms duration while running real work concurrently', async () => {
    vi.useFakeTimers();
    const progressEvents: number[] = [];
    let resolved = false;

    const promise = runWithMinProcessingStages({
      minDurationMs: MIN_PROCESSING_DURATION_MS,
      tickMs: 500,
      work: async () => 'done-fast',
      onProgress: (u) => progressEvents.push(u.percent),
    }).then((val) => {
      resolved = true;
      return val;
    });

    await vi.advanceTimersByTimeAsync(2500);
    expect(resolved).toBe(false);

    await vi.advanceTimersByTimeAsync(3000);
    const value = await promise;
    expect(resolved).toBe(true);
    expect(value).toBe('done-fast');
    expect(progressEvents[progressEvents.length - 1]).toBe(100);
  });

  it('fails immediately on real error without waiting out remaining animation', async () => {
    vi.useFakeTimers();

    const promise = runWithMinProcessingStages({
      minDurationMs: MIN_PROCESSING_DURATION_MS,
      work: async () => {
        throw new Error('Real backend failure');
      },
    });

    await expect(promise).rejects.toThrow('Real backend failure');
  });
});
