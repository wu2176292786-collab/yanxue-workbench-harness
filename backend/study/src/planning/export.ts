/**
 * 策划成果导出：方案 Word / Markdown、预算 Excel、打包 ZIP。全部由当前策划数据确定性生成，
 * 不调用模型，不补写任何内容——没写的模块如实写「尚未撰写」，过期的模块标出来。
 *
 * Markdown → Word 的分段与表格解析改编自同事的 YanxueAgent（lib/export/exporter.ts，已获授权），
 * 这里改成中文印刷惯例的字体（正文宋体、标题黑体），并保留行内加粗。
 * Excel 不引入 xlsx 库（npm 上的版本已停更），用 JSZip 直接写最小的 SpreadsheetML。
 */
import * as docxLib from 'docx';
import JSZip from 'jszip';
import { budgetCsv, computeBudget, quantityText, yuan } from './budget.ts';
import { CATEGORY_LABEL, PRICE_SOURCE_LABEL, PROPOSAL_MODULES, REQUIREMENT_FIELDS, type PlanningDoc } from './model.ts';
import { datesText, sectionFacts } from './facts.ts';
import type { QualityReport } from './quality.ts';

// docx 8.5 的类型声明里用了不带扩展名的相对导出，NodeNext 解析不到具体成员（运行时正常）。
// 所以这里按无类型使用，文档结构由 test/planning-export.test.mjs 解包校验。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Block = any;
const {
  AlignmentType, BorderStyle, Document, Footer, HeadingLevel, Packer, PageBreak, PageNumber, Paragraph,
  ShadingType, Table, TableCell, TableRow, TextRun, WidthType,
} = docxLib as Block;

export const BODY_FONT = { ascii: 'Times New Roman', hAnsi: 'Times New Roman', eastAsia: '宋体' };
export const HEAD_FONT = { ascii: 'Arial', hAnsi: 'Arial', eastAsia: '黑体' };

export interface ExportMeta { projectName: string; generatedAt: number; quality?: QualityReport }

/** 下载不会替代交付确认。即便方案正文已齐全，仍按当前版本的检查与确认状态标注。 */
export function exportDraftReason(doc: PlanningDoc, quality: QualityReport | undefined): string {
  if (!quality || quality.checkedRevision !== doc.revision) return '当前版本尚未检查';
  if (!quality.hardPass) return '系统检查未通过';
  const delivery = doc.confirmations.delivery;
  return !delivery || delivery.stale ? '尚未确认交付' : '';
}

const day = (at: number) => new Date(at + 8 * 3_600_000).toISOString().slice(0, 10);
const req = (doc: PlanningDoc, key: string): string | null => {
  const value = doc.requirements[key]?.value ?? null;
  if (value === null) return null;
  const spec = REQUIREMENT_FIELDS[key];
  return spec?.type === 'enum' ? spec.options!.find((o) => o.value === value)?.label ?? String(value) : String(value);
};

/** 方案的整体状态：导出件的封面和说明里如实写出来。 */
export function proposalStatus(doc: PlanningDoc): { written: number; missing: string[]; stale: string[]; draft: boolean } {
  const missing = PROPOSAL_MODULES.filter((m) => !doc.proposal[m.key]).map((m) => m.title);
  const stale = PROPOSAL_MODULES.filter((m) => doc.proposal[m.key]?.stale).map((m) => m.title);
  return { written: PROPOSAL_MODULES.length - missing.length, missing, stale, draft: missing.length > 0 || stale.length > 0 };
}

/** 每个模块以自己的二级标题开头；正文里如果已经带了同名标题就不重复加。 */
function sectionMarkdown(title: string, narrative: string | undefined, facts: string | null = null): string {
  if (!narrative) return `## ${title}\n\n（本模块尚未撰写）`;
  // 事实块（程序从策划数据生成）在前，模型或用户写的叙述在后。
  const content = facts ? `${facts}\n\n${narrative}` : narrative;
  const bare = title.replace(/^[一二三四五六七八九十]+、/, '');
  const first = narrative.split('\n', 1)[0] ?? '';
  if (/^#{1,2}\s/.test(first) && first.includes(bare)) {
    const rest = narrative.slice(first.length).replace(/^\n+/, '');
    return `## ${first.replace(/^#{1,2}\s/, '')}\n\n${facts ? `${facts}\n\n` : ''}${rest}`;
  }
  return `## ${title}\n\n${content}`;
}

export function proposalMarkdown(doc: PlanningDoc, meta: ExportMeta): string {
  const status = proposalStatus(doc);
  const reason = exportDraftReason(doc, meta.quality);
  const head = [`# ${meta.projectName} 研学方案`, '', `> 依据策划数据第 ${doc.revision} 版 · 导出于 ${day(meta.generatedAt)}${reason ? ` · 草案 · ${reason}` : ''}`];
  if (status.missing.length) head.push(`> 尚未撰写：${status.missing.join('、')}`);
  if (status.stale.length) head.push(`> 已过期待核对：${status.stale.join('、')}`);
  return `${[...head, '', ...PROPOSAL_MODULES.map((m) => `${sectionMarkdown(m.title, doc.proposal[m.key]?.content, sectionFacts(doc, m.key))}${doc.proposal[m.key]?.stale ? '\n\n> 【已过期】本模块依据的数据已修改，内容需要核对。' : ''}`)].join('\n\n').replace(/\n{3,}/g, '\n\n')}\n`;
}

// ── Markdown → Word ─────────────────────────────────────────────

/** 行内 **加粗** 拆成多个 run；其余 Markdown 记号（`、*）去掉。 */
function runs(text: string, base: { size: number; color?: string; bold?: boolean; italics?: boolean; font?: typeof BODY_FONT }): Block[] {
  const font = base.font ?? BODY_FONT;
  return text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((part) => {
    const bold = part.startsWith('**') && part.endsWith('**');
    return new TextRun({ text: (bold ? part.slice(2, -2) : part).replace(/`/g, ''), bold: bold || base.bold, italics: base.italics, size: base.size, color: base.color, font });
  });
}

const CELL_BORDER = { style: BorderStyle.SINGLE, size: 4, color: '7F8FA6' };

function tableFrom(lines: string[]): Block | null {
  const rows = lines.map((l) => l.trim()).filter((l) => l.startsWith('|') && !/^\|[\s:|-]+\|?$/.test(l))
    .map((l) => l.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()));
  const columns = Math.max(0, ...rows.map((r) => r.length));
  if (columns === 0) return null;
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map((cells, r) => new TableRow({
      tableHeader: r === 0,
      children: Array.from({ length: columns }, (_, c) => new TableCell({
        shading: r === 0 ? { fill: 'E6EDF7', type: ShadingType.CLEAR, color: 'auto' } : undefined,
        borders: { top: CELL_BORDER, bottom: CELL_BORDER, left: CELL_BORDER, right: CELL_BORDER },
        children: [new Paragraph({ spacing: { before: 60, after: 60 }, children: runs(cells[c] ?? '', { size: 21, bold: r === 0 }) })],
      })),
    })),
  });
}

export function markdownToDocx(md: string): Block[] {
  const out: Block[] = [];
  const lines = md.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trimEnd();
    const trimmed = line.trim();
    if (trimmed.startsWith('|')) {
      const block: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('|')) { block.push(lines[i]!); i += 1; }
      i -= 1;
      const table = tableFrom(block);
      if (table) { out.push(table); out.push(new Paragraph({ text: '', spacing: { after: 120 } })); }
    } else if (trimmed === '---') out.push(new Paragraph({ children: [new PageBreak()] }));
    else if (line.startsWith('# ')) out.push(new Paragraph({ heading: HeadingLevel.HEADING_1, alignment: AlignmentType.CENTER, spacing: { before: 240, after: 200 }, children: runs(line.slice(2), { size: 36, bold: true, color: '000000', font: HEAD_FONT }) }));
    else if (line.startsWith('## ')) out.push(new Paragraph({ heading: HeadingLevel.HEADING_2, spacing: { before: 320, after: 160 }, children: runs(line.slice(3), { size: 30, bold: true, color: '000000', font: HEAD_FONT }) }));
    else if (line.startsWith('### ')) out.push(new Paragraph({ heading: HeadingLevel.HEADING_3, spacing: { before: 220, after: 100 }, children: runs(line.slice(4), { size: 26, bold: true, color: '000000', font: HEAD_FONT }) }));
    else if (/^#{4,6}\s/.test(line)) out.push(new Paragraph({ spacing: { before: 160, after: 80 }, children: runs(line.replace(/^#+\s/, ''), { size: 24, bold: true, font: HEAD_FONT }) }));
    else if (/^[-*]\s+/.test(trimmed)) out.push(new Paragraph({ bullet: { level: line.startsWith('  ') ? 1 : 0 }, spacing: { before: 40, after: 40 }, children: runs(trimmed.replace(/^[-*]\s+/, ''), { size: 24 }) }));
    else if (/^\d+[.、)]\s*/.test(trimmed)) out.push(new Paragraph({ spacing: { before: 40, after: 40 }, indent: { left: 420 }, children: runs(trimmed, { size: 24 }) }));
    else if (trimmed.startsWith('>')) out.push(new Paragraph({ spacing: { before: 80, after: 80 }, indent: { left: 360 }, border: { left: { color: '7F8FA6', space: 8, style: BorderStyle.SINGLE, size: 12 } }, children: runs(trimmed.replace(/^>\s*/, ''), { size: 22, color: '4A5B70' }) }));
    else if (trimmed.length > 0 && !trimmed.startsWith('```')) out.push(new Paragraph({ spacing: { before: 60, after: 100, line: 400 }, indent: { firstLine: 480 }, children: runs(trimmed, { size: 24 }) }));
  }
  return out;
}

export async function proposalDocx(doc: PlanningDoc, meta: ExportMeta): Promise<Buffer> {
  const status = proposalStatus(doc);
  const center = (text: string, size: number, opts: { bold?: boolean; color?: string; after?: number; before?: number; head?: boolean } = {}) => new Paragraph({
    alignment: AlignmentType.CENTER, spacing: { before: opts.before ?? 0, after: opts.after ?? 160 },
    children: [new TextRun({ text, size, bold: opts.bold, color: opts.color, font: opts.head ? HEAD_FONT : BODY_FONT })],
  });
  const dates = datesText(doc);
  const facts = [
    ['学校', req(doc, 'school')], ['年级', req(doc, 'grade')], ['课程主题', req(doc, 'theme')], ['活动日期', dates], ['目的地', req(doc, 'destination')],
    ['参加人数', req(doc, 'students') ? `学生 ${req(doc, 'students')} 人${req(doc, 'teachers') ? `，带队教师 ${req(doc, 'teachers')} 人` : ''}` : null],
  ].filter((row): row is [string, string] => row[1] !== null);
  const cover: Block[] = [
    center(meta.projectName, 52, { bold: true, before: 2600, after: 360, head: true }),
    center('研学方案', 40, { bold: true, after: 1400, head: true }),
    ...facts.map(([label, value]) => center(`${label}：${value}`, 26, { after: 140 })),
    center(`依据策划数据第 ${doc.revision} 版 · ${day(meta.generatedAt)}`, 22, { color: '5B6B7F', before: 1200 }),
  ];
  const reason = exportDraftReason(doc, meta.quality);
  if (reason) {
    cover.push(center(`草案 · 尚未定稿 · ${reason}`, 28, { bold: true, color: 'A8621A', before: 300, head: true }));
    if (status.missing.length) cover.push(center(`尚未撰写：${status.missing.join('、')}`, 20, { color: 'A8621A', after: 80 }));
    if (status.stale.length) cover.push(center(`已过期待核对：${status.stale.join('、')}`, 20, { color: 'A8621A', after: 80 }));
  }
  cover.push(new Paragraph({ children: [new PageBreak()] }));

  const body: Block[] = [];
  for (const module of PROPOSAL_MODULES) {
    const section = doc.proposal[module.key];
    body.push(...markdownToDocx(sectionMarkdown(module.title, section?.content, sectionFacts(doc, module.key))));
    if (section?.stale) body.push(new Paragraph({ spacing: { before: 80, after: 160 }, children: [new TextRun({ text: `【已过期】${section.staleReason ?? '依据的数据已修改'}，本模块内容需要核对。`, size: 22, bold: true, color: 'A8621A', font: BODY_FONT })] }));
  }
  const file = new Document({
    creator: '研学实践宝', title: `${meta.projectName} 研学方案`,
    styles: { default: { document: { run: { font: BODY_FONT, size: 24 } } } },
    sections: [{
      properties: { page: { margin: { top: 1440, bottom: 1440, left: 1588, right: 1588 } } },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT], size: 20, font: BODY_FONT })] })] }) },
      children: [...cover, ...body],
    }],
  });
  return Packer.toBuffer(file);
}

// ── Excel（最小 SpreadsheetML）──────────────────────────────────

const xml = (text: string) => text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]!).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
type Cell = string | { n: string } | null;
const columnName = (index: number) => (index < 26 ? String.fromCharCode(65 + index) : `${String.fromCharCode(64 + Math.floor(index / 26))}${String.fromCharCode(65 + (index % 26))}`);

function sheetXml(rows: Cell[][], widths: number[], boldRows: Set<number>): string {
  // 空行不输出 <row>（行号留空即可）：有的预览程序遇到空的 row 元素会丢掉后面的内容。
  const body = rows.map((cells, r) => (cells.every((cell) => cell === null || cell === '') ? '' : `<row r="${r + 1}">${cells.map((cell, c) => {
    if (cell === null || cell === '') return '';
    const ref = `${columnName(c)}${r + 1}`;
    const style = boldRows.has(r) ? (typeof cell === 'object' ? ' s="3"' : ' s="1"') : typeof cell === 'object' ? ' s="2"' : '';
    // 数字单元格直接写十进制文本（由整数分换算而来），不经过浮点；文字用内联字符串。
    return typeof cell === 'object' ? `<c r="${ref}"${style}><v>${cell.n}</v></c>` : `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xml(cell)}</t></is></c>`;
  }).join('')}</row>`)).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData></worksheet>`;
}

export async function budgetXlsx(doc: PlanningDoc, meta: ExportMeta): Promise<Buffer> {
  const summary = computeBudget(doc);
  const reason = exportDraftReason(doc, meta.quality);
  const num = (minor: number): Cell => ({ n: yuan(minor) });
  const rows: Cell[][] = [
    [`${meta.projectName} 成本预算表${reason ? `（草案 · ${reason}）` : ''}`],
    [[`策划版本 ${doc.revision}`, `导出日期 ${day(meta.generatedAt)}`, req(doc, 'school') ? `学校：${req(doc, 'school')}` : null, req(doc, 'students') ? `学生 ${req(doc, 'students')} 人` : null, req(doc, 'teachers') ? `教师 ${req(doc, 'teachers')} 人` : null].filter(Boolean).join('　')],
    [],
    ['序号', '类别', '成本项目', '数量', '单位', '单价（元）', '小计（元）', '价格来源', '报价有效期', '备注'],
  ];
  const header = rows.length - 1;
  doc.budgetItems.forEach((item, index) => {
    const sub = summary.subtotals[item.itemId];
    rows.push([
      { n: String(index + 1) }, CATEGORY_LABEL[item.category], item.name, { n: quantityText(item.quantityMilli) }, item.unit,
      item.unitPriceMinor === null ? '未核算' : num(item.unitPriceMinor), sub === null || sub === undefined ? '未核算' : num(sub),
      PRICE_SOURCE_LABEL[item.priceSource], item.validUntil, item.note,
    ]);
  });
  rows.push([]);
  const totals = rows.length;
  rows.push([null, null, summary.complete ? '成本合计' : '已核算成本合计（不含未核算项）', null, null, null, num(summary.costMinor)]);
  if (!summary.complete) rows.push([null, null, '未核算成本项', { n: String(summary.unpricedCount) }, '项']);
  rows.push([null, null, '项目预算', null, null, null, summary.budgetMinor === null ? `未能计算（缺：${summary.missing.join('、')}）` : num(summary.budgetMinor)]);
  if (summary.remainingMinor !== null) rows.push([null, null, summary.complete ? '剩余预算' : '暂时剩余（还有未核算项）', null, null, null, num(summary.remainingMinor)]);
  if (summary.costPerStudentMinor !== null) rows.push([null, null, '每名学生分摊成本', null, null, null, num(summary.costPerStudentMinor)]);
  rows.push([]);
  rows.push(['说明：本表是成本测算，不是对外报价；估算与参考价需要核实后才能用于签约。']);

  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="成本预算表" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  // 样式：0 默认；1 加粗；2 两位小数；3 加粗 + 两位小数。
  zip.file('xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="宋体"/></font><font><b/><sz val="11"/><name val="宋体"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="4" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  const bold = new Set([0, header]);
  for (let r = totals; r < rows.length - 2; r += 1) bold.add(r);
  // 数量列不套两位小数格式：序号和数量是普通数字。
  zip.file('xl/worksheets/sheet1.xml', sheetXml(rows, [6, 12, 34, 10, 8, 14, 16, 14, 14, 36], bold).replace(/<c r="([AD]\d+)" s="2">/g, '<c r="$1">').replace(/<c r="([AD]\d+)" s="3">/g, '<c r="$1" s="1">'));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ── 打包 ────────────────────────────────────────────────────────

const safeFile = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_').slice(0, 60) || '研学项目';

/** 当前数据能生成的文件都放进去，外加一份如实的说明（版本、检查结果、没包含什么）。 */
export async function bundleZip(doc: PlanningDoc, base: ExportMeta, quality: QualityReport): Promise<Buffer> {
  const meta = { ...base, quality };
  const reason = exportDraftReason(doc, quality);
  const suffix = reason ? '-草案' : '';
  const zip = new JSZip();
  const name = safeFile(meta.projectName);
  const status = proposalStatus(doc);
  const included: string[] = [];
  if (status.written > 0) {
    zip.file(`01_${name}_研学方案${suffix}.docx`, await proposalDocx(doc, meta));
    zip.file(`01_${name}_研学方案${suffix}.md`, proposalMarkdown(doc, meta));
    included.push(`研学方案（Word、Markdown）：已写 ${status.written}/${PROPOSAL_MODULES.length} 个模块${status.stale.length ? `，其中 ${status.stale.length} 个已过期` : ''}`);
  }
  if (doc.budgetItems.length > 0) {
    zip.file(`02_${name}_成本预算表${suffix}.xlsx`, await budgetXlsx(doc, meta));
    zip.file(`02_${name}_成本预算表${suffix}.csv`, budgetCsv(doc, meta.projectName, reason));
    included.push('成本预算表（Excel、CSV）');
  }
  const blockers = quality.issues.filter((i) => i.severity === 'blocker');
  const linked = doc.artifacts.filter((a) => a.url);
  const readme = [
    `${meta.projectName} — 策划成果包${reason ? `（草案 · ${reason}）` : ''}`,
    `依据策划数据第 ${doc.revision} 版，导出于 ${day(meta.generatedAt)}。`,
    '',
    '【包含的文件】', ...(included.length ? included.map((line) => `- ${line}`) : ['- （没有可导出的内容）']),
    '',
    '【没有包含】',
    '- 研学手册和其他在对话里生成的文件：它们保存在工作台实例里，这个压缩包取不到，请在策划工作台对应阶段逐个打开下载。',
    ...linked.map((a) => `  · ${a.title}（第 ${a.version} 版${a.stale ? '，已过期' : ''}）`),
    '- PPT：目前没有接入。',
    '',
    '【系统检查结果】',
    blockers.length ? `确定性检查未通过，还有 ${blockers.length} 个阻断问题，这份成果包是草案：` : '确定性检查（结构、日期、金额、安全前提）没有发现阻断问题。',
    ...blockers.map((i) => `- ${i.message}`),
    quality.gates.G2.status === 'not_run' ? '教学质量审查：没有执行。' : `教学质量审查：${quality.gates.G2.note}`,
    '',
    '成本预算表是成本测算，不是对外报价。',
  ];
  zip.file('00_说明.txt', `\uFEFF${readme.join('\r\n')}\r\n`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
