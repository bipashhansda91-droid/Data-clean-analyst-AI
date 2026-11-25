/**
 * Strict magic-byte & file-signature validator for uploaded documents.
 * Protects /api/files/parse against disguised executables, mismatched binary
 * payloads, and malformed uploads before any parser touches the buffer.
 */

export interface FileSignatureValidationResult {
  valid: boolean;
  error?: string;
}

function hasPrefix(buf: Uint8Array, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (buf[offset + i] !== bytes[i]) return false;
  }
  return true;
}

function isDangerousExecutable(buf: Uint8Array): string | null {
  // Windows PE / DOS MZ executable
  if (hasPrefix(buf, [0x4d, 0x5a])) {
    return 'Executable binary files (Windows PE/EXE) are blocked for security.';
  }
  // Linux ELF binary
  if (hasPrefix(buf, [0x7f, 0x45, 0x4c, 0x46])) {
    return 'Executable binary files (ELF) are blocked for security.';
  }
  // macOS Mach-O binaries (32/64-bit, big/little endian, fat universal)
  if (
    hasPrefix(buf, [0xfe, 0xed, 0xfa, 0xce]) ||
    hasPrefix(buf, [0xce, 0xfa, 0xed, 0xfe]) ||
    hasPrefix(buf, [0xfe, 0xed, 0xfa, 0xcf]) ||
    hasPrefix(buf, [0xcf, 0xfa, 0xed, 0xfe]) ||
    hasPrefix(buf, [0xca, 0xfe, 0xba, 0xbe])
  ) {
    return 'Compiled binary executables are blocked for security.';
  }
  // Shell script shebang (#!)
  if (hasPrefix(buf, [0x23, 0x21])) {
    return 'Executable script files are blocked for security.';
  }
  return null;
}

function isZipSignature(buf: Uint8Array): boolean {
  return (
    hasPrefix(buf, [0x50, 0x4b, 0x03, 0x04]) ||
    hasPrefix(buf, [0x50, 0x4b, 0x05, 0x06]) ||
    hasPrefix(buf, [0x50, 0x4b, 0x07, 0x08])
  );
}

function isOle2Signature(buf: Uint8Array): boolean {
  return hasPrefix(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
}

function hasPdfSignature(buf: Uint8Array): boolean {
  // PDF spec allows %PDF- header anywhere in the first 1024 bytes
  const scanLen = Math.min(buf.length, 1024);
  for (let i = 0; i <= scanLen - 5; i++) {
    if (
      buf[i] === 0x25 && // %
      buf[i + 1] === 0x50 && // P
      buf[i + 2] === 0x44 && // D
      buf[i + 3] === 0x46 && // F
      buf[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

function hasUnexpectedBinaryBytes(buf: Uint8Array): boolean {
  // Allow UTF-16 BOM text files
  if (hasPrefix(buf, [0xff, 0xfe]) || hasPrefix(buf, [0xfe, 0xff])) {
    return false;
  }
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0x00) {
      return true;
    }
  }
  return false;
}

export function validateFileSignature(
  buffer: Uint8Array,
  extension: string
): FileSignatureValidationResult {
  if (!buffer || buffer.length === 0) {
    return { valid: false, error: 'Uploaded file is empty.' };
  }

  const ext = extension.toLowerCase();
  const execError = isDangerousExecutable(buffer);
  if (execError) {
    return { valid: false, error: execError };
  }

  if (ext === '.pdf') {
    if (!hasPdfSignature(buffer)) {
      return {
        valid: false,
        error:
          'This file does not have a valid PDF header (%PDF-). Please upload a genuine PDF document.',
      };
    }
    return { valid: true };
  }

  if (ext === '.docx' || ext === '.xlsx' || ext === '.zip') {
    if (!isZipSignature(buffer)) {
      return {
        valid: false,
        error: `This ${ext.toUpperCase()} file has an invalid archive signature. Re-save the file in its native format and try again.`,
      };
    }
    return { valid: true };
  }

  if (ext === '.doc' || ext === '.xls') {
    // Allow legacy OLE2 binary, modern OOXML ZIP saved with .doc/.xls, RTF, or HTML/XML export
    const isRtf = hasPrefix(buffer, [0x7b, 0x5c, 0x72, 0x74, 0x66]); // {\rtf
    const startsWithMarkupOrText = !hasUnexpectedBinaryBytes(buffer);
    if (!isOle2Signature(buffer) && !isZipSignature(buffer) && !isRtf && !startsWithMarkupOrText) {
      return {
        valid: false,
        error: `This ${ext.toUpperCase()} file appears corrupted or is not a valid legacy Microsoft Office document.`,
      };
    }
    return { valid: true };
  }

  if (ext === '.csv' || ext === '.txt' || ext === '.json') {
    if (hasUnexpectedBinaryBytes(buffer)) {
      return {
        valid: false,
        error: `This ${ext.toUpperCase()} file contains binary data instead of readable UTF-8 text.`,
      };
    }
    return { valid: true };
  }

  return { valid: true };
}

/**
 * Computes bounded, atomic credit adjustment values from a live server balance.
 */
export function computeSafeCreditAdjustment(
  liveBalance: number,
  requestedDelta: number,
  maxCredits = 100000
): { nextCredits: number; actualDelta: number } {
  const safeBalance = Math.max(0, Math.round(Number.isFinite(liveBalance) ? liveBalance : 0));
  const safeDelta = Math.round(Number.isFinite(requestedDelta) ? requestedDelta : 0);
  const nextCredits = Math.max(0, Math.min(maxCredits, safeBalance + safeDelta));
  return {
    nextCredits,
    actualDelta: nextCredits - safeBalance,
  };
}
