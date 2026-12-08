/**
 * 表格读写（不引入 xlsx 库）：
 * - 读：用已有的 zip 读取器解出 workbook / sharedStrings / 第一张工作表，只取单元格里保存的值。
 *   公式不执行——只读表里缓存的结果，并标出哪些格子是公式；超链接、宏、批注一律忽略。
 * - 写：最小的 SpreadsheetML（内联字符串），用于导入模板。
 * - CSV：RFC 4180 风格的引号规则；只接受 UTF-8 / UTF-8 BOM。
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
}
export interface Sheet { sheetName: string | null; rows: SheetRow[] }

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

export function readXlsx(buf: Buffer): Sheet {
  let entryNames: string[];
  try { entryNames = listZipEntries(buf).map((e) => e.name); } catch (error) {
    return badFile(error instanceof ZipError ? '这个文件不是有效的 Excel（.xlsx）文件，可能已损坏，或者是旧版 .xls——请另存为 .xlsx 再上传' : '读取 Excel 文件失败');
  }
  const read = (name: string): string | null => {
    try { return extractZipEntry(buf, name)?.toString('utf8') ?? null; } catch { return badFile('Excel 文件里有无法读取的部分，请另存为标准 .xlsx 再上传'); }
  };
  const workbook = read('xl/workbook.xml');
  if (!workbook) return badFile('这个文件不是有效的 Excel（.xlsx）文件');
  const firstSheet = /<sheet\b([^>]*)\/?>/.exec(workbook)?.[1] ?? '';
  const sheetName = /\bname="([^"]*)"/.exec(firstSheet)?.[1];
  const rid = /\br:id="([^"]*)"/.exec(firstSheet)?.[1] ?? /\bid="([^"]*)"/.exec(firstSheet)?.[1];
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const rels = read('xl/_rels/workbook.xml.rels');
  if (rels && rid) {
    for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      const attrs = m[1] ?? '';
      if (/\bId="([^"]*)"/.exec(attrs)?.[1] !== rid) continue;
      const target = /\bTarget="([^"]*)"/.exec(attrs)?.[1];
      if (target) sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    }
  }
  if (!entryNames.includes(sheetPath)) return badFile('Excel 文件里找不到第一张工作表');
  const shared: string[] = [];
  const sst = read('xl/sharedStrings.xml');
  if (sst) for (const m of sst.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(textOf(m[1] ?? ''));
  const sheetXml = read(sheetPath)!;
  const rows: SheetRow[] = [];
  let lastRow = 0;
  for (const rm of sheetXml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNo = Number(/\br="(\d+)"/.exec(rm[1] ?? '')?.[1] ?? lastRow + 1);
    lastRow = rowNo;
    const cells: string[] = [];
    const formulas: number[] = [];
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
      else if (type === 'e') value = '';
      else value = v !== undefined ? decodeXml(v) : '';
      if (/<f\b/.test(inner)) formulas.push(col);
      while (cells.length < col) cells.push('');
      cells[col] = value;
    }
    rows.push({ rowNo, cells, formulas });
    if (rows.length > 100_000) break;
  }
  return { sheetName: sheetName ? decodeXml(sheetName) : null, rows };
}

export function readCsv(buf: Buffer): Sheet {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return badFile('这个 CSV 文件不是 UTF-8 编码（可能是 Excel 默认的 GBK）。请在 Excel 里「另存为 → CSV UTF-8（逗号分隔）」，或者直接上传 .xlsx 文件');
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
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
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\r') { if (text[i + 1] === '\n') i += 1; endRow(); }
    else if (ch === '\n') endRow();
    else cell += ch;
  }
  if (cell !== '' || row.length) endRow();
  return { sheetName: null, rows };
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
