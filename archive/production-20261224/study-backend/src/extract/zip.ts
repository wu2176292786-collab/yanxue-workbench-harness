/**
 * Minimal correct ZIP reader — just enough for .docx/.xlsx-style OPC archives.
 *
 * ZIP layout recap (what we implement, nothing more):
 *   - End of Central Directory record (EOCD) is found by scanning backwards
 *     for the signature 0x06054b50; it locates the central directory.
 *   - Central directory entries are authoritative for compressed size, local
 *     header offset and compression method (the local header may legitimately
 *     carry zeros when bit 3 "data descriptor" is set — we never trust it).
 *   - Methods: 0 (stored) returns the bytes; 8 (deflate) inflates raw deflate
 *     via zlib. Anything else (bzip2, lzma, aes…) throws unsupported.
 *
 * No streaming, no zip64: a .docx for our use case is ≤10MB by endpoint cap.
 */
import { inflateRawSync } from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipError';
  }
}

export function listZipEntries(buf: Buffer): ZipEntry[] {
  // EOCD: fixed 22-byte tail; the comment may extend it, so scan backwards.
  let eocd = -1;
  const min = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new ZipError('not a zip file (no end-of-central-directory)');

  const entryCount = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];

  for (let n = 0; n < entryCount; n++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== CEN_SIG) {
      throw new ZipError('corrupt central directory');
    }
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen);
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Extract one entry by exact name; returns null when absent. */
export function extractZipEntry(buf: Buffer, name: string): Buffer | null {
  const entry = listZipEntries(buf).find((e) => e.name === name);
  if (!entry) return null;
  return extractZipEntryData(buf, entry);
}

export function extractZipEntryData(buf: Buffer, entry: ZipEntry): Buffer {
  const lh = entry.localHeaderOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
    throw new ZipError('corrupt local file header');
  }
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  const compressed = buf.subarray(dataStart, dataStart + entry.compressedSize);
  if (compressed.length !== entry.compressedSize) throw new ZipError('truncated entry data');

  if (entry.method === 0) return Buffer.from(compressed);
  if (entry.method === 8) {
    try {
      return inflateRawSync(compressed);
    } catch (err) {
      throw new ZipError(`deflate failed for ${entry.name}: ${(err as Error).message}`);
    }
  }
  throw new ZipError(`unsupported compression method ${entry.method} for ${entry.name}`);
}
