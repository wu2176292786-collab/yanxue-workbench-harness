/**
 * 交付文件 DOCX 渲染（M1）。
 *
 * 复用 export.ts 的 markdownToDocx 与中文字体（正文宋体、标题黑体）、页眉页脚页码；
 * 每个模板一个纯函数：视角字段 + 元信息 → docx Buffer。表格类模板在无名单时输出
 * 固定表头 + 空白行的可打印表格，不含任何学生个人信息。
 * 不新增渲染依赖：docx 8.5.0 + jszip 3.10.1 与现有导出共用。
 */
import * as docxLib from 'docx';
import JSZip from 'jszip';
import { BODY_FONT, markdownToDocx } from './export.ts';
import { assembleDelivery, fieldText } from './delivery-fields.ts';
import { filterForRole, type AudienceView } from './delivery-audience.ts';
import type { DeliveryTemplateSpec } from './delivery-templates.ts';
import type { PlanningDoc } from './model.ts';

// docx 8.5 的类型声明里用了不带扩展名的相对导出，NodeNext 解析不到具体成员（运行时正常）。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Block = any;
const { AlignmentType, Document, Footer, Packer, PageNumber, Paragraph, TextRun } = docxLib as Block;

export interface DeliveryRenderMeta {
  projectName: string;
  generatedAt: number;
  dataRevision: number;
}

const beijingDate = (at: number) => new Date(at + 8 * 3_600_000).toISOString().slice(0, 10);
const beijingDateCompact = (at: number) => beijingDate(at).replace(/-/g, '');

/** 文件系统不安全字符替换；与 export.ts 的 safeFile 口径一致。 */
export const safeFile = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_').trim().slice(0, 40) || '研学项目';

const FACT_ROWS: Record<string, string[]> = {
  'parent-notice': ['school', 'schoolStage', 'grade', 'theme', 'dates', 'destination', 'students', 'teachers'],
  'parent-consent': ['school', 'grade', 'theme', 'dates', 'destination'],
  'pickup-notice': ['departure', 'destination', 'dates', 'pickupPlace', 'pickupTime', 'returnTime', 'plateNo'],
  'emergency-card': ['school', 'theme', 'destination', 'dates', 'contact', 'emergencyPhone', 'insuranceNo', 'orgContact'],
  'teacher-routine': ['school', 'grade', 'theme', 'dates', 'destination', 'students', 'teachers'],
};

function factTable(view: AudienceView, keys: string[]): string {
  const rows = keys.map((key) => `| ${view.fields[key]?.label ?? key} | ${fieldText(view, key)} |`);
  return ['| 项目 | 内容 |', '| --- | --- |', ...rows].join('\n');
}

function itineraryTable(view: AudienceView): string {
  if (view.itinerary.length === 0) return '（行程尚未安排，待行程规划完成后补充）';
  const rows = view.itinerary.map((item) => `| 第 ${item.day} 天 ${item.startAt}–${item.endAt} | ${item.title} | ${item.location ?? '【待补充：地点】'} |`);
  return ['| 时间 | 环节 | 地点 |', '| --- | --- | --- |', ...rows].join('\n');
}

function rollcallTables(): string {
  const blankRows = Array.from({ length: 20 }, (_, i) => `| ${i + 1} |  |  |  |  |`);
  const table = ['| 序号 | 姓名 | 班级 | 签名 | 备注 |', '| --- | --- | --- | --- | --- |', ...blankRows].join('\n');
  return ['## 出发点名', table, '', '## 到达点名', table, '', '## 返程点名', table].join('\n\n');
}

/** 按模板编码拼装 Markdown 正文；缺失字段已在装配层换成占位符。 */
export function templateMarkdown(template: DeliveryTemplateSpec, view: AudienceView, meta: DeliveryRenderMeta): string {
  const title = `${meta.projectName} ${template.name}`;
  switch (template.code) {
    case 'parent-notice': return [
      `# ${title}`,
      '## 一、活动概况', factTable(view, FACT_ROWS[template.code]!),
      '## 二、行程安排', itineraryTable(view),
      '## 三、注意事项',
      '- 请按行前准备清单准备个人物品，活动期间听从带队教师安排，不擅自离队。',
      '- 【待法务确认：安全须知与双方责任条款】',
      '## 四、机构信息',
      `机构名称：${fieldText(view, 'orgName')}`,
      `机构联系方式：${fieldText(view, 'orgContact')}`,
      `发出日期：${beijingDate(meta.generatedAt)}`,
    ].join('\n\n');
    case 'parent-consent': return [
      `# ${title}（回执）`,
      '## 学生信息',
      '学生姓名：________________　班级：________________　家长联系电话：________________',
      '## 同意事项',
      `本人已阅读《${meta.projectName} 研学活动告知书》，已知悉活动安排与注意事项：`,
      '- □ 同意孩子参加本次研学活动',
      '- □ 不同意参加本次研学活动',
      '- 【待法务确认：同意条款、责任约定与退费规则】',
      '## 回执签署',
      '家长签名：________________　与学生关系：________________　签署日期：________________',
    ].join('\n\n');
    case 'preparation-checklist': return [
      `# ${title}`,
      '## 一、证件与财物',
      '- □ 学生证 / 身份证件（按校方要求准备）',
      '- □ 少量零花钱（按需）',
      '## 二、衣物与鞋帽',
      '- □ 换洗衣物、舒适运动鞋',
      '- □ 外套 / 雨具（按天气准备）',
      '## 三、生活用品',
      '- □ 水杯、洗漱用品、防晒用品',
      '- □ 个人常用药品（如有，交由带队教师保管）',
      '## 四、学习用品',
      '- □ 笔记本、笔',
      '## 五、其他',
      '- □ 其他：________________',
    ].join('\n\n');
    case 'student-packing-list': return [
      `# ${title}`,
      ['| 类别 | 物品 | 已备齐 | 备注 |', '| --- | --- | --- | --- |',
        '| 证件财物 | 学生证 / 身份证件、少量零花钱 | □ |  |',
        '| 衣物鞋帽 | 换洗衣物、舒适运动鞋、外套 | □ |  |',
        '| 生活用品 | 水杯、洗漱用品、雨具、防晒用品 | □ |  |',
        '| 学习用品 | 笔记本、笔 | □ |  |',
        '| 常备药品 | 个人常用药品（按需，交带队教师保管） | □ |  |',
        '| 其他 |  | □ |  |'].join('\n'),
    ].join('\n\n');
    case 'pickup-notice': return [
      `# ${title}`,
      factTable(view, FACT_ROWS[template.code]!),
      '## 接送说明',
      '- 请按集合时间提前到达集合地点，签到后统一乘车。',
      '- 返程抵达后，由家长在指定接回地点接回；未按时接回的学生由带队教师陪同等候。',
      `带队联系人：${fieldText(view, 'contact')}`,
      `联系电话：${fieldText(view, 'emergencyPhone')}`,
    ].join('\n\n');
    case 'emergency-card': return [
      `# ${title}`,
      factTable(view, FACT_ROWS[template.code]!),
      '## 应急处置要点',
      '- 现场第一联系人：带队教师（人员名单见带队老师流程表）。',
      '- 遇突发情况先报告带队教师，再按应急处理流程卡处置；必要时拨打 120 / 110 / 119。',
    ].join('\n\n');
    case 'teacher-routine': return [
      `# ${title}`,
      factTable(view, FACT_ROWS[template.code]!),
      '## 行前一天',
      '- 核对人员、行程、交通与住宿安排，确认应急联系方式畅通。',
      '## 出发当天',
      '- 提前到达集合地点，组织签到点名，清点人数后统一出发。',
      '## 活动期间',
      '- 按行程组织活动，按时清点人数，关注学生状态与特殊照护要求（如有）。',
      '## 返程',
      '- 集合点名，确认全员到齐后返程；抵达后交接给家长或校方。',
      '## 行程安排', itineraryTable(view),
      `## 特殊照护要求\n${fieldText(view, 'specialCare')}`,
    ].join('\n\n');
    case 'emergency-flow-card': return [
      `# ${title}`,
      '## 通用处置流程',
      '1. 发现情况：第一时间保护学生安全，避免二次伤害。',
      '2. 报告带队教师：说明地点、人员与简要情况。',
      `3. 联系应急联系人：${fieldText(view, 'emergencyPhone')}；必要时拨打 120 / 110 / 119。`,
      '4. 处置与记录：按预案处置，事后记录经过与处理结果。',
      '## 常见情形',
      '- 受伤：停止活动，做简单处置，视伤情就医并通知家长。',
      '- 走失：原地等候，分组寻找，同步报告应急联系人。',
      '- 天气变化：按行程预案调整室内外安排。',
      '- 【待法务确认：专项安全预案与保险理赔流程】',
    ].join('\n\n');
    case 'rollcall-sheet': return [
      `# ${title}`,
      `活动日期：${fieldText(view, 'dates')}　学生人数：${fieldText(view, 'students')}`,
      rollcallTables(),
    ].join('\n\n');
    default: return `# ${title}\n\n（模板尚未配置渲染内容）`;
  }
}

/** 渲染单个模板为 docx Buffer。 */
export async function renderDeliveryDocx(
  template: DeliveryTemplateSpec,
  view: AudienceView,
  meta: DeliveryRenderMeta,
): Promise<Buffer> {
  const body = markdownToDocx(templateMarkdown(template, view, meta));
  const file = new Document({
    creator: '研学实践宝', title: `${meta.projectName} ${template.name}`,
    styles: { default: { document: { run: { font: BODY_FONT, size: 24 } } } },
    sections: [{
      properties: { page: { margin: { top: 1440, bottom: 1440, left: 1588, right: 1588 } } },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [TextRunPageNumber()] })] }) },
      children: body,
    }],
  });
  return Packer.toBuffer(file);
}

function TextRunPageNumber(): Block {
  return new TextRun({ children: [PageNumber.CURRENT], size: 20, font: BODY_FONT });
}

/** 单份导出的文件名（含项目名、模板版本、日期、文件类型）。 */
export function deliveryFileName(template: DeliveryTemplateSpec, meta: DeliveryRenderMeta): string {
  return `${safeFile(meta.projectName)}_${safeFile(template.name)}_v${template.version}_${beijingDateCompact(meta.generatedAt)}_Word.docx`;
}

export interface PackEntry {
  fileName: string;
  templateCode: string;
  templateVersion: number;
  bytes: Buffer;
  placeholders: string[];
}

export interface PackBuildResult {
  zip: Buffer;
  entries: PackEntry[];
  readme: string;
}

/** 整包打包：按模板角色分别装配视角，逐份渲染后写入 ZIP，并附一份说明清单。 */
export async function buildDeliveryPack(doc: PlanningDoc, templates: DeliveryTemplateSpec[], meta: DeliveryRenderMeta): Promise<PackBuildResult> {
  const assembled = assembleDelivery(doc);
  const zip = new JSZip();
  const entries: PackEntry[] = [];
  const missingAll = new Set<string>();

  for (const template of templates) {
    const view = filterForRole(assembled, template.role);
    const bytes = await renderDeliveryDocx(template, view, meta);
    const fileName = deliveryFileName(template, meta);
    zip.file(fileName, bytes);
    entries.push({ fileName, templateCode: template.code, templateVersion: template.version, bytes, placeholders: view.missing });
    for (const label of view.missing) missingAll.add(label);
  }

  const readme = [
    `${meta.projectName} — 交付文件包`,
    `依据策划数据第 ${meta.dataRevision} 版，导出于 ${beijingDate(meta.generatedAt)}。`,
    '',
    '【包含文件】',
    ...entries.map((e) => `- ${e.fileName}`),
    '',
    '【占位与待补充】',
    missingAll.size ? `以下字段在策划数据里缺失，文件中以【待补充：…】标注：${[...missingAll].join('、')}` : '所有已装配字段均有数据。',
    '',
    '【隐私说明】',
    '- 家长版材料不含内部成本、供应商名称、毛利与教师内部备注。',
    '- 点名表等表格为空白可打印模板，不含学生个人信息；名单导入能力后续迭代再开放。',
    '- 告知书、同意书中的法律条款为占位，标注「待法务确认」，定稿前不得直接对外使用。',
  ].join('\r\n');
  zip.file('00_说明.txt', `﻿${readme}\r\n`);
  return { zip: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), entries, readme };
}
