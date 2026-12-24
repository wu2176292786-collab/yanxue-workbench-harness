/**
 * 方案参考库（契约 §2.3）：文本提取、分段、全文检索。纯函数，不碰存储。
 *
 * 检索：中文按二元组、英文 / 数字按词；不调用任何模型或外部服务。
 * 分段定位：pdf 的提取器给不出页码，统一用「第 N 段」；docx / md / txt 也是「第 N 段」。
 */
import { extractDocxText } from '../extract/docx.ts';
import { extractPdfText } from '../extract/pdf.ts';

export const DOC_TYPES = ['proposal', 'course', 'handbook', 'budget', 'bid', 'review', 'other'] as const;
export type DocType = (typeof DOC_TYPES)[number];

export interface ReferenceDocument {
  documentId: string;
  title: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  docType: DocType | null;
  tags: string[];
  meta: { stage?: string; region?: string; days?: number; scale?: number; courseType?: string; version?: string };
  indexStatus: 'indexed' | 'unsupported' | 'failed';
  indexError: string | null;
  chunkCount: number;
  confirmed: boolean;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface ReferenceChunk { chunkId: string; locator: string; text: string }
export interface ChunkSet { documentId: string; chunks: ReferenceChunk[] }

export const INDEXABLE = new Set(['docx', 'pdf', 'md', 'txt']);
const CHUNK_CHARS = 600;

export function extOf(fileName: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(fileName);
  return m ? m[1]!.toLowerCase() : '';
}

/** 提取全文并切段。失败时返回原因（人话），不抛错。 */
export function extractChunks(fileType: string, data: Buffer): { status: 'indexed'; chunks: ReferenceChunk[] } | { status: 'unsupported' } | { status: 'failed'; error: string } {
  if (!INDEXABLE.has(fileType)) return { status: 'unsupported' };
  let paragraphs: string[];
  try {
    if (fileType === 'docx') {
      paragraphs = extractDocxText(data).split('\n');
    } else if (fileType === 'pdf') {
      const result = extractPdfText(data);
      paragraphs = result.text.split(/\n+/);
    } else {
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { return { status: 'failed', error: '这个文本文件不是 UTF-8 编码，没能建立索引；请另存为 UTF-8 后重新上传' }; }
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      paragraphs = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/);
    }
  } catch {
    return { status: 'failed', error: fileType === 'pdf' ? '没能读取这个 PDF 的文字' : '没能读取这个文件的文字，文件可能已损坏' };
  }
  const paras = paragraphs.map((p) => p.replace(/[ \t　]+/g, ' ').trim()).filter(Boolean);
  if (!paras.length) return { status: 'failed', error: fileType === 'pdf' ? '没能从这个 PDF 里读出文字（可能是扫描件或图片），暂时不能搜索' : '文件里没有可搜索的文字' };
  const chunks: ReferenceChunk[] = [];
  let buf: string[] = [];
  let first = 1;
  const flush = (last: number) => {
    if (!buf.length) return;
    chunks.push({ chunkId: `c${chunks.length + 1}`, locator: first === last ? `第 ${first} 段` : `第 ${first}–${last} 段`, text: buf.join('\n').slice(0, CHUNK_CHARS * 3) });
    buf = [];
  };
  paras.forEach((para, i) => {
    const n = i + 1;
    if (!buf.length) first = n;
    buf.push(para);
    if (buf.join('\n').length >= CHUNK_CHARS) flush(n);
  });
  flush(paras.length);
  return { status: 'indexed', chunks };
}

const CJK = /[㐀-鿿豈-﫿]/;

/** 检索词：中文连续段落切成二元组（单字保留单字），英文 / 数字按词（小写）。 */
export function terms(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/[㐀-鿿豈-﫿]+|[a-z0-9]+(?:[.\-][a-z0-9]+)*/g)) {
    const run = m[0];
    if (CJK.test(run[0]!)) {
      if (run.length === 1) out.add(run);
      for (let i = 0; i + 1 < run.length; i += 1) out.add(run.slice(i, i + 2));
    } else out.add(run);
  }
  return [...out];
}

const countOf = (haystack: string, needle: string) => {
  let n = 0;
  for (let i = haystack.indexOf(needle); i !== -1 && n < 50; i = haystack.indexOf(needle, i + needle.length)) n += 1;
  return n;
};

export interface SearchHit { documentId: string; title: string; version: string | null; chunkId: string; locator: string; snippet: string; score: number }

export function search(query: string, docs: { document: ReferenceDocument; chunks: ReferenceChunk[] }[], limit: number): SearchHit[] {
  const qTerms = terms(query);
  if (!qTerms.length) return [];
  const hits: SearchHit[] = [];
  for (const { document, chunks } of docs) {
    const title = document.title.toLowerCase();
    const titleBonus = qTerms.filter((t) => title.includes(t)).length / qTerms.length;
    for (const chunk of chunks) {
      const text = chunk.text.toLowerCase();
      let matched = 0;
      let freq = 0;
      let firstAt = -1;
      for (const term of qTerms) {
        const c = countOf(text, term);
        if (!c) continue;
        matched += 1;
        freq += Math.min(c, 5);
        const at = text.indexOf(term);
        if (firstAt === -1 || at < firstAt) firstAt = at;
      }
      if (!matched) continue;
      const coverage = matched / qTerms.length;
      // 覆盖率为主（问的词都出现了更相关），频次和标题命中为辅。
      const score = Math.round((coverage * 100 + Math.min(freq, 20) + titleBonus * 10) * 100) / 100;
      const start = Math.max(0, firstAt - 80);
      const raw = chunk.text.slice(start, start + 240).replace(/\n/g, ' ');
      hits.push({ documentId: document.documentId, title: document.title, version: document.meta.version ?? null, chunkId: chunk.chunkId, locator: chunk.locator, snippet: `${start > 0 ? '…' : ''}${raw}`.slice(0, 240), score });
    }
  }
  // 只保留覆盖了至少一半检索词的命中（检索词少于 3 个时至少命中 1 个）。
  const minCoverage = qTerms.length >= 3 ? 50 : 0;
  return hits.filter((h) => h.score >= minCoverage).sort((a, b) => b.score - a.score || a.documentId.localeCompare(b.documentId)).slice(0, limit);
}
