import type ExcelJS from 'exceljs';
import Papa from 'papaparse';

type ExcelWorkbookCtor = typeof ExcelJS.Workbook;

let cachedWorkbookCtor: ExcelWorkbookCtor | null = null;

async function getWorkbookConstructor(): Promise<ExcelWorkbookCtor> {
  if (cachedWorkbookCtor) return cachedWorkbookCtor;
  const mod = (await import('exceljs')) as unknown as {
    Workbook?: ExcelWorkbookCtor;
    default?: { Workbook?: ExcelWorkbookCtor };
  };
  const ctor = mod?.Workbook ?? mod?.default?.Workbook;
  if (!ctor) {
    throw new Error('ExcelJS Workbook constructor could not be resolved.');
  }
  cachedWorkbookCtor = ctor;
  return ctor;
}

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/**
 * Detects legacy binary Excel 97-2003 (.xls) OLE2 Compound Binary format.
 */
export function isLegacyOleXlsBytes(bytes: Uint8Array): boolean {
  if (bytes.length < OLE2_MAGIC.length) return false;
  for (let i = 0; i < OLE2_MAGIC.length; i++) {
    if (bytes[i] !== OLE2_MAGIC[i]) return false;
  }
  return true;
}

export function extractExcelCellValue(val: unknown): unknown {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val;
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (Array.isArray(obj.richText)) {
      return (obj.richText as Array<{ text?: unknown }>)
        .map((part) => String(part?.text ?? ''))
        .join('');
    }
    if ('result' in obj) {
      return extractExcelCellValue(obj.result);
    }
    if ('text' in obj && typeof obj.text === 'string') {
      return obj.text;
    }
    if ('error' in obj) {
      return '';
    }
  }
  return val;
}

function toUint8Array(data: ArrayBuffer | Uint8Array): Uint8Array {
  if (data instanceof Uint8Array) return data;
  return new Uint8Array(data);
}

function toCleanArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof Uint8Array) {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    return copy.buffer;
  }
  return data;
}

export interface ParsedWorkbookSheets {
  sheetNames: string[];
  sheets: Record<string, unknown[][]>;
}

/**
 * Parses an OOXML Excel (.xlsx) buffer securely using ExcelJS (replaces vulnerable xlsx@0.18.5).
 * Rejects legacy binary .xls (OLE2) with a clear user-friendly message.
 */
export async function readXlsxToSheets(
  data: ArrayBuffer | Uint8Array,
  maxSheets = 20
): Promise<ParsedWorkbookSheets> {
  const bytes = toUint8Array(data);
  if (isLegacyOleXlsBytes(bytes)) {
    throw new Error(
      'Legacy binary .xls (Excel 97–2003) files are no longer supported for security reasons. Please re-save the spreadsheet as .xlsx or .csv and upload again.'
    );
  }

  const WorkbookCtor = await getWorkbookConstructor();
  const workbook = new WorkbookCtor();
  await workbook.xlsx.load(toCleanArrayBuffer(bytes));

  const sheetNames: string[] = [];
  const sheets: Record<string, unknown[][]> = {};

  for (const worksheet of workbook.worksheets.slice(0, maxSheets)) {
    const name = worksheet.name || `Sheet${sheetNames.length + 1}`;
    sheetNames.push(name);

    const matrix: unknown[][] = [];
    const maxCols = Math.max(worksheet.columnCount || 0, 1);

    worksheet.eachRow({ includeEmpty: false }, (row) => {
      const rowArr: unknown[] = new Array(maxCols).fill('');
      let highestCol = 0;
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        if (colNumber > 0) {
          if (colNumber > highestCol) highestCol = colNumber;
          rowArr[colNumber - 1] = extractExcelCellValue(cell.value);
        }
      });
      if (highestCol > 0) {
        const trimmedRow = rowArr.slice(0, Math.max(highestCol, maxCols));
        matrix.push(trimmedRow);
      }
    });

    sheets[name] = matrix;
  }

  return { sheetNames, sheets };
}

export function parseCsvTextToMatrix(rawText: string): unknown[][] {
  const cleaned = rawText.replace(/^\uFEFF/, '');
  const parsed = Papa.parse<string[]>(cleaned, {
    skipEmptyLines: false,
  });
  return (parsed.data || []).filter(
    (row) => Array.isArray(row) && row.some((cell) => String(cell ?? '').trim() !== '')
  );
}

export function matrixToCsvText(matrix: unknown[][]): string {
  const normalized = matrix.map((row) =>
    row.map((cell) => {
      if (cell === null || cell === undefined) return '';
      if (cell instanceof Date && !Number.isNaN(cell.getTime())) {
        const y = cell.getFullYear();
        const m = String(cell.getMonth() + 1).padStart(2, '0');
        const d = String(cell.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
      return String(cell);
    })
  );
  return Papa.unparse(normalized);
}

export interface ExcelSheetDefinition {
  name: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  columnWidths?: number[];
}

function sanitizeSheetName(name: string, fallbackIndex: number): string {
  const cleaned = (name || `Sheet ${fallbackIndex}`)
    .replace(/[\\/*?:[\]]/g, ' ')
    .trim()
    .slice(0, 31);
  return cleaned || `Sheet ${fallbackIndex}`;
}

/**
 * Generates an OOXML Excel (.xlsx) workbook as an ArrayBuffer using ExcelJS.
 */
export async function buildXlsxArrayBuffer(
  sheets: ExcelSheetDefinition[]
): Promise<ArrayBuffer> {
  const WorkbookCtor = await getWorkbookConstructor();
  const workbook = new WorkbookCtor();
  workbook.creator = 'DataClean AI';
  workbook.created = new Date();

  sheets.forEach((sheetDef, index) => {
    const safeName = sanitizeSheetName(sheetDef.name, index + 1);
    const worksheet = workbook.addWorksheet(safeName);

    const headers = sheetDef.columns;
    if (headers.length > 0) {
      worksheet.addRow(headers);
      for (const row of sheetDef.rows) {
        worksheet.addRow(
          headers.map((col) => {
            const v = row[col];
            return v === null || v === undefined ? '' : v;
          })
        );
      }

      headers.forEach((col, colIdx) => {
        const width =
          sheetDef.columnWidths && typeof sheetDef.columnWidths[colIdx] === 'number'
            ? sheetDef.columnWidths[colIdx]
            : Math.min(
                Math.max(
                  sheetDef.rows.reduce(
                    (max, r) => Math.max(max, String(r[col] ?? '').length),
                    col.length
                  ) + 3,
                  12
                ),
                48
              );
        worksheet.getColumn(colIdx + 1).width = width;
      });
    }
  });

  const written = await workbook.xlsx.writeBuffer();
  if (written instanceof ArrayBuffer) {
    return written;
  }
  const view = new Uint8Array(written as ArrayBufferLike);
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer;
}
