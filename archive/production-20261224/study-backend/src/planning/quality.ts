/**
 * 质量门（确定性部分）。
 *
 * G1 结构与数据：必填、日期、时间冲突、金额与来源、成果版本；
 * G3 安全与交付前提：带队教师、应急联系人、保险。
 * G2（教学质量、适龄性等需要专业判断的审查）不在这里执行——这里如实报告「未执行」，
 * 由用户在对话里请研学 Agent 审查。软评分永远不能把这里的阻断项抹掉。
 */
import { artifactAudience, handbookView } from './handbook.ts';
import { computeBudget } from './budget.ts';
import { factMismatches, ratioOf } from './facts.ts';
import type { HubItemStatus } from './hub.ts';
import { ARTIFACT_LABEL, PROPOSAL_MODULES, REQUIREMENT_FIELDS, type PlanningDoc, type StageKey } from './model.ts';

export interface QualityIssue {
  id: string;
  gate: 'G1' | 'G3';
  severity: 'blocker' | 'warning';
  stage: StageKey;
  message: string;
  /** 只阻断最终交付；仍引导用户回到可处理该问题的阶段。 */
  deliveryOnly?: true;
  /** 关联的条目编号（行程、成本项、成果）。 */
  ref: string | null;
}

export interface QualityReport {
  issues: QualityIssue[];
  /** 没有阻断项。只代表确定性检查，不代表教学质量已审查。 */
  hardPass: boolean;
  gates: {
    G1: { status: 'pass' | 'fail'; blockers: number; warnings: number };
    G2: { status: 'not_run' | 'reviewed' | 'stale'; note: string; errors: number; warnings: number; suggestions: number };
    G3: { status: 'pass' | 'fail'; blockers: number; warnings: number };
  };
  checkedRevision: number;
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function tripDays(doc: Pick<PlanningDoc, 'requirements'>): number | null {
  const start = doc.requirements.startDate?.value;
  const end = doc.requirements.endDate?.value;
  if (typeof start !== 'string' || typeof end !== 'string') return null;
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
  return days >= 1 ? days : null;
}

/**
 * today：北京时间的自然日 YYYY-MM-DD，用来判断报价是否过期。
 * hub：企业库报价的当前状态（按成本项编号）；不提供时只做快照本身的检查。
 */
export function runQuality(doc: PlanningDoc, today: string, hub?: Map<string, HubItemStatus>): QualityReport {
  const issues: QualityIssue[] = [];
  const add = (gate: QualityIssue['gate'], severity: QualityIssue['severity'], stage: StageKey, message: string, ref: string | null = null, deliveryOnly = false) => {
    issues.push({ id: `${gate}-${issues.length + 1}`, gate, severity, stage, message, ref, ...(deliveryOnly ? { deliveryOnly: true } : {}) });
  };
  const value = (key: string) => doc.requirements[key]?.value ?? null;

  // ── 需求 ─────────────────────────────────────────────
  const missingCore = Object.entries(REQUIREMENT_FIELDS).filter(([key, spec]) => spec.core && value(key) === null).map(([, spec]) => spec.label);
  if (missingCore.length) add('G1', 'blocker', 'requirements', `核心信息还没填：${missingCore.join('、')}`);
  const pending = Object.entries(doc.requirements).filter(([key, field]) => field.value !== null && field.status === 'pending' && REQUIREMENT_FIELDS[key]).map(([key]) => REQUIREMENT_FIELDS[key]!.label);
  if (pending.length) add('G1', 'warning', 'requirements', `这些信息还没有确认：${pending.join('、')}`);
  const start = value('startDate');
  const end = value('endDate');
  if (typeof start === 'string' && typeof end === 'string' && end < start) add('G1', 'blocker', 'requirements', '结束日期早于开始日期');
  if (value('students') === 0) add('G1', 'blocker', 'requirements', '学生人数不能是 0');

  // ── 课程行程 ─────────────────────────────────────────
  const days = tripDays(doc);
  if (doc.itinerary.length === 0) add('G1', 'blocker', 'curriculum', '还没有安排任何课程行程');
  const byDay = new Map<number, typeof doc.itinerary>();
  for (const item of doc.itinerary) {
    if (minutes(item.endAt) <= minutes(item.startAt)) add('G1', 'blocker', 'curriculum', `第 ${item.day} 天「${item.title}」的结束时间不晚于开始时间`, item.itemId);
    if (days !== null && item.day > days) add('G1', 'blocker', 'curriculum', `「${item.title}」排在第 ${item.day} 天，但活动只有 ${days} 天`, item.itemId);
    if (item.kind === 'course' && !item.objective) add('G1', 'warning', 'curriculum', `第 ${item.day} 天课程「${item.title}」还没有写学习目标`, item.itemId);
    byDay.set(item.day, [...(byDay.get(item.day) ?? []), item]);
  }
  for (const [day, items] of byDay) {
    const sorted = [...items].sort((a, b) => minutes(a.startAt) - minutes(b.startAt));
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1]!;
      const cur = sorted[i]!;
      // 换了地点却一分钟路程都没留。实测车程够不够要接地图才知道，这里只查最明显的一种。
      if (cur.startAt === prev.endAt && prev.kind !== 'transfer' && cur.kind !== 'transfer' && prev.location && cur.location && prev.location.trim() !== cur.location.trim()) {
        add('G1', 'warning', 'curriculum', `第 ${day} 天「${prev.title}」（${prev.location}）一结束就是「${cur.title}」（${cur.location}），两处地点不同，中间没有留路上的时间`, cur.itemId);
      }
      if (minutes(cur.startAt) < minutes(prev.endAt)) add('G1', 'blocker', 'curriculum', `第 ${day} 天「${prev.title}」（${prev.startAt}–${prev.endAt}）和「${cur.title}」（${cur.startAt}–${cur.endAt}）时间重叠`, cur.itemId);
    }
  }
  // 周一去博物馆、科技馆这类场馆：多数周一闭馆，提醒向场馆确认。
  if (typeof start === 'string') {
    for (const item of doc.itinerary) {
      const date = new Date(Date.parse(`${start}T00:00:00Z`) + (item.day - 1) * 86_400_000);
      const venue = /博物馆|博物院|科技馆|纪念馆|美术馆|展览馆/.exec(`${item.location ?? ''} ${item.title}`)?.[0];
      if (venue && date.getUTCDay() === 1) add('G1', 'warning', 'curriculum', `第 ${item.day} 天（${date.getUTCMonth() + 1} 月 ${date.getUTCDate()} 日）是星期一，多数${venue}周一闭馆，请确认「${item.title}」当天能进`, item.itemId);
    }
  }
  if (days !== null && doc.itinerary.length > 0) {
    const empty = Array.from({ length: days }, (_, i) => i + 1).filter((day) => !byDay.has(day));
    if (empty.length) add('G1', 'warning', 'curriculum', `第 ${empty.join('、')} 天还没有安排`);
  }

  // ── 资源与预算 ───────────────────────────────────────
  const budget = computeBudget(doc);
  // 天数和住宿对不对得上。
  const lodging = doc.budgetItems.some((i) => i.category === 'lodging') || doc.resources.some((r) => r.category === 'lodging');
  if (days === 1 && lodging) add('G1', 'warning', 'resources', '活动只有 1 天，但资源或预算里有住宿，请核对是不是当日往返');
  if (days !== null && days > 1 && !lodging && (doc.budgetItems.length > 0 || doc.resources.length > 0)) add('G1', 'warning', 'resources', `活动共 ${days} 天，资源和预算里都没有住宿`);
  if (doc.budgetItems.length === 0) add('G1', 'blocker', 'resources', '成本预算表还是空的');
  if (budget.unpricedCount > 0) add('G1', 'blocker', 'resources', `有 ${budget.unpricedCount} 个成本项没有单价（未核算），合计不是完整成本`);
  for (const item of doc.budgetItems) {
    const snap = item.hubRef?.snapshot;
    if (snap?.validUntil && snap.validUntil < today) {
      add('G1', 'warning', 'resources', `「${item.name}」用的企业库报价快照已于 ${snap.validUntil} 过期，请到企业库核对最新报价`, item.itemId);
      if (item.validUntil === snap.validUntil) continue;
    }
    if (item.validUntil && item.validUntil < today) add('G1', 'warning', 'resources', `「${item.name}」的报价已于 ${item.validUntil} 过期`, item.itemId);
  }
  for (const status of hub?.values() ?? []) {
    if (status.removed) add('G1', 'warning', 'resources', `「${status.itemName}」引用的企业库报价已被删除，这里保留的是当时的快照`, status.itemId);
    else if (status.changed) add('G1', 'warning', 'resources', `企业库里「${status.itemName}」的报价已有新版本（第 ${status.currentRevision} 版），这里用的是第 ${status.snapshotRevision ?? '-'} 版的快照；核对后可以选择更新`, status.itemId);
  }
  const soft = doc.budgetItems.filter((item) => item.unitPriceMinor !== null && (item.priceSource === 'reference' || item.priceSource === 'estimate')).length;
  if (soft > 0) add('G1', 'warning', 'resources', `有 ${soft} 个成本项用的是估算或参考价，签约前需要换成供应商报价`);
  if (budget.budgetMinor === null && doc.budgetItems.length > 0) add('G1', 'warning', 'resources', `项目预算算不出来，缺：${budget.missing.join('、')}`);
  if (budget.remainingMinor !== null && budget.remainingMinor < 0) add('G1', 'blocker', 'resources', '已核算成本超过项目预算');
  const unsettled = doc.resources.filter((r) => r.availability === 'unknown' || r.availability === 'pending');
  if (unsettled.length) add('G1', 'warning', 'resources', `有 ${unsettled.length} 个资源的档期还没确认：${unsettled.slice(0, 5).map((r) => r.name).join('、')}`);
  for (const r of doc.resources.filter((r) => r.availability === 'unavailable')) add('G1', 'blocker', 'resources', `资源「${r.name}」已标记为档期不可用，需要更换`, r.resourceId);

  // ── 成果 ─────────────────────────────────────────────
  // 预算表等导出件是确认之后才生成的下游成果：过期只拦正式交付，不拦上游阶段重新确认。
  for (const audience of ['student', 'teacher'] as const) {
    const book = doc.handbooks?.[audience];
    if (!book) continue;
    const name = audience === 'student' ? '学生手册' : '教师带队手册';
    const files = doc.artifacts.filter(a => artifactAudience(a.type) === audience && a.handbookVersion === book.version && !a.stale && a.url);
    if (!handbookView(doc, audience).ready) add('G1','blocker','handbook', name + '正文不完整或需要重新核对');
    for (const chapter of Object.values(book.chapters)) {
      if (!chapter.stale) for (const mismatch of factMismatches(doc, chapter.content)) add('G1', 'warning', 'handbook', `${name}正文${mismatch}，请核对`);
    }
    if (!files.length) add('G1','blocker','handbook', name + '还没有登记当前版本的文件');
    else if (files.some(a => a.reviewStatus !== 'approved')) add('G1','blocker','handbook', name + '当前版本的文件还没有全部人工审核通过');
  }
  for (const artifact of doc.artifacts) {
    const audience = artifactAudience(artifact.type);
    if (audience && doc.handbooks?.[audience]) continue; // 旧文件只保留历史，不阻塞已重出的当前版。
    if (artifact.stale) add('G1', 'blocker', artifact.type === 'proposal' ? 'proposal' : artifact.type === 'student_handbook' || artifact.type === 'teacher_handbook' ? 'handbook' : 'delivery', `${ARTIFACT_LABEL[artifact.type]}「${artifact.title}」已过期（${artifact.staleReason ?? '上游数据已修改'}），需要按当前版本重做`, artifact.artifactId);
  }
  // 方案：在工作台里分模块写的，要 12 个模块齐全且都不过期；整份文件登记的（旧流程），有一份有效的即可。
  const written = PROPOSAL_MODULES.filter((m) => doc.proposal[m.key]);
  if (written.length > 0) {
    const absent = PROPOSAL_MODULES.filter((m) => !doc.proposal[m.key]);
    if (absent.length) add('G1', 'blocker', 'proposal', `方案还缺 ${absent.length} 个模块：${absent.map((m) => m.title).join('、')}`);
    for (const m of written) {
      const section = doc.proposal[m.key]!;
      // 正文里的人数、天数和策划数据对不上（已过期的模块本来就要重看，不重复报）。
      if (!section.stale) for (const mismatch of factMismatches(doc, section.content)) add('G1', 'warning', 'proposal', `方案「${m.title}」正文${mismatch}，请核对`, m.key);
      if (section.stale) add('G1', 'blocker', 'proposal', `方案「${m.title}」已过期（${section.staleReason ?? '上游数据已修改'}），需要核对后重写或确认`, m.key);
    }
  } else if (!doc.artifacts.some((a) => a.type === 'proposal')) add('G1', 'blocker', 'proposal', '还没有研学方案');
  // 方案的完整模块可直接导出；历史附件则由运营打开核对并明确通过审核。
  // 只有登记记录、PPT 或仍是草稿的链接不能替代方案与手册。
  const hasApprovedFile = (type: 'proposal' | 'student_handbook' | 'teacher_handbook') => doc.artifacts.some(a => {
    if (a.type !== type || a.stale || a.reviewStatus !== 'approved' || !a.url ||
        !/^(\/[^/\\]|https?:\/\/[^/])/i.test(a.url)) return false;
    try {
      const url = new URL(a.url, 'https://planning.invalid');
      return !url.username && !url.password && url.pathname !== '/' && !/\.pptx?$/i.test(decodeURIComponent(url.pathname));
    } catch { return false; }
  });
  const needFile = (stage: StageKey, message: string) => add('G1', 'blocker', stage, message, null, true);
  if (written.length === 0 && !hasApprovedFile('proposal'))
    needFile('proposal', '缺当前可交付的研学方案：请写完工作台方案，或登记并审核完整方案文件（不能用 PPT 代替）');
  for (const [type, label] of [['student_handbook', '学生手册'], ['teacher_handbook', '教师带队手册']] as const) {
    if (!hasApprovedFile(type)) needFile('handbook', `缺当前可交付的${label}：请登记可下载的文件，打开核对后通过审核`);
  }

  // ── G3 安全与交付前提 ────────────────────────────────
  const teachers = value('teachers');
  if (teachers === null) add('G3', 'blocker', 'requirements', '带队教师人数还没确认，无法核对师生配比');
  else if (teachers === 0) add('G3', 'blocker', 'requirements', '带队教师人数为 0');
  // 师生比：标准值见 ./standards.ts（小学 1:15，其余 1:20，可按部署调整）。
  const ratio = ratioOf(doc);
  if (ratio?.uncertain) {
    const insufficient = ratio.perTeacher > ratio.max;
    const needed = insufficient ? `，至少需要 ${Math.ceil(ratio.students / ratio.max)} 名带队教师` : '';
    add('G3', insufficient ? 'blocker' : 'warning', 'requirements', `未识别学段，师生比暂按较严格的 1:${ratio.max} 核对${needed}，请补充学段`);
  } else if (ratio && ratio.perTeacher > ratio.max) {
    add('G3', 'blocker', 'requirements', `${ratio.students} 名学生只有 ${ratio.teachers} 名带队教师，师生比 1:${Number(ratio.perTeacher.toFixed(1))}，超过${ratio.primary ? '小学' : '中学'} 1:${ratio.max} 的标准；至少需要 ${Math.ceil(ratio.students / ratio.max)} 名带队教师`);
  }
  if (value('contact') === null) add('G3', 'blocker', 'requirements', '还没有项目联系人（应急联络人）');
  const hasInsurance = doc.budgetItems.some((i) => i.category === 'insurance') || doc.resources.some((r) => r.category === 'insurance');
  if (!hasInsurance) add('G3', 'blocker', 'resources', '预算和资源里都没有保险，正式交付前需要核实保险保障');
  if (doc.requirements.specialCare?.status === 'pending' && value('specialCare') !== null) add('G3', 'warning', 'requirements', '特殊照护要求还没有和校方确认');

  const count = (gate: 'G1' | 'G3', severity: QualityIssue['severity']) => issues.filter((i) => i.gate === gate && i.severity === severity).length;
  const gate = (name: 'G1' | 'G3') => ({ status: count(name, 'blocker') ? 'fail' as const : 'pass' as const, blockers: count(name, 'blocker'), warnings: count(name, 'warning') });
  return {
    issues,
    hardPass: !issues.some((i) => i.severity === 'blocker'),
    gates: {
      G1: gate('G1'),
      // G2 是审查者的意见，如实转述它的状态；无论结论如何都不影响上面的 hardPass。
      G2: doc.review
        ? {
            status: doc.review.stale ? 'stale' : 'reviewed',
            note: doc.review.stale ? `审查依据的是第 ${doc.review.inputRevision} 版，之后数据又改过，意见可能已不适用。` : `${doc.review.by === 'agent' ? '研学 Agent' : '用户'}依据第 ${doc.review.inputRevision} 版给出的审查意见，仅供参考，不是系统判定。`,
            errors: doc.review.issues.filter((i) => i.level === 'error').length,
            warnings: doc.review.issues.filter((i) => i.level === 'warning').length,
            suggestions: doc.review.issues.filter((i) => i.level === 'suggestion').length,
          }
        : { status: 'not_run', note: '教学质量、适龄性和内容一致性需要专业审查，这里没有执行。可以在对话里请研学 Agent 审查方案。', errors: 0, warnings: 0, suggestions: 0 },
      G3: gate('G3'),
    },
    checkedRevision: doc.revision,
  };
}
