/**
 * 画面构思：把项目资料交给文字模型，让它写「项目视觉规范」和「这一张图的画面方案」。
 *
 * 方法借鉴 PromptEnhancer 的改写思路（意图不变、先总后分、由主到次、空间关系说清、
 * 结尾点明整体风格），用我们自己的话写成系统提示词，交给平台网关里的文字模型执行；
 * 不照搬腾讯混元的系统提示词原文，也不引用它论文里的效果数据——那是训练过的模型的成绩，
 * 这里是普通文字模型照着规则写，效果只有真实出图才知道。
 *
 * 模型输出在这里只做一件事：原样取回。是否合格由 model.ts 逐项校验，
 * 不合格、解析不出、超时或上游失败都抛出去，由路由层退回固定模板并在界面上说明。
 */
import { callTextLlm, salvageJson, studioLlmConfig, TextLlmError } from '../plans/llm.ts';
import { HttpError } from '../errors.ts';
import { VISUAL_LIMITS, normalizeScenePlan, normalizeVisualSpec, type ProjectFacts, type ScenePlan, type VisualSpec } from './model.ts';

export type VisualSpecDraft = Omit<VisualSpec, 'projectId' | 'tenantId' | 'revision' | 'updatedAt' | 'source'>;

/** 这种物料的规则，由程序从物料配置里带过来；模型只能在这个框里发挥。 */
export interface MaterialBrief {
  materialId: string;
  name: string;
  /** 成品比例，例如「50 : 7」。 */
  ratio: string;
  /** 已填好字段的专属构图指令。 */
  directive: string;
  craft: string | null;
  /** 会逐字画进图里的文字。 */
  drawn: { label: string; value: string }[];
  /** 只留位置、后续叠加真实内容的区域。 */
  reserved: string[];
}

export interface ScenePlanInput {
  facts: ProjectFacts;
  spec: VisualSpec;
  brief: MaterialBrief;
  values: Record<string, string>;
  /** 用户选的风格词（对模型的约束）；没选为 null。 */
  style: string | null;
  activityType: string | null;
  extra: string | null;
  /** 用户确实提供过的事实，拼成一段文字供编造检查用。 */
  known: string;
}

export interface LlmOutcome<T> {
  value: T;
  model: string;
  durationMs: number;
}

const SPEC_SYSTEM = `你是研学活动的视觉指导。用户给你一份研学项目的资料，你要为这个项目定一套视觉规范。这个项目的所有物料（条幅、海报、证书、胸牌等）之后都按这一套做，所以它必须具体到能照着画。

写法要求：
- 只依据资料里写明的信息，资料没写的不猜、不补。
- 先定整体方向，再给具体元素，最后用一句话收住整体风格。
- 颜色写具体的色名或色值，不要写「明亮的颜色」这种没法照做的话。
- 核心元素是这个项目画面里会反复出现的具体形象，3 到 6 个，每个不超过十个字。
- 标题风格说明标题怎么设计（字形、位置、和画面的关系），不要写标题的文字内容。
- 禁用元素是这个项目画面里不要出现的东西，最多 6 项，只写这个项目特有的（比如「非湿地主题装饰」「荧光色渐变」）。学校、日期、电话、网址、报名方式、二维码、印章、Logo 不要列——程序在每次生图时已经固定禁掉它们，再写一遍只会占地方。
- 规范的任何字段里都不出现学校名称、日期、电话、网址、报名方式；不写二维码、印章、Logo。

只输出一个 JSON 对象，不要解释，不要 Markdown 代码块。字段：
{
  "primaryColor": "主色",
  "secondaryColor": "辅色",
  "accentColor": "强调色",
  "illustrationStyle": "插画风格",
  "coreElements": ["核心元素"],
  "titleStyle": "标题风格",
  "forbiddenElements": ["禁用元素"]
}`;

const PLAN_SYSTEM = `你是研学物料的美术指导。用户给你一个项目的视觉规范、一种物料的构图规则和这次要写进图里的文字，你要写这一张图的画面方案：主视觉画什么、用哪些元素、什么颜色、标题怎么设计、什么氛围。

写法要求：
- 画面方案只描述画面本身。不要写任何要出现在图里的文字——文字由程序另行逐字写入，你写进去只会被画错。
- 保持视觉规范定下的主色、辅色、插画风格和核心元素；物料的构图规则和工艺限制优先于你的发挥。
- 先说主视觉（画面中心是什么），再说围绕它的元素和空间关系，最后用一句话收住整体风格。
- 核心元素 3 到 5 个，按主次排列，每个不超过十个字。
- 标题设计方向只说标题怎么处理（大小、位置、和主视觉的关系），不写标题文字。
- 不编造资料里没有的学校、日期、电话、网址、报名方式；不画二维码、印章、Logo。
- 资料里没写的就少写，不要为了凑满而编。

只输出一个 JSON 对象，不要解释，不要 Markdown 代码块。字段：
{
  "mainVisual": "主视觉",
  "coreElements": ["核心元素"],
  "primaryColor": "主色",
  "secondaryColor": "辅色",
  "titleDirection": "标题设计方向",
  "mood": "整体氛围",
  "styleSummary": "一句话风格总结"
}`;

const line = (label: string, value: string | number | null | undefined): string =>
  value === null || value === undefined || value === '' ? '' : `${label}：${value}`;

/** 项目资料：只有用户填过的字段才出现，没填的整行不写，免得模型当成「可以自由发挥」。 */
function factsBlock(facts: ProjectFacts): string {
  const courses = facts.courses
    .map((c) => [c.title, c.objective].filter(Boolean).join('（学习目标：') + (c.objective ? '）' : ''))
    .filter(Boolean);
  return [
    '【项目资料】',
    line('项目名称', facts.name),
    line('学校 / 机构', facts.school),
    line('课程主题', facts.theme),
    line('活动日期', facts.activityDate),
    line('目的地', facts.location),
    line('参与对象', facts.audience),
    line('人数', facts.headcount),
    courses.length ? `行程里的课程：${courses.join('；')}` : '',
  ].filter(Boolean).join('\n');
}

function specBlock(spec: VisualSpec): string {
  return [
    '【项目视觉规范】',
    line('主色', spec.primaryColor),
    line('辅色', spec.secondaryColor),
    line('强调色', spec.accentColor),
    line('插画风格', spec.illustrationStyle),
    `核心元素：${spec.coreElements.join('、')}`,
    line('标题风格', spec.titleStyle),
    spec.forbiddenElements.length ? `禁用元素：${spec.forbiddenElements.join('、')}` : '',
  ].filter(Boolean).join('\n');
}

function briefBlock(brief: MaterialBrief): string {
  return [
    '【这张物料的规则】',
    line('物料', brief.name),
    line('成品比例', brief.ratio),
    line('构图规则', brief.directive),
    line('工艺限制', brief.craft),
    brief.drawn.length ? `会逐字画进图里的文字（你不要再写）：${brief.drawn.map((d) => `${d.label}「${d.value}」`).join('；')}` : '这张图里不写任何文字。',
    brief.reserved.length ? `只留位置、后续由程序叠加真实内容的区域：${brief.reserved.join('、')}` : '',
  ].filter(Boolean).join('\n');
}

/** 资料太长时截断；截断发生在「行程里的课程」之后，不截掉最前面的项目基本事实。 */
function cap(text: string): string {
  return text.length <= VISUAL_LIMITS.brief ? text : `${text.slice(0, VISUAL_LIMITS.brief)}\n（资料较长，以上是前 ${VISUAL_LIMITS.brief} 字）`;
}

/**
 * 云上实测（2026-12-09）：MiniMax-M3.1-Flash 默认先推理再作答，推理也算进 max_tokens。
 * 上限放到 3000 后仍间歇复现：2026-12-22 六种物料实测推理消耗 468~2436 tokens
 * 随机波动（手举牌 2436 已占预算 81%），推理链稍长就顶到上限、正文未起被掐断
 * （finish_reason=length + 空内容），用户看到「文字模型这次没写完就断了」。
 * 同日用户决策：不再设任何人为上限——请求体不带 max_tokens，由上游按模型自身能力写完。
 * 按量计费用多少花多少，上限本来就买不到东西；推理长度由任务复杂度决定，不随预算膨胀
 * （mt=8000 对照实测推理仍是 860）。真正的兜底是超时：超时了退回固定模板，不能让用户白等太久。
 */
const STUDIO_TIMEOUT_MS = 90_000

export async function generateVisualSpec(facts: ProjectFacts, known: string): Promise<LlmOutcome<VisualSpecDraft>> {
  const user = cap([factsBlock(facts), '请为这个项目写一套视觉规范。'].join('\n\n'));
  const result = await callTextLlm({ system: SPEC_SYSTEM, user, temperature: 0.4, timeoutMs: STUDIO_TIMEOUT_MS, cfg: studioLlmConfig() });
  const raw = salvageJson(result.content);
  if (raw === null) throw new HttpError(422, 'visual_invalid_output', '文字模型没有返回可用的视觉规范');
  return { value: normalizeVisualSpec(raw, known), model: result.model, durationMs: result.durationMs };
}

export async function generateScenePlan(input: ScenePlanInput): Promise<LlmOutcome<ScenePlan>> {
  const user = cap([
    factsBlock(input.facts),
    specBlock(input.spec),
    briefBlock(input.brief),
    [
      '【这次的约束】',
      line('活动类型', input.activityType),
      line('用户指定的风格（必须遵守）', input.style),
      line('用户补充的要求', input.extra),
    ].filter(Boolean).join('\n'),
    '请写这一张图的画面方案。',
  ].filter(Boolean).join('\n\n'));
  const result = await callTextLlm({ system: PLAN_SYSTEM, user, temperature: 0.5, timeoutMs: STUDIO_TIMEOUT_MS, cfg: studioLlmConfig() });
  const raw = salvageJson(result.content);
  if (raw === null) throw new HttpError(422, 'visual_invalid_output', '文字模型没有返回可用的画面方案');
  return { value: normalizeScenePlan(raw, input.known), model: result.model, durationMs: result.durationMs };
}

/** 模型侧失败的原因，交给界面如实说明；不是给用户看的技术细节。 */
export function failureReason(error: unknown): string {
  if (error instanceof TextLlmError) {
    if (error.kind === 'config') return '文字模型还没有配置';
    return error.message;
  }
  if (error instanceof HttpError) return error.message;
  return '文字模型调用失败';
}
