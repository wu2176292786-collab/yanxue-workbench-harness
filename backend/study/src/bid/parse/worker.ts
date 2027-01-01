/**
 * Parse worker thread entry (DESIGN §6). Never imports config or DB —
 * pure CPU work on the Uint8Array received via workerData.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { extractDocxText, DocxError, isWellFormedXml } from '../../extract/docx.ts';
import { extractPdfText } from '../../extract/pdf.ts';
import { ZipError, extractZipEntryData } from '../../extract/zip.ts';
import { extractXlsxText, XlsxError } from './xlsx.ts';
import { guardZip, ZipLimitError } from './zip-guard.ts';

export interface WorkerRequest {
  kind: 'pdf' | 'docx' | 'xlsx';
  bytes: Uint8Array;
}

export type WorkerResponse =
  | { ok: true; text: string; warnings: string[] }
  | { ok: false; code: 'corrupt_pdf' | 'encrypted_pdf' | 'limit' | 'invalid_doc' | 'unsupported' | 'error'; message: string };

function pdfStructure(buf: Buffer): 'ok' | 'corrupt' | 'encrypted' {
  if (!buf.subarray(0, 5).equals(Buffer.from('%PDF-', 'latin1'))) return 'corrupt';
  const raw = buf.toString('latin1');
  if (/\/Encrypt\b/.test(raw)) return 'encrypted';
  const tail = buf.subarray(Math.max(0, buf.length - 2048)).toString('latin1');
  if (!tail.includes('%%EOF')) return 'corrupt';
  const hasObj = /\bobj\b/.test(raw);
  const hasXref = /\bxref\b/.test(raw) || /\/Type\s*\/XRef\b/.test(raw) || /\/XRef\b/.test(raw);
  if (!hasObj || !hasXref) return 'corrupt';
  return 'ok';
}

export function runParse(kind: string, buf: Buffer): WorkerResponse {
  try {
    if (kind === 'pdf') {
      const structure = pdfStructure(buf);
      if (structure === 'corrupt') return { ok: false, code: 'corrupt_pdf', message: 'PDF 文件已损坏或不是有效的 PDF' };
      if (structure === 'encrypted') return { ok: false, code: 'encrypted_pdf', message: 'PDF 文件已加密，无法解析（请上传未加密的版本）' };
      const result = extractPdfText(buf);
      if (result.limitExceeded) {
        return { ok: false, code: 'limit', message: 'PDF 解压数据超出安全上限，无法解析' };
      }
      const warnings: string[] = [];
      if (result.partial) warnings.push('PDF 提取不完整，部分文字可能缺失');
      if (result.stats.unmappedGlyphs > 0) warnings.push(`PDF 有 ${result.stats.unmappedGlyphs} 个字形未能映射为文字`);
      return { ok: true, text: result.text, warnings };
    }
    if (kind === 'docx') {
      const entries = guardZip(buf);
      // Minimal OOXML structure check: word/document.xml must be a real <w:document>
      // element, otherwise a zip carrying arbitrary bytes would be accepted as ready.
      // Match the exact OPC entry name only and require it to be unique: the same
      // entry/bytes validated here are the ones handed to extraction below.
      const docEntries = entries.filter((e) => e.name === 'word/document.xml');
      if (docEntries.length === 0) return { ok: false, code: 'invalid_doc', message: 'DOCX 缺少 word/document.xml' };
      if (docEntries.length > 1) return { ok: false, code: 'invalid_doc', message: 'DOCX 含重复的 word/document.xml' };
      const docEntry = docEntries[0]!;
      const docXml = extractZipEntryData(buf, docEntry).toString('utf8');
      if (!/<(?:[A-Za-z_][\w.-]*:)?document(?:\s|>)/.test(docXml) || !/<\/(?:[A-Za-z_][\w.-]*:)?document[ \t\r\n]*>/.test(docXml) || !isWellFormedXml(docXml)) {
        return { ok: false, code: 'invalid_doc', message: 'DOCX 的 word/document.xml 不是有效的文档 XML' };
      }
      const text = extractDocxText(buf, docXml);
      if (text.trim() === '') return { ok: false, code: 'invalid_doc', message: 'DOCX 中未提取到可用文字' };
      return { ok: true, text, warnings: [] };
    }
    if (kind === 'xlsx') {
      guardZip(buf);
      const text = extractXlsxText(buf);
      if (text.trim() === '') return { ok: false, code: 'invalid_doc', message: 'XLSX 工作簿为空或没有可提取的数据' };
      return { ok: true, text, warnings: [] };
    }
    return { ok: false, code: 'unsupported', message: `不支持的解析类型：${kind}` };
  } catch (err) {
    if (err instanceof ZipLimitError) return { ok: false, code: 'limit', message: err.message };
    if (err instanceof DocxError || err instanceof XlsxError || err instanceof ZipError) {
      return { ok: false, code: 'invalid_doc', message: err.message };
    }
    return { ok: false, code: 'error', message: err instanceof Error ? err.message : String(err) };
  }
}

const parent = parentPort;
if (parent) {
  const data = workerData as WorkerRequest;
  let resp: WorkerResponse;
  try {
    const buf = Buffer.from(data.bytes);
    resp = runParse(data.kind, buf);
  } catch (err) {
    resp = { ok: false, code: 'error', message: `worker 输入无效：${(err as Error).message}` };
  }
  parent.postMessage(resp);
}
