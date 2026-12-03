/**
 * Built-in template seeds — the template gallery that ships with the server.
 *
 * Vocabulary alignment: titles/themes/styles/material choices follow the shared
 * front-end style vocabulary (`app/src/data/designStyles.ts`). Each seed is a
 * proper generation recipe: materialId + compositionNotes + typed text slots.
 *
 * Seeds are server-owned and read-only through the API (DELETE answers 403).
 * Both stores upsert them idempotently during `init()`: a seed row is refreshed
 * when its source data changes, while a user row that happens to occupy a seed
 * id is left untouched (ids are server-allocated, so this is only defence in
 * depth against restored backups).
 */
import type { MaterialId } from '../materials.ts';
import { TEMPLATE_SCHEMA_VERSION, type TemplateRecord, type TemplateTextSlot } from './model.ts';

/** Fixed timestamp: seeds must be byte-identical across boots so upserts no-op. */
const SEED_TIMESTAMP = Date.UTC(2026, 0, 1, 0, 0, 0);

interface SeedSpec {
  id: string;
  title: string;
  materialId: MaterialId;
  theme: string;
  style: string;
  /** Additional composition constraints beyond the material's negative-space hint. */
  notes: string;
  slots: TemplateTextSlot[];
}

function slot(key: string, label: string, defaultText: string, maxChars: number): TemplateTextSlot {
  return { key, label, defaultText, maxChars };
}

const SEED_SPECS: SeedSpec[] = [
  {
    id: 'tpl_seed_naturalist',
    title: '山野课堂',
    materialId: 'poster',
    theme: '自然探索',
    style: '自然编辑插画',
    notes: '主视觉为山林与营地插画，标题放在上部留白，底部信息带承载机构与日期；整体色调取苔绿、米白与暖橙。',
    slots: [
      slot('title', '标题', '山野课堂', 18),
      slot('subtitle', '副标题', '把课堂搬进森林', 24),
      slot('org', '主办单位', '', 24),
      slot('date', '活动日期', '', 20),
    ],
  },
  {
    id: 'tpl_seed_oriental',
    title: '寻迹古韵',
    materialId: 'backdrop',
    theme: '传统文化',
    style: '现代东方',
    notes: '留白式东方构图，山水或纹样从两侧向中部收拢；中央上方留给活动主题，下部三分之一保持平静（有人物站位）。',
    slots: [
      slot('title', '活动主题', '寻迹古韵', 18),
      slot('subtitle', '副主题', '非遗文化研学之旅', 24),
      slot('org', '主办单位', '', 24),
    ],
  },
  {
    id: 'tpl_seed_swiss-tech',
    title: '26 科技研学',
    materialId: 'poster',
    theme: '科技研学',
    style: '瑞士平面',
    notes: '网格化排版，大面积纯色块与细线分割；标题左对齐置于上部网格，图像元素克制，避免满屏特效。',
    slots: [
      slot('title', '标题', '26 科技研学', 18),
      slot('subtitle', '副标题', '走进未来实验室', 24),
      slot('org', '主办单位', '', 24),
      slot('date', '活动日期', '', 20),
    ],
  },
  {
    id: 'tpl_seed_retro-camp',
    title: '野外探索营',
    materialId: 'flag',
    theme: '冬夏令营',
    style: '复古户外',
    notes: '复古露营徽章构图，队名居中偏上，口号小字置于下方；旗面靠旗杆一侧保持简单，避免裁切后文字丢失。',
    slots: [
      slot('title', '队名', '野外探索营', 12),
      slot('subtitle', '口号', '向野而生', 16),
    ],
  },
  {
    id: 'tpl_seed_dopamine-labor',
    title: '劳动最光荣',
    materialId: 'sign',
    theme: '劳动教育',
    style: '多巴胺几何',
    notes: '高明度几何色块拼贴，中央只放一句短标语；下缘留空给手持部位，图形不压边。',
    slots: [slot('title', '标语', '劳动最光荣', 10)],
  },
  {
    id: 'tpl_seed_ai-lab',
    title: 'AI 未来实验室',
    materialId: 'backdrop',
    theme: '科技研学',
    style: '科技展览',
    notes: '深蓝科技底色配光带与数据纹理，主标题居上中部，画面下半部保持克制以便合影。',
    slots: [
      slot('title', '活动主题', 'AI 未来实验室', 18),
      slot('subtitle', '副主题', '人工智能主题研学日', 24),
      slot('org', '主办单位', '', 24),
    ],
  },
  {
    id: 'tpl_seed_long-march',
    title: '重走长征路',
    materialId: 'banner',
    theme: '红色教育',
    style: '现代东方',
    notes: '横幅长条构图，中央带保持平静承载一句标语，两端可放山峦或剪影；标语字号按 4:1 长宽比适配。',
    slots: [
      slot('title', '标语', '重走长征路 奋进新征程', 24),
      slot('org', '主办单位', '', 24),
    ],
  },
  {
    id: 'tpl_seed_camp-badge',
    title: '星空营学员证',
    materialId: 'badge',
    theme: '冬夏令营',
    style: '多巴胺几何',
    notes: '竖版胸牌，顶部条带放营地名称，中部大字放学员姓名；四周留安全边距，避免挂绳孔遮挡文字。',
    slots: [
      slot('title', '营地名称', '星空营', 12),
      slot('subtitle', '学员姓名', '学员姓名', 10),
      slot('date', '营期', '', 20),
    ],
  },
  {
    id: 'tpl_seed_red-poster',
    title: '星火少年',
    materialId: 'poster',
    theme: '红色教育',
    style: '复古户外',
    notes: '复古宣传画质感，人物剪影与光芒构成主视觉；标题置于上部，机构信息放在底部窄带。',
    slots: [
      slot('title', '标题', '星火少年', 16),
      slot('subtitle', '副标题', '红色研学实践活动', 24),
      slot('org', '主办单位', '', 24),
      slot('date', '活动日期', '', 20),
    ],
  },
  {
    id: 'tpl_seed_wetland-banner',
    title: '湿地观鸟',
    materialId: 'banner',
    theme: '自然探索',
    style: '自然编辑插画',
    notes: '横幅以湿地芦苇与候鸟剪影铺陈，中部平静区域放标语；青绿与米白为主，避免高频纹理影响远观辨识。',
    slots: [
      slot('title', '标语', '湿地观鸟 · 与自然同行', 24),
      slot('org', '主办单位', '', 24),
    ],
  },
  {
    id: 'tpl_seed_robot-flag',
    title: '机器人战队',
    materialId: 'flag',
    theme: '科技研学',
    style: '科技展览',
    notes: '队旗居中放战队名与几何电路纹样，旗杆一侧留净色边；图形控制在安全区内，保证风中展开可读。',
    slots: [
      slot('title', '队名', '机器人战队', 12),
      slot('subtitle', '口号', '智造未来', 16),
    ],
  },
  {
    id: 'tpl_seed_team-wristband',
    title: '赤焰小队手环',
    materialId: 'wristband',
    theme: '冬夏令营',
    style: '多巴胺几何',
    notes: '手环是展开的 202×25mm 长条：队名与口号集中在中部，左右两端各留净色区给搭接/扣件；用高饱和分队色和大字，避免细线和小字。',
    slots: [
      slot('team_name', '队名', '赤焰小队', 10),
      slot('slogan', '口号', '向野而生', 16),
      slot('date', '日期', '', 20),
    ],
  },
  {
    id: 'tpl_seed_farm-badge',
    title: '小小农场主',
    materialId: 'badge',
    theme: '劳动教育',
    style: '自然编辑插画',
    notes: '手绘农场元素环绕四周，顶部放活动名称，中部放大字姓名；色彩温暖，文字区保持干净。',
    slots: [
      slot('title', '活动名称', '小小农场主', 12),
      slot('subtitle', '学员姓名', '学员姓名', 10),
      slot('date', '活动日期', '', 20),
    ],
  },
];

function buildSeed(spec: SeedSpec): TemplateRecord {
  return {
    id: spec.id,
    title: spec.title,
    materialId: spec.materialId,
    theme: spec.theme,
    style: spec.style,
    // Keep the user-facing 构图约束 Chinese-only: buildPromptPackage already
    // appends the material's English negative-space hint as a separate 留白要求.
    compositionNotes: spec.notes,
    textSlots: spec.slots,
    origin: 'seed',
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
    previewTaskId: null,
    userId: null,
    tenantId: null,
    workspaceId: null,
    anonKey: null,
    createdAt: SEED_TIMESTAMP,
    updatedAt: SEED_TIMESTAMP,
  };
}

/** The complete built-in gallery, deterministically ordered. */
export const SEED_TEMPLATES: readonly TemplateRecord[] = SEED_SPECS.map(buildSeed);

export const SEED_TEMPLATE_IDS: readonly string[] = SEED_TEMPLATES.map((t) => t.id);
