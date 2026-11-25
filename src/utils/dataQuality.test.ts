import { describe, expect, it } from 'vitest';
import {
  analyzeDatasetQuality,
  checkCityPinConsistency,
  fillMissingDatasetValues,
  findDuplicateNameGroups,
  isMissingCellValue,
  parseTabularTextPreview,
  removeDuplicateRows,
  standardizeDatasetRecords,
  suggestMissingCellFixes,
  validateIndianPinCode,
} from './dataQuality';

describe('dataQuality utilities', () => {
  it('identifies blank and common missing-value placeholders reliably', () => {
    expect(isMissingCellValue('')).toBe(true);
    expect(isMissingCellValue('   ')).toBe(true);
    expect(isMissingCellValue(null)).toBe(true);
    expect(isMissingCellValue(undefined)).toBe(true);
    expect(isMissingCellValue('null')).toBe(true);
    expect(isMissingCellValue('N/A')).toBe(true);
    expect(isMissingCellValue('NA')).toBe(true);
    expect(isMissingCellValue('[MISSING]')).toBe(true);
    expect(isMissingCellValue('-')).toBe(true);
    expect(isMissingCellValue('?')).toBe(true);

    expect(isMissingCellValue('NA', false)).toBe(false);
    expect(isMissingCellValue('Kolkata')).toBe(false);
    expect(isMissingCellValue('0')).toBe(false);
  });

  it('detects exact duplicates, near duplicates by email/phone, and missing values', () => {
    const columns = ['Name', 'Email', 'Phone', 'City'];
    const rows = [
      { Name: 'Aarav Sen', Email: 'aarav@example.com', Phone: '+91 98765-43210', City: 'Kolkata' },
      { Name: ' aarav   sen ', Email: 'AARAV@EXAMPLE.COM', Phone: '+91 98765-43210', City: 'Kolkata' }, // exact dup (normalized)
      { Name: 'Aarav Sen', Email: 'aarav@example.com', Phone: '9876543210', City: '' }, // near dup by email + missing City
      { Name: 'Priya Das', Email: 'N/A', Phone: '9123456789', City: 'Mumbai' },
      { Name: 'Priya D.', Email: 'priya@example.com', Phone: '+91 91234 56789', City: 'null' }, // near dup by 10-digit phone + missing City
    ];

    const report = analyzeDatasetQuality(columns, rows);
    expect(report.totalRows).toBe(5);
    expect(report.exactDuplicateRows).toBe(1);
    expect(report.nearDuplicateRows).toBe(2);
    expect(report.duplicateRowIndices).toEqual([1, 2, 4]);
    expect(report.missingCellsCount).toBe(3);
    expect(report.missingByColumn.City).toBe(2);
    expect(report.missingByColumn.Email).toBe(1);
    expect(report.completenessPercent).toBe(85);
  });

  it('removes duplicate rows while preserving richest sibling fields', () => {
    const columns = ['Name', 'Email', 'Phone', 'City'];
    const rows = [
      { Name: 'Priya Das', Email: '', Phone: '9123456789', City: 'Mumbai' },
      { Name: 'Priya Das', Email: 'priya@example.com', Phone: '+91 91234 56789', City: '' },
      { Name: 'Rohan Roy', Email: 'rohan@example.com', Phone: '9000011111', City: 'Delhi' },
    ];

    const deduped = removeDuplicateRows(columns, rows, true);
    expect(deduped.removedCount).toBe(1);
    expect(deduped.rows).toHaveLength(2);
    expect(deduped.rows[0].Email).toBe('priya@example.com');
    expect(deduped.rows[0].City).toBe('Mumbai');
    expect(deduped.rows[1].Name).toBe('Rohan Roy');
  });

  it('fills all missing placeholders with NA without modifying valid values', () => {
    const columns = ['Name', 'City', 'PIN'];
    const rows = [
      { Name: 'Aarav', City: '', PIN: '700001' },
      { Name: 'Meera', City: '[MISSING]', PIN: 'null' },
      { Name: 'Dev', City: 'NA', PIN: '560001' },
    ];

    const result = fillMissingDatasetValues(columns, rows, 'NA');
    expect(result.filledCount).toBe(3);
    expect(result.rows[0]).toEqual({ Name: 'Aarav', City: 'NA', PIN: '700001' });
    expect(result.rows[1]).toEqual({ Name: 'Meera', City: 'NA', PIN: 'NA' });
    expect(result.rows[2]).toEqual({ Name: 'Dev', City: 'NA', PIN: '560001' });
  });

  it('parses both UTF-8 BOM CSV and wrapped JSON into tabular previews', () => {
    const csv = '\uFEFFName,City,PIN\nAarav,Kolkata,700001\nPriya,Mumbai,400001';
    const csvParsed = parseTabularTextPreview(csv);
    expect(csvParsed.columns).toEqual(['Name', 'City', 'PIN']);
    expect(csvParsed.rows).toHaveLength(2);
    expect(csvParsed.rows[0].City).toBe('Kolkata');

    const json = JSON.stringify({
      records: [
        { Name: 'Aarav', City: 'Kolkata', PIN: 700001 },
        { Name: 'Priya', City: 'Mumbai', PIN: 400001 },
      ],
    });
    const jsonParsed = parseTabularTextPreview(json);
    expect(jsonParsed.columns).toEqual(['Name', 'City', 'PIN']);
    expect(jsonParsed.rows).toHaveLength(2);
    expect(jsonParsed.rows[1].PIN).toBe('400001');
  });

  it('validates 6-digit Indian PIN codes and flags city/PIN prefix mismatches', () => {
    expect(validateIndianPinCode('700001')).toEqual({ isValid: true, cleanedPin: '700001' });
    expect(validateIndianPinCode('PIN - 400 001')).toEqual({ isValid: true, cleanedPin: '400001' });
    expect(validateIndianPinCode('012345').isValid).toBe(false);
    expect(validateIndianPinCode('70001').isValid).toBe(false);
    expect(validateIndianPinCode('ABC123').isValid).toBe(false);

    expect(checkCityPinConsistency('Kolkata', '700001').isMatch).toBe(true);
    expect(checkCityPinConsistency('Mumbai', '400050').isMatch).toBe(true);

    const mismatch = checkCityPinConsistency('Kolkata', '400001');
    expect(mismatch.checked).toBe(true);
    expect(mismatch.isMatch).toBe(false);
    expect(mismatch.expectedPrefixes).toEqual(['70']);

    const report = analyzeDatasetQuality(
      ['Name', 'City', 'PIN Code'],
      [
        { Name: 'Aarav', City: 'Kolkata', 'PIN Code': '700001' },
        { Name: 'Priya', City: 'Kolkata', 'PIN Code': '400001' }, // mismatch
        { Name: 'Dev', City: 'Delhi', 'PIN Code': '011001' }, // invalid leading 0
      ]
    );
    expect(report.invalidPinCount).toBe(1);
    expect(report.cityPinMismatchCount).toBe(1);
    expect(report.validationRowsCount).toBe(2);
    expect(report.validationIssues).toHaveLength(2);
  });

  it('standardizes names, phone numbers, addresses, and extracts clean PIN codes non-destructively', () => {
    const columns = ['Name', 'Phone', 'Address', 'City', 'PIN Code'];
    const originalRows = [
      {
        Name: '  aarav   sen ',
        Phone: '9876543210',
        Address: '12 park street,,  near metro ',
        City: 'KOLKATA',
        'PIN Code': 'PIN - 700016',
      },
      {
        Name: 'PRIYA DAS',
        Phone: '091234-56789',
        Address: '44 BANDRA WEST, MUMBAI 400050',
        City: 'mumbai',
        'PIN Code': '',
      },
      {
        Name: 'Rohan Roy',
        Phone: '+91 99887 76655',
        Address: '5 MG Road',
        City: 'Delhi',
        'PIN Code': '700001', // city/PIN mismatch
      },
    ];

    const result = standardizeDatasetRecords(columns, originalRows);

    // Original rows remain completely unmodified
    expect(originalRows[0].Name).toBe('  aarav   sen ');
    expect(originalRows[1]['PIN Code']).toBe('');

    expect(result.rows[0]).toEqual({
      Name: 'Aarav Sen',
      Phone: '+91 98765 43210',
      Address: '12 Park Street, Near Metro',
      City: 'Kolkata',
      'PIN Code': '700016',
    });
    expect(result.rows[1]).toEqual({
      Name: 'Priya Das',
      Phone: '+91 91234 56789',
      Address: '44 Bandra West, Mumbai 400050',
      City: 'Mumbai',
      'PIN Code': '400050',
    });
    expect(result.stats.namesStandardized).toBe(4); // 2 names + 2 cities
    expect(result.stats.phonesStandardized).toBe(2);
    expect(result.stats.addressesStandardized).toBe(2);
    expect(result.stats.pinCodesCleaned).toBe(2);
    expect(result.stats.cityPinMismatches).toBe(1);
    expect(result.changes.length).toBeGreaterThanOrEqual(8);
  });

  it('detects duplicate names case-insensitively and ignoring extra whitespace', () => {
    const columns = ['Full Name', 'Department', 'City'];
    const rows = [
      { 'Full Name': 'Rahul Hansda', Department: 'Sales', City: 'Kolkata' },
      { 'Full Name': '  rahul   hansda ', Department: 'Operations', City: 'Ranchi' },
      { 'Full Name': 'Anita Roy', Department: 'Finance', City: 'Delhi' },
    ];

    const groups = findDuplicateNameGroups(columns, rows);
    expect(groups).toHaveLength(1);
    expect(groups[0].nameColumn).toBe('Full Name');
    expect(groups[0].displayName).toBe('Rahul Hansda');
    expect(groups[0].rowIndices).toEqual([0, 1]);
  });

  it('suggests missing-data fixes from same-row address only and never invents unknown values', () => {
    const columns = ['Name', 'Address', 'City', 'PIN Code'];
    const rows = [
      { Name: '', Address: '22 Park Street, Kolkata 700016', City: '', 'PIN Code': '' },
      { Name: 'Meera Das', Address: '', City: 'Pune', 'PIN Code': '' },
    ];

    const suggestions = suggestMissingCellFixes(columns, rows);
    expect(suggestions).toHaveLength(5);

    const row0Name = suggestions.find((s) => s.rowIndex === 0 && s.column === 'Name');
    expect(row0Name?.fieldKind).toBe('name');
    expect(row0Name?.suggestedValue).toBe('NA');
    expect(row0Name?.suggestionSource).toBe('safe_placeholder');

    const row0City = suggestions.find((s) => s.rowIndex === 0 && s.column === 'City');
    expect(row0City?.fieldKind).toBe('city');
    expect(row0City?.suggestedValue).toBe('Kolkata');
    expect(row0City?.suggestionSource).toBe('extracted_from_row');

    const row0Pin = suggestions.find((s) => s.rowIndex === 0 && s.column === 'PIN Code');
    expect(row0Pin?.fieldKind).toBe('pin');
    expect(row0Pin?.suggestedValue).toBe('700016');
    expect(row0Pin?.suggestionSource).toBe('extracted_from_row');

    const row1Address = suggestions.find((s) => s.rowIndex === 1 && s.column === 'Address');
    expect(row1Address?.fieldKind).toBe('address');
    expect(row1Address?.suggestedValue).toBe('NA');
    expect(row1Address?.suggestionSource).toBe('safe_placeholder');

    const row1Pin = suggestions.find((s) => s.rowIndex === 1 && s.column === 'PIN Code');
    expect(row1Pin?.fieldKind).toBe('pin');
    expect(row1Pin?.suggestedValue).toBe('NA');
    expect(row1Pin?.suggestionSource).toBe('safe_placeholder');
  });
});

