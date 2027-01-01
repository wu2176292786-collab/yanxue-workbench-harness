/**
 * Best-effort pure-JS PDF text extraction.
 *
 * Honest scope: PDF is a page-graphics format, not a document format, and full
 * extraction requires parsing xref tables, object streams, font programs and
 * encoding tables. This implementation does what is possible without heavy
 * dependencies, and reports honestly when it can't:
 *
 *   - scans the raw file for stream objects (this works even for xref-stream /
 *     compressed-object PDFs, because content streams are never inside object
 *     streams — that is a PDF spec invariant)
 *   - inflates FlateDecode streams via zlib
 *   - parses ToUnicode CMaps (bfchar/bfrange) found in ANY stream and merges
 *     them into one global table — covers the dominant modern case
 *     (CID-keyed fonts from Word/Chrome/WPS exports)
 *   - extracts string operands of Tj / TJ / ' / " inside BT..ET blocks
 *   - ASCII/WinAnsi literal strings decode directly; hex strings decode via
 *     the merged CMap, falling back to UTF-16BE-ish reading
 *
 * `partial` is true whenever there is evidence the extraction is incomplete
 * (undecodable streams, unmapped glyphs, no text at all). Callers surface it
 * as partialText so the user verifies rather than trusts.
 */
import { inflateSync } from 'node:zlib';

/** Hard cap on a single inflated PDF stream (decompression-bomb guard; see ADR-0004). */
export const MAX_PDF_STREAM_BYTES = 64 * 1024 * 1024;
/** Hard cap on the cumulative inflated bytes across all streams of one document. */
export const MAX_PDF_TOTAL_INFLATE_BYTES = 256 * 1024 * 1024;

export interface PdfTextResult {
  text: string;
  partial: boolean;
  /** True when inflation hit the decompression-bomb guard (distinct from a corrupt/partial stream). */
  limitExceeded?: boolean;
  /** Diagnostic counters — surfaced in logs, not the API contract. */
  stats: { streams: number; inflated: number; cmapEntries: number; unmappedGlyphs: number; textOps: number };
}

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIMS = new Set([...WS, 0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

interface PdfStream {
  objNum: number;
  dictBytes: Buffer;
  data: Buffer;
}

/** Scan raw bytes for stream objects; decode FlateDecode when flagged. */
function scanStreams(buf: Buffer): { streams: PdfStream[]; failures: number; limitExceeded: boolean } {
  const streams: PdfStream[] = [];
  let failures = 0;
  let limitExceeded = false;
  let inflatedTotal = 0;
  const STREAM = Buffer.from('stream', 'ascii');
  const ENDSTREAM = Buffer.from('endstream', 'ascii');
  let pos = 0;
  for (;;) {
    const idx = buf.indexOf(STREAM, pos);
    if (idx === -1) break;
    pos = idx + 6;
    // Skip 'stream' occurrences that are the tail of 'endstream' — otherwise a
    // compressed stream whose data happens to end in CR/LF bytes gets its tail
    // re-scanned as a phantom stream with a stolen dictionary, and the inflate
    // failure falsely flags the extraction as partial.
    if (buf[idx - 1] === 0x64 && buf[idx - 2] === 0x6e && buf[idx - 3] === 0x65) continue; // 'end' + 'stream'
    // 'stream' must be followed by CRLF or LF — otherwise it's not a keyword.
    let dataStart = idx + 6;
    if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buf[dataStart] === 0x0a) dataStart += 1;
    else continue; // not a real stream keyword (plain text occurrence)
    const endIdx = buf.indexOf(ENDSTREAM, dataStart);
    if (endIdx === -1) break;

    // The object header + dictionary live somewhere before 'stream'. Bound the
    // scan window generously; extract the LAST 'N 0 obj' in the window.
    const winStart = Math.max(0, idx - 4096);
    const header = buf.toString('latin1', winStart, idx);
    // Take the LAST 'N G obj' in the window — the greedy backreference trick
    // ('last match via $') actually backtracks to the FIRST, which misfiles
    // every stream under an earlier object's number.
    let objNum = -1;
    for (const m of header.matchAll(/(\d+)\s+\d+\s+obj\b/g)) {
      objNum = parseInt(m[1]!, 10);
    }
    // Dictionary bytes: between the last '<<' and the last '>>' before stream.
    const dictOpen = header.lastIndexOf('<<');
    const dictClose = header.lastIndexOf('>>');
    const dictBytes =
      dictOpen !== -1 && dictClose > dictOpen
        ? Buffer.from(header.slice(dictOpen, dictClose + 2), 'latin1')
        : Buffer.alloc(0);

    // Stream end: prefer the declared /Length — it is authoritative and immune
    // to binary data ending in CR/LF bytes. Fallback: endstream scan minus its
    // single preceding EOL (which the spec requires after the data).
    let dataEnd: number;
    const lenMatch = /\/Length\s+(\d+)\b/.exec(dictBytes.toString('latin1'));
    const declared = lenMatch ? parseInt(lenMatch[1]!, 10) : null;
    if (declared !== null && dataStart + declared <= endIdx) {
      dataEnd = dataStart + declared;
    } else {
      dataEnd = endIdx;
      if (buf[dataEnd - 1] === 0x0a) dataEnd -= 1;
      if (buf[dataEnd - 1] === 0x0d) dataEnd -= 1;
    }

    let data = buf.subarray(dataStart, dataEnd);
    if (dictBytes.includes(Buffer.from('FlateDecode', 'ascii'))) {
      try {
        data = inflateSync(data, { maxOutputLength: MAX_PDF_STREAM_BYTES });
      } catch (err) {
        if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') limitExceeded = true;
        failures += 1;
        continue;
      }
      inflatedTotal += data.length;
      if (inflatedTotal > MAX_PDF_TOTAL_INFLATE_BYTES) {
        limitExceeded = true;
        failures += 1;
        break;
      }
    }
    streams.push({ objNum, dictBytes, data: Buffer.from(data) });
  }
  return { streams, failures, limitExceeded };
}

// ---------------------------------------------------------------- ToUnicode CMaps

function hexToBytes(hex: string): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
  return out;
}

function unicodeFromHex(hex: string): string {
  // ToUnicode targets are UTF-16BE byte sequences.
  const bytes = hexToBytes(hex);
  let s = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    s += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
  }
  return s;
}

function codeFromHex(hex: string): number {
  // Source character codes: up to 4 bytes, read big-endian.
  let v = 0;
  for (let i = 0; i + 1 < hex.length; i += 2) v = v * 256 + parseInt(hex.slice(i, i + 2), 16);
  return v;
}

/** Parse bfchar/bfrange blocks out of one CMap stream into `map`. */
function parseCMap(data: Buffer, map: Map<number, string>): void {
  if (!data.includes(Buffer.from('begincmap', 'ascii'))) return;
  const text = data.toString('latin1');

  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(codeFromHex(m[1]!), unicodeFromHex(m[2]!));
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    // Form 1: <lo> <hi> <dst> — sequential destinations.
    for (const m of block[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const lo = codeFromHex(m[1]!);
      const hi = codeFromHex(m[2]!);
      const dstHex = m[3]!;
      if (hi - lo > 4096) continue; // sanity cap against corrupt input
      const dstBytes = hexToBytes(dstHex);
      // Increment the final UTF-16 code unit for sequential ranges.
      let lastUnit = 0;
      if (dstBytes.length >= 2) {
        lastUnit = (dstBytes[dstBytes.length - 2]! << 8) | dstBytes[dstBytes.length - 1]!;
      }
      const prefix = dstBytes.length > 2 ? unicodeFromHex(dstHex.slice(0, -4)) : '';
      for (let c = lo; c <= hi; c++) {
        map.set(c, prefix + String.fromCharCode(lastUnit + (c - lo)));
      }
    }
    // Form 2: <lo> <hi> [<d1> <d2> …] — explicit array.
    for (const m of block[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([^\]]*)\]/g)) {
      const lo = codeFromHex(m[1]!);
      const items = [...m[3]!.matchAll(/<([0-9A-Fa-f]+)>/g)];
      items.forEach((it, i) => {
        map.set(lo + i, unicodeFromHex(it[1]!));
      });
    }
  }
}

// ---------------------------------------------------------------- content stream tokenizer

type Token =
  | { kind: 'str'; bytes: Buffer; hex: boolean }
  | { kind: 'op'; name: string }
  | { kind: 'name'; value: string }
  | { kind: 'num'; value: number }
  | { kind: 'other' };

function tokenize(data: Buffer): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = data.length;
  while (i < n) {
    const c = data[i]!;
    if (WS.has(c)) {
      i++;
      continue;
    }
    if (c === 0x25) {
      // comment to end of line
      while (i < n && data[i] !== 0x0a && data[i] !== 0x0d) i++;
      continue;
    }
    if (c === 0x28) {
      // literal string — handle nesting and escapes
      let depth = 1;
      let j = i + 1;
      const out: number[] = [];
      while (j < n && depth > 0) {
        const b = data[j]!;
        if (b === 0x5c) {
          const nx = data[j + 1];
          if (nx === 0x6e) { out.push(0x0a); j += 2; continue; }
          if (nx === 0x72) { out.push(0x0d); j += 2; continue; }
          if (nx === 0x74) { out.push(0x09); j += 2; continue; }
          if (nx === 0x28 || nx === 0x29 || nx === 0x5c) { out.push(nx); j += 2; continue; }
          if (nx !== undefined && nx >= 0x30 && nx <= 0x37) {
            // octal escape, up to 3 digits
            let oct = '';
            let k = j + 1;
            while (k < n && oct.length < 3 && data[k]! >= 0x30 && data[k]! <= 0x37) {
              oct += String.fromCharCode(data[k]!);
              k++;
            }
            out.push(parseInt(oct, 8) & 0xff);
            j = k;
            continue;
          }
          // line continuation or unknown escape — emit the escaped byte
          if (nx === 0x0a || nx === 0x0d) { j += nx === 0x0d && data[j + 2] === 0x0a ? 3 : 2; continue; }
          if (nx !== undefined) { out.push(nx); j += 2; continue; }
          j++;
          continue;
        }
        if (b === 0x28) depth++;
        else if (b === 0x29) {
          depth--;
          if (depth === 0) {
            j++;
            break;
          }
        }
        if (depth > 0) out.push(b);
        j++;
      }
      tokens.push({ kind: 'str', bytes: Buffer.from(out), hex: false });
      i = j;
      continue;
    }
    if (c === 0x3c && data[i + 1] !== 0x3c) {
      // hex string (not a dict open)
      let j = i + 1;
      let hex = '';
      while (j < n && data[j] !== 0x3e) {
        const ch = data[j]!;
        if ((ch >= 0x30 && ch <= 0x39) || (ch >= 0x61 && ch <= 0x66) || (ch >= 0x41 && ch <= 0x46)) {
          hex += String.fromCharCode(ch);
        }
        j++;
      }
      if (hex.length % 2 === 1) hex += '0';
      tokens.push({ kind: 'str', bytes: Buffer.from(hex, 'hex'), hex: true });
      i = j + 1;
      continue;
    }
    if (c === 0x5b || c === 0x5d || (c === 0x3c && data[i + 1] === 0x3c) || (c === 0x3e && data[i + 1] === 0x3e)) {
      tokens.push({ kind: 'other' });
      i += c === 0x3c || c === 0x3e ? 2 : 1;
      continue;
    }
    if (c === 0x2f) {
      // PDF name object (font resource names matter for per-font decoding)
      let j = i + 1;
      while (j < n && !DELIMS.has(data[j]!)) j++;
      tokens.push({ kind: 'name', value: data.toString('latin1', i + 1, j) });
      i = j;
      continue;
    }
    // number or operator word
    let j = i;
    while (j < n && !DELIMS.has(data[j]!)) j++;
    if (j === i) {
      i++;
      continue;
    }
    const word = data.toString('latin1', i, j);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      tokens.push({ kind: 'num', value: parseFloat(word) });
    } else {
      tokens.push({ kind: 'op', name: word });
    }
    i = j;
  }
  return tokens;
}

const TEXT_SHOW_OPS = new Set(['Tj', 'TJ', "'", '"']);

function decodeAtWidth(bytes: Buffer, width: number, cmap: Map<number, string>): { text: string; mapped: number; unmapped: number } {
  let text = '';
  let mapped = 0;
  let unmapped = 0;
  for (let i = 0; i + width <= bytes.length; i += width) {
    const code = width === 2 ? (bytes[i]! << 8) | bytes[i + 1]! : bytes[i]!;
    const hit = cmap.get(code);
    if (hit !== undefined) {
      text += hit;
      mapped++;
    } else {
      unmapped++;
    }
  }
  return { text, mapped, unmapped };
}

function decodeHexGlyphs(bytes: Buffer, cmap: Map<number, string>): { text: string; mapped: number; unmapped: number } {
  // CID assignment is not width-honest at the code level: producers assign
  // consecutive integers, so a 2-byte (Identity-H) font's codes still sit
  // below 0x100 for small documents. Decode BOTH widths and keep the one with
  // better coverage — width 2 wins ties because even-length hex strings in
  // modern PDFs are overwhelmingly CID-keyed.
  if (bytes.length % 2 === 0 && bytes.length >= 2) {
    const two = decodeAtWidth(bytes, 2, cmap);
    const one = decodeAtWidth(bytes, 1, cmap);
    const twoCoverage = two.mapped / (two.mapped + two.unmapped || 1);
    const oneCoverage = one.mapped / (one.mapped + one.unmapped || 1);
    if (twoCoverage >= oneCoverage) return two;
    return one;
  }
  return decodeAtWidth(bytes, 1, cmap);
}

function fontCmapHasWideCodes(cmap: Map<number, string>): boolean {
  let wide = 0;
  let narrow = 0;
  for (const k of cmap.keys()) (k > 0xff ? wide++ : narrow++);
  return wide > narrow;
}

function decodeUtf16beLoose(bytes: Buffer): string {
  let s = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const unit = (bytes[i]! << 8) | bytes[i + 1]!;
    if (unit === 0xfeff) continue; // BOM marker, not content
    if (unit >= 0x20) s += String.fromCharCode(unit);
  }
  return s;
}

/**
 * Parse object streams (/Type /ObjStm): modern PDFs pack font descriptors,
 * page resources and dictionaries into them. Each yields { objNum → body text }.
 * Object streams never contain streams (spec invariant) so text is enough.
 */
function parseObjectStreams(streams: PdfStream[]): Map<number, string> {
  const objects = new Map<number, string>();
  for (const s of streams) {
    if (!/\/Type\s*\/ObjStm/.test(s.dictBytes.toString('latin1'))) continue;
    const nMatch = /\/N\s+(\d+)/.exec(s.dictBytes.toString('latin1'));
    const firstMatch = /\/First\s+(\d+)/.exec(s.dictBytes.toString('latin1'));
    if (!nMatch || !firstMatch) continue;
    const count = parseInt(nMatch[1]!, 10);
    const first = parseInt(firstMatch[1]!, 10);
    const text = s.data.toString('latin1');
    const header = text.slice(0, first);
    const nums = header.trim().split(/\s+/).map((x) => parseInt(x, 10));
    for (let i = 0; i < count; i++) {
      const objNum = nums[i * 2];
      const relOff = nums[i * 2 + 1];
      const nextOff = i + 1 < count ? nums[(i + 1) * 2 + 1] : text.length - first;
      if (objNum === undefined || relOff === undefined || Number.isNaN(objNum) || Number.isNaN(relOff)) continue;
      objects.set(objNum, text.slice(first + relOff, first + (nextOff ?? relOff)));
    }
  }
  return objects;
}

/** Loose top-level scan for direct `N 0 obj ... endobj` bodies (uncompressed objects). */
function scanDirectObjects(buf: Buffer): Map<number, string> {
  const objects = new Map<number, string>();
  const text = buf.toString('latin1');
  for (const m of text.matchAll(/(?:^|[\r\n])(\d+)\s+\d+\s+obj\b/g)) {
    const start = m.index! + m[0].length;
    const end = text.indexOf('endobj', start);
    if (end === -1 || end - start > 8192) continue;
    // Skip stream objects — their bodies are binary and useless as text.
    if (text.slice(start, end).includes('\nstream')) continue;
    objects.set(parseInt(m[1]!, 10), text.slice(start, end));
  }
  return objects;
}

interface FontInfo {
  /** ToUnicode stream object number for this font object, if declared. */
  toUnicodeObj: number | null;
}

/**
 * Associate font resource names (/F4 …) with their ToUnicode cmaps. Steps:
 *   1. font objects (direct or packed) declare /ToUnicode N 0 R
 *   2. resource dictionaries declare /Font << /F4 N 0 R … >>
 * Merge ALL such mappings — resource names repeat across pages but point to
 * the same font object in single-producer documents, so a global merge is safe.
 */
function buildFontCMaps(
  buf: Buffer,
  streams: PdfStream[],
): { fontCmaps: Map<string, Map<number, string>>; merged: Map<number, string> } {
  const byObj = new Map<number, string>();
  for (const s of streams) {
    if (s.objNum >= 0 && s.data.includes(Buffer.from('begincmap', 'ascii'))) {
      byObj.set(s.objNum, s.data.toString('latin1'));
    }
  }
  const directObjects = scanDirectObjects(buf);
  const packedObjects = parseObjectStreams(streams);
  const allBodies = [...directObjects.entries(), ...packedObjects.entries()];

  // objNum → ToUnicode stream objNum
  const fontInfo = new Map<number, FontInfo>();
  for (const [objNum, body] of allBodies) {
    const m = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(body);
    if (m) fontInfo.set(objNum, { toUnicodeObj: parseInt(m[1]!, 10) });
  }
  // Also scan raw bytes for ToUnicode declarations (defensive: uncompressed font dicts).
  const rawText = buf.toString('latin1');
  for (const m of rawText.matchAll(/(\d+)\s+\d+\s+obj[\s\S]{0,600}?\/ToUnicode\s+(\d+)\s+\d+\s+R/g)) {
    const objNum = parseInt(m[1]!, 10);
    if (!fontInfo.has(objNum)) fontInfo.set(objNum, { toUnicodeObj: parseInt(m[2]!, 10) });
  }

  const cmapCache = new Map<number, Map<number, string>>();
  const cmapFor = (streamObj: number): Map<number, string> | null => {
    if (cmapCache.has(streamObj)) return cmapCache.get(streamObj)!;
    const body = byObj.get(streamObj);
    if (!body) return null;
    const map = new Map<number, string>();
    parseCMap(Buffer.from(body, 'latin1'), map);
    cmapCache.set(streamObj, map);
    return map;
  };

  // /Font resource associations: /Fx N 0 R entries inside any /Font << … >> dict.
  const fontCmaps = new Map<string, Map<number, string>>();
  const merged = new Map<number, string>();
  const resourceBodies = [...allBodies.map(([, b]) => b), rawText];
  const seen = new Set<string>();
  for (const body of resourceBodies) {
    for (const fm of body.matchAll(/\/(F\w+)\s+(\d+)\s+\d+\s+R/g)) {
      const name = fm[1]!;
      const fontObj = parseInt(fm[2]!, 10);
      if (seen.has(name) || fontCmaps.has(name)) continue;
      const info = fontInfo.get(fontObj);
      if (!info?.toUnicodeObj) continue;
      const cmap = cmapFor(info.toUnicodeObj);
      if (cmap && cmap.size) {
        fontCmaps.set(name, cmap);
        seen.add(name);
      }
    }
  }
  // Merged fallback: every cmap we could parse (used for fonts we failed to associate).
  for (const s of streams) {
    if (s.data.includes(Buffer.from('begincmap', 'ascii'))) {
      parseCMap(s.data, merged);
    }
  }
  return { fontCmaps, merged };
}

export function extractPdfText(buf: Buffer): PdfTextResult {
  const stats = { streams: 0, inflated: 0, cmapEntries: 0, unmappedGlyphs: 0, textOps: 0 };
  if (!buf.subarray(0, 5).equals(Buffer.from('%PDF-', 'latin1'))) {
    return { text: '', partial: true, stats };
  }
  const { streams, failures, limitExceeded } = scanStreams(buf);
  stats.streams = streams.length;
  stats.inflated = streams.length;

  // Pass 1: per-font ToUnicode association. Modern producers (Chrome, Word)
  // subset one font PER GLYPH SHAPE with colliding single-byte codes — merging
  // cmaps across fonts garbles everything, so decoding must be font-aware.
  const { fontCmaps, merged } = buildFontCMaps(buf, streams);
  stats.cmapEntries = merged.size;

  // Pass 2: extract text-show operators from content streams.
  const chunks: string[] = [];
  let sawCidEvidence = false;
  for (const s of streams) {
    if (s.data.includes(Buffer.from('begincmap', 'ascii'))) continue;
    // A content stream has BT/ET text objects; quick binary check first.
    if (!s.data.includes(Buffer.from('BT', 'ascii'))) continue;
    const tokens = tokenize(s.data);
    let inText = false;
    let pendingStrs: (Token & { kind: 'str' })[] = [];
    let pendingNums: number[] = [];
    let lastName: string | null = null;
    let currentFont: string | null = null;
    let block = '';
    let actualText: string | null = null;
    let suppressDepth = 0;

    const decodeWithFont = (strTok: Token & { kind: 'str' }): string => {
      if (!strTok.hex) {
        // Literal strings: bytes 0x00-prefixed pairs indicate CID/UTF-16BE-ish
        // content (composite fonts); plain latin1 otherwise.
        const bytes = strTok.bytes;
        if (bytes.length >= 2 && bytes.length % 2 === 0 && bytes[0] === 0) {
          const cmap = (currentFont && fontCmaps.get(currentFont)) || merged;
          const decoded = decodeHexGlyphs(bytes, cmap);
          if (decoded.mapped > 0) {
            stats.unmappedGlyphs += decoded.unmapped;
            return decoded.text;
          }
          return decodeUtf16beLoose(bytes);
        }
        return bytes.toString('latin1');
      }
      const fontCmap = currentFont ? fontCmaps.get(currentFont) : undefined;
      if (fontCmap) {
        const width = fontCmapHasWideCodes(fontCmap) ? 2 : 1;
        // Try the width suggested by the cmap first, then the other — coverage decides.
        const primary = decodeAtWidth(strTok.bytes, width, fontCmap);
        const altWidth = width === 2 ? 1 : 2;
        const alt = strTok.bytes.length % altWidth === 0 || altWidth === 1 ? decodeAtWidth(strTok.bytes, altWidth, fontCmap) : { text: '', mapped: 0, unmapped: 1 };
        const pick = primary.mapped >= alt.mapped ? primary : alt;
        if (pick.mapped > 0) {
          stats.unmappedGlyphs += pick.unmapped;
          return pick.text;
        }
      }
      const decoded = decodeHexGlyphs(strTok.bytes, merged);
      if (decoded.mapped > 0) {
        stats.unmappedGlyphs += decoded.unmapped;
        return decoded.text;
      }
      sawCidEvidence = true;
      stats.unmappedGlyphs += Math.max(1, Math.floor(strTok.bytes.length / 2));
      return decodeUtf16beLoose(strTok.bytes);
    };

    for (const tok of tokens) {
      if (tok.kind === 'str') {
        pendingStrs.push(tok);
        continue;
      }
      if (tok.kind === 'num') {
        pendingNums.push(tok.value);
        continue;
      }
      if (tok.kind === 'name') {
        lastName = tok.value;
        continue;
      }
      if (tok.kind === 'other') {
        // array brackets: strings inside TJ arrays keep their spacing numbers
        // in pendingNums — they are consumed by the TJ operator itself.
        continue;
      }
      const op = tok.name;
      // Tagged-content spans: /Span << /ActualText <FEFF…> >> BDC wraps glyphs
      // whose font-program shapes are look-alike radicals (Chrome Type3 fonts
      // decompose characters into shared strokes). While such a span is open,
      // glyph output is swallowed and the ActualText content is emitted once.
      if (op === 'BDC') {
        const hexTok = pendingStrs.find((t) => t.hex);
        if (lastName === 'ActualText' && hexTok) {
          actualText = decodeUtf16beLoose(hexTok.bytes);
          suppressDepth = 1;
        }
        pendingStrs = [];
        pendingNums = [];
        lastName = null;
        continue;
      }
      if (op === 'EMC') {
        if (suppressDepth > 0) {
          if (actualText) {
            block += actualText;
            actualText = null;
          }
          suppressDepth = 0;
        }
        pendingStrs = [];
        pendingNums = [];
        lastName = null;
        continue;
      }
      if (op === 'BT') {
        inText = true;
        pendingStrs = [];
        pendingNums = [];
        continue;
      }
      if (op === 'ET') {
        if (block.trim()) chunks.push(block.replace(/[ \t]+$/g, ''));
        block = '';
        inText = false;
        pendingStrs = [];
        pendingNums = [];
        continue;
      }
      if (!inText) {
        pendingStrs = [];
        pendingNums = [];
        lastName = null;
        continue;
      }
      if (op === 'Tf') {
        currentFont = lastName;
      } else if (TEXT_SHOW_OPS.has(op)) {
        stats.textOps++;
        // TJ arrays interleave strings with spacing adjustments; large negative
        // adjustments are word gaps. Tj/TJ/quote ops share the decode path.
        let strIdx = 0;
        let numIdx = 0;
        for (const strTok of pendingStrs) {
          if (suppressDepth > 0) {
            strIdx++;
            continue;
          }
          // Word-gap heuristic for TJ arrays: adjustments ≤ −250 (per mille of
          // em) preceding this string indicate an intentional space.
          if (op === 'TJ' && strIdx > 0) {
            const adjustment = pendingNums[numIdx];
            if (typeof adjustment === 'number' && adjustment <= -250 && block.length && !block.endsWith(' ') && !block.endsWith('\n')) {
              block += ' ';
            }
            numIdx++;
          }
          block += decodeWithFont(strTok);
          strIdx++;
        }
        if (op === "'" || op === '"') {
          // single/double quote ops include an implicit line feed
          if (!block.endsWith('\n')) block += '\n';
        }
      } else if (op === 'Td' || op === 'TD') {
        const dy = pendingNums.length >= 2 ? pendingNums[pendingNums.length - 1]! : 0;
        if (dy !== 0 && block.length && !block.endsWith('\n')) block += '\n';
      } else if (op === 'T*') {
        if (block.length && !block.endsWith('\n')) block += '\n';
      }
      pendingStrs = [];
      pendingNums = [];
      if (op !== 'Tf') lastName = null;
    }
    if (block.trim()) chunks.push(block);
  }

  const text = chunks
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();

  const partial =
    failures > 0 ||
    text.length === 0 ||
    (sawCidEvidence && stats.unmappedGlyphs > 0) ||
    (stats.textOps > 0 && stats.unmappedGlyphs > stats.textOps);

  return { text, partial, stats, ...(limitExceeded ? { limitExceeded: true } : {}) };
}
