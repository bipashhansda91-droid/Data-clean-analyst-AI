import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as XLSX from 'xlsx';
import { ApiClient, ApiErrorCategory, categorizeHttpError } from '../api/client';
import { parseFileLocallyFallback, uploadAndParseFile } from './fileService';
import { formatProjectCreationError } from '../components/NewProjectModal';
import { auth } from '../firebase';

class MockXMLHttpRequest {
  static nextResponse: {
    status: number;
    responseText: string;
    headers: Record<string, string>;
  } = {
    status: 200,
    responseText: '{}',
    headers: { 'Content-Type': 'application/json' },
  };

  status = 0;
  responseText = '';
  timeout = 0;
  withCredentials = false;
  upload: {
    onprogress?: ((e: ProgressEvent) => void) | null;
    onload?: (() => void) | null;
  } = {};
  onload?: (() => void) | null;
  onerror?: (() => void) | null;
  ontimeout?: (() => void) | null;

  private reqHeaders: Record<string, string> = {};

  open(_method: string, _url: string, _async?: boolean): void {
    // no-op
  }

  setRequestHeader(key: string, value: string): void {
    this.reqHeaders[key] = value;
  }

  getResponseHeader(name: string): string | null {
    const target = name.toLowerCase();
    for (const [k, v] of Object.entries(MockXMLHttpRequest.nextResponse.headers)) {
      if (k.toLowerCase() === target) return v;
    }
    return null;
  }

  send(_body?: Document | XMLHttpRequestBodyInit | null): void {
    this.upload.onload?.();
    this.status = MockXMLHttpRequest.nextResponse.status;
    this.responseText = MockXMLHttpRequest.nextResponse.responseText;
    queueMicrotask(() => {
      this.onload?.();
    });
  }
}

describe('Project Creation & HTTP 200 Non-JSON Resilience', () => {
  const originalXhr = globalThis.XMLHttpRequest;
  let authGetterSpy: ReturnType<typeof vi.spyOn> | null = null;

  beforeEach(() => {
    globalThis.XMLHttpRequest = MockXMLHttpRequest as unknown as typeof XMLHttpRequest;
    authGetterSpy = vi.spyOn(auth, 'currentUser', 'get').mockReturnValue({
      uid: 'test_safe_uid_001',
      email: 'safe.tester@example.com',
      emailVerified: true,
      getIdToken: vi.fn().mockResolvedValue('mock-firebase-id-token'),
    } as unknown as typeof auth.currentUser);
  });

  afterEach(() => {
    globalThis.XMLHttpRequest = originalXhr;
    authGetterSpy?.mockRestore();
  });

  it('recovers seamlessly via local CSV parsing when /api/files/parse returns HTTP 200 HTML instead of JSON', async () => {
    MockXMLHttpRequest.nextResponse = {
      status: 200,
      responseText: '<!doctype html><html><head><title>Smart DataClean AI</title></head><body><div id="root"></div></body></html>',
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    };

    const csvContent = 'Name,City,PIN\nRahul Hansda,Kolkata,700001\nPriya Sen,[MISSING],700002\n';
    const csvFile = new File([csvContent], 'customers.csv', { type: 'text/csv' });

    const parsed = await uploadAndParseFile(csvFile);

    expect(parsed.fileName).toBe('customers.csv');
    expect(parsed.fileType).toBe('csv');
    expect(parsed.columns).toEqual(['Name', 'City', 'PIN']);
    expect(parsed.extractedRowCount).toBe(2);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toEqual({ Name: 'Rahul Hansda', City: 'Kolkata', PIN: '700001' });
    expect(parsed.rows[1].City).toBe('NA');
  });

  it('recovers seamlessly via local Excel (.xlsx) parsing when /api/files/parse returns HTTP 200 HTML', async () => {
    MockXMLHttpRequest.nextResponse = {
      status: 200,
      responseText: '<!DOCTYPE html><html><body>Redirecting...</body></html>',
      headers: { 'Content-Type': 'text/html' },
    };

    const ws = XLSX.utils.json_to_sheet([
      { Customer: 'Amit Verma', Email: 'amit@example.com', Amount: '1500' },
      { Customer: 'Neha Das', Email: 'neha@example.com', Amount: '2400' },
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Orders');
    const xlsxBytes = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
    const xlsxFile = new File([xlsxBytes], 'orders.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });

    const parsed = await uploadAndParseFile(xlsxFile);

    expect(parsed.fileName).toBe('orders.xlsx');
    expect(parsed.fileType).toBe('xlsx');
    expect(parsed.sheetNames).toEqual(['Orders']);
    expect(parsed.columns).toEqual(['Customer', 'Email', 'Amount']);
    expect(parsed.extractedRowCount).toBe(2);
    expect(parsed.rows[1].Customer).toBe('Neha Das');
  });

  it('returns server-parsed JSON directly when /api/files/parse succeeds normally', async () => {
    MockXMLHttpRequest.nextResponse = {
      status: 200,
      responseText: JSON.stringify({
        fileName: 'leads.csv',
        fileType: 'csv',
        mimeType: 'text/csv',
        fileSize: 42,
        sheetNames: ['Sheet1'],
        extractedText: 'Name,Phone\nSuman,9876543210',
        columns: ['Name', 'Phone'],
        rows: [{ Name: 'Suman', Phone: '9876543210' }],
        extractedRowCount: 1,
        summary: 'Parsed CSV file "leads.csv" (1 sheet, 1 data rows, 2 columns).',
      }),
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    };

    const csvFile = new File(['Name,Phone\nSuman,9876543210'], 'leads.csv', { type: 'text/csv' });
    const parsed = await uploadAndParseFile(csvFile);

    expect(parsed.fileName).toBe('leads.csv');
    expect(parsed.rows).toEqual([{ Name: 'Suman', Phone: '9876543210' }]);
  });

  it('surfaces a clear INVALID_RESPONSE error (never generic HTTP 200) when a PDF upload receives HTML 200', async () => {
    MockXMLHttpRequest.nextResponse = {
      status: 200,
      responseText: '<!doctype html><html><body>SPA Fallback</body></html>',
      headers: { 'Content-Type': 'text/html' },
    };

    const pdfFile = new File(['%PDF-1.4 sample content'], 'invoice.pdf', {
      type: 'application/pdf',
    });

    await expect(uploadAndParseFile(pdfFile)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
      retryable: true,
    });

    await expect(uploadAndParseFile(pdfFile)).rejects.toThrow(/HTML page instead of extracted JSON/i);
  });

  it('rejects HTTP 200 HTML responses in ApiClient instead of silently returning {}', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('<!doctype html><html><body>Index</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    );
    const client = new ApiClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
      getAuthToken: async () => 'token',
      sleepImpl: async () => {},
    });

    await expect(client.post('/api/ai/clean', { rawData: 'a,b' })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
      category: ApiErrorCategory.SERVER_ERROR,
      retryable: true,
    });
  });

  it('categorizes unexpected 2xx responses with explicit INVALID_RESPONSE guidance instead of HTTP 200', () => {
    const err = categorizeHttpError(200, {}, { endpoint: '/api/files/parse' });
    expect(err.code).toBe('INVALID_RESPONSE');
    expect(err.retryable).toBe(true);
    expect(err.userMessage).not.toContain('(HTTP 200)');
    expect(err.userMessage).toMatch(/non-JSON|incomplete/i);
  });

  it('formats Firestore permission, unverified email, and offline JSON errors into clear human-readable messages', () => {
    const unverifiedErr = new Error(
      JSON.stringify({
        error: 'Missing or insufficient permissions.',
        operationType: 'create',
        path: 'projects/proj_123',
        authInfo: { userId: 'u1', emailVerified: false },
      })
    );
    const formattedUnverified = formatProjectCreationError(unverifiedErr);
    expect(formattedUnverified.message).toMatch(/email address is not verified/i);
    expect(formattedUnverified.retryable).toBe(false);

    const permErr = new Error(
      JSON.stringify({
        error: 'permission-denied: Missing or insufficient permissions.',
        operationType: 'create',
        path: 'projects/proj_123',
        authInfo: { userId: 'u1', emailVerified: true },
      })
    );
    const formattedPerm = formatProjectCreationError(permErr);
    expect(formattedPerm.message).toMatch(/Firebase security rules/i);
    expect(formattedPerm.message).toMatch(/preserved/i);

    const offlineErr = new Error(
      JSON.stringify({
        error: 'Failed to get document because the client is offline.',
        operationType: 'create',
        path: 'projects/proj_123',
        authInfo: { userId: 'u1', emailVerified: true },
      })
    );
    const formattedOffline = formatProjectCreationError(offlineErr);
    expect(formattedOffline.message).toMatch(/Firestore database/i);
    expect(formattedOffline.retryable).toBe(true);
  });

  it('parses JSON datasets cleanly in local fallback mode', async () => {
    const jsonFile = new File(
      [JSON.stringify([{ id: 1, name: 'Riya', city: 'Mumbai' }])],
      'records.json',
      { type: 'application/json' }
    );
    const parsed = await parseFileLocallyFallback(jsonFile);
    expect(parsed).not.toBeNull();
    expect(parsed?.columns).toEqual(['id', 'name', 'city']);
    expect(parsed?.rows[0]).toEqual({ id: '1', name: 'Riya', city: 'Mumbai' });
  });

  it('parses a 31-row, 2-sheet Excel (.xlsx) file, loads tabular preview cleanly, and cleans duplicates/missing/formatting', async () => {
    const {
      parseTabularTextPreview,
      runLocalDeterministicClean,
      computeSideBySideDiff,
    } = await import('../utils/dataQuality');

    MockXMLHttpRequest.nextResponse = {
      status: 200,
      responseText: '<!doctype html><html><body>Static HTML Fallback</body></html>',
      headers: { 'Content-Type': 'text/html' },
    };

    // Build a realistic 31-row, 2-sheet Excel workbook
    const sheet1Rows = Array.from({ length: 28 }, (_, i) => ({
      Name: i % 3 === 0 ? `rahul kumar ${i + 1}` : `Priya Sen ${i + 1}`,
      Email: i % 5 === 0 ? '' : `USER${i + 1}@EXAMPLE.COM`,
      Phone: `98765432${String(10 + i).slice(-2)}`,
      City: i % 2 === 0 ? 'kolkata' : 'mumbai',
      'PIN Code': i % 2 === 0 ? 'PIN - 700001' : '400001',
      'Order Date': '21/11/2026',
    }));
    // Add 3 duplicate rows to reach exactly 31 data rows on Sheet 1
    sheet1Rows.push({ ...sheet1Rows[0] });
    sheet1Rows.push({ ...sheet1Rows[1] });
    sheet1Rows.push({ ...sheet1Rows[2] });
    expect(sheet1Rows).toHaveLength(31);

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet1Rows), 'Customers');
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([{ Metric: 'Total Records', Value: 31 }]),
      'Summary'
    );
    const xlsxBytes = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
    const excelFile = new File([xlsxBytes], 'customers-31-rows.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });

    // 1. Parse file (even when server returns HTML 200)
    const parsed = await uploadAndParseFile(excelFile);
    expect(parsed.fileName).toBe('customers-31-rows.xlsx');
    expect(parsed.fileType).toBe('xlsx');
    expect(parsed.sheetNames).toEqual(['Customers', 'Summary']);
    expect(parsed.extractedRowCount).toBe(31);
    expect(parsed.rows).toHaveLength(31);

    // 2. Preview & Load Text parsing from extractedText preserves all 31 rows
    const previewParsed = parseTabularTextPreview(parsed.extractedText);
    expect(previewParsed.columns).toEqual([
      'Name',
      'Email',
      'Phone',
      'City',
      'PIN Code',
      'Order Date',
    ]);
    expect(previewParsed.rows).toHaveLength(31);

    // 3. Local deterministic cleaning cleans duplicates, casing, phone, email, PIN, date & missing cells
    const cleaned = runLocalDeterministicClean(parsed.extractedText, {
      deduplicate: true,
      standardizeDates: true,
      normalizeContacts: true,
      fixCasing: true,
      flagMissing: true,
    });

    expect(cleaned.stats.originalRows).toBe(31);
    expect(cleaned.stats.duplicatesRemoved).toBe(3);
    expect(cleaned.stats.cleanedRows).toBe(28);
    expect(cleaned.rows[0].Name).toBe('Rahul Kumar 1');
    expect(cleaned.rows[0].Email).toBe('NA');
    expect(cleaned.rows[0].Phone).toBe('+91 98765 43210');
    expect(cleaned.rows[0].City).toBe('Kolkata');
    expect(cleaned.rows[0]['PIN Code']).toBe('700001');
    expect(cleaned.rows[0]['Order Date']).toBe('2026-11-21');
    expect(cleaned.rows[1].Email).toBe('user2@example.com');

    // 4. Before & After side-by-side diff highlights modified cells and removed rows accurately
    const diff = computeSideBySideDiff(
      previewParsed.columns,
      previewParsed.rows,
      cleaned.columns,
      cleaned.rows
    );
    expect(diff.removedRowsCount).toBe(3);
    expect(diff.modifiedCellsCount).toBeGreaterThan(20);
  });
});
