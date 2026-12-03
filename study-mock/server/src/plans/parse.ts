/**
 * 策划方案解析 — extract structured project data from plan text via the text LLM.
 *
 * The non-negotiable rule (contract API.md §4): NEVER invent missing fields.
 * Fields without textual evidence come back null with confidence 'none'; the
 * user confirms every field in the UI before the project exists. The prompt
 * and the post-validation here both enforce it — prompt-side instructions can
 * be ignored by the model, so extraction results are additionally checked for
 * verbatim-ish provenance of the highest-value fields.
 */
import { MATERIALS } from '../materials.ts';
import { callTextLlm, salvageJson, textLlmConfigured, TextLlmError } from './llm.ts';

export { textLlmConfigured, TextLlmError };

const MATERIAL_IDS = Object.keys(MATERIALS).filter((id) => id !== 'more');

const PARSE_SYSTEM = `你是研学活动策划方案的信息提取助手。用户会给你一份研学活动方案全文，你要提取结构化信息。

只输出一个 JSON 对象，不要任何其他文字，不要 markdown 代码块。结构如下：
{
  "name": "",
  "school": "",
  "theme": "",
  "activityDate": "",
  "location": "",
  "audience": "",
  "headcount": 0,
  "courses": [],
  "confidence": { "name": "", "school": "", "theme": "", "activityDate": "", "location": "", "audience": "", "headcount": "", "courses": "" },
  "suggestedMaterials": []
}

字段规则：
1. name：活动名称/标题（如"湿地观鸟自然探索研学营"）。取方案中最正式的活动全称，一字不改。
2. school：组织方/学校/机构名称（如"阳光实验小学"）。只提取明确出现的机构名。
3. theme：活动主题/专题（如"湿地生态与候鸟观察"），区别于活动名称本身。没有明确主题表述留空。
4. activityDate：日期时间信息，保留原文表述（如"2026年4月12日-13日"、"4月中旬"），不要换算格式。
5. location：活动地点，保留原文（多个地点用顿号连接，不超过3个）。
6. audience：参与对象（年级/年龄段，如"小学四年级学生"）。
7. headcount：参与人数，纯数字。原文写"约120人"则取120；只有范围时取下限；完全没有人数信息输出 null。
8. courses：课程/活动环节名称列表，最多8个，取正式名称（如"湿地生态导览"、"候鸟望远镜观察"）。
9. confidence：每个字段的置信度，只能是 high/medium/low/none 四值——原文明确写出=high；有依据但需推断或合并=medium；把握不大=low；原文无依据=none 且字段值必须为 null（headcount）或 ""（字符串）或 []（courses）。
10. suggestedMaterials：推荐物料清单，每项 {"materialId":"", "quantity":1, "reason":""}。materialId 只能从这个闭集选：${MATERIAL_IDS.join(' ')}。按一个典型研学活动的实际需要推理：主视觉海报、条幅、背景板、队旗（按分队数）、胸牌（按人数）、手册、证书等。quantity 是正整数（胸牌按人数、队旗按队伍数、其他通常1）；reason 是一句给人看的中文理由。不确定的物料不要列。

铁律：方案里没写的信息绝不编造。宁可留空，不可虚构学校名、日期、人数。`;

export type Confidence = 'high' | 'medium' | 'low' | 'none';
export const CONFIDENCE_VALUES: readonly Confidence[] = ['high', 'medium', 'low', 'none'];

export interface ParsedPlan {
  name: string | null;
  school: string | null;
  theme: string | null;
  activityDate: string | null;
  location: string | null;
  audience: string | null;
  headcount: number | null;
  courses: string[];
  suggestedMaterials: { materialId: string; quantity: number; reason: string }[];
}

export interface ParsePlanResult {
  parsed: ParsedPlan;
  confidence: Record<string, Confidence>;
  model: string;
  durationMs: number;
}

function clampStr(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

function clampConfidence(v: unknown): Confidence {
  return typeof v === 'string' && (CONFIDENCE_VALUES as readonly string[]).includes(v) ? (v as Confidence) : 'none';
}

/**
 * Post-validation provenance check: string fields the model claims 'high'
 * confidence for should approximately appear in the source text. When they
 * don't, downgrade to 'low' — the user must verify. Chinese text rarely needs
 * fuzzy matching: a verbatim substring test after whitespace removal.
 */
function enforceProvenance(
  value: string | null,
  fieldConfidence: Confidence,
  sourceText: string,
): Confidence {
  if (!value) return 'none';
  if (fieldConfidence !== 'high') return fieldConfidence;
  const normalizedSource = sourceText.replace(/\s+/g, '');
  const normalizedValue = value.replace(/\s+/g, '');
  if (normalizedValue.length >= 2 && normalizedSource.includes(normalizedValue)) return 'high';
  // Numbers embedded in the value ("2026年4月12日") may be reformatted; accept
  // when the longest CJK/numeric run of 4+ chars appears in the source.
  const run = normalizedValue.match(/[一-鿿0-9]{4,}/)?.[0];
  if (run && normalizedSource.includes(run)) return 'medium';
  return 'low';
}

export async function parsePlanText(text: string): Promise<ParsePlanResult> {
  // MiniMax M3.1-flash is a reasoning model: the reasoning trace bills into
  // max_tokens BEFORE the answer, so extraction needs a generous cap or the
  // content comes back empty (finish_reason=length mid-reasoning).
  const result = await callTextLlm({
    system: PARSE_SYSTEM,
    user: `研学活动方案全文：\n\n${text}`,
    maxTokens: 6000,
    temperature: 0.1,
    // Reasoning models think for tens of seconds on a full extraction — the
    // 30s default aborts mid-reasoning with an empty result.
    timeoutMs: 90_000,
  });

  const raw = salvageJson(result.content);
  if (typeof raw !== 'object' || raw === null) {
    throw new TextLlmError('文本模型返回了无法解析的内容', 'upstream');
  }
  const obj = raw as Record<string, unknown>;
  const confIn = (typeof obj.confidence === 'object' && obj.confidence !== null ? obj.confidence : {}) as Record<string, unknown>;

  const strField = (key: string, max: number): string | null => {
    const v = clampStr(obj[key], max);
    return v;
  };

  let headcount: number | null = null;
  if (typeof obj.headcount === 'number' && Number.isFinite(obj.headcount) && obj.headcount > 0) {
    headcount = Math.min(Math.round(obj.headcount), 100000);
  }

  let courses: string[] = [];
  if (Array.isArray(obj.courses)) {
    courses = obj.courses
      .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      .map((c) => c.trim().slice(0, 60))
      .slice(0, 20);
  }

  let suggestedMaterials: ParsedPlan['suggestedMaterials'] = [];
  if (Array.isArray(obj.suggestedMaterials)) {
    for (const m of obj.suggestedMaterials) {
      if (typeof m !== 'object' || m === null) continue;
      const mm = m as Record<string, unknown>;
      const materialId = typeof mm.materialId === 'string' ? mm.materialId : '';
      if (!(materialId in MATERIALS)) continue;
      const quantity =
        typeof mm.quantity === 'number' && Number.isFinite(mm.quantity) && mm.quantity >= 1
          ? Math.min(Math.round(mm.quantity), 10000)
          : 1;
      suggestedMaterials.push({
        materialId,
        quantity,
        reason: typeof mm.reason === 'string' ? mm.reason.trim().slice(0, 80) : '',
      });
      if (suggestedMaterials.length >= 12) break;
    }
  }

  const confidence: Record<string, Confidence> = {};
  const stringFields: [string, string | null][] = [
    ['name', strField('name', 60)],
    ['school', strField('school', 80)],
    ['theme', strField('theme', 80)],
    ['activityDate', strField('activityDate', 40)],
    ['location', strField('location', 100)],
    ['audience', strField('audience', 60)],
  ];
  const parsed: ParsedPlan = {
    name: stringFields[0]![1],
    school: stringFields[1]![1],
    theme: stringFields[2]![1],
    activityDate: stringFields[3]![1],
    location: stringFields[4]![1],
    audience: stringFields[5]![1],
    headcount,
    courses,
    suggestedMaterials,
  };

  for (const [key, value] of stringFields) {
    const base = clampConfidence(confIn[key]);
    confidence[key] = value === null ? 'none' : enforceProvenance(value, base === 'none' ? 'medium' : base, text);
  }
  confidence.headcount = headcount === null ? 'none' : clampConfidence(confIn.headcount) === 'none' ? 'medium' : clampConfidence(confIn.headcount);
  confidence.courses = courses.length === 0 ? 'none' : clampConfidence(confIn.courses) === 'none' ? 'medium' : clampConfidence(confIn.courses);

  return { parsed, confidence, model: result.model, durationMs: result.durationMs };
}

/** The material-suggestion prompt shares the no-invention discipline but reasons over confirmed project data. */
const SUGGEST_SYSTEM = `你是研学机构的活动物料策划专家。用户会给你一次研学活动的确认信息，你要给出这次活动需要制作的视觉物料清单。

只输出一个 JSON 对象：{"materials": [{"materialId":"","quantity":1,"reason":""}]}

规则：
1. materialId 只能从这个闭集选：${MATERIAL_IDS.join(' ')}
   含义：banner=研学条幅 poster=宣传海报 backdrop=活动背景板 flag=队旗/营旗 sign=手举牌 badge=胸牌/工作证 handbook=研学手册 certificate=研学证书 wristband=分队手环 award=结营奖状 tent-card=桌牌/座签 itinerary=行程单 checkin=打卡任务卡 rollup=易拉宝 social=朋友圈海报
2. 按活动的实际需要推理数量：胸牌=人数（导师可另加少量）、队旗/手环=分队数（按人数推断，一般30人左右一队）、手举牌每队1-2个、海报/条幅/背景板/证书通常1类1份设计、手册=人数或人手一册。
3. 研学活动的典型标配：主视觉海报、条幅、背景板（有开营/结营仪式时）、队旗、胸牌、手册。一日短线活动可精简；多日营应更完整。
4. quantity 是正整数，reason 是一句给人看的中文理由（含数量依据）。
5. 只列这次活动真正需要的，不确定的不要列，最多12项。`;

export interface SuggestInput {
  name: string;
  school: string | null;
  theme: string | null;
  activityDate: string | null;
  location: string | null;
  audience: string | null;
  headcount: number | null;
  courses: string[];
  notes?: string | null;
  headcountOverride?: number | null;
}

export interface SuggestResult {
  materials: { materialId: string; quantity: number; reason: string }[];
  model: string;
  durationMs: number;
}

/** Fixed business-rule checklist — the honest degradation when the LLM is unavailable. */
export function fallbackSuggest(input: SuggestInput): SuggestResult['materials'] {
  const headcount = input.headcountOverride ?? input.headcount ?? 30;
  const teams = Math.max(1, Math.round(headcount / 30));
  return [
    { materialId: 'poster', quantity: 1, reason: '活动主视觉，宣传与现场导视通用' },
    { materialId: 'banner', quantity: 1, reason: '集合点与车队悬挂的研学条幅' },
    { materialId: 'backdrop', quantity: 1, reason: '开营/结营仪式合影背景板' },
    { materialId: 'flag', quantity: teams, reason: `按约30人一队估算共${teams}个分队，每队一面队旗` },
    { materialId: 'badge', quantity: headcount, reason: `每位学员一枚胸牌，按人数${headcount}人配置` },
    { materialId: 'handbook', quantity: headcount, reason: `研学手册人手一册，按人数${headcount}人配置` },
    { materialId: 'certificate', quantity: 1, reason: '结营证书设计稿，按人数印制' },
  ];
}

export async function suggestMaterials(input: SuggestInput): Promise<SuggestResult> {
  const lines = [
    `活动名称：${input.name}`,
    input.school ? `组织方/学校：${input.school}` : null,
    input.theme ? `活动主题：${input.theme}` : null,
    input.activityDate ? `活动时间：${input.activityDate}` : null,
    input.location ? `活动地点：${input.location}` : null,
    input.audience ? `参与对象：${input.audience}` : null,
    `参与人数：${input.headcountOverride ?? input.headcount ?? '未知'}`,
    input.courses.length ? `课程环节：${input.courses.join('、')}` : null,
    input.notes ? `补充说明：${input.notes}` : null,
  ].filter((x): x is string => typeof x === 'string');

  const result = await callTextLlm({
    system: SUGGEST_SYSTEM,
    user: `研学活动信息：\n${lines.join('\n')}`,
    maxTokens: 4000,
    temperature: 0.3,
    timeoutMs: 60_000,
  });

  const raw = salvageJson(result.content);
  if (typeof raw !== 'object' || raw === null) {
    throw new TextLlmError('文本模型返回了无法解析的内容', 'upstream');
  }
  const arr = (raw as Record<string, unknown>).materials;
  const materials: SuggestResult['materials'] = [];
  if (Array.isArray(arr)) {
    for (const m of arr) {
      if (typeof m !== 'object' || m === null) continue;
      const mm = m as Record<string, unknown>;
      const materialId = typeof mm.materialId === 'string' ? mm.materialId : '';
      if (!(materialId in MATERIALS)) continue;
      const quantity =
        typeof mm.quantity === 'number' && Number.isFinite(mm.quantity) && mm.quantity >= 1
          ? Math.min(Math.round(mm.quantity), 10000)
          : 1;
      materials.push({
        materialId,
        quantity,
        reason: typeof mm.reason === 'string' ? mm.reason.trim().slice(0, 80) : '',
      });
      if (materials.length >= 12) break;
    }
  }
  if (materials.length === 0) throw new TextLlmError('文本模型未给出有效物料建议', 'upstream');
  return { materials, model: result.model, durationMs: result.durationMs };
}
