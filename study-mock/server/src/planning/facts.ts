/**
 * 方案和手册里的「事实块」：查得到、算得出的内容由程序直接从策划数据生成，模型只写叙述。
 *
 * 为什么：同一个人数、同一张行程表原来要由模型在方案、学生手册、教师手册里各抄一遍，
 * 抄错发现不了，改一个数要重写一批。事实块在读取和导出时现算，数据一改就跟着变。
 *
 * 只对用新方式写的模块生效（section.programFacts）。改造前写好的正文里已经有模型抄的表格，
 * 原样保留、不叠加事实块，免得同一张表出现两遍。
 */
import { computeBudget } from './budget.ts';
import { studentHandbookContainsPrivate, type Audience } from './handbook.ts';
import { CATEGORY_LABEL, REQUIREMENT_FIELDS, type ItineraryItem, type PlanningDoc } from './model.ts';
import { tripDays } from './quality.ts';
import { standards } from './standards.ts';

const PENDING = '待确认';
const KIND: Record<ItineraryItem['kind'], string> = { course: '课程', transfer: '交通', meal: '用餐', rest: '休息', other: '其他' };

const raw = (doc: PlanningDoc, key: string) => doc.requirements[key]?.value ?? null;
function text(doc: PlanningDoc, key: string): string {
  const value = raw(doc, key);
  if (value === null) return PENDING;
  const spec = REQUIREMENT_FIELDS[key];
  if (spec?.type === 'enum') return spec.options?.find((o) => o.value === value)?.label ?? String(value);
  return String(value);
}
const cnDate = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return `${y}年${m}月${d}日`; };
export function datesText(doc: PlanningDoc): string {
  const start = raw(doc, 'startDate'), end = raw(doc, 'endDate');
  if (typeof start !== 'string') return PENDING;
  return typeof end === 'string' && end !== start ? `${cnDate(start)}至${cnDate(end)}` : cnDate(start);
}
/** 活动天数；起止日期不全时为 null。和质量门用同一个算法。 */
export const daysOf = (doc: PlanningDoc): number | null => tripDays(doc);
/** 师生比：每名带队教师对应多少名学生；人数不全时为 null。 */
export function ratioOf(doc: PlanningDoc): { students: number; teachers: number; perTeacher: number; max: number; primary: boolean } | null {
  const students = raw(doc, 'students'), teachers = raw(doc, 'teachers');
  if (typeof students !== 'number' || typeof teachers !== 'number' || students <= 0 || teachers <= 0) return null;
  const primary = raw(doc, 'schoolStage') === 'primary' || /小学/.test(String(raw(doc, 'grade') ?? ''));
  return { students, teachers, perTeacher: students / teachers, max: primary ? standards().ratio.primary : standards().ratio.secondary, primary };
}
const ratioText = (doc: PlanningDoc) => { const r = ratioOf(doc); return r ? `1:${Number(r.perTeacher.toFixed(1))}` : PENDING; };
const yuan = (minor: number) => `${(minor / 100).toLocaleString('zh-CN', { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 })} 元`;
const cell = (value: string) => value.replace(/\|/g, '／').replace(/\s*\n\s*/g, ' ');
const table = (head: string[], rows: string[][]) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`)].join('\n');
const pairs = (rows: [string, string][]) => table(['项目', '内容'], rows);

const sorted = (doc: PlanningDoc) => [...doc.itinerary].sort((a, b) => a.day - b.day || a.startAt.localeCompare(b.startAt));
const hasInsurance = (doc: PlanningDoc) => doc.budgetItems.some((i) => i.category === 'insurance') || doc.resources.some((r) => r.category === 'insurance');

function itineraryTable(doc: PlanningDoc): string {
  const items = sorted(doc);
  if (items.length === 0) return '（课程规划里还没有行程）';
  const days = [...new Set(items.map((i) => i.day))];
  return days.map((day) => {
    const rows = items.filter((i) => i.day === day).map((i) => [`${i.startAt}–${i.endAt}`, i.title, KIND[i.kind], i.location ?? '']);
    return `${days.length > 1 ? `**第 ${day} 天**\n\n` : ''}${table(['时间', '环节', '类型', '地点'], rows)}`;
  }).join('\n\n');
}

function budgetBlock(doc: PlanningDoc): string {
  if (doc.budgetItems.length === 0) return '（成本预算表还是空的）';
  const budget = computeBudget(doc);
  const rows = budget.byCategory.map((c) => [c.label, String(c.items), c.unpriced ? `${yuan(c.costMinor)}（另有 ${c.unpriced} 项未核算）` : yuan(c.costMinor)]);
  rows.push(['合计', String(doc.budgetItems.length), budget.complete ? yuan(budget.costMinor) : `${yuan(budget.costMinor)}（有 ${budget.unpricedCount} 项未核算，不是完整成本）`]);
  const perStudent = budget.complete && budget.costPerStudentMinor !== null ? `\n\n每名学生分摊：${yuan(budget.costPerStudentMinor)}` : '';
  return `${table(['费用类别', '项数', '小计'], rows)}${perStudent}`;
}

/** 方案模块的事实块（Markdown）。没有事实块的模块（背景、目标、亮点、内容、评价、任务单）返回 null。 */
export function proposalFacts(doc: PlanningDoc, key: string): string | null {
  switch (key) {
    case 'm02': return pairs([['学校', text(doc, 'school')], ['学段', text(doc, 'schoolStage')], ['年级', text(doc, 'grade')],
      ['学生人数', raw(doc, 'students') === null ? PENDING : `${raw(doc, 'students')} 人`], ['带队教师', raw(doc, 'teachers') === null ? PENDING : `${raw(doc, 'teachers')} 人`], ['师生比', ratioText(doc)]]);
    case 'm03': return pairs([['课程主题', text(doc, 'theme')]]);
    case 'm04': {
      const places = [...new Set(sorted(doc).map((i) => i.location).filter((v): v is string => Boolean(v)))];
      const bases = doc.resources.filter((r) => r.category === 'base').map((r) => r.name);
      return pairs([['出发地', text(doc, 'departure')], ['目的地', text(doc, 'destination')],
        ['活动地点', places.length ? places.join('、') : PENDING], ...(bases.length ? [['研学基地', bases.join('、')] as [string, string]] : [])]);
    }
    case 'm06': { const days = daysOf(doc); return `${pairs([['活动日期', datesText(doc)], ['活动天数', days === null ? PENDING : `${days} 天`]])}\n\n${itineraryTable(doc)}`; }
    case 'm09': {
      const resources = doc.resources.length ? table(['类别', '名称'], doc.resources.map((r) => [CATEGORY_LABEL[r.category], r.name])) : '（资源清单还是空的）';
      const prefs = (['transportPref', 'lodgingPref', 'mealPref'] as const).filter((k) => raw(doc, k) !== null).map((k) => [REQUIREMENT_FIELDS[k]!.label, text(doc, k)] as [string, string]);
      return [resources, budgetBlock(doc), ...(prefs.length ? [pairs(prefs)] : [])].join('\n\n');
    }
    case 'm10': return pairs([['学生人数', raw(doc, 'students') === null ? PENDING : `${raw(doc, 'students')} 人`], ['带队教师', raw(doc, 'teachers') === null ? PENDING : `${raw(doc, 'teachers')} 人`],
      ['师生比', ratioText(doc)], ['应急联系人', text(doc, 'contact')], ['特殊照护要求', raw(doc, 'specialCare') === null ? '未登记' : text(doc, 'specialCare')],
      ['保险', hasInsurance(doc) ? '已列入资源或预算' : '资源和预算里还没有保险']]);
    default: return null;
  }
}

/** 这个模块现在该不该带事实块：还没写的、用新方式写的带；改造前写的不带。 */
export function sectionFacts(doc: PlanningDoc, key: string): string | null {
  const section = doc.proposal[key];
  return section && !section.programFacts ? null : proposalFacts(doc, key);
}

/**
 * 手册章节的事实块。手册的排版按行分段、不认表格，所以这里是一行一条。
 * 学生版不带内部信息：逐行过学生手册的隐私检查，过不了的那一行不出现。
 */
export function handbookFacts(doc: PlanningDoc, audience: Audience, key: string): string | null {
  const schedule = () => { const items = sorted(doc); const multi = new Set(items.map((i) => i.day)).size > 1;
    return items.map((i) => `${multi ? `第 ${i.day} 天 ` : ''}${i.startAt}–${i.endAt} ${i.title}${i.location ? `（${i.location}）` : ''}`); };
  let lines: string[] | null = null;
  if (audience === 'student') {
    if (key === 'intro') lines = [`学校：${text(doc, 'school')}`, `年级：${text(doc, 'grade')}`, `课程主题：${text(doc, 'theme')}`, `活动日期：${datesText(doc)}`, `目的地：${text(doc, 'destination')}`];
    if (key === 'schedule') lines = schedule();
    lines = lines?.filter((line) => !studentHandbookContainsPrivate(doc, line)) ?? null;
  } else {
    if (key === 'staffing') lines = [`学生人数：${raw(doc, 'students') === null ? PENDING : `${raw(doc, 'students')} 人`}`, `带队教师：${raw(doc, 'teachers') === null ? PENDING : `${raw(doc, 'teachers')} 人`}`, `师生比：${ratioText(doc)}`, `项目联系人：${text(doc, 'contact')}`];
    if (key === 'schedule') lines = [`活动日期：${datesText(doc)}`, ...schedule()];
    if (key === 'emergency') lines = [`应急联系人：${text(doc, 'contact')}`, `特殊照护要求：${raw(doc, 'specialCare') === null ? '未登记' : text(doc, 'specialCare')}`, `保险：${hasInsurance(doc) ? '已列入资源或预算' : '资源和预算里还没有保险'}`];
  }
  return lines && lines.length ? lines.join('\n') : null;
}

// ── 正文里的数字和策划数据对不对得上 ─────────────────────────────

/** 「每组 20 名学生」「至少 2 名带队教师」这类不是在说总数。 */
const PARTIAL = /[每各]|至少|不超过|不少于|以内|小组|一组|一队|一车|一班/;
function mentions(body: string, patterns: RegExp[], skipPartial: boolean): { n: number; quote: string }[] {
  const found: { n: number; quote: string }[] = [];
  for (const pattern of patterns) for (const match of body.matchAll(pattern)) {
    if (skipPartial && PARTIAL.test(body.slice(Math.max(0, match.index - 6), match.index))) continue;
    found.push({ n: Number(match[1]), quote: match[0].replace(/\s+/g, ' ').trim() });
  }
  return found;
}

/**
 * 正文里写的学生人数、带队教师人数、活动天数和策划数据不一致的地方。只报有把握的：
 * 学生人数只看量级接近总数的（不到一半的多半是在说分组），阿拉伯数字以外的写法不看。
 */
export function factMismatches(doc: PlanningDoc, body: string): string[] {
  const out: string[] = [];
  const students = raw(doc, 'students'), teachers = raw(doc, 'teachers'), days = daysOf(doc);
  if (typeof students === 'number') {
    for (const m of mentions(body, [/(\d{2,5})\s*(?:名|位|个)?\s*(?:学生|同学|学员)/g, /(?:学生|同学|学员)(?:人数)?\s*(?:共|为|约|：|:)?\s*(\d{2,5})\s*(?:人|名)/g], true)) {
      if (m.n !== students && m.n * 2 >= students) out.push(`写的是「${m.quote}」，策划数据里学生人数是 ${students}`);
    }
  }
  if (typeof teachers === 'number') {
    for (const m of mentions(body, [/(\d{1,3})\s*(?:名|位|个)?\s*带队(?:教师|老师)/g, /带队(?:教师|老师)(?:人数)?\s*(?:共|为|：|:)?\s*(\d{1,3})\s*(?:人|名|位)/g], true)) {
      if (m.n !== teachers) out.push(`写的是「${m.quote}」，策划数据里带队教师是 ${teachers} 人`);
    }
  }
  if (days !== null) {
    for (const m of mentions(body, [/(?:共|为期|历时|全程)\s*(\d{1,2})\s*天/g], false)) {
      if (m.n !== days) out.push(`写的是「${m.quote}」，策划数据里活动是 ${days} 天`);
    }
  }
  return [...new Set(out)];
}
