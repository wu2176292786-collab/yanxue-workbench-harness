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
import {
  TEMPLATE_SCHEMA_VERSION,
  type TemplateRecord,
  type TemplateReferenceImage,
  type TemplateTextSlot,
} from './model.ts';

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

/** Capture date shared by this curation round (full provenance lives in SOURCES.md). */
const REF_CAPTURED_AT = '2026-12-05';

function ref(
  material: string,
  file: string,
  sourceUrl: string,
  author: string,
  sourceName: string,
  note: string,
): TemplateReferenceImage {
  return {
    src: `/study/template-refs/${material}/${file}`,
    sourceUrl,
    author,
    sourceName,
    capturedAt: REF_CAPTURED_AT,
    note,
  };
}

/**
 * Curated real-world design references, keyed by official template id.
 *
 * Every entry is a real designer's published work collected from a design
 * platform (站酷). References are matched to the template's material + theme +
 * style, and the images are stored under `template-refs/<material>/` so the
 * platform can keep serving them after the seed is baked into an instance.
 * Attribution (author + source page) is mandatory in the record; SOURCES.md
 * carries the same table for reviewers.
 */
const SEED_REFERENCE_IMAGES: Record<string, TemplateReferenceImage[]> = {
  // 山野课堂 · 自然探索 / 自然编辑插画
  'tpl_seed_naturalist': [
    ref('poster', 'seed-naturalist-01.jpg', 'https://www.zcool.com.cn/work/ZNzAzMDkzNjQ=.html', '鹿寻光', '站酷', '再见，夏天'),
    ref('poster', 'seed-naturalist-02.jpg', 'https://www.zcool.com.cn/work/ZNjA2MDYxNjA=.html', '中电金信视觉', '站酷', '蚂蚁森林×上海自然博物馆联合生态海报'),
    ref('poster', 'seed-naturalist-03.jpg', 'https://www.zcool.com.cn/work/ZNzA5NDY1MDA=.html', '杏仁儿Jess.X.', '站酷', '捡四季｜四季芳华，自然万物'),
  ],
  // 寻迹古韵 · 传统文化 / 现代东方
  'tpl_seed_oriental': [
    ref('backdrop', 'seed-oriental-01.jpg', 'https://www.zcool.com.cn/work/ZNTEyNTEyNzI=.html', 'LOGOUU', '站酷', '线下活动中式展览 东方美学生活'),
    ref('backdrop', 'seed-oriental-02.jpg', 'https://www.zcool.com.cn/work/ZMTY4NDcwNzY=.html', '星空麦田文化', '站酷', '不争河山，只此一院'),
    ref('backdrop', 'seed-oriental-03.jpg', 'https://www.zcool.com.cn/work/ZNTE5NTY0NzY=.html', '老寒头儿', '站酷', '天工追梦——郑州古代科技文物展'),
  ],
  // 26 科技研学 · 科技研学 / 瑞士平面
  'tpl_seed_swiss-tech': [
    ref('poster', 'seed-swiss-tech-01.jpg', 'https://www.zcool.com.cn/work/ZMzE1Mzk0Njg=.html', 'Fxckdown', '站酷', '近期字型与海报 Some Type & Poster'),
    ref('poster', 'seed-swiss-tech-02.jpg', 'https://www.zcool.com.cn/work/ZNTkxMzQyMzI=.html', 'UUNN优势互动', '站酷', '水木未来科技品牌视觉'),
    ref('poster', 'seed-swiss-tech-03.jpg', 'https://www.zcool.com.cn/work/ZNTI1NDI3ODA=.html', 'LxU以乘', '站酷', '极客公园×抖音 IF 2021 创新大会'),
  ],
  // 野外探索营 · 冬夏令营 / 复古户外
  'tpl_seed_retro-camp': [
    ref('flag', 'seed-retro-camp-01.jpg', 'https://www.zcool.com.cn/work/ZMjAyNzczMzI=.html', 'mrxuhome', '站酷', '一年一次的拓展队旗'),
    ref('flag', 'seed-retro-camp-02.jpg', 'https://www.zcool.com.cn/work/ZMTc0OTIwOTY=.html', '木心林夕', '站酷', '校媒精英汇未来新闻人队旗'),
    ref('flag', 'seed-retro-camp-03.jpg', 'https://www.zcool.com.cn/work/ZNjE1OTY2ODA=.html', '皮皮代王', '站酷', '折旅·网易雷火游戏创造夏令营'),
  ],
  // 劳动最光荣 · 劳动教育 / 多巴胺几何
  'tpl_seed_dopamine-labor': [
    ref('sign', 'seed-dopamine-labor-01.jpg', 'https://www.zcool.com.cn/work/ZNzA3NzIzMTI=.html', 'ke品牌活动设计', '站酷', '校招开学季美陈市集露营活动'),
    ref('sign', 'seed-dopamine-labor-02.jpg', 'https://www.zcool.com.cn/work/ZNjc2NDA4NTI=.html', 'ke品牌活动设计', '站酷', '运动会海报美陈与活动物料'),
    ref('sign', 'seed-dopamine-labor-03.jpg', 'https://www.zcool.com.cn/work/ZNzA2NzY2MDQ=.html', '今日待办ToDoList', '站酷', '糖巢·青年创想文化周'),
  ],
  // AI 未来实验室 · 科技研学 / 科技展览
  'tpl_seed_ai-lab': [
    ref('backdrop', 'seed-ai-lab-01.jpg', 'https://www.zcool.com.cn/work/ZNjI5NzczNDg=.html', 'CarrollSong', '站酷', '右脑科技 RightBrain AI 品牌设计'),
    ref('backdrop', 'seed-ai-lab-02.jpg', 'https://www.zcool.com.cn/work/ZMjg3OTA4NDg=.html', '青藤文化', '站酷', '追一科技——走向更美好 AI 世界'),
    ref('backdrop', 'seed-ai-lab-03.jpg', 'https://www.zcool.com.cn/work/ZNTI3Mzk4MjQ=.html', '阿盛as', '站酷', '南昌科技展厅'),
  ],
  // 重走长征路 · 红色教育 / 现代东方
  'tpl_seed_long-march': [
    ref('banner', 'seed-long-march-01.jpg', 'https://www.zcool.com.cn/work/ZNDU2NjIxNjA=.html', 'd阿玉', '站酷', '红色纪念馆布展（内黄）'),
    ref('banner', 'seed-long-march-02.jpg', 'https://www.zcool.com.cn/work/ZNTIwODkxODg=.html', '时差设计', '站酷', '红色火车头党建工作站'),
    ref('banner', 'seed-long-march-03.jpg', 'https://www.zcool.com.cn/work/ZNTc5ODY3MDg=.html', '3wtouch罗体', '站酷', '燎然长征文旅红色文创'),
  ],
  // 星空营学员证 · 冬夏令营 / 多巴胺几何
  'tpl_seed_camp-badge': [
    ref('badge', 'seed-camp-badge-01.jpg', 'https://www.zcool.com.cn/work/ZMzc0NDA5Mjg=.html', 'EG00000', '站酷', '夏令营整套物料'),
    ref('badge', 'seed-camp-badge-02.jpg', 'https://www.zcool.com.cn/work/ZMjA4OTI3Ng==.html', 'XIHUI', '站酷', '高饱和彩色胸卡设计'),
    ref('badge', 'seed-camp-badge-03.jpg', 'https://www.zcool.com.cn/work/ZMjU5NzMwNTY=.html', '守望者的音符', '站酷', '德国名校夏令营手册与胸牌'),
  ],
  // 星火少年 · 红色教育 / 复古户外
  'tpl_seed_red-poster': [
    ref('poster', 'seed-red-poster-01.jpg', 'https://www.zcool.com.cn/work/ZNjUyMDM5MTI=.html', '忘江', '站酷', '版画风格延安系列插画'),
    ref('poster', 'seed-red-poster-02.jpg', 'https://www.zcool.com.cn/work/ZNTMyNjk2NDQ=.html', '影可洛夫斯基', '站酷', '红色革命系列水彩插画'),
    ref('poster', 'seed-red-poster-03.jpg', 'https://www.zcool.com.cn/work/ZMzIzNzA0MzY=.html', '酸汽水设计实验室', '站酷', '延安宝塔区城市品牌推广'),
  ],
  // 湿地观鸟 · 自然探索 / 自然编辑插画
  'tpl_seed_wetland-banner': [
    ref('banner', 'seed-wetland-banner-01.jpg', 'https://www.zcool.com.cn/work/ZNzM0MzcxNzI=.html', '月皿原创工作室', '站酷', '当身体成为自然的容器 环保艺术展'),
    ref('banner', 'seed-wetland-banner-02.jpg', 'https://www.zcool.com.cn/work/ZNTYzMTI2ODg=.html', '春和绘', '站酷', '环保之美，自然之美'),
    ref('banner', 'seed-wetland-banner-03.jpg', 'https://www.zcool.com.cn/work/ZNDQ3MDM5MzI=.html', '王猛涛Tee', '站酷', '竹上清风·自然造物'),
  ],
  // 机器人战队 · 科技研学 / 科技展览
  'tpl_seed_robot-flag': [
    ref('flag', 'seed-robot-flag-01.jpg', 'https://www.zcool.com.cn/work/ZMzY2MTkzMTY=.html', '曦阳栖下', '站酷', '乐高主题夏令营 AI 机械时代'),
    ref('flag', 'seed-robot-flag-02.jpg', 'https://www.zcool.com.cn/work/ZMjQxMDgyNzI=.html', '看山不是山1', '站酷', '致昌战狼队旗'),
    ref('flag', 'seed-robot-flag-03.jpg', 'https://www.zcool.com.cn/work/ZMzc2NzkwMDA=.html', '小瑞砸', '站酷', '银河护卫队徽记'),
  ],
  // 赤焰小队手环 · 冬夏令营 / 多巴胺几何
  'tpl_seed_team-wristband': [
    ref('wristband', 'seed-team-wristband-01.jpg', 'https://www.zcool.com.cn/work/ZNjA1NzU0NzY=.html', '与你设计研究所', '站酷', 'nono IP 手环样机'),
    ref('wristband', 'seed-team-wristband-02.jpg', 'https://www.zcool.com.cn/work/ZNjI4NjExODQ=.html', 'itschloe', '站酷', '活动手环设计'),
    ref('wristband', 'seed-team-wristband-03.jpg', 'https://www.zcool.com.cn/work/ZNjUxNzA4ODg=.html', 'Adam34', '站酷', '趣野品牌活动主视觉'),
  ],
  // 小小农场主 · 劳动教育 / 自然编辑插画
  'tpl_seed_farm-badge': [
    ref('badge', 'seed-farm-badge-01.jpg', 'https://www.zcool.com.cn/work/ZMjMxODU4NTI=.html', '阿妮puls', '站酷', '手绘插画胸卡'),
    ref('badge', 'seed-farm-badge-02.jpg', 'https://www.zcool.com.cn/work/ZNjc1NjY4ODQ=.html', '软木鼠ruanmushu', '站酷', '喜乐园野公园生日会视觉'),
    ref('badge', 'seed-farm-badge-03.jpg', 'https://www.zcool.com.cn/work/ZNTcyNjgxMzI=.html', '澄艺设', '站酷', '新霆农场品牌全案'),
  ],
};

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
    referenceImages: SEED_REFERENCE_IMAGES[spec.id] ?? [],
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
