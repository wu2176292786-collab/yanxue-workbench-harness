/**
 * 表格读写（不引入 xlsx 库）：
 * - 读：解出 workbook / sharedStrings / 每一张工作表，只取单元格里保存的值。
 *   公式不执行——只读表里缓存的结果，并标出哪些格子是公式；超链接、宏、批注一律忽略。
 * - 写：最小的 SpreadsheetML（内联字符串），用于导入模板。
 * - CSV：RFC 4180 风格的引号规则；UTF-8 / UTF-16 / GBK 都能读，逗号、分号、制表符分隔都能认。
 */
import JSZip from 'jszip';
import { extractZipEntry, listZipEntries, ZipError } from '../extract/zip.ts';
import { HttpError } from '../errors.ts';

export interface SheetRow {
  /** Excel 行号，从 1 开始。 */
  rowNo: number;
  cells: string[];
  /** 是公式的列（下标）。 */
  formulas: number[];
  /** 按数字录入的列（下标）。银行账号、税号、座机只有按文本存才保得住，校验时据此提醒。 */
  numeric?: number[];
  /** 值是错误值（#N/A、#VALUE! 等）的列（下标）。 */
  errors?: number[];
}
export interface Sheet {
  sheetName: string | null;
  rows: SheetRow[];
  /** CSV 实际用的分隔符和编码（xlsx 没有这两个）。 */
  delimiter?: ',' | ';' | '\t';
  encoding?: 'utf-8' | 'utf-16' | 'gbk';
}

const decodeXml = (s: string) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
  .replace(/&amp;/g, '&');

/** <si> / <is> 里所有 <t> 的文字（富文本分段拼起来），不含注音 <rPh>。 */
const textOf = (xml: string) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map((m) => decodeXml(m[1] ?? '')).join('');

const colIndex = (ref: string): number => {
  const letters = /^([A-Z]+)/.exec(ref)?.[1] ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

const badFile = (message: string): never => { throw new HttpError(400, 'invalid_import_file', message); };

const ZIP_MAGIC = 0x04034b50;
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const isZip = (buf: Buffer): boolean => buf.length >= 4 && buf.readUInt32LE(0) === ZIP_MAGIC;
const isOle = (buf: Buffer): boolean => buf.length >= 8 && buf.subarray(0, 8).equals(OLE_MAGIC);

/** 前 2KB 里九成以上是可打印字符就算文本（CSV 改名成 .xlsx 时用来点明原因）。 */
function looksLikeText(buf: Buffer): boolean {
  const text = buf.subarray(0, 2048).toString('utf8');
  if (!text) return false;
  let printable = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 || ch === '\r' || ch === '\n' || ch === '\t') printable += 1;
  }
  return printable / text.length >= 0.9;
}

/** 不是 zip 时按文件头说清楚到底是什么，别让用户去猜「可能已损坏」。 */
function notXlsxReason(buf: Buffer): string | null {
  if (isZip(buf)) return null;
  if (isOle(buf)) {
    const encrypted = buf.includes(Buffer.from('EncryptedPackage', 'utf16le')) || buf.includes(Buffer.from('EncryptedPackage', 'latin1'));
    return encrypted
      ? '这个文件加密了（打开时需要密码）。请在 Excel 里去掉密码后另存为 .xlsx 再上传。'
      : '这是旧版 .xls 文件，只是把扩展名改成了 .xlsx。请在 Excel 里「另存为 → Excel 工作簿（.xlsx）」后再上传。';
  }
  if (looksLikeText(buf)) return '这看起来是一个 CSV 文本文件，只是把扩展名改成了 .xlsx。请把扩展名改回 .csv 再上传。';
  return null;
}

/** 一张工作表的 XML → 行。数字单元格、公式、错误值分别标出来。 */
function parseSheetXml(xml: string, shared: string[]): SheetRow[] {
  const rows: SheetRow[] = [];
  let lastRow = 0;
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNo = Number(/\br="(\d+)"/.exec(rm[1] ?? '')?.[1] ?? lastRow + 1);
    lastRow = rowNo;
    const cells: string[] = [];
    const formulas: number[] = [];
    const numeric: number[] = [];
    const errors: number[] = [];
    let lastCol = -1;
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1] ?? '';
      const inner = cm[2] ?? '';
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const col = ref ? colIndex(ref) : lastCol + 1;
      lastCol = col;
      if (col < 0 || col > 200) continue;
      const type = /\bt="([^"]*)"/.exec(attrs)?.[1] ?? 'n';
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let value = '';
      if (type === 's') value = v !== undefined ? shared[Number(v)] ?? '' : '';
      else if (type === 'inlineStr') value = textOf(/<is>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? '');
      else if (type === 'b') value = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : '';
      else if (type === 'e') errors.push(col);
      else if (type === 'str') value = v !== undefined ? decodeXml(v) : '';
      else {
        value = v !== undefined ? decodeXml(v) : '';
        if (value !== '') numeric.push(col);
      }
      if (/<f\b/.test(inner)) formulas.push(col);
      while (cells.length < col) cells.push('');
      cells[col] = value;
    }
    rows.push({ rowNo, cells, formulas, numeric, errors });
    if (rows.length > 100_000) break;
  }
  return rows;
}

/** 读出工作簿里的每一张工作表（按工作簿里的顺序）。 */
export function readXlsxAll(buf: Buffer): Sheet[] {
  const reason = notXlsxReason(buf);
  if (reason) return badFile(reason);
  let entryNames: string[];
  try { entryNames = listZipEntries(buf).map((e) => e.name); } catch (error) {
    return badFile(error instanceof ZipError ? '这个文件不完整或已损坏（可能是下载、传输中断，或者还没保存完）。请重新从原位置复制一份再上传。' : '读取 Excel 文件失败');
  }
  const read = (name: string): string | null => {
    try { return extractZipEntry(buf, name)?.toString('utf8') ?? null; } catch { return badFile('Excel 文件里有无法读取的部分，请另存为标准 .xlsx 再上传'); }
  };
  const workbook = read('xl/workbook.xml');
  if (!workbook) {
    if (entryNames.some((n) => n.startsWith('word/'))) return badFile('这是 Word 文档（.docx），不是 Excel 表格。请上传 .xlsx 或 .csv 文件。');
    if (entryNames.some((n) => n.startsWith('ppt/'))) return badFile('这是 PPT 演示文稿（.pptx），不是 Excel 表格。请上传 .xlsx 或 .csv 文件。');
    return badFile('这是一个压缩包，但里面没有 Excel 工作簿（xl/workbook.xml）。请确认上传的是 .xlsx 文件。');
  }
  const relTarget = new Map<string, string>();
  for (const m of (read('xl/_rels/workbook.xml.rels') ?? '').matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = m[1] ?? '';
    const id = /\bId="([^"]*)"/.exec(attrs)?.[1];
    const target = /\bTarget="([^"]*)"/.exec(attrs)?.[1];
    if (id && target) relTarget.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`);
  }
  const shared: string[] = [];
  const sst = read('xl/sharedStrings.xml');
  if (sst) for (const m of sst.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(textOf(m[1] ?? ''));
  const sheets: Sheet[] = [];
  for (const m of workbook.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const attrs = m[1] ?? '';
    const name = /\bname="([^"]*)"/.exec(attrs)?.[1];
    const rid = /\br:id="([^"]*)"/.exec(attrs)?.[1] ?? /\bid="([^"]*)"/.exec(attrs)?.[1];
    const path = (rid && relTarget.get(rid)) || 'xl/worksheets/sheet1.xml';
    if (!entryNames.includes(path)) {
      if (sheets.length === 0) return badFile('Excel 文件里找不到第一张工作表');
      continue;
    }
    sheets.push({ sheetName: name ? decodeXml(name) : null, rows: parseSheetXml(read(path)!, shared) });
  }
  if (sheets.length === 0) return badFile('这个 Excel 文件里没有工作表');
  return sheets;
}

/** 第一张工作表（模板下载等只需要第一张的地方用）。 */
export function readXlsx(buf: Buffer): Sheet {
  return readXlsxAll(buf)[0]!;
}

/** 表头行里哪种分隔符出现得最多就用哪种（引号里的不算）。 */
function detectDelimiter(text: string): ',' | ';' | '\t' {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\r' || ch === '\n')) { if (counts[','] + counts[';'] + counts['\t'] > 0) break; }
    else if (!quoted && (ch === ',' || ch === ';' || ch === '\t')) counts[ch] += 1;
  }
  if (counts[';'] > counts[','] && counts[';'] >= counts['\t']) return ';';
  if (counts['\t'] > counts[','] && counts['\t'] > counts[';']) return '\t';
  return ',';
}

export function readCsv(buf: Buffer): Sheet {
  if (isZip(buf)) return badFile('这看起来是一个 Excel 文件（.xlsx），只是把扩展名改成了 .csv。请把扩展名改回 .xlsx 再上传。');
  let text: string;
  let encoding: NonNullable<Sheet['encoding']> = 'utf-8';
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) { text = new TextDecoder('utf-16le').decode(buf.subarray(2)); encoding = 'utf-16'; }
  else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) { text = new TextDecoder('utf-16be').decode(buf.subarray(2)); encoding = 'utf-16'; }
  else if (buf.length >= 4 && buf[1] === 0 && buf[3] === 0) { text = new TextDecoder('utf-16le').decode(buf); encoding = 'utf-16'; }
  else {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch {
      try { text = new TextDecoder('gb18030', { fatal: true }).decode(buf); encoding = 'gbk'; } catch {
        return badFile('这个 CSV 文件既不是 UTF-8 也不是 GBK 编码，读不出来。请在 Excel 里「另存为 → CSV UTF-8（逗号分隔）」，或者直接上传 .xlsx 文件。');
      }
    }
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const delimiter = detectDelimiter(text);
  const rows: SheetRow[] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let rowNo = 1;
  const endRow = () => { row.push(cell); rows.push({ rowNo, cells: row, formulas: [] }); row = []; cell = ''; rowNo += 1; };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\r') { if (text[i + 1] === '\n') i += 1; endRow(); }
    else if (ch === '\n') endRow();
    else cell += ch;
  }
  if (cell !== '' || row.length) endRow();
  return { sheetName: null, rows, delimiter, encoding };
}

/** Excel 日期序列号（1900 系统）→ YYYY-MM-DD；不像日期时返回 null。 */
export function excelSerialDate(text: string): string | null {
  if (!/^\d{5}(\.\d+)?$/.test(text)) return null;
  const serial = Math.floor(Number(text));
  if (serial < 20000 || serial > 80000) return null;
  return new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000).toISOString().slice(0, 10);
}

// ── 写 ──────────────────────────────────────────────────

const esc = (text: string) => text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]!).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const columnName = (index: number) => (index < 26 ? String.fromCharCode(65 + index) : `${String.fromCharCode(64 + Math.floor(index / 26))}${String.fromCharCode(65 + (index % 26))}`);

/** 最小的单表 .xlsx：全部是文字单元格；boldRows 里的行加粗。 */
export async function writeXlsx(sheetName: string, rows: string[][], widths: number[], boldRows: Set<number>): Promise<Buffer> {
  const body = rows.map((cells, r) => `<row r="${r + 1}">${cells.map((cell, c) => (cell === '' ? '' : `<c r="${columnName(c)}${r + 1}"${boldRows.has(r) ? ' s="1"' : ''} t="inlineStr"><is><t xml:space="preserve">${esc(cell)}</t></is></c>`)).join('')}</row>`).join('');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  zip.file('xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="宋体"/></font><font><b/><sz val="11"/><name val="宋体"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData></worksheet>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export function csvLine(cells: string[]): string {
  return cells.map((cell) => (/[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(',');
}
