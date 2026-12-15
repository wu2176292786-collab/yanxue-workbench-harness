import { subtotalMinor, yuan } from './budget.ts';
import { checkedFile } from './handbook-store.ts';
/** 手册正文与附件分开：正文分受众、按章更新；通用策划快照只返回摘要。 */
import { HttpError } from '../errors.ts';
import { appendEvent, LIMITS, type Actor, type PlanningDoc, type Artifact } from './model.ts';
import { handbookFacts } from './facts.ts';
import { stageGate } from './service.ts';

export const CHAPTERS = {
  student: ['intro', 'packing', 'schedule', 'tasks', 'safety', 'evaluation'],
  teacher: ['staffing', 'rollcall', 'schedule', 'guidance', 'emergency', 'evaluation'],
};
export type Audience = keyof typeof CHAPTERS;
export interface HandbookChapter {
  content: string;
  inputRevision: number;
  source: Actor;
  updatedAt: number;
  stale: boolean;
  staleReason: string | null;
  /** 本章的事实由程序生成（./facts.ts），正文只是叙述；改造前写的章节没有这个标记。 */
  programFacts?: true;
}
export interface Handbook {
  version: number;
  revision: number;
  chapters: Record<string, HandbookChapter>;
}
export function audienceOf(value: unknown): Audience {
  if (value === 'student' || value === 'teacher') return value;
  throw new HttpError(400, 'invalid_audience', '请选择学生手册或教师带队手册');
}
export function artifactAudience(type: string): Audience | undefined {
  return type === 'student_handbook' ? 'student' : type === 'teacher_handbook' ? 'teacher' : undefined;
}
const compact = (text: string) => text.normalize('NFKC').replace(/[\s\u200b-\u200f\ufeff]/g, '').toLowerCase();
// 先取完整金额，再看后面的量词。人均两张纸、步行 4800 米等教学数量不算成本。
const FINANCE = /成本|费用|总价|金额|收费|票价|团费|餐费|车费|服务费|人均|分摊/g;
const AMOUNT = /^(?:合计|总计|预计|共计|为|约|共|每人|人民币|[:=()元,]){0,6}(\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]+)/;
const QUANTITY = /^(?:张|份|支|个|只|次|米|公里|步|分钟|小时|天|本|件|组|人(?!民币)|名|位|粒|页|条|种|瓶|克|公斤|千克|升)/;
function amountAfter(text: string): string | undefined {
  const match = AMOUNT.exec(text);
  return match && !QUANTITY.test(text.slice(match[0].length)) ? match[1] : undefined;
}
function containsBudgetAmount(doc: PlanningDoc, text: string): boolean {
  for (const match of text.matchAll(FINANCE)) {
    if (amountAfter(text.slice(match.index + match[0].length))) return true;
  }
  // 没写财务词时，仅在成本项名和预算数值一起出现时拦截，不按孤立数字屏蔽日期或人数。
  if (!/\d/.test(text)) return false;
  for (const item of doc.budgetItems) {
    const label = compact(item.name);
    if (!label || !text.includes(label) || item.unitPriceMinor === null) continue;
    const amounts = [yuan(item.unitPriceMinor), yuan(subtotalMinor(item)!)];
    for (const part of text.split(label).slice(1)) {
      const amount = amountAfter(part);
      if (!amount) continue;
      const [whole, fraction = ''] = amount.replace(/,/g, '').split('.');
      if (amounts.includes(`${whole}.${fraction.padEnd(2, '0')}`)) return true;
    }
  }
  return false;
}
export function studentHandbookContainsPrivate(doc: PlanningDoc, value: string): boolean {
  const text = compact(value);
  const privateValues = [doc.requirements.contact?.value, doc.requirements.specialCare?.value,
    ...doc.resources.map(r => r.provider), ...doc.budgetItems.map(i => i.hubRef?.snapshot.supplierName)];
  return /报价|预算|单价|供应商|收款|对公账户|联系人|通讯录|点名表|特殊照护|身份证|[¥￥$]\d|\d+(?:\.\d+)?(?:万|千)?元(?!素)|1[3-9]\d{9}|0\d{2,3}-?\d{7,8}|[\w.+-]+@[\w.-]+\.[a-z]+/.test(text.replace(/(\d)[-－](?=\d)/g, '$1'))
    || containsBudgetAmount(doc, text)
    || privateValues.some(v => typeof v === 'string' && compact(v).length >= 2 && text.includes(compact(v)));
}
function factsOf(doc: PlanningDoc, audience: Audience) {
  const facts: Record<string, string | number> = {};
  const keys = ['school','grade','startDate','endDate','destination','theme'];
  if (audience === 'teacher') keys.push('students','teachers','contact');
  for (const key of keys) {
    const value = doc.requirements[key]?.value;
    if (value != null && (audience === 'teacher' || !studentHandbookContainsPrivate(doc, String(value)))) facts[key] = value;
  }
  return facts;
}
export function handbookView(doc: PlanningDoc, audience: Audience, render = false) {
  const book = doc.handbooks?.[audience];
  const keys = CHAPTERS[audience];
  const chapters: Record<string, HandbookChapter> = {};
  for (const key of keys) {
    const item = book?.chapters[key];
    if (!item) continue;
    if (audience === 'student' && studentHandbookContainsPrivate(doc, item.content)) {
      if (render) throw new HttpError(409, 'handbook_private', '学生手册含不适合公开的信息，请先修改');
      chapters[key] = { ...item, content: '', stale: true, staleReason: '含不适合公开的信息，请重写本章' };
    } else chapters[key] = item;
  }
  // 事实块：给界面和助手看的单独返回；出文件时（render）直接拼在正文前面，排版那一侧不用知道这件事。
  const chapterFacts: Record<string, string> = {};
  for (const key of keys) {
    const item = chapters[key];
    if (item && !item.programFacts) continue;
    const facts = handbookFacts(doc, audience, key);
    if (!facts) continue;
    chapterFacts[key] = facts;
    if (render && item?.content) chapters[key] = { ...item, content: `${facts}\n${item.content}` };
  }
  const ready = keys.every(k => chapters[k]?.content && !chapters[k]?.stale);
  if (render && !ready) throw new HttpError(409, 'handbook_incomplete', '请补齐手册并核对过期的章节，再出文件');
  return { projectId: doc.projectId, revision: doc.revision, audience, version: book?.version ?? 0, chapters, facts: factsOf(doc, audience), chapterFacts, ready, keys };
}
export function handbookSummaries(doc: PlanningDoc) {
  const summary = (who: Audience) => {
    const view = handbookView(doc, who);
    return { version: view.version, ready: view.ready, count: Object.keys(view.chapters).length };
  };
  return { student: summary('student'), teacher: summary('teacher') };
}
export function invalidateDelivery(doc: PlanningDoc, reason: string) {
  for (const key of ['handbook','delivery'] as const) {
    const c = doc.confirmations[key];
    if (c) { c.stale = true; c.staleReason = reason; }
  }
}
export function editHandbook(current: PlanningDoc, audience: Audience, body: Record<string, unknown>, actor: Actor, now: number) {
  const doc = structuredClone(current);
  doc.handbooks ??= {};
  const book = doc.handbooks[audience] ??= { version: 0, revision: 0, chapters: {} } as Handbook;
  const changes = body.chapters === undefined ? {} : body.chapters;
  const keep = body.keep === undefined ? [] : body.keep;
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Array.isArray(keep))
    throw new HttpError(400, 'invalid_chapter', '手册正文应按章节提交');
  const keys = CHAPTERS[audience];
  let changed = false;
  for (const key of keep) {
    if (actor !== 'user') throw new HttpError(403, 'user_only', '仅本人可以核对并保留原文');
    if (typeof key !== 'string' || !keys.includes(key) || !book.chapters[key] || Object.hasOwn(changes, key))
      throw new HttpError(400, 'invalid_chapter', '请先选择要保留的原章节');
    const c = book.chapters[key]!;
    if (audience === 'student' && studentHandbookContainsPrivate(doc, c.content)) throw new HttpError(409, 'handbook_private', '请先删除学生手册中的内部信息');
    if (c.stale) {
      book.chapters[key] = { ...c, inputRevision: current.revision, updatedAt: now, source: actor, stale: false, staleReason: null };
      changed = true;
    }
  }
  for (const [key, raw] of Object.entries(changes)) {
    if (!keys.includes(key) || typeof raw !== 'string' || raw.length > LIMITS.sectionChars)
      throw new HttpError(400, 'invalid_chapter', '请检查手册章节名称、正文格式及长度');
    const old = book.chapters[key];
    const content = raw.trim();
    if (content === (old?.content ?? '')) continue;
    if (actor === 'agent' && old?.source === 'user') throw new HttpError(409, 'user_edited_section', '本章已由你编辑，请本人修改');
    if (audience === 'student' && studentHandbookContainsPrivate(doc, content)) throw new HttpError(400, 'handbook_private', '学生手册不能含成本、费用、报价、供应商或个人联络等内部信息');
    if (!content) delete book.chapters[key];
    // 助手新写的、以及从头写的章节用新方式（事实由程序生成）；用户接着改旧章节时保持旧方式。
    else book.chapters[key] = { content, source: actor, inputRevision: current.revision, updatedAt: now, stale: old?.stale ?? false, staleReason: old?.staleReason ?? null,
      ...(actor === 'agent' || !old || old.programFacts ? { programFacts: true as const } : {}) };
    changed = true;
  }
  if (!changed) return null;
  // 手册是方案之后的阶段：方案没经用户确认，Agent 不能先写手册（用户已同意先做后面的除外）。
  stageGate(current, actor, 'handbook');
  if (actor === 'agent' && doc.confirmations.handbook && !doc.confirmations.handbook.stale)
    throw new HttpError(403, 'user_only', '手册已经确认，请先由本人撤回确认');
  book.version++;
  book.revision = ++doc.revision;
  doc.updatedAt = now;
  doc.updatedBy = actor;
  for (const a of doc.artifacts) if (artifactAudience(a.type) === audience) {
    a.stale = true; a.staleReason = '手册正文已修改'; a.reviewStatus = 'draft';
  }
  invalidateDelivery(doc, '手册正文已修改');
  if (doc.review) doc.review.stale = true;
  appendEvent(doc, 'handbook', actor, (audience === 'student' ? '学生手册' : '教师带队手册') + '已更新至第 ' + book.version + ' 版', now);
  return { doc };
}
export function verifyHandbookFile(doc: PlanningDoc, type: Artifact['type'], version: unknown, inputRevision: number, url: string | null) {
  const audience = artifactAudience(type);
  if (!audience) return;
  const book = doc.handbooks?.[audience];
  if (!book && version === undefined) return; // 兼容历史的外部成果登记，不视为正文版。
  if (!book || version !== book.version || inputRevision < book.revision)
    throw new HttpError(409, 'handbook_version', '手册正文已变更，请按当前版本重新出件');
  handbookView(doc, audience, true);
  const prefix = '/study/api/projects/' + doc.projectId + '/planning/handbooks/' + audience + '/files/';
  const suffix = url?.startsWith(prefix) ? url.slice(prefix.length) : '';
  const name = /^v[1-9]\d*-r[1-9]\d*-[a-f0-9]{32}\/[a-f0-9]{64}\.(docx|pptx|pdf)$/.test(suffix)
    ? doc.projectId + '-' + audience + '-' + suffix.replace('/', '-') : '';
  if (!name.startsWith(doc.projectId + '-' + audience + '-v' + book.version + '-r' + inputRevision + '-'))
    throw new HttpError(409, 'handbook_file', '请选择本项目对应版本和受众的手册文件');
  checkedFile(name);
  return book.version;
}
