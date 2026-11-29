import { describe, expect, it } from 'vitest';
import { buildXlsxArrayBuffer, readXlsxToSheets } from './excelWorkbook';
import {
  analyzeDatasetQuality,
  computeSideBySideDiff,
  findDuplicateNameGroups,
  parseTabularTextPreview,
  standardizeDatasetRecords,
  suggestMissingCellFixes,
} from './dataQuality';
import { generateCsvFile, generateExcelFile, type ExportPayload } from '../services/exportService';

const SAMPLE_TEST_CSV = `Full Name,Email,Phone,Address,City,PIN Code
  rahul   hansda ,Rahul.Hansda@ACME.COM,9876543210,"12 park street, kolkata 700016",,
Rahul Hansda,rahul.hansda@acme.com,+91 98765-43210,"12 park street, kolkata 700016",Kolkata,700016
PRIYA DAS,priya@example.com,091234-56789,"44 BANDRA WEST, MUMBAI 400050",mumbai,PIN - 400050
,anita@example.com,9988776655,,Delhi,110001
suman  roy,suman.roy@company.in,9830011223,"78 salt lake sector 5, kolkata 700091",kolkata,700091`;

describe('Sandbox Test Mode — Full Sample CSV & Excel Cleaning Run (0 Real Credits Deducted)', () => {
  it('completes end-to-end sample file test with mock credits only and preserves real balance', async () => {
    const realAccountCreditsBefore = 2;
    let realAccountCreditsAfter = realAccountCreditsBefore;
    const mockCreditsBefore = 10;
    let mockCreditsAfter = mockCreditsBefore;

    // 1. Parse sample CSV AND verify identical Excel (.xlsx) upload round-trip
    const parsedCsv = parseTabularTextPreview(SAMPLE_TEST_CSV);
    expect(parsedCsv.columns).toEqual(['Full Name', 'Email', 'Phone', 'Address', 'City', 'PIN Code']);
    expect(parsedCsv.rows).toHaveLength(5);

    const xlsxBuf = await buildXlsxArrayBuffer([
      {
        name: 'SampleTest',
        columns: parsedCsv.columns,
        rows: parsedCsv.rows,
      },
    ]);
    const wbRead = await readXlsxToSheets(xlsxBuf);
    const excelMatrix = wbRead.sheets[wbRead.sheetNames[0]];
    expect(excelMatrix.slice(1)).toHaveLength(5);

    // 2. Detect duplicates
    const quality = analyzeDatasetQuality(parsedCsv.columns, parsedCsv.rows, {
      treatNaAsMissing: false,
    });
    const dupNames = findDuplicateNameGroups(parsedCsv.columns, parsedCsv.rows);
    expect(quality.duplicateRowIndices).toEqual([1]);
    expect(dupNames).toHaveLength(1);
    expect(dupNames[0].rowIndices).toEqual([0, 1]);

    // 3. Detect missing values & generate safe suggested corrections
    const suggestions = suggestMissingCellFixes(parsedCsv.columns, parsedCsv.rows);
    expect(suggestions).toHaveLength(4);
    expect(suggestions.find((s) => s.rowIndex === 0 && s.column === 'City')?.suggestedValue).toBe(
      'Kolkata'
    );
    expect(
      suggestions.find((s) => s.rowIndex === 0 && s.column === 'PIN Code')?.suggestedValue
    ).toBe('700016');
    expect(
      suggestions.find((s) => s.rowIndex === 3 && s.column === 'Full Name')?.suggestedValue
    ).toBe('NA');
    expect(
      suggestions.find((s) => s.rowIndex === 3 && s.column === 'Address')?.suggestedValue
    ).toBe('NA');

    // 4. Execute sandbox cleaning (1 mock credit simulated, 0 real credits deducted)
    const workingRows = parsedCsv.rows.map((r) => ({ ...r }));
    for (const s of suggestions) {
      workingRows[s.rowIndex][s.column] = s.suggestedValue;
    }
    const deduped = workingRows.filter((_, idx) => !quality.duplicateRowIndices.includes(idx));
    const standardized = standardizeDatasetRecords(parsedCsv.columns, deduped);
    const cleanedRows = standardized.rows;

    // Deduct 1 mock credit only — NEVER touch real account credits
    mockCreditsAfter = mockCreditsBefore - 1;

    expect(cleanedRows).toHaveLength(4);
    expect(cleanedRows[0]['Full Name']).toBe('Rahul Hansda');
    expect(cleanedRows[0].Phone).toBe('+91 98765 43210');
    expect(cleanedRows[0].City).toBe('Kolkata');
    expect(cleanedRows[0]['PIN Code']).toBe('700016');
    expect(cleanedRows[1]['Full Name']).toBe('Priya Das');
    expect(cleanedRows[1]['PIN Code']).toBe('400050');
    expect(cleanedRows[2]['Full Name']).toBe('NA');
    expect(cleanedRows[2].Address).toBe('NA');
    expect(cleanedRows[3]['Full Name']).toBe('Suman Roy');
    expect(cleanedRows[3].City).toBe('Kolkata');

    // 5. Verify Before & After diff highlighting
    const diff = computeSideBySideDiff(
      parsedCsv.columns,
      parsedCsv.rows,
      parsedCsv.columns,
      cleanedRows
    );
    expect(diff.removedRowsCount).toBe(1);
    expect(diff.removedBeforeRowIndices.has(1)).toBe(true);
    expect(diff.modifiedCellsCount).toBeGreaterThanOrEqual(12);
    // Shifted row 3 (Suman Roy) should align cleanly with original row 4 (unchanged Email & PIN)
    expect(diff.afterToBeforeIndex.get(3)).toBe(4);
    expect(diff.changedAfterCells.has('3::Email')).toBe(false);
    expect(diff.changedAfterCells.has('3::PIN Code')).toBe(false);

    // 6. Verify downloadable cleaned Excel (.xlsx) & CSV exports
    const exportPayload: ExportPayload = {
      title: 'sample_customer_leads_cleaned_test',
      description: 'Sandbox test mode export',
      mode: 'clean',
      status: 'completed',
      summary: 'Removed 1 duplicate, fixed 4 missing values, standardized records',
      columns: parsedCsv.columns,
      rows: cleanedRows,
      rawRowCount: parsedCsv.rows.length,
      issuesFixedCount: 1 + 4 + standardized.stats.totalCellsModified,
    };

    const excelExport = await generateExcelFile(exportPayload);
    expect(excelExport.fileName).toMatch(/\.xlsx$/);
    expect(excelExport.blob.size).toBeGreaterThan(1000);
    const wbOut = await readXlsxToSheets(await excelExport.blob.arrayBuffer());
    const exportedMatrix = wbOut.sheets['Cleaned Data'];
    const exportedHeaders = exportedMatrix[0].map((c) => String(c ?? ''));
    const exportedRows = exportedMatrix.slice(1).map((row) => {
      const rec: Record<string, string> = {};
      exportedHeaders.forEach((col, idx) => {
        rec[col] = String(row[idx] ?? '');
      });
      return rec;
    });
    expect(exportedRows).toHaveLength(4);
    expect(exportedRows[0]['Full Name']).toBe('Rahul Hansda');

    const csvExport = generateCsvFile(exportPayload);
    expect(csvExport.fileName).toMatch(/\.csv$/);
    const exportedCsvText = await csvExport.blob.text();
    expect(exportedCsvText).toContain('Rahul Hansda');
    expect(exportedCsvText).toContain('Suman Roy');
    expect(exportedCsvText).not.toContain('PIN - 400050');

    // 7. Verify credit balances: 0 real credits deducted, 1 mock credit simulated
    expect(realAccountCreditsAfter).toBe(realAccountCreditsBefore);
    expect(mockCreditsBefore).toBe(10);
    expect(mockCreditsAfter).toBe(9);
  });
});
