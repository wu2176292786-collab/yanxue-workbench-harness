/**
 * 交付文件模板注册表（M1）。
 *
 * 新增模板只改这张表：编码、名称、适用场景、版本、所需字段、是否需要名单、面向角色；
 * 渲染器在 ./delivery-render.ts 按编码取，生成记录在 ./delivery-files.ts 登记。
 *
 * 本迭代不接名单导入：needsRoster 为 true 的模板在无名单时输出空白可打印表格，
 * 不出现任何学生个人信息。
 */

/** 面向角色：parent 家长版（隐私白名单）、teacher 带队教师版、school 校方版。 */
export type DeliveryRole = 'parent' | 'teacher' | 'school';

export type DeliveryTemplateKind =
  | 'notice'
  | 'consent'
  | 'checklist'
  | 'packing-list'
  | 'pickup-notice'
  | 'contact-card'
  | 'teacher-routine'
  | 'flow-card'
  | 'rollcall';

export interface DeliveryTemplateSpec {
  code: string;
  name: string;
  /** 适用场景（给界面与记录看的一句话说明）。 */
  scenario: string;
  /** 模板版本：模板内容改动时递增，审计记录里带这个版本号。 */
  version: number;
  /** 所需需求字段键（对应 REQUIREMENT_FIELDS）；装配不到的走占位符。 */
  requiredFields: string[];
  /** 是否需要学生名单；本迭代一律空白可打印模板。 */
  needsRoster: boolean;
  role: DeliveryRole;
  kind: DeliveryTemplateKind;
  /** 渲染器标识：本批统一走 markdown → DOCX（delivery-render.ts）；后续接 PDF/印刷时在此区分。 */
  renderer: 'markdown-docx';
}

export const DELIVERY_TEMPLATES: DeliveryTemplateSpec[] = [
  {
    code: 'parent-notice', name: '家长告知书', scenario: '活动前发给家长，说明活动概况、行程安排与注意事项',
    version: 1, requiredFields: ['school', 'grade', 'theme', 'destination', 'startDate', 'endDate', 'students', 'teachers'],
    needsRoster: false, role: 'parent', kind: 'notice',
    renderer: 'markdown-docx',
  },
  {
    code: 'parent-consent', name: '家长同意书 / 活动回执', scenario: '家长签字确认同意参加并回执',
    version: 1, requiredFields: ['school', 'grade', 'theme', 'startDate', 'endDate', 'destination'],
    needsRoster: false, role: 'parent', kind: 'consent',
    renderer: 'markdown-docx',
  },
  {
    code: 'preparation-checklist', name: '行前准备清单', scenario: '出发前发给学生与家长的准备事项清单',
    version: 1, requiredFields: ['startDate', 'endDate', 'destination'],
    needsRoster: false, role: 'parent', kind: 'checklist',
    renderer: 'markdown-docx',
  },
  {
    code: 'student-packing-list', name: '学生携带物品清单', scenario: '学生对照整理随身物品的勾选清单',
    version: 1, requiredFields: [],
    needsRoster: false, role: 'parent', kind: 'packing-list',
    renderer: 'markdown-docx',
  },
  {
    code: 'pickup-notice', name: '集合与接送安排通知', scenario: '告知集合时间地点、交通方式与接送安排',
    version: 1, requiredFields: ['departure', 'destination', 'startDate', 'endDate'],
    needsRoster: false, role: 'parent', kind: 'pickup-notice',
    renderer: 'markdown-docx',
  },
  {
    code: 'emergency-card', name: '紧急联系卡', scenario: '随队携带的应急联系信息卡',
    version: 1, requiredFields: ['school', 'theme', 'destination', 'startDate', 'endDate', 'contact'],
    needsRoster: false, role: 'parent', kind: 'contact-card',
    renderer: 'markdown-docx',
  },
  {
    code: 'teacher-routine', name: '带队老师流程表', scenario: '带队教师行前、途中、返程流程对照',
    version: 1, requiredFields: ['startDate', 'endDate'],
    needsRoster: false, role: 'teacher', kind: 'teacher-routine',
    renderer: 'markdown-docx',
  },
  {
    code: 'emergency-flow-card', name: '应急处理流程卡', scenario: '现场突发事件处置流程对照卡',
    version: 1, requiredFields: [],
    needsRoster: false, role: 'teacher', kind: 'flow-card',
    renderer: 'markdown-docx',
  },
  {
    code: 'rollcall-sheet', name: '出发 / 到达 / 返程点名表', scenario: '无名单时的空白可打印点名表',
    version: 1, requiredFields: ['students'],
    needsRoster: true, role: 'teacher', kind: 'rollcall',
    renderer: 'markdown-docx',
  },
];

export const DELIVERY_TEMPLATE_BY_CODE = new Map(DELIVERY_TEMPLATES.map((t) => [t.code, t]));

export const ROLE_LABEL: Record<DeliveryRole, string> = {
  parent: '家长版', teacher: '带队教师版', school: '校方版',
};
