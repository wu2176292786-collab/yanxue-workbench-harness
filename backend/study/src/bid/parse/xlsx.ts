/**
 * Minimal clean-room XLSX → text extractor (no third-party parser).
 * Each worksheet becomes `## 工作表：<名称>` followed by TSV rows.
 * Always called after `guardZip` (bounded inflation).
 */
import { extractZipEntryData, type ZipEntry } from '../../extract/zip.ts';
import { guardZip, ZipLimitError } from './zip-guard.ts';

export class XlsxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XlsxError';
  }
}

function decodeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => safeFromCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => safeFromCode(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function safeFromCode(code: number): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

function attr(tag: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name.replace(/[:.]/g, '\\$&')}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(tag);
  if (!m) return undefined;
  return decodeXml(m[1] ?? m[2] ?? '');
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const re = /<si\b[^>]*\/>|<si\b[^>]*>([\s\S]*?)<\/si>/g;
  for (const m of xml.matchAll(re)) {
    const inner = (m[1] ?? '').replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
    let text = '';
    for (const t of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) text += decodeXml(t[1] ?? '');
    out.push(text);
  }
  return out;
}

function colIndexFromRef(ref: string): number {
  const letters = /^([A-Za-z]+)/.exec(ref)?.[1]?.toUpperCase() ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function cleanCell(s: string): string {
  return s.replace(/[\t\r\n]+/g, ' ').trim();
}

function parseSheet(xml: string, shared: string[]): string {
  const lines: string[] = [];
  for (const rowMatch of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const body = rowMatch[1];
    if (!body) continue;
    const cells: string[] = [];
    let nextIdx = 0;
    for (const c of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1] ?? '';
      const inner = c[2] ?? '';
      const ref = attr(attrs, 'r');
      const idx = ref ? colIndexFromRef(ref) : nextIdx;
      if (idx < 0 || idx > 16383) throw new XlsxError('invalid cell reference');
      nextIdx = idx + 1;
      const type = attr(attrs, 't') ?? 'n';
      let value = '';
      if (type === 'inlineStr') {
        for (const t of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) value += decodeXml(t[1] ?? '');
      } else {
        const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        if (v !== undefined) {
          if (type === 's') value = shared[Number(v)] ?? '';
          else if (type === 'b') value = v.trim() === '1' ? 'TRUE' : 'FALSE';
          else value = decodeXml(v);
        }
      }
      value = cleanCell(value);
      while (cells.length < idx) cells.push('');
      cells[idx] = value;
    }
    while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
    if (cells.length > 0) lines.push(cells.join('\t'));
  }
  return lines.join('\n');
}

function resolveTarget(target: string): string {
  let t = target.replace(/\\/g, '/');
  if (t.startsWith('/')) t = t.slice(1);
  else if (!t.startsWith('xl/')) t = `xl/${t}`;
  const parts: string[] = [];
  for (const seg of t.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) throw new XlsxError('invalid relationship target');
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join('/');
}

export function extractXlsxText(buf: Buffer): string {
  const entries = guardZip(buf);
  const byName = new Map<string, ZipEntry>();
  for (const e of entries) byName.set(e.name.replace(/\\/g, '/'), e);
  const read = (name: string): string | null => {
    const e = byName.get(name);
    if (!e) return null;
    return extractZipEntryData(buf, e).toString('utf8');
  };
  const workbook = read('xl/workbook.xml');
  if (workbook === null) throw new XlsxError('missing xl/workbook.xml');
  const relsXml = read('xl/_rels/workbook.xml.rels') ?? '';
  const rels = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const tag = m[0];
    const id = attr(tag, 'Id');
    const target = attr(tag, 'Target');
    if (id && target) rels.set(id, target);
  }
  const shared = parseSharedStrings(read('xl/sharedStrings.xml') ?? '');
  const sections: string[] = [];
  let fallback = 1;
  for (const m of workbook.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const tag = m[0];
    const name = attr(tag, 'name') ?? `Sheet${fallback}`;
    const rid = attr(tag, 'r:id');
    const target = rid ? rels.get(rid) : undefined;
    let path: string | null = null;
    if (target) path = resolveTarget(target);
    else {
      path = `xl/worksheets/sheet${fallback}.xml`;
    }
    fallback += 1;
    if (!path.startsWith('xl/')) throw new XlsxError('invalid sheet target');
    const sheetXml = read(path);
    if (sheetXml === null) continue;
    const body = parseSheet(sheetXml, shared);
    if (body.trim() === '') continue;
    sections.push(`## 工作表：${name}\n${body}`);
  }
  if (sections.length === 0) {
    // No workbook sheets resolved: fall back to any worksheet parts present.
    const names = [...byName.keys()].filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort();
    for (const n of names) {
      const body = parseSheet(read(n) ?? '', shared);
      if (body.trim() === '') continue;
      const label = n.replace(/^xl\/worksheets\//, '').replace(/\.xml$/, '');
      sections.push(`## 工作表：${label}\n${body}`);
    }
  }
  if (sections.length === 0) throw new XlsxError('工作簿为空或没有可提取的数据');
  return sections.join('\n\n');
}

export { ZipLimitError };
