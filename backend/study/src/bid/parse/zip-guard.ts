/**
 * Zip decompression guard (ADR-0004): bound both the *declared* sizes in the
 * central directory and the *actual* inflated bytes, so a zip bomb that lies
 * about its sizes is still stopped before any XML is parsed.
 *
 * After `guardZip(buf)` returns, every entry's real inflation has been proven
 * to fit within the per-entry and total budgets — callers may then safely use
 * `extractZipEntryData` on the same buffer.
 */
import { inflateRawSync } from 'node:zlib';
import { ZipError, listZipEntries, type ZipEntry } from '../../extract/zip.ts';

export const MAX_ZIP_ENTRY_BYTES = 40 * 1024 * 1024;
export const MAX_ZIP_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 2000;

export class ZipLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipLimitError';
  }
}

export interface ZipBudget {
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  maxEntries?: number;
}

/** Raw compressed bytes for one entry, sliced from its local file header. */
export function zipEntryRaw(buf: Buffer, entry: ZipEntry): Buffer {
  const lh = entry.localHeaderOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
    throw new ZipError('corrupt local file header');
  }
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  const compressed = buf.subarray(dataStart, dataStart + entry.compressedSize);
  if (compressed.length !== entry.compressedSize) throw new ZipError('truncated entry data');
  return compressed;
}

export function guardZip(buf: Buffer, budget: ZipBudget = {}): ZipEntry[] {
  const maxEntry = budget.maxEntryBytes ?? MAX_ZIP_ENTRY_BYTES;
  const maxTotal = budget.maxTotalBytes ?? MAX_ZIP_TOTAL_BYTES;
  const maxEntries = budget.maxEntries ?? MAX_ZIP_ENTRIES;
  const entries = listZipEntries(buf);
  if (entries.length > maxEntries) {
    throw new ZipLimitError(`压缩包条目过多（${entries.length} > ${maxEntries}）`);
  }

  // 1) declared sizes
  let declaredTotal = 0;
  for (const e of entries) {
    if (e.uncompressedSize > maxEntry) {
      throw new ZipLimitError(`压缩包条目 ${e.name} 解压后过大（声明 ${e.uncompressedSize} 字节，上限 ${maxEntry}）`);
    }
    declaredTotal += e.uncompressedSize;
    if (declaredTotal > maxTotal) {
      throw new ZipLimitError(`压缩包解压总量过大（声明累计超过上限 ${maxTotal} 字节）`);
    }
  }

  // 2) actual inflation, capped by zlib itself (never trust the declaration).
  // Budget violations always take precedence over declared/actual size mismatch:
  // mismatch is checked after all entries are proven to fit within budget.
  let actualTotal = 0;
  const mismatched: string[] = [];
  for (const e of entries) {
    if (e.method === 0) {
      if (e.compressedSize > maxEntry) {
        throw new ZipLimitError(`压缩包条目 ${e.name} 过大（${e.compressedSize} 字节，上限 ${maxEntry}）`);
      }
      actualTotal += e.compressedSize;
      if (actualTotal > maxTotal) throw new ZipLimitError(`压缩包解压总量实际超过上限 ${maxTotal} 字节`);
      if (e.uncompressedSize !== e.compressedSize) mismatched.push(e.name);
      continue;
    }
    if (e.method !== 8) continue; // unsupported methods are rejected later by the extractor
    const remainingTotal = maxTotal - actualTotal;
    const limit = Math.min(maxEntry, remainingTotal);
    let inflated: Buffer;
    try {
      inflated = inflateRawSync(zipEntryRaw(buf, e), { maxOutputLength: Math.max(1, limit) });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'ERR_BUFFER_TOO_LARGE') {
        throw new ZipLimitError(`压缩包条目 ${e.name} 实际解压超出预算（单条上限 ${maxEntry} 字节，总量上限 ${maxTotal} 字节）`);
      }
      throw new ZipError(`deflate failed for ${e.name}: ${(err as Error).message}`);
    }
    // zlib allows output == limit; treat hitting the exact cap as allowed.
    actualTotal += inflated.length;
    if (actualTotal > maxTotal) throw new ZipLimitError(`压缩包解压总量实际超过上限 ${maxTotal} 字节`);
    if (inflated.length !== e.uncompressedSize) mismatched.push(e.name);
  }
  if (mismatched.length > 0) {
    throw new ZipError(`entry ${mismatched[0]} declared size does not match actual size`);
  }
  return entries;
}
