/** 项目内候选区：不参与预算、正文、确认或项目回写；采纳后才走正式变更。 */
import { isDeepStrictEqual } from 'node:util';
import { HttpError } from '../errors.ts';
import { quantityText, yuan } from './budget.ts';
import { appendEvent, LIMITS, PROPOSAL_MODULE_BY_KEY, newId, normalizeFieldValue, REQUIREMENT_FIELDS, type Actor, type BudgetItem, type PlanningDoc, type RequirementField } from './model.ts';
import { pricingIntent, type PricingIntent, type Lookup } from './pricing-intents.ts';
import { isIsoDate } from './model.ts';
import { applyPatch, beijingDay } from './service.ts';

type Base = { suggestionId: string; sourceRef: string; excerpt: string; label: string; before: string; after: string };
export type Suggestion = Base & (
  | { kind: 'proposal'; key: string; originalRevision: number | null; basis: number }
  | { kind: 'requirement'; field: string; value: string | number; original: RequirementField | null }
  | (PricingIntent & { itemId: string; original: BudgetItem; priceRevision: number })
  | { kind: 'quote'; reviewOnly?: boolean; validUntil?: string; itemId: string; unitPriceMinor: number; quantityMilli: number; original: BudgetItem; priceRevision: number }
);
const fields = new Set(['school','schoolStage','grade','students','teachers','startDate','endDate','departure','destination','theme','transportPref','lodgingPref','mealPref']);
function bad(message: string): never { throw new HttpError(400, 'invalid_suggestion', message); }
function text(raw: unknown, max: number) {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > max) bad('请提供简短、明确的来源和原话');
  const value = raw.trim();
  if (/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)) bad('请使用单行纯文字');
  if (/(?:1[3-9]\d{9}|\d{17}[\dXx])/.test(value)) bad('请先移除手机号、身份证号等个人信息');
  return value;
}
// 任何影响报价适用性的事实变更均需重核；独立费用行变更不让整批建议失效。
function quoteBasis(doc: PlanningDoc) {
  const deps = ['headcount','dates','route','resources','logistics','itinerary','audience','budget'] as const;
  return Math.max(0, ...deps.map(dep => doc.depRevisions[dep] ?? 0));
}
function sectionBasis(doc: PlanningDoc, key: string) {
  const module = PROPOSAL_MODULE_BY_KEY.get(key);
  return module ? Math.max(0, ...module.deps.map(d => doc.depRevisions[d] ?? 0)) : -1;
}
function stale(doc: PlanningDoc, s: Suggestion, now = Date.now()) {
  if (s.kind === 'proposal') return (doc.proposal[s.key]?.revision ?? null) !== s.originalRevision ||
    sectionBasis(doc, s.key) !== s.basis;
  if (s.kind === 'quote' && s.validUntil && s.validUntil < beijingDay(now)) return true;
  if (s.kind === 'requirement') return !isDeepStrictEqual(doc.requirements[s.field] ?? null, s.original);
  return !isDeepStrictEqual(doc.budgetItems.find(i => i.itemId === s.itemId), s.original)
    || quoteBasis(doc) !== s.priceRevision;
}
export function suggestionViews(doc: PlanningDoc) {
  return (doc.suggestions ?? []).map(s => ({
    suggestionId: s.suggestionId, kind: s.kind, label: s.label, before: s.before, after: s.after,
    sourceRef: s.sourceRef, excerpt: s.excerpt, stale: stale(doc, s),
    ...('reviewOnly' in s ? { reviewOnly: s.reviewOnly } : {}),
    ...(s.kind === 'proposal' ? { key: s.key } : s.kind === 'requirement' ? { field: s.field } : { itemId: s.itemId }),
  }));
}
async function draft(doc: PlanningDoc, input: unknown, now: number, lookup?: Lookup): Promise<Suggestion> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) bad('请逐项填写建议');
  const r = input as Record<string,unknown>;
  const common = { suggestionId: newId('sg'), sourceRef: text(r.sourceRef, 100), excerpt: text(r.excerpt, 200) };
  if (r.kind === 'proposal') {
    if (Object.keys(r).some(k => !['kind','key','content','sourceRef','excerpt'].includes(k)) ||
        typeof r.key !== 'string' || typeof r.content !== 'string') bad('章节建议需要模块编号和正文');
    const module = PROPOSAL_MODULE_BY_KEY.get(r.key);
    const content = r.content.replace(/\r\n?/g, '\n').trim();
    if (!module || !content || content.length > LIMITS.sectionChars ||
        /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]|1[3-9]\d{9}|\d{17}[\dXx]/.test(content))
      bad('请核对方案模块、正文长度并移除个人信息');
    const previous = doc.proposal[r.key];
    if (content === previous?.content) bad('章节内容没有变化');
    if (r.key === 'm06' && content.split('\n').some(line => line.trimStart().startsWith('|')))
      bad('课程安排表由系统生成，建议只写衔接说明');
    return { ...common, kind: 'proposal', key: r.key, before: previous?.content ?? '', after: content,
      originalRevision: previous?.revision ?? null, basis: sectionBasis(doc,r.key), label: module.title };
  }
  const keys = r.kind === 'requirement' ? ['field','value'] :
    r.kind === 'teacherPolicy' ? ['itemId','unit','fee','payer','waived'] :
    r.kind === 'supplierChange' ? ['itemId','unit','serviceId','quoteId'] :
    ['itemId','unit','unitPriceMinor','quantity','validUntil','requestOnly'];
  if (Object.keys(r).some(k => !['kind','sourceRef','excerpt',...keys].includes(k))) bad('每条建议只能填写对应的内容');
  if (r.kind === 'requirement' && typeof r.field === 'string' && fields.has(r.field)) {
    const field = r.field;
    const value = normalizeFieldValue(field, r.value);
    const original = doc.requirements[field] ?? null;
    if (value == null || value === original?.value) bad('请提供与现有资料不同的新值，不能用建议清空');
    if (typeof value === 'string') text(value, 200);
    const spec = REQUIREMENT_FIELDS[field]!;
    const show = (v: string | number | null) => v == null ? '未填写' : spec.options?.find(o => o.value === v)?.label ?? String(v);
    return { ...common, kind: 'requirement', field, value, original, label: spec.label, before: show(original?.value ?? null), after: show(value) };
  }

  const item = doc.budgetItems.find(i => i.itemId === r.itemId);
  if (!item || item.unit !== r.unit) bad('请核对项目里的费用项和计价单位');
  if (r.kind === 'teacherPolicy' || r.kind === 'supplierChange') {
    let found;
    if (r.kind === 'supplierChange') {
      if (!lookup || typeof r.serviceId !== 'string' || typeof r.quoteId !== 'string' ||
          ![r.serviceId,r.quoteId].every(k => /^[a-zA-Z0-9_-]{1,40}$/.test(k))) bad('请先从当前企业库选定唯一服务和报价');
      found = await lookup({serviceId:r.serviceId, quoteId:r.quoteId});
    }
    return { ...common, itemId:item.itemId, label:item.name, original:item, priceRevision:quoteBasis(doc),
      ...pricingIntent(doc,item,r,found) };
  }
  if (r.kind !== 'quote') bad('暂不支持这类建议');
  if (r.validUntil !== undefined && (!isIsoDate(r.validUntil) || r.validUntil < beijingDay(now))) bad('报价已过期或日期不正确，请重新核实');
  if (r.requestOnly !== undefined && typeof r.requestOnly !== 'boolean') bad('请明确是否只提交变更请求');
  if (!r.requestOnly && (item.hubRef || ['confirmed','contract','actual'].includes(item.priceSource))) bad('企业库或已核实的价格请在原记录里核对');
  const price = r.unitPriceMinor;
  if (typeof price !== 'number' || !Number.isInteger(price) || price < 0 || price > 1_000_000_000) bad('单价请填写整数分');
  const count = r.quantity;
  if (count !== undefined && (typeof count !== 'number' || !Number.isInteger(count) || count <= 0 || count > 1_000_000)) bad('数量请填写正整数');
  const quantityMilli = count === undefined ? item.quantityMilli : count * 1000;
  if (price === item.unitPriceMinor && quantityMilli === item.quantityMilli && (!r.validUntil || r.validUntil === item.validUntil)) bad('数量和单价没有变化');
  const show = (q: number, p: number | null) => quantityText(q) + item.unit + ' × ' + (p == null ? '未核算' : yuan(p) + '元/' + item.unit);
  return { ...common, kind: 'quote', ...(r.requestOnly ? {reviewOnly:true} : {}), label: item.name, itemId: item.itemId, original: item,
    priceRevision: quoteBasis(doc), unitPriceMinor: price, quantityMilli,
    before: show(item.quantityMilli, item.unitPriceMinor), after: (r.requestOnly ? '仅申请变更，请核对原记录：' : '') + show(quantityMilli, price) + (r.validUntil ? '，有效至 ' + r.validUntil : ''),
    ...(typeof r.validUntil === 'string' ? {validUntil:r.validUntil} : {}) };
}
function advance(current: PlanningDoc, now: number, actor: Actor): PlanningDoc {
  return { ...current, revision: current.revision + 1, updatedAt: now, updatedBy: actor, events: current.events.slice() };
}
export async function propose(current: PlanningDoc, body: Record<string,unknown>, actor: Actor, now: number, lookup?: Lookup) {
  const raw = body.suggestions;
  if (!Array.isArray(raw) || !raw.length || raw.length > 12 || (current.suggestions?.length ?? 0) + raw.length > 60) bad('每次可提交 1 至 12 条建议，累计最多 60 条，请先处理已有建议');
  const batch = await Promise.all(raw.map(r => draft(current,r,now,lookup)));
  const key = (s: Suggestion) => s.kind === 'proposal' ? 'p:' + s.key : s.kind !== 'requirement' ? 'q:' + s.itemId : 'r:' + s.field;
  const active = new Set((current.suggestions ?? []).filter(s => !stale(current,s)).map(key));
  for (const s of batch) {
    if (active.has(key(s))) bad('同一项已有建议，请先核对或忽略');
    active.add(key(s));
  }
  const doc = advance(current, now, actor);
  doc.suggestions = [...(current.suggestions ?? []), ...batch];
  appendEvent(doc,'suggestion',actor,'新增待核对建议 ' + batch.length + ' 条',now);
  return { doc, skipSync: true };
}
export function decide(current: PlanningDoc, id: string, decision: unknown, now: number) {
  const s = current.suggestions?.find(s => s.suggestionId === id);
  if (!s) throw new HttpError(404, 'suggestion_missing', '找不到这条建议，可能已处理');
  if (decision !== 'accept' && decision !== 'dismiss') bad('请选择采用或忽略');
  let doc: PlanningDoc;
  if (decision === 'accept') {
    if ('reviewOnly' in s && s.reviewOnly) bad('这条只记录变更意向，不能直接修改成本');
    if (stale(current,s,now)) throw new HttpError(409,'suggestion_stale','资料已更新，请重新核对');
    const patch = s.kind === 'proposal' ? { proposal: { sections: { [s.key]: s.after } } }
      : s.kind === 'requirement'
      ? { requirements: { [s.field]: { value:s.value, sourceRef:s.sourceRef, status:'confirmed' } } }
      : s.kind === 'teacherPolicy' ? { budget: { upsert: [{ itemId:s.itemId, quantityMilli:s.quantityMilli }] } }
      : { budget: { upsert:[{ itemId:s.itemId, quantityMilli:s.quantityMilli, unitPriceMinor:s.unitPriceMinor,
        priceSource:'reference', validUntil:s.validUntil ?? null, note:[s.original.note, '报价来源：' + s.sourceRef].filter(Boolean).join('；') }] } };
    const result = applyPatch(current,patch,'user',now);
    if (!result) bad('没有可采用的改动');
    doc = result.doc;
    // 用户采纳的是整章新叙述，替换旧稿后必须继续由程序生成事实表。
    if (s.kind === 'proposal') doc.proposal[s.key]!.programFacts = true;
  } else doc = advance(current,now,'user');
  doc.suggestions = current.suggestions!.filter(row => row.suggestionId !== id);
  appendEvent(doc,'suggestion','user',(decision === 'accept' ? '采用' : '忽略') + '建议：' + s.label + '（' + s.sourceRef + '）',now);
  return { doc, skipSync: decision !== 'accept' };
}
