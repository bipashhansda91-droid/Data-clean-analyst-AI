import { describe, expect, it } from 'vitest';
import {
  buildXlsxArrayBuffer,
  matrixToCsvText,
  readXlsxToSheets,
} from './excelWorkbook';
import {
  analyzeDatasetQuality,
  computeSideBySideDiff,
  findDuplicateNameGroups,
  parseTabularTextPreview,
  standardizeDatasetRecords,
  suggestMissingCellFixes,
} from './dataQuality';
import { validateFileSignature } from './fileValidation';
import { generateCsvFile, generateExcelFile, type ExportPayload } from '../services/exportService';

const SAMPLE_MESSY_ROWS: Record<string, string>[] = [
  {
    'Full Name': '  rahul   hansda ',
    Email: 'Rahul.Hansda@ACME.COM',
    Phone: '9876543210',
    Address: '12 park street, kolkata 700016',
    City: '',
    'PIN Code': '',
  },
  {
    // Exact/near duplicate of row 0
    'Full Name': 'Rahul Hansda',
    Email: 'rahul.hansda@acme.com',
    Phone: '+91 98765-43210',
    Address: '12 park street, kolkata 700016',
    City: 'Kolkata',
    'PIN Code': '700016',
  },
  {
    'Full Name': 'PRIYA DAS',
    Email: 'priya@example.com',
    Phone: '091234-56789',
    Address: '44 BANDRA WEST, MUMBAI 400050',
    City: 'mumbai',
    'PIN Code': 'PIN - 400050',
  },
  {
    // Missing name and address — must NEVER be fabricated
    'Full Name': '',
    Email: 'anita@example.com',
    Phone: '9988776655',
    Address: '',
    City: 'Delhi',
    'PIN Code': '110001',
  },
];

describe('End-to-End Data Cleaning Pipeline (Excel & CSV Upload -> Clean -> Diff -> Undo -> Export)', () => {
  it('1. Uploads & validates real Excel (.xlsx) and CSV files with accurate row/column parsing', async () => {
    const columns = ['Full Name', 'Email', 'Phone', 'Address', 'City', 'PIN Code'];
    // Build a real .xlsx binary buffer in memory via ExcelJS
    const xlsxArrayBuf = await buildXlsxArrayBuffer([
      {
        name: 'Customers',
        columns,
        rows: SAMPLE_MESSY_ROWS,
      },
    ]);
    const xlsxBuffer = Buffer.from(xlsxArrayBuf);

    // Validate Excel ZIP/OOXML magic bytes
    expect(validateFileSignature(xlsxBuffer, '.xlsx').valid).toBe(true);

    // Parse Excel buffer back using the same ExcelJS pipeline as server.ts
    const parsedWb = await readXlsxToSheets(xlsxBuffer);
    const parsedMatrix = parsedWb.sheets[parsedWb.sheetNames[0]];
    expect(parsedMatrix).toHaveLength(5); // header + 4 rows
    const excelRows = parsedMatrix.slice(1).map((row) => {
      const rec: Record<string, string> = {};
      columns.forEach((col, idx) => {
        rec[col] = String(row[idx] ?? '');
      });
      return rec;
    });
    expect(excelRows).toHaveLength(4);
    expect(excelRows[0]['Full Name']).toBe('  rahul   hansda ');

    // Also test CSV upload + signature validation + parsing
    const csvText = matrixToCsvText(parsedMatrix);
    const csvBuffer = Buffer.from(csvText, 'utf-8');
    expect(validateFileSignature(csvBuffer, '.csv').valid).toBe(true);

    const parsedCsv = parseTabularTextPreview(csvText);
    expect(parsedCsv.columns).toEqual(columns);
    expect(parsedCsv.rows).toHaveLength(4);
    expect(parsedCsv.rows[2]['PIN Code']).toBe('PIN - 400050');
  });

  it('2-7. Runs duplicate detection, missing-value fixer, standardization, side-by-side diff highlighting, Undo/Redo, and Excel+CSV export round-trip', async () => {
    const columns = ['Full Name', 'Email', 'Phone', 'Address', 'City', 'PIN Code'];
    const originalRows = SAMPLE_MESSY_ROWS.map((r) => ({ ...r }));

    // Step 2: Detect duplicates (exact/near + duplicate names)
    const qualityReport = analyzeDatasetQuality(columns, originalRows, { treatNaAsMissing: false });
    const dupNameGroups = findDuplicateNameGroups(columns, originalRows);
    expect(qualityReport.duplicateRowIndices).toEqual([1]);
    expect(dupNameGroups).toHaveLength(1);
    expect(dupNameGroups[0].rowIndices).toEqual([0, 1]);

    // User reviews & confirms removal of duplicate row #1
    const afterDedupRows = originalRows.filter((_, idx) => idx !== 1);
    expect(afterDedupRows).toHaveLength(3);

    // Step 3: Detect missing values & generate safe suggestions (no fabricated values)
    const missingSuggestions = suggestMissingCellFixes(columns, afterDedupRows);
    expect(missingSuggestions).toHaveLength(4); // Row 0 City & PIN, Row 2 Name & Address

    const row0CityFix = missingSuggestions.find((s) => s.rowIndex === 0 && s.column === 'City');
    const row0PinFix = missingSuggestions.find((s) => s.rowIndex === 0 && s.column === 'PIN Code');
    const row2NameFix = missingSuggestions.find((s) => s.rowIndex === 2 && s.column === 'Full Name');
    const row2AddrFix = missingSuggestions.find((s) => s.rowIndex === 2 && s.column === 'Address');

    expect(row0CityFix?.suggestedValue).toBe('Kolkata');
    expect(row0CityFix?.suggestionSource).toBe('extracted_from_row');
    expect(row0PinFix?.suggestedValue).toBe('700016');
    expect(row0PinFix?.suggestionSource).toBe('extracted_from_row');
    expect(row2NameFix?.suggestedValue).toBe('NA');
    expect(row2NameFix?.suggestionSource).toBe('safe_placeholder');
    expect(row2AddrFix?.suggestedValue).toBe('NA');
    expect(row2AddrFix?.suggestionSource).toBe('safe_placeholder');

    // User approves all missing-data fixes
    const afterMissingRows = afterDedupRows.map((r) => ({ ...r }));
    for (const s of missingSuggestions) {
      afterMissingRows[s.rowIndex][s.column] = s.suggestedValue;
    }

    // Standardize names, phones, addresses, cities, PINs
    const standardized = standardizeDatasetRecords(columns, afterMissingRows);
    const cleanedRows = standardized.rows;

    expect(cleanedRows[0]['Full Name']).toBe('Rahul Hansda');
    expect(cleanedRows[0].Phone).toBe('+91 98765 43210');
    expect(cleanedRows[0].City).toBe('Kolkata');
    expect(cleanedRows[0]['PIN Code']).toBe('700016');
    expect(cleanedRows[1]['Full Name']).toBe('Priya Das');
    expect(cleanedRows[1]['PIN Code']).toBe('400050');
    expect(cleanedRows[2]['Full Name']).toBe('NA');
    expect(cleanedRows[2].Phone).toBe('+91 99887 76655');

    // Step 4 & 5: Side-by-side Original vs. Cleaned diff aligns shifted rows and highlights ONLY true changes
    const diff = computeSideBySideDiff(columns, originalRows, columns, cleanedRows);
    expect(diff.removedRowsCount).toBe(1);
    expect(diff.removedBeforeRowIndices.has(1)).toBe(true);
    // Shifted row 1 in cleanedRows (Priya Das) aligns with row 2 in originalRows
    expect(diff.afterToBeforeIndex.get(1)).toBe(2);
    // Shifted row 2 in cleanedRows (anita@example.com) aligns with row 3 in originalRows
    expect(diff.afterToBeforeIndex.get(2)).toBe(3);

    // Unchanged cells on shifted rows must NOT be falsely highlighted
    expect(diff.changedAfterCells.has('1::Email')).toBe(false);
    expect(diff.changedAfterCells.has('2::Email')).toBe(false);
    expect(diff.changedAfterCells.has('2::City')).toBe(false);
    expect(diff.changedAfterCells.has('2::PIN Code')).toBe(false);

    // Actually modified cells MUST be highlighted on BOTH Before and After sides
    expect(diff.changedAfterCells.has('0::Full Name')).toBe(true);
    expect(diff.changedAfterCells.has('0::City')).toBe(true);
    expect(diff.changedAfterCells.has('0::PIN Code')).toBe(true);
    expect(diff.changedAfterCells.has('1::Full Name')).toBe(true);
    expect(diff.changedAfterCells.has('1::PIN Code')).toBe(true);
    expect(diff.changedAfterCells.has('2::Full Name')).toBe(true);
    expect(diff.changedBeforeCells.has('2::PIN Code')).toBe(true);
    expect(diff.changedBeforeCells.has('3::Full Name')).toBe(true);

    // Step 6: Verify Apply Changes + Undo / Redo snapshot integrity
    const undoStack = [{ columns: [...columns], rows: originalRows.map((r) => ({ ...r })) }];
    let currentRows = cleanedRows.map((r) => ({ ...r }));
    // Undo restores exact original 4 rows
    const restored = undoStack.pop()!;
    const redoStack = [{ columns: [...columns], rows: currentRows.map((r) => ({ ...r })) }];
    currentRows = restored.rows;
    expect(currentRows).toHaveLength(4);
    expect(currentRows[0]['Full Name']).toBe('  rahul   hansda ');
    // Redo restores exact cleaned 3 rows
    currentRows = redoStack.pop()!.rows;
    expect(currentRows).toHaveLength(3);
    expect(currentRows[0]['Full Name']).toBe('Rahul Hansda');

    // Step 7: Export cleaned dataset to BOTH Excel (.xlsx) and CSV (.csv) and verify round-trip contents
    const payload: ExportPayload = {
      title: 'Customer Cleanup Test',
      mode: 'clean',
      status: 'completed',
      summary: 'Removed 1 duplicate, fixed 4 missing cells, standardized names/phones/PINs.',
      columns,
      rows: currentRows,
      rawRowCount: originalRows.length,
      issuesFixedCount: 1 + missingSuggestions.length + standardized.changes.length,
    };

    const excelExport = await generateExcelFile(payload);
    expect(excelExport.fileName).toBe('customer-cleanup-test-cleaned.xlsx');
    const exportedXlsxBytes = new Uint8Array(await excelExport.blob.arrayBuffer());
    expect(validateFileSignature(exportedXlsxBytes, '.xlsx').valid).toBe(true);

    const reopenedWb = await readXlsxToSheets(exportedXlsxBytes);
    const reopenedMatrix = reopenedWb.sheets[reopenedWb.sheetNames[0]];
    const reopenedHeaders = reopenedMatrix[0].map((c) => String(c ?? ''));
    const reopenedRows = reopenedMatrix.slice(1).map((row) => {
      const rec: Record<string, string> = {};
      reopenedHeaders.forEach((col, idx) => {
        rec[col] = String(row[idx] ?? '');
      });
      return rec;
    });
    expect(reopenedRows).toHaveLength(3);
    expect(reopenedRows[0]['Full Name']).toBe('Rahul Hansda');
    expect(reopenedRows[0]['PIN Code']).toBe('700016');
    expect(reopenedRows[1]['Full Name']).toBe('Priya Das');
    expect(reopenedRows[2]['Full Name']).toBe('NA');

    const csvExport = generateCsvFile(payload);
    expect(csvExport.fileName).toBe('customer-cleanup-test-cleaned.csv');
    const exportedCsvText = await csvExport.blob.text();
    const reparsedCsv = parseTabularTextPreview(exportedCsvText);
    expect(reparsedCsv.columns).toEqual(columns);
    expect(reparsedCsv.rows).toHaveLength(3);
    expect(reparsedCsv.rows[0].Phone).toBe('+91 98765 43210');
    expect(reparsedCsv.rows[1].City).toBe('Mumbai');
    expect(reparsedCsv.rows[2].Address).toBe('NA');
  });
});
