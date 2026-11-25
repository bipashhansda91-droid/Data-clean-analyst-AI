import { describe, it, expect } from 'vitest';
import {
  computeSafeCreditAdjustment,
  validateFileSignature,
} from './fileValidation';

describe('validateFileSignature — Upload Security & Magic Byte Verification', () => {
  it('accepts valid PDF, DOCX, XLSX, ZIP, CSV, JSON, and TXT payloads', () => {
    expect(validateFileSignature(Buffer.from('%PDF-1.7\n1 0 obj\n', 'utf-8'), '.pdf').valid).toBe(true);
    expect(validateFileSignature(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), '.docx').valid).toBe(true);
    expect(validateFileSignature(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), '.xlsx').valid).toBe(true);
    expect(validateFileSignature(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), '.zip').valid).toBe(true);
    expect(validateFileSignature(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), '.doc').valid).toBe(true);
    expect(validateFileSignature(Buffer.from('Name,City,PIN\nAsha,Pune,411001\n', 'utf-8'), '.csv').valid).toBe(true);
    expect(validateFileSignature(Buffer.from('[{"name":"Asha"}]', 'utf-8'), '.json').valid).toBe(true);
    expect(validateFileSignature(Buffer.from('Name: Asha\nCity: Pune\n', 'utf-8'), '.txt').valid).toBe(true);
  });

  it('blocks Windows PE/EXE and Linux ELF binaries disguised as PDF, XLSX, or CSV', () => {
    const peExe = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
    const elfBin = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]);
    const shellScript = Buffer.from('#!/bin/bash\nrm -rf /\n', 'utf-8');

    expect(validateFileSignature(peExe, '.pdf').valid).toBe(false);
    expect(validateFileSignature(peExe, '.xlsx').valid).toBe(false);
    expect(validateFileSignature(elfBin, '.csv').valid).toBe(false);
    expect(validateFileSignature(shellScript, '.txt').valid).toBe(false);
  });

  it('rejects mismatched or binary-corrupted files pretending to be PDF, DOCX, or CSV', () => {
    const fakePdf = Buffer.from('This is not really a PDF file', 'utf-8');
    const fakeDocx = Buffer.from('Plain text renamed to docx', 'utf-8');
    const binaryCsv = Buffer.from([0x41, 0x00, 0x00, 0x01, 0xff, 0xfe]);

    expect(validateFileSignature(fakePdf, '.pdf').valid).toBe(false);
    expect(validateFileSignature(fakeDocx, '.docx').valid).toBe(false);
    expect(validateFileSignature(binaryCsv, '.csv').valid).toBe(false);
    expect(validateFileSignature(new Uint8Array(0), '.txt').valid).toBe(false);
  });
});

describe('computeSafeCreditAdjustment — Bounded Credit Arithmetic', () => {
  it('computes accurate positive and negative deltas without going below 0 or above cap', () => {
    expect(computeSafeCreditAdjustment(2, 5)).toEqual({ nextCredits: 7, actualDelta: 5 });
    expect(computeSafeCreditAdjustment(2, -1)).toEqual({ nextCredits: 1, actualDelta: -1 });
    expect(computeSafeCreditAdjustment(1, -5)).toEqual({ nextCredits: 0, actualDelta: -1 });
    expect(computeSafeCreditAdjustment(99998, 10)).toEqual({ nextCredits: 100000, actualDelta: 2 });
  });
});
