import Papa from 'papaparse';

export interface MissingCellRef {
  rowIndex: number;
  column: string;
  value: string;
}

export interface DuplicateGroup {
  key: string;
  matchType: 'exact' | 'near';
  rowIndices: number[];
}

export interface ValidationIssue {
  rowIndex: number;
  column: string;
  value: string;
  kind: 'invalid_pin' | 'city_pin_mismatch' | 'unstandardized_phone' | 'unstandardized_name';
  message: string;
}

export interface DatasetQualityReport {
  totalRows: number;
  totalColumns: number;
  exactDuplicateRows: number;
  nearDuplicateRows: number;
  duplicateGroups: DuplicateGroup[];
  duplicateRowIndices: number[];
  missingCellsCount: number;
  missingRowsCount: number;
  missingByColumn: Record<string, number>;
  missingCells: MissingCellRef[];
  validationIssues: ValidationIssue[];
  validationRowsCount: number;
  invalidPinCount: number;
  cityPinMismatchCount: number;
  completenessPercent: number;
}

const MISSING_PATTERNS = new Set([
  '',
  'na',
  'n/a',
  'n.a.',
  'null',
  'none',
  'nil',
  'undefined',
  'nan',
  '-',
  '--',
  '—',
  '?',
  'missing',
  '[missing]',
  'unknown',
  'tbd',
]);

// Verified 2-digit Indian Postal Index Number (PIN) prefixes for major Indian cities & aliases
const INDIAN_CITY_PIN_PREFIXES: Record<string, string[]> = {
  delhi: ['11'],
  'new delhi': ['11'],
  gurugram: ['12'],
  gurgaon: ['12'],
  faridabad: ['12'],
  chandigarh: ['16'],
  amritsar: ['14'],
  ludhiana: ['14'],
  noida: ['20'],
  ghaziabad: ['20'],
  kanpur: ['20'],
  agra: ['28'],
  lucknow: ['22'],
  varanasi: ['22'],
  jaipur: ['30'],
  jodhpur: ['34'],
  udaipur: ['31'],
  ahmedabad: ['38'],
  gandhinagar: ['38'],
  vadodara: ['39'],
  surat: ['39'],
  mumbai: ['40'],
  bombay: ['40'],
  thane: ['40'],
  'navi mumbai': ['40'],
  pune: ['41'],
  nagpur: ['44'],
  indore: ['45'],
  bhopal: ['46'],
  raipur: ['49'],
  hyderabad: ['50'],
  secunderabad: ['50'],
  visakhapatnam: ['53'],
  vizag: ['53'],
  vijayawada: ['52'],
  bengaluru: ['56'],
  bangalore: ['56'],
  mysuru: ['57'],
  mysore: ['57'],
  chennai: ['60'],
  madras: ['60'],
  coimbatore: ['64'],
  madurai: ['62'],
  kochi: ['68'],
  cochin: ['68'],
  ernakulam: ['68'],
  thiruvananthapuram: ['69'],
  trivandrum: ['69'],
  kolkata: ['70'],
  calcutta: ['70'],
  howrah: ['71'],
  siliguri: ['73'],
  bhubaneswar: ['75'],
  cuttack: ['75'],
  guwahati: ['78'],
  patna: ['80'],
  ranchi: ['83'],
  jamshedpur: ['83'],
};

const NAME_COLUMN_REGEX = /\b(name|customer|client|contact\s*person|employee|student|owner|person|full\s*name|first\s*name|last\s*name)\b/i;
const PHONE_COLUMN_REGEX = /\b(phone|mobile|tel|telephone|whatsapp|cell|contact\s*no|contact\s*number)\b/i;
const ADDRESS_COLUMN_REGEX = /\b(address|street|locality|location|residence|addr)\b/i;
const CITY_COLUMN_REGEX = /\b(city|town|district|municipality)\b/i;
const STATE_COLUMN_REGEX = /\b(state|province|region)\b/i;
const PIN_COLUMN_REGEX = /\b(pin|pin\s*code|pincode|postal|zip|zip\s*code)\b/i;

/**
 * Validates an Indian 6-digit PIN code (must be 6 digits and begin with 1–9).
 * Extracts a clean 6-digit PIN when wrapped with labels like "PIN - 700001".
 */
export function validateIndianPinCode(raw: unknown): {
  isValid: boolean;
  cleanedPin: string;
  reason?: string;
} {
  const str = String(raw ?? '').trim();
  if (!str) {
    return { isValid: false, cleanedPin: '', reason: 'PIN code is empty.' };
  }

  // Strip common prefix like "PIN:", "PIN -", "Pincode"
  const stripped = str.replace(/^(pin\s*code|pincode|pin|postal\s*code|zip)\s*[:\-–—]?\s*/i, '').trim();
  const compact = stripped.replace(/[\s-]+/g, '');

  if (/^[1-9]\d{5}$/.test(compact)) {
    return { isValid: true, cleanedPin: compact };
  }

  if (/^0\d{5}$/.test(compact)) {
    return {
      isValid: false,
      cleanedPin: compact,
      reason: `Indian PIN codes cannot start with 0 ("${str}").`,
    };
  }

  // Check if a clean 6-digit PIN is embedded inside a longer string
  const embedded = str.match(/\b([1-9]\d{5})\b/);
  if (embedded && str.length <= 24) {
    return { isValid: true, cleanedPin: embedded[1] };
  }

  return {
    isValid: false,
    cleanedPin: compact,
    reason: `Invalid 6-digit Indian PIN code "${str}" (expected 6 digits starting with 1–9).`,
  };
}

/**
 * Cross-checks whether a known Indian city matches the 2-digit postal prefix of a valid 6-digit PIN code.
 */
export function checkCityPinConsistency(
  cityRaw: unknown,
  pinRaw: unknown
): {
  checked: boolean;
  isMatch: boolean;
  expectedPrefixes: string[];
  message?: string;
} {
  const city = String(cityRaw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  const pinCheck = validateIndianPinCode(pinRaw);

  if (!city || !pinCheck.isValid) {
    return { checked: false, isMatch: true, expectedPrefixes: [] };
  }

  const expectedPrefixes = INDIAN_CITY_PIN_PREFIXES[city];
  if (!expectedPrefixes) {
    return { checked: false, isMatch: true, expectedPrefixes: [] };
  }

  const prefix = pinCheck.cleanedPin.slice(0, 2);
  const isMatch = expectedPrefixes.includes(prefix);
  if (isMatch) {
    return { checked: true, isMatch: true, expectedPrefixes };
  }

  return {
    checked: true,
    isMatch: false,
    expectedPrefixes,
    message: `PIN "${pinCheck.cleanedPin}" does not match ${String(cityRaw).trim()} (expected prefix ${expectedPrefixes.join('/')}xxxx).`,
  };
}

/**
 * Deterministically determines whether a cell value represents a missing or blank entry.
 */
export function isMissingCellValue(value: unknown, treatNaAsMissing = true): boolean {
  if (value === null || value === undefined) return true;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === '') return true;
  if (!treatNaAsMissing && (normalized === 'na' || normalized === 'n/a')) {
    return false;
  }
  return MISSING_PATTERNS.has(normalized);
}

function normalizeTextForComparison(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function normalizeEmailForKey(value: unknown): string {
  const s = normalizeTextForComparison(value);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
}

function normalizePhoneForKey(value: unknown): string {
  const digits = String(value ?? '').replace(/\D+/g, '');
  if (digits.length >= 10) {
    return digits.slice(-10);
  }
  return '';
}

/**
 * Runs deterministic exact duplicate detection, near-duplicate detection
 * (matching email or 10-digit phone), missing-value detection, and
 * Indian PIN code / City validation across all rows and columns.
 */
export function analyzeDatasetQuality(
  columns: string[],
  rows: Record<string, string>[],
  options?: { treatNaAsMissing?: boolean }
): DatasetQualityReport {
  const treatNaAsMissing = options?.treatNaAsMissing ?? true;
  const totalRows = rows.length;
  const totalColumns = columns.length;

  if (totalRows === 0 || totalColumns === 0) {
    return {
      totalRows,
      totalColumns,
      exactDuplicateRows: 0,
      nearDuplicateRows: 0,
      duplicateGroups: [],
      duplicateRowIndices: [],
      missingCellsCount: 0,
      missingRowsCount: 0,
      missingByColumn: {},
      missingCells: [],
      validationIssues: [],
      validationRowsCount: 0,
      invalidPinCount: 0,
      cityPinMismatchCount: 0,
      completenessPercent: 100,
    };
  }

  // 1. Missing value scan
  const missingByColumn: Record<string, number> = {};
  const missingCells: MissingCellRef[] = [];
  const rowsWithMissing = new Set<number>();

  for (const col of columns) {
    missingByColumn[col] = 0;
  }

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx];
    for (const col of columns) {
      const rawVal = row?.[col] ?? '';
      if (isMissingCellValue(rawVal, treatNaAsMissing)) {
        missingByColumn[col] = (missingByColumn[col] || 0) + 1;
        rowsWithMissing.add(rIdx);
        missingCells.push({
          rowIndex: rIdx,
          column: col,
          value: String(rawVal),
        });
      }
    }
  }

  // 2. Exact duplicate scan (case-insensitive, trimmed, normalized spaces across all columns)
  const exactMap = new Map<string, number[]>();
  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx];
    const signature = columns
      .map((col) => normalizeTextForComparison(row?.[col]))
      .join('\u001F');
    const group = exactMap.get(signature);
    if (group) {
      group.push(rIdx);
    } else {
      exactMap.set(signature, [rIdx]);
    }
  }

  const duplicateGroups: DuplicateGroup[] = [];
  const exactDupSet = new Set<number>();

  for (const [key, indices] of exactMap.entries()) {
    if (indices.length > 1) {
      duplicateGroups.push({
        key,
        matchType: 'exact',
        rowIndices: indices,
      });
      // Mark all copies after the first as duplicate rows
      for (let i = 1; i < indices.length; i++) {
        exactDupSet.add(indices[i]);
      }
    }
  }

  // 3. Near-duplicate scan (matching email OR normalized 10-digit phone on non-exact copies)
  // Index every available email & phone key per row and cluster via union-find so a row
  // missing its email still matches a duplicate sharing the same 10-digit phone (and vice versa).
  const emailCols = columns.filter((c) => /email|e-mail|mail/i.test(c));
  const phoneCols = columns.filter((c) => /phone|mobile|tel|contact/i.test(c));
  const keyToRows = new Map<string, number[]>();

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    if (exactDupSet.has(rIdx)) continue;
    const row = rows[rIdx];
    const rowKeys = new Set<string>();

    for (const col of emailCols) {
      const email = normalizeEmailForKey(row?.[col]);
      if (email) {
        rowKeys.add(`email:${email}`);
      }
    }

    for (const col of phoneCols) {
      const phone = normalizePhoneForKey(row?.[col]);
      if (phone) {
        rowKeys.add(`phone:${phone}`);
      }
    }

    for (const key of rowKeys) {
      const list = keyToRows.get(key);
      if (list) {
        list.push(rIdx);
      } else {
        keyToRows.set(key, [rIdx]);
      }
    }
  }

  const parent = new Map<number, number>();
  const findRoot = (x: number): number => {
    let curr = x;
    while (parent.has(curr) && parent.get(curr) !== curr) {
      curr = parent.get(curr)!;
    }
    let node = x;
    while (parent.has(node) && parent.get(node) !== curr) {
      const next = parent.get(node)!;
      parent.set(node, curr);
      node = next;
    }
    return curr;
  };
  const unionNodes = (a: number, b: number) => {
    const ra = findRoot(a);
    const rb = findRoot(b);
    if (ra !== rb) {
      const minRoot = Math.min(ra, rb);
      const maxRoot = Math.max(ra, rb);
      parent.set(maxRoot, minRoot);
    }
  };

  const matchedKeyByRoot = new Map<number, string>();
  for (const [key, indices] of keyToRows.entries()) {
    if (indices.length > 1) {
      for (const idx of indices) {
        if (!parent.has(idx)) parent.set(idx, idx);
      }
      for (let i = 1; i < indices.length; i++) {
        unionNodes(indices[0], indices[i]);
      }
      const root = findRoot(indices[0]);
      if (!matchedKeyByRoot.has(root)) {
        matchedKeyByRoot.set(root, key);
      }
    }
  }

  const nearClusters = new Map<number, number[]>();
  for (const idx of parent.keys()) {
    const root = findRoot(idx);
    const list = nearClusters.get(root);
    if (list) {
      list.push(idx);
    } else {
      nearClusters.set(root, [idx]);
    }
  }

  const nearDupSet = new Set<number>();
  for (const [root, indices] of nearClusters.entries()) {
    indices.sort((a, b) => a - b);
    if (indices.length > 1) {
      duplicateGroups.push({
        key: matchedKeyByRoot.get(root) || `near:${root}`,
        matchType: 'near',
        rowIndices: indices,
      });
      for (let i = 1; i < indices.length; i++) {
        nearDupSet.add(indices[i]);
      }
    }
  }

  // 4. PIN code & City validation scan
  const pinCols = columns.filter((c) => PIN_COLUMN_REGEX.test(c));
  const cityCols = columns.filter((c) => CITY_COLUMN_REGEX.test(c));
  const validationIssues: ValidationIssue[] = [];
  const rowsWithValidationIssues = new Set<number>();
  let invalidPinCount = 0;
  let cityPinMismatchCount = 0;

  if (pinCols.length > 0) {
    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx];
      const primaryPinCol = pinCols[0];
      const rawPin = String(row?.[primaryPinCol] ?? '').trim();
      if (isMissingCellValue(rawPin, true)) continue;

      const pinResult = validateIndianPinCode(rawPin);
      if (!pinResult.isValid) {
        invalidPinCount += 1;
        rowsWithValidationIssues.add(rIdx);
        validationIssues.push({
          rowIndex: rIdx,
          column: primaryPinCol,
          value: rawPin,
          kind: 'invalid_pin',
          message: pinResult.reason || `Invalid PIN code "${rawPin}".`,
        });
      } else if (cityCols.length > 0) {
        const primaryCityCol = cityCols[0];
        const rawCity = String(row?.[primaryCityCol] ?? '').trim();
        if (!isMissingCellValue(rawCity, true)) {
          const consistency = checkCityPinConsistency(rawCity, pinResult.cleanedPin);
          if (consistency.checked && !consistency.isMatch) {
            cityPinMismatchCount += 1;
            rowsWithValidationIssues.add(rIdx);
            validationIssues.push({
              rowIndex: rIdx,
              column: primaryPinCol,
              value: rawPin,
              kind: 'city_pin_mismatch',
              message:
                consistency.message ||
                `PIN "${pinResult.cleanedPin}" does not match city "${rawCity}".`,
            });
          }
        }
      }
    }
  }

  const allDupIndices = Array.from(new Set([...exactDupSet, ...nearDupSet])).sort((a, b) => a - b);
  const totalCells = totalRows * totalColumns;
  const completenessPercent =
    totalCells > 0 ? Math.max(0, Math.round(((totalCells - missingCells.length) / totalCells) * 100)) : 100;

  return {
    totalRows,
    totalColumns,
    exactDuplicateRows: exactDupSet.size,
    nearDuplicateRows: nearDupSet.size,
    duplicateGroups,
    duplicateRowIndices: allDupIndices,
    missingCellsCount: missingCells.length,
    missingRowsCount: rowsWithMissing.size,
    missingByColumn,
    missingCells,
    validationIssues,
    validationRowsCount: rowsWithValidationIssues.size,
    invalidPinCount,
    cityPinMismatchCount,
    completenessPercent,
  };
}

/**
 * Deterministically removes duplicate rows (exact, and optionally near-duplicates).
 * Within each duplicate group, retains the row with the highest number of populated cells
 * and fills any missing cells from duplicate siblings so no valid data is lost.
 */
export function removeDuplicateRows(
  columns: string[],
  rows: Record<string, string>[],
  includeNearDuplicates = true
): {
  rows: Record<string, string>[];
  removedCount: number;
  removedIndices: number[];
} {
  const report = analyzeDatasetQuality(columns, rows, { treatNaAsMissing: true });
  const activeGroups = report.duplicateGroups.filter(
    (g) => g.matchType === 'exact' || includeNearDuplicates
  );

  if (activeGroups.length === 0) {
    return { rows: [...rows], removedCount: 0, removedIndices: [] };
  }

  const dropIndices = new Set<number>();
  const mergedByKeeper = new Map<number, Record<string, string>>();

  for (const group of activeGroups) {
    // Pick the row with the most non-missing cells as the keeper
    let keeperIdx = group.rowIndices[0];
    let bestScore = -1;
    for (const idx of group.rowIndices) {
      if (dropIndices.has(idx)) continue;
      const row = rows[idx];
      const score = columns.reduce(
        (acc, col) => acc + (isMissingCellValue(row?.[col], true) ? 0 : 1),
        0
      );
      if (score > bestScore) {
        bestScore = score;
        keeperIdx = idx;
      }
    }

    const mergedRow: Record<string, string> = { ...(mergedByKeeper.get(keeperIdx) || rows[keeperIdx]) };
    for (const idx of group.rowIndices) {
      if (idx === keeperIdx) continue;
      dropIndices.add(idx);
      const sibling = rows[idx];
      for (const col of columns) {
        if (isMissingCellValue(mergedRow[col], true) && !isMissingCellValue(sibling?.[col], true)) {
          mergedRow[col] = sibling[col];
        }
      }
    }
    mergedByKeeper.set(keeperIdx, mergedRow);
  }

  const nextRows: Record<string, string>[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (dropIndices.has(i)) continue;
    nextRows.push(mergedByKeeper.get(i) || { ...rows[i] });
  }

  const removedIndices = Array.from(dropIndices).sort((a, b) => a - b);
  return {
    rows: nextRows,
    removedCount: removedIndices.length,
    removedIndices,
  };
}

/**
 * Deterministically replaces all missing / blank / placeholder cells with a consistent token.
 */
export function fillMissingDatasetValues(
  columns: string[],
  rows: Record<string, string>[],
  replacement = 'NA'
): {
  rows: Record<string, string>[];
  filledCount: number;
} {
  let filledCount = 0;
  const target = replacement.trim() || 'NA';

  const nextRows = rows.map((row) => {
    const copy: Record<string, string> = { ...row };
    for (const col of columns) {
      const current = String(copy[col] ?? '');
      if (isMissingCellValue(current, true) && current.trim() !== target) {
        copy[col] = target;
        filledCount += 1;
      }
    }
    return copy;
  });

  return { rows: nextRows, filledCount };
}

/**
 * Parses raw CSV/TSV/JSON text into a best-effort tabular snapshot for Before vs. After comparison.
 */
export function parseTabularTextPreview(rawText: string): {
  columns: string[];
  rows: Record<string, string>[];
} {
  const trimmed = rawText.trim().replace(/^\uFEFF/, '');
  if (!trimmed) return { columns: [], rows: [] };

  // Try JSON array or object wrapper first
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      let arr: unknown[] | null = null;
      if (Array.isArray(parsed)) {
        arr = parsed;
      } else if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        for (const key of ['data', 'rows', 'items', 'records', 'results']) {
          if (Array.isArray(obj[key])) {
            arr = obj[key] as unknown[];
            break;
          }
        }
        if (!arr) arr = [obj];
      }

      if (arr && arr.length > 0 && arr.every((item) => item && typeof item === 'object')) {
        const colSet = new Set<string>();
        const flatRows: Record<string, string>[] = [];
        for (const item of arr.slice(0, 200)) {
          const rec: Record<string, string> = {};
          for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
            colSet.add(k);
            rec[k] =
              v === null || v === undefined
                ? ''
                : typeof v === 'object'
                  ? JSON.stringify(v)
                  : String(v);
          }
          flatRows.push(rec);
        }
        return { columns: Array.from(colSet).slice(0, 30), rows: flatRows };
      }
    } catch {
      // Fall through to CSV parser
    }
  }

  const parsed = Papa.parse<Record<string, unknown>>(trimmed, {
    header: true,
    skipEmptyLines: true,
  });

  const fields = (parsed.meta.fields || []).map((f) => f.trim()).filter(Boolean).slice(0, 30);
  if (fields.length === 0 || !Array.isArray(parsed.data) || parsed.data.length === 0) {
    return { columns: [], rows: [] };
  }

  const rows = parsed.data.slice(0, 200).map((r) => {
    const rec: Record<string, string> = {};
    for (const col of fields) {
      const val = r[col];
      rec[col] = val === undefined || val === null ? '' : String(val);
    }
    return rec;
  });

  return { columns: fields, rows };
}

export interface StandardizationChange {
  rowIndex: number;
  column: string;
  before: string;
  after: string;
  reason: string;
}

export interface StandardizationResult {
  columns: string[];
  rows: Record<string, string>[];
  summary: string;
  changes: StandardizationChange[];
  stats: {
    namesStandardized: number;
    phonesStandardized: number;
    addressesStandardized: number;
    pinCodesCleaned: number;
    invalidPinCodes: number;
    cityPinMismatches: number;
    totalCellsModified: number;
  };
}

function toCleanTitleCase(raw: string): string {
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  if (!collapsed) return '';
  return collapsed
    .split(' ')
    .map((word) => {
      // Preserve initials like "R.K." or short uppercase acronyms like "IT", "HR" if already dot-separated
      if (/^[A-Za-z]\.([A-Za-z]\.?)+$/.test(word)) {
        return word.toUpperCase();
      }
      return word
        .split('-')
        .map((part) =>
          part.length > 0 ? part.charAt(0).toUpperCase() + part.slice(1).toLowerCase() : part
        )
        .join('-');
    })
    .join(' ');
}

function formatStandardPhone(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const digits = trimmed.replace(/\D+/g, '');

  // Standard 10-digit Indian mobile number (with or without leading 0 or 91)
  if (digits.length === 10 && /^[6-9]/.test(digits)) {
    return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  }
  if (digits.length === 11 && digits.startsWith('0') && /^[6-9]/.test(digits.slice(1))) {
    const ten = digits.slice(1);
    return `+91 ${ten.slice(0, 5)} ${ten.slice(5)}`;
  }
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits.slice(2))) {
    const ten = digits.slice(2);
    return `+91 ${ten.slice(0, 5)} ${ten.slice(5)}`;
  }
  // General 10-digit number fallback
  if (digits.length === 10) {
    return `${digits.slice(0, 5)} ${digits.slice(5)}`;
  }
  // Clean extraneous punctuation/multiple spaces for other international numbers
  return trimmed.replace(/\s+/g, ' ');
}

function formatStandardAddress(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/(\s*,\s*)+/g, ', ')
    .replace(/^[,\-\s]+|[,\-\s]+$/g, '');
  if (!cleaned) return '';

  // Fix ALL-CAPS or all-lowercase address segments while preserving acronyms & road numbers
  const isAllLower = cleaned === cleaned.toLowerCase();
  const isAllUpper = cleaned === cleaned.toUpperCase() && /[A-Z]/.test(cleaned);
  if (isAllLower || isAllUpper) {
    return cleaned
      .split(', ')
      .map((seg) =>
        seg
          .split(' ')
          .map((token) => {
            if (/^\d+[A-Za-z]?$/.test(token) || /^[1-9]\d{5}$/.test(token)) return token.toUpperCase();
            if (/^(rd|st|ave|blvd|ln|dr|apt|fl|no)\.?$/i.test(token)) {
              const lower = token.toLowerCase().replace(/\.$/, '');
              return lower.charAt(0).toUpperCase() + lower.slice(1);
            }
            return token.length > 0
              ? token.charAt(0).toUpperCase() + token.slice(1).toLowerCase()
              : token;
          })
          .join(' ')
      )
      .join(', ');
  }
  return cleaned;
}

/**
 * Deterministically standardizes names, phone numbers, addresses, cities/states,
 * and cleans/validates 6-digit Indian PIN codes without modifying the original input arrays.
 */
export function standardizeDatasetRecords(
  columns: string[],
  rows: Record<string, string>[]
): StandardizationResult {
  const changes: StandardizationChange[] = [];
  let namesStandardized = 0;
  let phonesStandardized = 0;
  let addressesStandardized = 0;
  let pinCodesCleaned = 0;

  const pinCol = columns.find((c) => PIN_COLUMN_REGEX.test(c));
  const addressCol = columns.find((c) => ADDRESS_COLUMN_REGEX.test(c));

  const nextRows = rows.map((row, rowIndex) => {
    const copy: Record<string, string> = { ...row };

    for (const col of columns) {
      const before = String(copy[col] ?? '');
      if (isMissingCellValue(before, true)) continue;

      if (NAME_COLUMN_REGEX.test(col) || CITY_COLUMN_REGEX.test(col) || STATE_COLUMN_REGEX.test(col)) {
        const after = toCleanTitleCase(before);
        if (after && after !== before) {
          copy[col] = after;
          namesStandardized += 1;
          changes.push({
            rowIndex,
            column: col,
            before,
            after,
            reason: CITY_COLUMN_REGEX.test(col)
              ? 'Standardized city name to Title Case'
              : STATE_COLUMN_REGEX.test(col)
                ? 'Standardized state name to Title Case'
                : 'Standardized person name to Title Case',
          });
        }
      } else if (PHONE_COLUMN_REGEX.test(col)) {
        const after = formatStandardPhone(before);
        if (after && after !== before) {
          copy[col] = after;
          phonesStandardized += 1;
          changes.push({
            rowIndex,
            column: col,
            before,
            after,
            reason: 'Standardized phone number format',
          });
        }
      } else if (ADDRESS_COLUMN_REGEX.test(col)) {
        const after = formatStandardAddress(before);
        if (after && after !== before) {
          copy[col] = after;
          addressesStandardized += 1;
          changes.push({
            rowIndex,
            column: col,
            before,
            after,
            reason: 'Standardized address spacing, commas, and casing',
          });
        }
      } else if (PIN_COLUMN_REGEX.test(col)) {
        const pinCheck = validateIndianPinCode(before);
        if (pinCheck.isValid && pinCheck.cleanedPin !== before) {
          copy[col] = pinCheck.cleanedPin;
          pinCodesCleaned += 1;
          changes.push({
            rowIndex,
            column: col,
            before,
            after: pinCheck.cleanedPin,
            reason: 'Extracted clean 6-digit Indian PIN code',
          });
        }
      }
    }

    // If a PIN column exists and is currently missing, extract a valid 6-digit PIN from Address if present
    if (pinCol && addressCol && isMissingCellValue(copy[pinCol], true) && !isMissingCellValue(copy[addressCol], true)) {
      const match = String(copy[addressCol]).match(/\b([1-9]\d{5})\b/);
      if (match) {
        const prevPin = String(copy[pinCol] ?? '');
        copy[pinCol] = match[1];
        pinCodesCleaned += 1;
        changes.push({
          rowIndex,
          column: pinCol,
          before: prevPin,
          after: match[1],
          reason: `Extracted 6-digit PIN from ${addressCol}`,
        });
      }
    }

    return copy;
  });

  // Re-run quality report on standardized rows to surface remaining invalid PINs or City/PIN mismatches
  const postReport = analyzeDatasetQuality(columns, nextRows, { treatNaAsMissing: true });
  const totalCellsModified = changes.length;

  const summaryParts: string[] = [];
  if (namesStandardized > 0) summaryParts.push(`${namesStandardized} name/city/state field${namesStandardized === 1 ? '' : 's'} formatted`);
  if (phonesStandardized > 0) summaryParts.push(`${phonesStandardized} phone number${phonesStandardized === 1 ? '' : 's'} normalized`);
  if (addressesStandardized > 0) summaryParts.push(`${addressesStandardized} address${addressesStandardized === 1 ? '' : 'es'} cleaned`);
  if (pinCodesCleaned > 0) summaryParts.push(`${pinCodesCleaned} PIN code${pinCodesCleaned === 1 ? '' : 's'} cleaned`);
  if (postReport.invalidPinCount > 0) summaryParts.push(`${postReport.invalidPinCount} invalid PIN${postReport.invalidPinCount === 1 ? '' : 's'} flagged`);
  if (postReport.cityPinMismatchCount > 0) summaryParts.push(`${postReport.cityPinMismatchCount} city/PIN mismatch${postReport.cityPinMismatchCount === 1 ? '' : 'es'} flagged`);

  const summary =
    summaryParts.length > 0
      ? `Standardization & validation complete: ${summaryParts.join(', ')}.`
      : 'All names, phone numbers, addresses, cities, and 6-digit PIN codes are already standardized and valid.';

  return {
    columns: [...columns],
    rows: nextRows,
    summary,
    changes,
    stats: {
      namesStandardized,
      phonesStandardized,
      addressesStandardized,
      pinCodesCleaned,
      invalidPinCodes: postReport.invalidPinCount,
      cityPinMismatches: postReport.cityPinMismatchCount,
      totalCellsModified,
    },
  };
}

export type MissingFieldKind = 'name' | 'address' | 'pin' | 'city' | 'other';

export interface MissingCellSuggestion {
  id: string;
  rowIndex: number;
  column: string;
  fieldKind: MissingFieldKind;
  currentValue: string;
  suggestedValue: string;
  suggestionSource: 'extracted_from_row' | 'safe_placeholder';
  explanation: string;
}

export interface DuplicateNameGroup {
  normalizedName: string;
  displayName: string;
  nameColumn: string;
  rowIndices: number[];
}

function classifyMissingFieldKind(column: string): MissingFieldKind {
  if (NAME_COLUMN_REGEX.test(column)) return 'name';
  if (PIN_COLUMN_REGEX.test(column)) return 'pin';
  if (CITY_COLUMN_REGEX.test(column)) return 'city';
  if (ADDRESS_COLUMN_REGEX.test(column)) return 'address';
  return 'other';
}

/**
 * Finds groups of rows that share the exact same normalized person/entity name
 * so users can review duplicate names before confirming removal.
 */
export function findDuplicateNameGroups(
  columns: string[],
  rows: Record<string, string>[]
): DuplicateNameGroup[] {
  const nameCol = columns.find((c) => NAME_COLUMN_REGEX.test(c));
  if (!nameCol || rows.length < 2) return [];

  const buckets = new Map<string, { displayName: string; rowIndices: number[] }>();
  for (let i = 0; i < rows.length; i++) {
    const raw = String(rows[i]?.[nameCol] ?? '').trim();
    if (!raw || isMissingCellValue(raw, true)) continue;
    const norm = raw.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
    if (norm.length < 2) continue;
    const existing = buckets.get(norm);
    if (existing) {
      existing.rowIndices.push(i);
    } else {
      buckets.set(norm, { displayName: raw, rowIndices: [i] });
    }
  }

  const groups: DuplicateNameGroup[] = [];
  for (const [normalizedName, info] of buckets.entries()) {
    if (info.rowIndices.length > 1) {
      groups.push({
        normalizedName,
        displayName: info.displayName,
        nameColumn: nameCol,
        rowIndices: info.rowIndices,
      });
    }
  }
  return groups;
}

/**
 * Generates safe, non-hallucinated fix suggestions for every missing cell.
 * - Extracts a verified 6-digit PIN or known city ONLY if already present in that same row's address.
 * - NEVER invents unknown names, addresses, phone numbers, or PIN codes; defaults to "NA" for approval.
 */
export function suggestMissingCellFixes(
  columns: string[],
  rows: Record<string, string>[]
): MissingCellSuggestion[] {
  if (columns.length === 0 || rows.length === 0) return [];

  const addressCol = columns.find((c) => ADDRESS_COLUMN_REGEX.test(c));
  const suggestions: MissingCellSuggestion[] = [];

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx] || {};
    const addressText = addressCol ? String(row[addressCol] ?? '').trim() : '';

    for (const col of columns) {
      const currentVal = String(row[col] ?? '');
      if (!isMissingCellValue(currentVal, false)) continue;

      const fieldKind = classifyMissingFieldKind(col);
      let suggestedValue = 'NA';
      let suggestionSource: MissingCellSuggestion['suggestionSource'] = 'safe_placeholder';
      let explanation =
        fieldKind === 'name'
          ? 'Missing name — unknown names are never fabricated. Mark as "NA" or enter the verified name.'
          : fieldKind === 'address'
            ? 'Missing address — unknown addresses are never fabricated. Mark as "NA" or enter the real address.'
            : fieldKind === 'pin'
              ? 'Missing PIN code — unknown PINs are never invented. Mark as "NA" or enter a valid 6-digit PIN.'
              : fieldKind === 'city'
                ? 'Missing city — unknown cities are never invented. Mark as "NA" or enter the verified city.'
                : 'Empty cell — mark as "NA" or enter the verified value.';

      // Safe extraction ONLY from data already present in the exact same row
      if (fieldKind === 'pin' && addressText) {
        const pinMatch = addressText.match(/\b([1-9]\d{5})\b/);
        if (pinMatch) {
          suggestedValue = pinMatch[1];
          suggestionSource = 'extracted_from_row';
          explanation = `Found verified 6-digit PIN "${pinMatch[1]}" inside this row's ${addressCol} field.`;
        }
      } else if (fieldKind === 'city' && addressText) {
        const lowerAddr = addressText.toLowerCase();
        const matchedCity = Object.keys(INDIAN_CITY_PIN_PREFIXES).find((cityKey) =>
          new RegExp(`\\b${cityKey.replace(/\s+/g, '\\s+')}\\b`, 'i').test(lowerAddr)
        );
        if (matchedCity) {
          const formattedCity = matchedCity
            .split(' ')
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
            .join(' ');
          suggestedValue = formattedCity;
          suggestionSource = 'extracted_from_row';
          explanation = `Detected city "${formattedCity}" directly inside this row's ${addressCol} field.`;
        }
      }

      suggestions.push({
        id: `${rIdx}::${col}`,
        rowIndex: rIdx,
        column: col,
        fieldKind,
        currentValue: currentVal,
        suggestedValue,
        suggestionSource,
        explanation,
      });
    }
  }

  return suggestions;
}

export interface SideBySideDiffResult {
  afterToBeforeIndex: Map<number, number>;
  removedBeforeRowIndices: Set<number>;
  changedAfterCells: Set<string>;
  changedBeforeCells: Set<string>;
  modifiedCellsCount: number;
  removedRowsCount: number;
}

function normalizeToken(val: unknown): string {
  return String(val ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Aligns Before (original) and After (cleaned) rows accurately even when duplicate rows
 * were removed, so every modified cell is highlighted on both sides without false highlights
 * caused by shifted row indices.
 */
export function computeSideBySideDiff(
  beforeColumns: string[],
  beforeRows: Record<string, string>[],
  afterColumns: string[],
  afterRows: Record<string, string>[]
): SideBySideDiffResult {
  const afterToBeforeIndex = new Map<number, number>();
  const matchedBeforeIndices = new Set<number>();
  const changedAfterCells = new Set<string>();
  const changedBeforeCells = new Set<string>();
  const beforeColSet = new Set(beforeColumns);
  const sharedCols = afterColumns.filter((c) => beforeColSet.has(c));

  if (beforeRows.length === afterRows.length) {
    for (let i = 0; i < afterRows.length; i++) {
      afterToBeforeIndex.set(i, i);
      matchedBeforeIndices.add(i);
    }
  } else {
    // Greedy order-preserving similarity alignment so shifted rows after deduplication match their true origin
    let cursor = 0;
    for (let aIdx = 0; aIdx < afterRows.length; aIdx++) {
      const aRow = afterRows[aIdx] || {};
      let bestBeforeIdx = -1;
      let bestScore = -1;

      // Search from cursor forward first, then fallback to any unmatched before row
      const searchOrder: number[] = [];
      for (let b = cursor; b < beforeRows.length; b++) {
        if (!matchedBeforeIndices.has(b)) searchOrder.push(b);
      }
      for (let b = 0; b < cursor; b++) {
        if (!matchedBeforeIndices.has(b)) searchOrder.push(b);
      }

      for (const bIdx of searchOrder) {
        const bRow = beforeRows[bIdx] || {};
        let score = 0;
        let nonEmptyBefore = 0;
        let matchedNonEmptyBefore = 0;
        for (const col of sharedCols) {
          const av = normalizeToken(aRow[col]);
          const bv = normalizeToken(bRow[col]);
          if (bv) nonEmptyBefore += 1;
          if (av && bv) {
            const aDigits = av.replace(/\D+/g, '');
            const bDigits = bv.replace(/\D+/g, '');
            const samePhoneOrPin =
              (aDigits.length >= 6 && aDigits === bDigits) ||
              (aDigits.length >= 10 &&
                bDigits.length >= 10 &&
                aDigits.slice(-10) === bDigits.slice(-10));
            if (av === bv) {
              score += 3;
              matchedNonEmptyBefore += 1;
            } else if (samePhoneOrPin) {
              // Same phone (including +91 / leading-0 normalization) or PIN formatted differently
              score += 2;
              matchedNonEmptyBefore += 1;
            } else if (av.includes(bv) || bv.includes(av)) {
              score += 1;
              matchedNonEmptyBefore += 1;
            }
          }
        }
        if (score > bestScore) {
          bestScore = score;
          bestBeforeIdx = bIdx;
        }
        // Early stop on strong match: either most columns match, or every populated cell
        // in this earlier original row agrees with the cleaned row (e.g. blanks were filled).
        const allPopulatedAgree =
          nonEmptyBefore >= Math.min(2, sharedCols.length) &&
          matchedNonEmptyBefore === nonEmptyBefore;
        if (
          allPopulatedAgree ||
          (sharedCols.length > 0 && score >= sharedCols.length * 2.5)
        ) {
          bestScore = score;
          bestBeforeIdx = bIdx;
          break;
        }
      }

      if (bestBeforeIdx !== -1 && bestScore > 0) {
        afterToBeforeIndex.set(aIdx, bestBeforeIdx);
        matchedBeforeIndices.add(bestBeforeIdx);
        if (bestBeforeIdx >= cursor) {
          cursor = bestBeforeIdx + 1;
        }
      }
    }
  }

  // Record every modified or newly added cell
  for (let aIdx = 0; aIdx < afterRows.length; aIdx++) {
    const aRow = afterRows[aIdx] || {};
    const bIdx = afterToBeforeIndex.get(aIdx);
    const bRow = bIdx !== undefined ? beforeRows[bIdx] : undefined;

    for (const col of afterColumns) {
      const afterVal = String(aRow[col] ?? '');
      const isNewCol = !beforeColSet.has(col);
      if (isNewCol) {
        changedAfterCells.add(`${aIdx}::${col}`);
      } else if (bRow !== undefined) {
        const beforeVal = String(bRow[col] ?? '');
        if (beforeVal !== afterVal) {
          changedAfterCells.add(`${aIdx}::${col}`);
          changedBeforeCells.add(`${bIdx}::${col}`);
        }
      } else {
        changedAfterCells.add(`${aIdx}::${col}`);
      }
    }
  }

  const removedBeforeRowIndices = new Set<number>();
  for (let bIdx = 0; bIdx < beforeRows.length; bIdx++) {
    if (!matchedBeforeIndices.has(bIdx)) {
      removedBeforeRowIndices.add(bIdx);
    }
  }

  return {
    afterToBeforeIndex,
    removedBeforeRowIndices,
    changedAfterCells,
    changedBeforeCells,
    modifiedCellsCount: changedAfterCells.size,
    removedRowsCount: removedBeforeRowIndices.size,
  };
}

function normalizeCommonDateCell(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const ymd = trimmed.match(/^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/);
  if (ymd) {
    const [, y, m, d] = ymd;
    const mn = Number(m);
    const dn = Number(d);
    if (mn >= 1 && mn <= 12 && dn >= 1 && dn <= 31) {
      return `${y}-${String(mn).padStart(2, '0')}-${String(dn).padStart(2, '0')}`;
    }
  }
  const dmy = trimmed.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dmy) {
    const [, a, b, y] = dmy;
    const an = Number(a);
    const bn = Number(b);
    if (bn >= 1 && bn <= 12 && an >= 1 && an <= 31) {
      return `${y}-${String(bn).padStart(2, '0')}-${String(an).padStart(2, '0')}`;
    }
    if (an >= 1 && an <= 12 && bn >= 1 && bn <= 31) {
      return `${y}-${String(an).padStart(2, '0')}-${String(bn).padStart(2, '0')}`;
    }
  }
  return trimmed;
}

const EMAIL_COLUMN_REGEX = /\b(email|e-mail|mail)\b/i;
const DATE_COLUMN_REGEX = /\b(date|dob|joined|created|updated|invoice\s*date|order\s*date|signup)\b/i;

/**
 * Deterministic tabular data-cleaning engine (deduplication, contact/date/casing/PIN
 * standardization, and missing-value flagging). Used as an explicit transparent local
 * fallback if the cloud AI endpoint is intercepted by an HTML proxy page.
 */
export function runLocalDeterministicClean(
  rawData: string,
  options: {
    deduplicate?: boolean;
    standardizeDates?: boolean;
    normalizeContacts?: boolean;
    fixCasing?: boolean;
    flagMissing?: boolean;
  } = {}
): {
  columns: string[];
  rows: Record<string, string>[];
  summary: string;
  changes: Array<{
    rowIndex: number;
    column: string;
    before: string;
    after: string;
    reason: string;
  }>;
  stats: {
    originalRows: number;
    cleanedRows: number;
    duplicatesRemoved: number;
    fieldsNormalized: number;
    missingFlagged: number;
  };
} {
  const parsed = parseTabularTextPreview(rawData);
  const columns = parsed.columns;
  const originalRows = parsed.rows;

  if (columns.length === 0 || originalRows.length === 0) {
    return {
      columns: [],
      rows: [],
      summary: 'No tabular rows were detected in the source data.',
      changes: [],
      stats: {
        originalRows: 0,
        cleanedRows: 0,
        duplicatesRemoved: 0,
        fieldsNormalized: 0,
        missingFlagged: 0,
      },
    };
  }

  let workingRows = originalRows.map((r) => ({ ...r }));
  let duplicatesRemoved = 0;

  if (options.deduplicate !== false) {
    const dedup = removeDuplicateRows(columns, workingRows, true);
    workingRows = dedup.rows;
    duplicatesRemoved = dedup.removedCount;
  }

  const changes: Array<{
    rowIndex: number;
    column: string;
    before: string;
    after: string;
    reason: string;
  }> = [];

  let fieldsNormalized = 0;
  let missingFlagged = 0;

  if (options.fixCasing !== false || options.normalizeContacts !== false) {
    const std = standardizeDatasetRecords(columns, workingRows);
    workingRows = std.rows;
    fieldsNormalized += std.changes.length;
    for (const chg of std.changes) {
      if (changes.length < 40) {
        changes.push(chg);
      }
    }
  }

  workingRows = workingRows.map((row, rowIndex) => {
    const next: Record<string, string> = { ...row };
    for (const col of columns) {
      const before = String(next[col] ?? '');
      const trimmed = before.trim().replace(/\s+/g, ' ');

      if (isMissingCellValue(before, true)) {
        if (options.flagMissing !== false && before !== 'NA') {
          next[col] = 'NA';
          missingFlagged += 1;
          if (changes.length < 40) {
            changes.push({
              rowIndex,
              column: col,
              before,
              after: 'NA',
              reason: 'Flagged missing value as NA',
            });
          }
        }
        continue;
      }

      let after = trimmed;
      let reason = '';

      if (options.normalizeContacts !== false && EMAIL_COLUMN_REGEX.test(col)) {
        const lowerEmail = after.toLowerCase().replace(/\s+/g, '');
        if (lowerEmail !== before) {
          after = lowerEmail;
          reason = 'Normalized email address to lowercase';
        }
      } else if (options.standardizeDates !== false && DATE_COLUMN_REGEX.test(col)) {
        const isoDate = normalizeCommonDateCell(after);
        if (isoDate !== before) {
          after = isoDate;
          reason = 'Standardized date to ISO-8601 (YYYY-MM-DD)';
        }
      } else if (after !== before) {
        reason = 'Trimmed extra whitespace';
      }

      if (after !== before) {
        next[col] = after;
        fieldsNormalized += 1;
        if (changes.length < 40) {
          changes.push({
            rowIndex,
            column: col,
            before,
            after,
            reason: reason || 'Normalized cell formatting',
          });
        }
      }
    }
    return next;
  });

  const summary = `Cleaned ${originalRows.length} rows locally into ${workingRows.length} standardized rows (${duplicatesRemoved} duplicate${duplicatesRemoved === 1 ? '' : 's'} removed, ${fieldsNormalized} field${fieldsNormalized === 1 ? '' : 's'} normalized, ${missingFlagged} missing cell${missingFlagged === 1 ? '' : 's'} flagged as NA).`;

  return {
    columns,
    rows: workingRows,
    summary,
    changes,
    stats: {
      originalRows: originalRows.length,
      cleanedRows: workingRows.length,
      duplicatesRemoved,
      fieldsNormalized,
      missingFlagged,
    },
  };
}



