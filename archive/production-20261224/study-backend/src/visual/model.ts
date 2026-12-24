/**
 * 图像工作台第一期的领域模型：项目视觉规范、画面方案，以及「模型输出必须过校验」这一层。
 *
 * 分工（规划文档 §3.2）：AI 负责创意（主视觉画什么、元素、配色、氛围、标题的设计方向），
 * 程序负责准确（尺寸、逐字照写的文字、预留区、禁止事项）。所以模型的输出在这里被拆成
 * 结构化字段逐项校验，任何一项不合格都整份作废——由调用方退回固定模板并在界面上说明，
 * 不做「挑能用的部分拼进去」这种静默降级。
 *
 * 校验里最重要的一条是 findInventedFacts：画面方案里不许出现用户没提供的学校、日期、
 * 电话、网址，也不许出现模型自己想画进图里的文字。画面方案只描述画面，文字由程序写入。
 */
import { HttpError } from '../errors.ts';

export const VISUAL_SPEC_SOURCES = ['ai', 'user'] as const;
export type VisualSpecSource = (typeof VISUAL_SPEC_SOURCES)[number];

/** 项目主视觉：用户确认过、之后作为参考图随其他物料一起发给生图模型的那张图。 */
export interface VisualHero {
  /** 素材中心的 asset id（a_ 开头）。 */
  assetId: string;
  /** 素材文件地址（/api/files/...），由后端按素材记录算出来，不接受客户端传入。 */
  url: string;
  /** 设为项目主视觉时，视觉规范是第几版；规范改了之后它就属于「按旧规范生成」。 */
  specRevision: number;
  setAt: number;
}

/** 项目视觉规范：同一个项目的所有物料共用这一套（规划文档 §1.2）。 */
export interface VisualSpec {
  projectId: string;
  tenantId: string | null;
  /** 从 1 开始；每次写入 +1。 */
  revision: number;
  updatedAt: number;
  /** ai = 文字模型根据项目资料生成；user = 用户改过。 */
  source: VisualSpecSource;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  illustrationStyle: string;
  coreElements: string[];
  titleStyle: string;
  forbiddenElements: string[];
}

export interface VisualDoc {
  spec: VisualSpec | null;
  hero: VisualHero | null;
}

/** 一张图的画面方案（规划文档 §1.1）。 */
export interface ScenePlan {
  /** 主视觉画什么。 */
  mainVisual: string;
  /** 核心元素，3 到 5 个。 */
  coreElements: string[];
  primaryColor: string;
  secondaryColor: string;
  /** 标题的设计方向（怎么设计，不写标题文字）。 */
  titleDirection: string;
  /** 整体氛围。 */
  mood: string;
  /** 一句话风格总结。 */
  styleSummary: string;
}

export const VISUAL_LIMITS = {
  color: 40,
  illustrationStyle: 160,
  element: 40,
  coreElements: 6,
  minCoreElements: 3,
  titleStyle: 160,
  forbidden: 40,
  forbiddenElements: 10,
  mainVisual: 240,
  titleDirection: 160,
  mood: 160,
  styleSummary: 160,
  /** 送给文字模型的项目资料与物料规则的总长度上限。 */
  brief: 6000,
} as const;

const bad = (message: string): never => {
  throw new HttpError(400, 'invalid_visual', message);
};

const text = (value: unknown, max: number, what: string): string => {
  if (typeof value !== 'string') return bad(`${what}需要是文字`);
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return bad(`${what}不能为空`);
  if (trimmed.length > max) return bad(`${what}最多 ${max} 个字`);
  return trimmed;
};

const textList = (value: unknown, max: number, count: number, what: string): string[] => {
  if (!Array.isArray(value)) return bad(`${what}需要是列表`);
  const items = value.map((item) => text(item, max, what));
  if (items.length > count) return bad(`${what}最多 ${count} 项`);
  const unique = [...new Set(items)];
  if (unique.length !== items.length) return bad(`${what}里有重复的项`);
  return unique;
};

/**
 * 「没编造事实」检查。返回违规的片段；空数组表示通过。
 * known 是用户确实提供过的事实（项目资料 + 填写内容）。
 */
export function findInventedFacts(content: string, known: string): string[] {
  const found: string[] = [];
  // 电话、网址、日期：画面方案里永远不需要，出现就是编造或会诱导模型把字画进图里。
  for (const pattern of [/\d{7,}/, /\d{3,4}\s*-\s*\d{7,8}/, /https?:\/\/|www\./i, /\d{4}\s*年/, /\d{1,2}\s*月\s*\d{1,2}\s*日/, /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/]) {
    const hit = pattern.exec(content);
    if (hit) found.push(hit[0]);
  }
  // 学校、机构名称：「阳光实验小学」这种是编造；「适合小学生」「适配小学四年级」这种是受众描述，不算。
  const school = /([一-龥]{2,8})(小学|中学|学校|学院|大学|幼儿园|附中|附小)/g;
  for (const hit of content.matchAll(school)) {
    const [whole, prefix] = hit;
    if (known.includes(whole)) continue;
    if (GENERIC_PREFIX.test(prefix!)) continue;
    if (GENERIC_TAIL.test(prefix!.slice(-1))) continue;
    const after = content.slice(hit.index! + whole.length, hit.index! + whole.length + 8);
    if (AUDIENCE_FOLLOW.test(after)) continue;
    found.push(whole);
  }
  // 引号里的内容是模型想画进图里的文字：只有用户自己填过的才算数。
  const quoted = /[「『“"]([^」』”"]{2,})[」』”"]/g;
  for (const hit of content.matchAll(quoted)) {
    if (!known.includes(hit[1]!)) found.push(hit[1]!);
  }
  return [...new Set(found)];
}

/**
 * 由程序处理、不该出现在「画什么」里的东西：二维码、Logo、印章、报名方式、联系方式。
 * 模型提到它们，多半是想自己画——而模型画出来的二维码、印章都是假的。
 * 「禁用元素」这类明确在说不用的字段不查这一项。
 */
export function findProgramHandled(content: string): string[] {
  const found: string[] = [];
  for (const pattern of [/二维码/, /条形码/, /电话/, /联系方式/, /报名/, /印章/, /Logo/i]) {
    const hit = pattern.exec(content);
    if (hit) found.push(hit[0]);
  }
  return [...new Set(found)];
}

/**
 * 学校名前面是这些词时，整段是在说受众或场景，不是在说某个具体学校。
 * 后半段是云上真实模型写出来的说法（2026-12-09 实测）：「适配小学四年级」「不使用学校名称」
 * 这类被原规则当成编造的学校名，整份规范被作废，画面方案每次都退回固定模板。
 */
const GENERIC_PREFIX = /^(适合|适配|适宜|适于|贴合|符合|匹配|兼顾|满足|吸引|欢迎|面向|针对|服务于|适用于|用于|供|为|给|的|和|与|及|或|在|到|从|向|由|是|有|用|让|带|年级|学生|青少年|儿童|少年|孩子|小|中|大|高|初|低|各|本|该|此|其|每|全|多|少|男|女|师|老|家|校|园|班|组|队|不使用|不出现|不写|不加|不带|不含|不要|不用|不设|不放|不印|不画|不得|不能|不可|无需|无须|不需|避免|禁止|杜绝|排除|去除|去掉|取消|拒绝|切勿|严禁|慎用|少用|多用|常用|可用|使用|采用|选用)/;

/**
 * 学校类词前面紧挨着的字是这些时，整段是在说类别或受众：「适配小学」「富有小学童趣」「一所学校」
 * 「中心是小学教学楼」。学校名在这里收尾的字（实验、育才、第一、中心、阳光、崇明……）不在其中，
 * 所以「崇明实验小学」照旧拦下。
 *
 * 这条规则是兜底，不是判决：漏掉的学校名不会进图（模型被要求不写学校），而误拦的代价是
 * 整份方案作废、画面退回固定模板——云上实测里，后者一直在发生。
 */
const GENERIC_TAIL = /[是为在的和与及或有让带像似到从向由对把将被给供以按据配合含加留放置写画印贴做取选采纳融结适宜符匹兼满迎欢吸引面针富充满洋溢散发彰显突出调保留添营造打描绘展现表达传递呼应烘托衬托搭入避免禁止杜绝排除去掉取消拒绝使用需应可要能会得如若比很太更最不没无非勿莫近进出所个座间名类等某他全多少级童]/;

/**
 * 学校类词后面紧跟着这些字时，是在说「学校名称」「学校生活」这类类别，不是某个学校。
 * 只收跟在后面的这几种，不做泛化——「阳光小学四年级」里的「阳光小学」仍然要拦，
 * 所以「年级」不在这里：真正在说受众的「适配小学四年级」已经由 GENERIC_PREFIX 放行。
 */
const AUDIENCE_FOLLOW = /^(?:生|阶段|名称|字样|标识|标志)/;

/**
 * 禁用元素专用的宽松规整：去重、超过上限只留前面几项——而不是像其他字段一样整份作废。
 * 列得多不是错误：第 11 项几乎总是合理约束，因为多列一项就废掉整套规范，
 * 是云上真实发生过的浪费（2026-12-09）。保留下来的项仍然过「没编造事实」检查。
 *
 * 注意这里不丢「与固定禁止项重复」的条目（学校/二维码/印章/Logo 类）：规范文档是用户可见、
 * 可编辑的内容，用户写下的条目不该凭空消失；重复项是在拼生图提示词时才过滤的
 * （见插件 buildPrompt），模型吃到的提示词里没有它们。
 */
const specListLenient = (value: unknown, max: number, count: number, what: string, known: string): string[] => {
  if (!Array.isArray(value)) return bad(`${what}需要是列表`);
  const items = [...new Set(value.map((item) => text(item, max, what)))];
  return items.slice(0, count).map((item) => {
    const invented = findInventedFacts(item, known);
    if (invented.length) throw new HttpError(422, 'visual_invented_facts', `${what}里出现了没有提供的信息：${invented.join('、')}`);
    return item;
  });
};

const specText = (value: unknown, max: number, what: string, known: string, allowProgramHandled = false): string => {
  const cleaned = text(value, max, what);
  const invented = findInventedFacts(cleaned, known);
  if (invented.length) throw new HttpError(422, 'visual_invented_facts', `${what}里出现了没有提供的信息：${invented.join('、')}`);
  if (!allowProgramHandled) {
    const handled = findProgramHandled(cleaned);
    if (handled.length) throw new HttpError(422, 'visual_program_handled', `${what}里提到了由程序处理的内容：${handled.join('、')}`);
  }
  return cleaned;
};

const specList = (value: unknown, max: number, count: number, what: string, known: string, allowProgramHandled = false): string[] =>
  textList(value, max, count, what).map((item) => specText(item, max, what, known, allowProgramHandled));

/**
 * 校验并规整文字模型给出的视觉规范。字段名和结构不对、字数超限、出现编造信息，
 * 一律抛 422——调用方据此退回固定模板并告诉用户原因。
 */
export function normalizeVisualSpec(raw: unknown, known: string): Omit<VisualSpec, 'projectId' | 'tenantId' | 'revision' | 'updatedAt' | 'source'> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new HttpError(422, 'visual_invalid_output', '视觉规范不是一份结构化的内容');
  const r = raw as Record<string, unknown>;
  const coreElements = specList(r.coreElements, VISUAL_LIMITS.element, VISUAL_LIMITS.coreElements, '核心元素', known);
  if (coreElements.length < VISUAL_LIMITS.minCoreElements) throw new HttpError(422, 'visual_invalid_output', `核心元素至少 ${VISUAL_LIMITS.minCoreElements} 个`);
  return {
    primaryColor: specText(r.primaryColor, VISUAL_LIMITS.color, '主色', known),
    secondaryColor: specText(r.secondaryColor, VISUAL_LIMITS.color, '辅色', known),
    accentColor: specText(r.accentColor, VISUAL_LIMITS.color, '强调色', known),
    illustrationStyle: specText(r.illustrationStyle, VISUAL_LIMITS.illustrationStyle, '插画风格', known),
    coreElements,
    titleStyle: specText(r.titleStyle, VISUAL_LIMITS.titleStyle, '标题风格', known),
    // 禁用元素走宽松规整：重复固定禁止项的丢弃、超限裁剪，不整份作废。
    forbiddenElements: specListLenient(r.forbiddenElements ?? [], VISUAL_LIMITS.forbidden, VISUAL_LIMITS.forbiddenElements, '禁用元素', known),
  };
}

/** 校验并规整文字模型给出的画面方案。 */
export function normalizeScenePlan(raw: unknown, known: string): ScenePlan {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new HttpError(422, 'visual_invalid_output', '画面方案不是一份结构化的内容');
  const r = raw as Record<string, unknown>;
  const coreElements = specList(r.coreElements, VISUAL_LIMITS.element, 5, '核心元素', known);
  if (coreElements.length < VISUAL_LIMITS.minCoreElements) throw new HttpError(422, 'visual_invalid_output', `核心元素需要 ${VISUAL_LIMITS.minCoreElements} 到 5 个`);
  return {
    mainVisual: specText(r.mainVisual, VISUAL_LIMITS.mainVisual, '主视觉', known),
    coreElements,
    primaryColor: specText(r.primaryColor, VISUAL_LIMITS.color, '主色', known),
    secondaryColor: specText(r.secondaryColor, VISUAL_LIMITS.color, '辅色', known),
    titleDirection: specText(r.titleDirection, VISUAL_LIMITS.titleDirection, '标题设计方向', known),
    mood: specText(r.mood, VISUAL_LIMITS.mood, '整体氛围', known),
    styleSummary: specText(r.styleSummary, VISUAL_LIMITS.styleSummary, '风格总结', known),
  };
}

/** 用户改视觉规范：整份提交，走和模型输出同一套校验。 */
export function validateVisualSpecInput(raw: unknown): Omit<VisualSpec, 'projectId' | 'tenantId' | 'revision' | 'updatedAt' | 'source'> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) bad('请求体需要是对象');
  return normalizeVisualSpec(raw, '');
}

/** 项目资料里能进画面方案的事实；模型只能在这个范围内用词。 */
export interface ProjectFacts {
  name: string;
  school: string | null;
  theme: string | null;
  activityDate: string | null;
  location: string | null;
  audience: string | null;
  headcount: number | null;
  /** 行程里的课程：名称 + 学习目标。 */
  courses: { title: string; objective: string | null }[];
}

/** 把用户确实提供过的事实拼成一段文字，供编造检查用。 */
export function knownFactsOf(facts: ProjectFacts, values: Record<string, string> = {}): string {
  return [
    facts.name, facts.school, facts.theme, facts.activityDate, facts.location, facts.audience,
    ...facts.courses.flatMap((c) => [c.title, c.objective]),
    ...Object.values(values),
  ].filter((v): v is string => typeof v === 'string' && v.trim() !== '').join(' ');
}

/** 用户填写的字段值：键是字段 key，值原样保留（最多 400 字）。 */
export function cleanValues(raw: unknown): Record<string, string> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'string') continue;
    const trimmed = value.replace(/\s+/g, ' ').trim().slice(0, 400);
    if (trimmed) out[key.slice(0, 40)] = trimmed;
  }
  return out;
}
