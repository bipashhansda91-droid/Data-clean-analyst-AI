import { describe, expect, it, vi } from 'vitest';
import {
  computeInstantAnalyticsAndEntry,
  extractStructuredEntryFromText,
  runInstantUploadPipeline,
} from './instantUploadPipeline';

describe('instantUploadPipeline', () => {
  it('immediately cleans, analyzes, and structures a messy tabular file upload while preserving baseline', async () => {
    const parsedColumns = ['Name', 'Email', 'Date', 'City', 'Amount'];
    const parsedRows = [
      {
        Name: '  rahul sharma ',
        Email: 'RAHUL@ACME.IN ',
        Date: '14/03/2026',
        City: 'mumbai',
        Amount: '12000',
      },
      {
        Name: 'rahul sharma',
        Email: 'rahul@acme.in',
        Date: '14/03/2026',
        City: 'Mumbai',
        Amount: '12000',
      },
      {
        Name: 'priya VERMA',
        Email: '',
        Date: '15/03/2026',
        City: 'Delhi',
        Amount: '18500',
      },
    ];

    const result = await runInstantUploadPipeline({
      fileName: 'messy_leads.csv',
      fileType: 'csv',
      rawText: '',
      parsedColumns,
      parsedRows,
    });

    // 1. Original baseline preserved untouched
    expect(result.originalBaseline?.rows.length).toBe(3);

    // 2. Cleaned Data produced immediately
    expect(result.cleaned.rows.length).toBe(2);
    expect(result.cleaned.stats.duplicatesRemoved).toBe(1);
    expect(result.cleaned.stats.totalFixes).toBeGreaterThan(0);
    expect(result.cleaned.rows[0].Email).toBe('rahul@acme.in');
    expect(result.cleaned.rows[0].Date).toBe('2026-03-14');
    expect(result.cleaned.rows[1].Email).toBe('NA');

    // 3. Data Analyst results produced immediately
    expect(result.analyst.qualityScore.score).toBeGreaterThan(0);
    expect(result.analyst.kpis.length).toBe(4);
    expect(result.analyst.primaryChart).not.toBeNull();
    expect(result.analyst.insights.length).toBeGreaterThan(0);

    // 4. Structured Data Entry schema & readiness produced immediately
    expect(result.entry.sourceKind).toBe('tabular');
    expect(result.entry.recordCount).toBe(2);
    expect(result.entry.fields.length).toBe(5);
    expect(result.entry.fields.find((f) => f.name === 'Email')?.detectedType).toBe('email');
    expect(result.entry.fields.find((f) => f.name === 'Amount')?.detectedType).toBe('currency');
  });

  it('extracts structured Data Entry records from unstructured key-value document text and runs clean + analyst', async () => {
    const rawDoc = [
      'Name: ananya sen',
      'Email: ANANYA@EXAMPLE.COM',
      'Amount: 4500',
      '',
      'Name: rohan das',
      'Email: rohan@example.com',
      'Amount: 6200',
    ].join('\n');

    const result = await runInstantUploadPipeline({
      fileName: 'invoices.pdf',
      fileType: 'pdf',
      rawText: rawDoc,
      parsedColumns: [],
      parsedRows: [],
    });

    expect(result.entry.sourceKind).toBe('structured_text');
    expect(result.cleaned.columns).toEqual(['Name', 'Email', 'Amount']);
    expect(result.cleaned.rows.length).toBe(2);
    expect(result.cleaned.rows[0].Email).toBe('ananya@example.com');
    expect(result.analyst.kpis.some((k) => k.label.includes('Amount'))).toBe(true);
    expect(result.entry.readyRecordsCount).toBe(2);
  });

  it('falls back cleanly to deterministic line/entity extraction if AI extractor fails', async () => {
    const failingAiExtractor = vi.fn().mockRejectedValue(new Error('AI temporarily unavailable'));
    const rawNotes = [
      '1. Order from Meera Nair meera@shop.in ₹2500 on 2026-04-01 PIN 400001',
      '2. Order from Kabir Joshi kabir@shop.in ₹3800 on 2026-04-02 PIN 560001',
    ].join('\n');

    const result = await runInstantUploadPipeline(
      {
        fileName: 'notes.txt',
        fileType: 'txt',
        rawText: rawNotes,
        parsedColumns: [],
        parsedRows: [],
      },
      failingAiExtractor
    );

    expect(failingAiExtractor).toHaveBeenCalledTimes(1);
    expect(result.entry.sourceKind).toBe('structured_text');
    expect(result.cleaned.columns).toContain('Email');
    expect(result.cleaned.columns).toContain('Amount');
    expect(result.cleaned.columns).toContain('PIN Code');
    expect(result.cleaned.rows.length).toBe(2);
    expect(result.analyst.qualityScore.score).toBeGreaterThan(50);
  });

  it('recomputes live analyst and entry metrics after inline edits', () => {
    const structured = extractStructuredEntryFromText(
      'Vendor: Acme Corp\nAmount: 1500\nStatus: Paid'
    );
    expect(structured.rows.length).toBe(1);

    const live = computeInstantAnalyticsAndEntry({
      columns: structured.columns,
      rows: [
        ...structured.rows,
        { Vendor: 'Beta Ltd', Amount: '2500', Status: 'Pending' },
      ],
    });

    expect(live.entry.recordCount).toBe(2);
    expect(live.entry.readyRecordsCount).toBe(2);
    expect(live.analyst.kpis.find((k) => k.label === 'Total Amount')?.value).toBe('4,000');
  });
});
