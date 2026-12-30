import { venueViews } from './venue-evidence.ts';
import { recordTransfer, transferViews } from './transfer-evidence.ts';
import { assertCourseFeasible } from './course-checks.ts';
import type { StudentA5Summary } from './student-a5/state.ts';
/**
 * 策划文档的写入规则：把一次修改请求应用到文档上，算出影响并推进版本。
 * 这里是纯函数（不碰存储、不碰 HTTP），路由负责权限和版本比较。
 */
import { artifactAudience, handbookSummaries, invalidateDelivery, verifyHandbookFile } from './handbook.ts';
import { checkCourseLock, isCourseLocked } from './course-lock.ts';
import { CourseConfirmationRequired, recordCourseFields, type CourseRestriction } from './course-fields.ts';
import { HttpError } from '../errors.ts';
import { computeBudget, type BudgetSummary } from './budget.ts';
import { ARTIFACT_DEPS, propagate, type Impact } from './dependency.ts';
import { computeNextActions, type NextAction } from './next-actions.ts';
import { layerReports, type LayerReport } from './required-layers.ts';
import { sectionFacts } from './facts.ts';
import { runQuality, tripDays, type QualityReport } from './quality.ts';
import { hubLocked, type HubItemStatus } from './hub.ts';
import {
  ARTIFACT_LABEL, ARTIFACT_TYPES, DEP_LABEL, FIELD_SOURCES, LIMITS, PROPOSAL_MODULES, PROPOSAL_MODULE_BY_KEY, REQUIREMENT_FIELDS, REVIEW_LEVELS, STAGES, STAGE_LABEL,
  appendEvent, newId, normalizeBudgetItem, normalizeFieldValue, normalizeItineraryItem, normalizeResource,
  type Actor, type Artifact, type DepKey, type FieldSource, type PlanningDoc, type QualityReview, type ReviewIssue, type StageKey,
} from './model.ts';

const bad = (message: string): never => { throw new HttpError(400, 'invalid_planning', message); };
const isObj = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

interface ListOp { upsert?: unknown[]; remove?: unknown[] }
function listOp(value: unknown, what: string): { upsert: unknown[]; remove: string[] } | null {
  if (value === undefined || value === null) return null;
  if (!isObj(value)) return bad(`${what}的修改格式不正确`);
  const op = value as ListOp;
  const upsert = op.upsert === undefined ? [] : Array.isArray(op.upsert) ? op.upsert : bad(`${what}.upsert 需要是数组`);
  const remove = op.remove === undefined ? [] : Array.isArray(op.remove) && op.remove.every((id) => typeof id === 'string') ? op.remove as string[] : bad(`${what}.remove 需要是编号数组`);
  return { upsert, remove };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 批量写入里某一条不合格时，说清楚是第几条，方便对方只改那一条。 */
function located(error: unknown, what: string, position: number): unknown {
  if (error instanceof HttpError && !error.message.startsWith('第 ')) return new HttpError(error.status, error.code, `第 ${position + 1} 条${what}：${error.message}`);
  return error;
}

export interface PatchResult { doc: PlanningDoc; impact: Impact; changedSections: string[]; }

/** 每个阶段的内容，要等它前面那个阶段由用户确认之后，Agent 才能动。 */
const PREVIOUS: Partial<Record<StageKey, StageKey>> = { curriculum: 'requirements', resources: 'curriculum', proposal: 'resources', handbook: 'proposal' };

/** 用户可以允许助手连续做到的阶段（需求采集不用允许，质检交付不能代做）。 */
export const AHEAD_STAGES = ['curriculum', 'resources', 'proposal', 'handbook'] as const;
export type AheadStage = typeof AHEAD_STAGES[number];

/**
 * 阶段闸门：Agent 要写 target 阶段的内容时，前一个阶段必须是用户确认过且没有过期的。
 * 例外只有一个：用户在策划工作台里打开了「允许助手连续做到某个阶段」（doc.ahead），而且 target 没有超出那个阶段。
 * 这份允许只能由用户的浏览器请求写入（POST /planning/ahead），Agent 这边没有任何参数能打开它。
 * 用户自己在界面上改不受限制：闸门管的是 Agent 替用户往前走。
 */
export function stageGate(doc: PlanningDoc, actor: Actor, target: StageKey): void {
  const previous = PREVIOUS[target];
  if (actor !== 'agent' || !previous) return;
  const confirmation = doc.confirmations[previous];
  if (confirmation && !confirmation.stale) return;
  const through = doc.ahead?.through;
  if (through && STAGES.indexOf(target) <= STAGES.indexOf(through)) return;
  const scope = through
    ? `用户只允许助手连续做到「${STAGE_LABEL[through]}」，「${STAGE_LABEL[target]}」超出了这个范围。做完用户要的部分就停下来汇报；要继续往后，请用户确认「${STAGE_LABEL[previous]}」或在策划工作台里把范围调大。`
    : `请提醒用户在策划工作台里确认「${STAGE_LABEL[previous]}」，然后停下来等用户。如果用户明确说了不用等确认、要连着往下做，请用户在策划工作台顶部打开「允许助手连续做到…」并选好做到哪个阶段——这个开关只有用户能开。`;
  throw new HttpError(409, 'stage_not_confirmed', `「${STAGE_LABEL[previous]}」还没有经用户确认${confirmation?.stale ? '（之前的确认因为内容变了已经过期）' : ''}，助手不能先做「${STAGE_LABEL[target]}」的内容。${scope}不要换个办法绕过去。`);
}

/**
 * 应用一次修改。返回新文档（revision + 1）；没有任何实际变化时返回 null。
 * 权限约定：
 * - Agent 不能改掉用户已确认的需求值，也不能覆盖用户亲手改过的方案模块——没有任何参数能绕过，要改由用户在工作台里改；
 * - Agent 不能把档期标成已确认，也不能把价格来源写成确认价/合同价/实际成本——它没有核实手段。
 */
export function applyPatch(current: PlanningDoc, body: Record<string, unknown>, actor: Actor, now: number): PatchResult | null {
  const doc = structuredClone(current);
  const changed = new Set<DepKey>();
  const sections: string[] = [];
  /** 这次修改动到了哪些阶段的内容；内容本身校验完之后再过阶段闸门，这样格式错误和越权（403）先报。 */
  const gated = new Set<StageKey>();

  if (body.requirements !== undefined) {
    if (!isObj(body.requirements)) return bad('requirements 需要是对象');
    const touched: string[] = [];
    for (const [key, raw] of Object.entries(body.requirements)) {
      const spec = REQUIREMENT_FIELDS[key];
      if (!spec) return bad(`没有「${key}」这个需求字段`);
      const input = isObj(raw) ? raw : { value: raw };
      const existing = doc.requirements[key];
      const hasValue = 'value' in input;
      const value = hasValue ? normalizeFieldValue(key, input.value) : existing?.value ?? null;
      const valueChanged = hasValue && value !== (existing?.value ?? null);
      if (actor === 'agent' && valueChanged && existing?.status === 'confirmed' && existing.value !== null) {
        throw new HttpError(409, 'confirmed_field', `「${spec.label}」已由用户确认为「${existing.value}」，助手不能改，也没有任何参数能绕过。用户明确要求改时，用 study_planning_suggest 把新值作为建议提交，由用户在策划工作台里采纳；用户只是在问、没说要改，就只回答问题，不要提交任何修改。不要重试这次修改。`);
      }
      let status = existing?.status ?? 'pending';
      if (input.status !== undefined) {
        if (input.status !== 'confirmed' && input.status !== 'pending') return bad('确认状态只能是 confirmed 或 pending');
        // 确认是用户的动作；Agent 写入的值一律待确认。
        status = actor === 'agent' ? (valueChanged ? 'pending' : status) : input.status;
      } else if (valueChanged) {
        status = actor === 'user' ? 'confirmed' : 'pending';
      }
      if (value === null) status = 'pending';
      let source: FieldSource = existing?.source ?? actor;
      if (valueChanged) source = actor === 'agent' && input.source === 'document' ? 'document' : actor;
      else if (typeof input.source === 'string' && !FIELD_SOURCES.includes(input.source as FieldSource)) return bad('字段来源不正确');
      const sourceRef = 'sourceRef' in input ? (typeof input.sourceRef === 'string' ? input.sourceRef.trim().slice(0, 200) || null : null) : valueChanged ? null : existing?.sourceRef ?? null;
      const next = { value, source, sourceRef, status, updatedAt: now };
      if (existing && same({ ...existing, updatedAt: 0 }, { ...next, updatedAt: 0 })) continue;
      if (!existing && value === null) continue;
      doc.requirements[key] = next;
      touched.push(spec.label);
      if (valueChanged) changed.add(spec.dep);
    }
    if (touched.length) sections.push(`需求（${touched.join('、')}）`);
  }

  const courseDraft = actor === 'agent' && body.courseDraft === true;
  const restricted: CourseRestriction[] = [];
  const savedFields = new Set<string>();
  const itineraryOp = listOp(body.itinerary, 'itinerary');
  if (itineraryOp && itineraryOp.upsert.length + itineraryOp.remove.length > 0) gated.add('curriculum');
  if (itineraryOp) {
    let dirty = false;
    for (const id of itineraryOp.remove) {
      checkCourseLock(current, id);
      if (actor === 'agent' && doc.itinerary.some(item => item.itemId === id && item.kind === 'course'))
        throw new HttpError(403, 'course_delete_confirmation', '删除课程需要用户本人确认。');
      const before = doc.itinerary.length;
      doc.itinerary = doc.itinerary.filter((item) => item.itemId !== id);
      dirty ||= doc.itinerary.length !== before;
    }
    for (const [position, raw] of itineraryOp.upsert.entries()) {
      try {
      const id = isObj(raw) && typeof raw.itemId === 'string' ? raw.itemId : undefined;
      const index = id ? doc.itinerary.findIndex((item) => item.itemId === id) : -1;
      const next = normalizeItineraryItem(raw, actor, index >= 0 ? doc.itinerary[index] : undefined);
      // 课程草稿收集整批受限原因，锁定行不进入试算文档，提交前统一拒绝。
      if (courseDraft && isCourseLocked(current, next.itemId)) {
        restricted.push({ itemId: next.itemId, reason: 'locked' });
        continue;
      }
      if (actor === 'agent' || next.kind !== 'course') checkCourseLock(current, next.itemId);
      const before = doc.itinerary[index];
      if (actor === 'agent' && before && next.kind !== before.kind && (next.kind === 'course' || before.kind === 'course'))
        throw new HttpError(403, 'course_kind_confirmation', '变更课程类型需要用户本人确认。');
      recordCourseFields(before, next, actor, actor === 'agent', restricted, savedFields);
      if (index >= 0) { if (same(doc.itinerary[index], next)) continue; doc.itinerary[index] = next; } else doc.itinerary.push(next);
      dirty = true;
      } catch (error) {
        throw located(error, '行程', position);
      }
    }
    if (doc.itinerary.length > LIMITS.itinerary) return bad(`行程最多 ${LIMITS.itinerary} 条`);
    doc.itinerary.sort((a, b) => a.day - b.day || a.startAt.localeCompare(b.startAt) || a.itemId.localeCompare(b.itemId));
    if (dirty) { changed.add('itinerary'); sections.push('课程行程'); }
  }

  if (body.transferEvidence !== undefined && recordTransfer(doc, body.transferEvidence, actor)) {
    changed.add('itinerary');
    sections.push('转场依据');
  }

  // 以写入前的快照为准：同一批请求也不能通过先删关联资源、降级价格来源再改价。
  const lockedCosts = actor === 'agent'
    ? current.budgetItems.filter(item => hubLocked(item.hubRef ? current : { confirmations: {} }, item))
    : [];
  const lockedIds = new Set(lockedCosts.map(item => item.itemId));
  const linkedIds = new Set(lockedCosts.map(item => item.resourceId).filter(Boolean));
  function requireUserForLockedCost() {
    throw new HttpError(403, 'user_only', '这笔费用已经确认，只有用户本人能修改或删除费用及其关联资源。');
  }

  const resourceOp = listOp(body.resources, 'resources');
  if (resourceOp && resourceOp.upsert.length + resourceOp.remove.length > 0) gated.add('resources');
  if (resourceOp) {
    let dirty = false;
    for (const id of resourceOp.remove) {
      if (actor === 'agent' && doc.resources.some(r => r.resourceId === id && (r.availability === 'confirmed' || r.venueDate))) {
        throw new HttpError(403, 'user_only', '已核实档期的资源需由用户撤销。');
      }
      if (linkedIds.has(id)) requireUserForLockedCost();
      const before = doc.resources.length;
      doc.resources = doc.resources.filter((r) => r.resourceId !== id);
      if (doc.resources.length !== before) {
        dirty = true;
        for (const item of doc.budgetItems) if (item.resourceId === id) item.resourceId = null;
      }
    }
    for (const [position, raw] of resourceOp.upsert.entries()) {
      try {
      const id = isObj(raw) && typeof raw.resourceId === 'string' ? raw.resourceId : undefined;
      const index = id ? doc.resources.findIndex((r) => r.resourceId === id) : -1;
      const existing = index >= 0 ? doc.resources[index] : undefined;
      const next = normalizeResource(raw, actor, existing);
      if (linkedIds.has(next.resourceId) && !same(existing, next)) requireUserForLockedCost();
      if (actor === 'agent' && existing?.availability === 'confirmed' && !same(existing, next)) {
        throw new HttpError(403, 'user_only', '已核实档期的资源需由用户修改。');
      }
      if (actor === 'agent' && next.availability === 'confirmed' && existing?.availability !== 'confirmed') {
        throw new HttpError(403, 'user_only', `资源「${next.name}」的档期只能由用户在策划工作台里标记为已确认。可以先写成 pending（待确认）。`);
      }
      if (index >= 0) { if (same(existing, next)) continue; doc.resources[index] = next; } else doc.resources.push(next);
      dirty = true;
      } catch (error) {
        throw located(error, '资源', position);
      }
    }
    if (doc.resources.length > LIMITS.resources) return bad(`资源最多 ${LIMITS.resources} 个`);
    if (dirty) { changed.add('resources'); sections.push('资源'); }
  }

  const budgetOp = listOp(body.budget, 'budget');
  if (budgetOp && budgetOp.upsert.length + budgetOp.remove.length > 0) gated.add('resources');
  if (budgetOp) {
    let dirty = false;
    for (const id of budgetOp.remove) {
      if (lockedIds.has(id)) requireUserForLockedCost();
      const before = doc.budgetItems.length;
      doc.budgetItems = doc.budgetItems.filter((item) => item.itemId !== id);
      dirty ||= doc.budgetItems.length !== before;
    }
    for (const [position, raw] of budgetOp.upsert.entries()) {
      try {
      const id = isObj(raw) && typeof raw.itemId === 'string' ? raw.itemId : undefined;
      const index = id ? doc.budgetItems.findIndex((item) => item.itemId === id) : -1;
      const existing = index >= 0 ? doc.budgetItems[index] : undefined;
      const next = normalizeBudgetItem(raw, actor, existing);
      if (lockedIds.has(next.itemId) && !same(existing, next)) requireUserForLockedCost();
      if (actor === 'agent' && ['confirmed', 'contract', 'actual'].includes(next.priceSource) && existing?.priceSource !== next.priceSource) {
        throw new HttpError(403, 'user_only', `「${next.name}」的价格来源只能由用户标记为确认价、合同价或实际成本。没有核实过的价格请写 estimate（估算）、reference（参考价）或 quote（供应商报价，并在备注里写明来源）。`);
      }
      if (next.resourceId && !doc.resources.some((r) => r.resourceId === next.resourceId)) return bad(`成本项「${next.name}」关联的资源不存在`);
      if (index >= 0) { if (same(existing, next)) continue; doc.budgetItems[index] = next; } else doc.budgetItems.push(next);
      dirty = true;
      } catch (error) {
        throw located(error, '成本项', position);
      }
    }
    if (doc.budgetItems.length > LIMITS.budgetItems) return bad(`成本项最多 ${LIMITS.budgetItems} 个`);
    if (dirty) { changed.add('costs'); sections.push('成本预算'); }
  }

  const freshSections = new Set<string>();
  if (body.proposal !== undefined) {
    if (!isObj(body.proposal)) return bad('proposal 的修改格式不正确');
    // 用户核对后认定某个过期模块的内容仍然适用：只去掉过期标记，不算改了方案正文。
    if (body.proposal.keep !== undefined) {
      const keep = Array.isArray(body.proposal.keep) && body.proposal.keep.every((key) => typeof key === 'string') ? body.proposal.keep as string[] : bad('proposal.keep 需要是模块编号数组');
      if (actor === 'agent') throw new HttpError(403, 'user_only', '「内容仍然适用」需要用户本人核对后在策划工作台里确认');
      const kept: string[] = [];
      for (const key of keep) {
        const section = doc.proposal[key];
        if (!section?.stale) continue;
        section.stale = false;
        section.staleReason = null;
        section.revision = current.revision + 1;
        kept.push(PROPOSAL_MODULE_BY_KEY.get(key)?.title ?? key);
      }
      if (kept.length) sections.push(`方案（核对后保留 ${kept.join('、')}）`);
    }
    const input = body.proposal.sections === undefined ? {} : isObj(body.proposal.sections) ? body.proposal.sections : bad('proposal.sections 需要是「模块编号 → 正文」的对象');
    if (Object.keys(input).length > 0) gated.add('proposal');
    const touched: string[] = [];
    for (const [key, raw] of Object.entries(input)) {
      const module = PROPOSAL_MODULE_BY_KEY.get(key);
      if (!module) return bad(`没有「${key}」这个方案模块，可用：${PROPOSAL_MODULES.map((m) => `${m.key} ${m.title}`).join('；')}`);
      const text = raw === null ? '' : isObj(raw) ? raw.content : raw;
      if (typeof text !== 'string') return bad(`${module.title}的正文需要是文字`);
      const content = text.replace(/\r\n/g, '\n').trim();
      if (content.length > LIMITS.sectionChars) return bad(`${module.title}的正文不能超过 ${LIMITS.sectionChars} 个字`);
      const existing = doc.proposal[key];
      if ((existing?.content ?? '') === content) continue;
      // 人工修改过的章节要保留：Agent 想覆盖，得用户同意。
      if (actor === 'agent' && existing?.source === 'user') {
        throw new HttpError(409, 'user_edited_section', `「${module.title}」是用户亲手改过的，助手不能覆盖，也没有任何参数能绕过。把你建议的写法发在回复里，由用户自己在策划工作台里改。不要重试这次修改。`);
      }
      // 行程表由程序生成：助手在课程安排里再抄一张，日后行程一改，两张表就对不上了。
      if (actor === 'agent' && key === 'm06') {
        const rows = content.split('\n').filter((line) => line.trimStart().startsWith('|')).join('\n');
        if (new Set(doc.itinerary.map((item) => item.startAt).filter((time) => rows.includes(time))).size >= 2) {
          throw new HttpError(400, 'duplicate_facts', '「六、课程安排」的行程表由程序按策划数据生成，会自动排在正文前面，正文里不要再画一张。请去掉表格，只写安排的思路和各环节怎么衔接。');
        }
      }
      if (content === '') delete doc.proposal[key];
      else {
        // 助手新写的、以及从头写的模块用新方式（事实由程序生成，见 ./facts.ts）；用户接着改旧模块时保持旧方式。
        doc.proposal[key] = { content, source: actor, updatedAt: now, revision: current.revision + 1, stale: false, staleReason: null,
          ...(actor === 'agent' || !existing || existing.programFacts ? { programFacts: true as const } : {}) };
        freshSections.add(key);
      }
      touched.push(module.title);
    }
    if (touched.length) { changed.add('proposal'); sections.push(`方案（${touched.join('、')}）`); }
  }

  if (sections.length === 0 && !restricted.length) return null;
  // 按阶段顺序过闸门：报的是最靠前那个没确认的阶段。
  for (const stage of STAGES) if (gated.has(stage)) stageGate(current, actor, stage);
  if (restricted.length) throw new CourseConfirmationRequired(restricted);
  if (actor === 'agent' && itineraryOp) assertCourseFeasible(doc, beijingDay(now));
  computeBudget(doc); // 提前触发溢出检查，坏数据不落盘。
  doc.revision = current.revision + 1;
  doc.updatedAt = now;
  doc.updatedBy = actor;
  for (const key of changed) doc.depRevisions[key] = doc.revision;
  const impact = propagate(doc, changed, freshSections, current);
  if (current.revision === 0) appendEvent(doc, 'created', actor, '建立策划文档', now);
  const first = sections[0]!;
  const type = first.startsWith('需求') ? 'requirements' : first === '课程行程' || first === '转场依据' ? 'itinerary' : first === '资源' ? 'resources' : first.startsWith('方案') ? 'proposal' : 'budget';
  const staleList = [...impact.staleStages.map((s) => `${s.label}的确认`), ...impact.staleSections.map((m) => `方案${m.title}`), ...impact.staleArtifacts.map((a) => `「${a.title}」`)];
  const tail = staleList.length ? `；因此过期：${staleList.join('、')}` : '';
  const detail = savedFields.size ? `（课程草稿已自动保存：${[...savedFields].join('、')}）` : '';
  appendEvent(doc, type, actor, `修改了${sections.join('、')}${detail}${tail}`, now);
  return { doc, impact, changedSections: sections };
}

export function registerArtifact(current: PlanningDoc, body: Record<string, unknown>, actor: Actor, now: number): { doc: PlanningDoc; artifact: Artifact } {
  const doc = structuredClone(current);
  const type = typeof body.type === 'string' && (ARTIFACT_TYPES as readonly string[]).includes(body.type) ? body.type as Artifact['type'] : bad(`成果类型不正确，可选：${ARTIFACT_TYPES.join(' / ')}`);
  const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 80) : bad('成果需要一个名称');
  let url: string | null = null;
  if (typeof body.url === 'string' && body.url.trim()) {
    const text = body.url.trim();
    // 只接受站内相对路径或 http(s) 链接，避免 javascript: 之类的地址进到界面里。
    if (!/^(\/[^/\\]|https?:\/\/)/i.test(text) || text.length > 600) return bad('成果链接需要是站内路径或 http(s) 地址');
    url = text;
  }
  const inputRevision = body.inputRevision === undefined ? current.revision : body.inputRevision;
  if (typeof inputRevision !== 'number' || !Number.isInteger(inputRevision) || inputRevision < 1 || inputRevision > current.revision) return bad('成果依据的策划版本不正确');
  const handbookVersion = verifyHandbookFile(doc, type, body.handbookVersion, inputRevision, url);
  if (handbookVersion !== undefined) {
    invalidateDelivery(doc, '手册已重新出件，需重新审核');
    for (const old of doc.artifacts) {
      if (old.type !== type || old.stale || old.url?.split('.').pop()?.toLowerCase() !== url?.split('.').pop()?.toLowerCase()) continue;
      old.stale = true; old.staleReason = '已有更新的同格式文件'; old.reviewStatus = 'draft';
    }
  }
  const version = doc.artifacts.filter((a) => a.type === type).reduce((max, a) => Math.max(max, a.version), 0) + 1;
  const changedSince = ARTIFACT_DEPS[type].filter((key) => (current.depRevisions[key] ?? 0) > inputRevision);
  const artifact: Artifact = {
    ...(handbookVersion === undefined ? {} : { handbookVersion }),
    artifactId: newId('af'), type, title, url,
    note: typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 300) : null,
    version, inputRevision, dependsOn: ARTIFACT_DEPS[type],
    // 生成期间它依赖的数据又被改过：登记时就如实标成过期（无关的改动不算）。
    stale: changedSince.length > 0,
    staleReason: changedSince.length > 0 ? `依据的是第 ${inputRevision} 版，之后${changedSince.map((key) => DEP_LABEL[key]).join('、')}又有修改` : null,
    reviewStatus: 'draft', createdAt: now, createdBy: actor,
  };
  doc.artifacts.push(artifact);
  if (doc.artifacts.length > LIMITS.artifacts) return bad(`成果最多登记 ${LIMITS.artifacts} 份，请先删除不用的旧版本`);
  doc.revision = current.revision + 1;
  doc.updatedAt = now;
  doc.updatedBy = actor;
  appendEvent(doc, 'artifact', actor, `登记了${ARTIFACT_LABEL[type]}「${title}」第 ${version} 版`, now);
  return { doc, artifact };
}

const clip = (value: unknown, max: number): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

/**
 * 记录一次教学质量审查（G2）。审查结论只是建议：这里不算分、不判通过，
 * 也不会改变硬门槛的结果。审查之后数据再变，记录会被标成「已过期」。
 */
export function recordReview(current: PlanningDoc, body: Record<string, unknown>, actor: Actor, now: number): PlanningDoc {
  const inputRevision = body.inputRevision === undefined ? current.revision : body.inputRevision;
  if (typeof inputRevision !== 'number' || !Number.isInteger(inputRevision) || inputRevision < 1 || inputRevision > current.revision) return bad('审查依据的策划版本不正确');
  const summary = clip(body.summary, 600) ?? bad('审查需要一段总体意见（summary）');
  const rawIssues = body.issues === undefined ? [] : Array.isArray(body.issues) ? body.issues : bad('issues 需要是数组');
  if (rawIssues.length > LIMITS.reviewIssues) return bad(`一次审查最多记录 ${LIMITS.reviewIssues} 条问题，请合并同类问题`);
  const issues: ReviewIssue[] = rawIssues.map((raw, index) => {
    if (!isObj(raw)) return bad(`第 ${index + 1} 条问题格式不正确`);
    const level = typeof raw.level === 'string' && (REVIEW_LEVELS as readonly string[]).includes(raw.level) ? raw.level as ReviewIssue['level'] : bad(`第 ${index + 1} 条问题的 level 只能是 ${REVIEW_LEVELS.join(' / ')}`);
    return {
      dimension: clip(raw.dimension, 20) ?? '其他',
      level,
      location: clip(raw.location, 80),
      problem: clip(raw.problem, 400) ?? bad(`第 ${index + 1} 条问题缺少问题描述（problem）`),
      fix: clip(raw.fix, 400),
    };
  });
  const doc = structuredClone(current);
  const changedSince = (Object.keys(current.depRevisions) as DepKey[]).filter((key) => (current.depRevisions[key] ?? 0) > inputRevision);
  const review: QualityReview = { inputRevision, at: now, by: actor, summary, issues, stale: changedSince.length > 0 };
  doc.review = review;
  doc.revision = current.revision + 1;
  doc.updatedAt = now;
  doc.updatedBy = actor;
  const category = issues.some(i => /安全|风险|应急|safety/i.test(i.dimension)) ? '安全' : '教学质量';
  appendEvent(doc, 'review', actor, `记录了${category}审查意见（${issues.length} 条）`, now);
  return doc;
}

export interface StageView { key: StageKey; label: string; status: 'not_started' | 'in_progress' | 'awaiting_confirm' | 'done' | 'stale'; draftOnly?: boolean; confirmedRevision: number | null; note: string | null }

const HANDBOOK_TYPES = ['student_handbook', 'teacher_handbook'];

/** 阶段状态只由数据推导：有没有内容、有没有阻断项、确认是否仍然有效。浏览某个阶段不会改变它。 */
export function stageViews(doc: PlanningDoc, quality: QualityReport, a5?: StudentA5Summary): StageView[] {
  const hasData: Record<StageKey, boolean> = {
    requirements: Object.values(doc.requirements).some((field) => field.value !== null),
    curriculum: doc.itinerary.length > 0,
    resources: doc.resources.length > 0 || doc.budgetItems.length > 0,
    proposal: Object.keys(doc.proposal).length > 0 || doc.artifacts.some((a) => a.type === 'proposal'),
    handbook: Object.keys(doc.handbooks ?? {}).length > 0 || doc.artifacts.some((a) => HANDBOOK_TYPES.includes(a.type)),
    delivery: doc.artifacts.length > 0,
  };
  const staleSection = PROPOSAL_MODULES.map((m) => doc.proposal[m.key]).find((section) => section?.stale);
  const staleArtifact = (stage: StageKey): { staleReason: string | null } | undefined =>
    (stage === 'proposal' ? staleSection : undefined)
    ?? doc.artifacts.find((a) => a.stale && !(artifactAudience(a.type) && doc.handbooks?.[artifactAudience(a.type)!]) && (stage === 'proposal' ? a.type === 'proposal' : stage === 'handbook' ? HANDBOOK_TYPES.includes(a.type) : false));
  return STAGES.map((key) => {
    const confirmation = doc.confirmations[key];
    // 各阶段只看本阶段的结构问题（G1）；安全与交付前提（G3）只拦正式交付，不拦草案往下走。
    const blockers = key === 'delivery'
      ? quality.issues.filter((i) => i.severity === 'blocker').length
      : quality.issues.filter((i) => !i.deliveryOnly && i.stage === key && i.gate === 'G1' && i.severity === 'blocker').length;
    let status: StageView['status'];
    let note: string | null = null;
    if (confirmation && !confirmation.stale && key === 'delivery' && blockers > 0) {
      status = 'stale'; note = '有交付问题未解决，请核对并重新确认';
    }
    else if (confirmation && !confirmation.stale) status = 'done';
    else if (confirmation?.stale) { status = 'stale'; note = confirmation.staleReason; }
    else if (staleArtifact(key)) { status = 'stale'; note = staleArtifact(key)!.staleReason; }
    // Read-only progress, never a replacement for a registered deliverable.
    else if (key === 'handbook' && !hasData[key] && a5) {
      status = a5.stale ? 'stale' : 'in_progress';
      note = a5.stale ? 'A5 旧稿需按当前方案核对' : 'A5 草稿已保存，尚未登记手册成果';
    }
    else if (!hasData[key]) status = 'not_started';
    else if (blockers > 0) { status = 'in_progress'; note = `还有 ${blockers} 个问题要处理`; }
    else status = 'awaiting_confirm';
    return { key, label: STAGE_LABEL[key], status, confirmedRevision: confirmation?.revision ?? null, note,
      ...(key === 'handbook' && !hasData[key] && a5 ? { draftOnly: true } : {}) };
  });
}

/** 北京时间的自然日。 */
export const beijingDay = (now: number) => new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);

export interface Snapshot {
  studentA5Summary?: StudentA5Summary;
  handbooks: ReturnType<typeof handbookSummaries>;
  projectId: string;
  projectName: string;
  /** false = 还没有保存过，当前内容只是从项目资料带入的起点。 */
  persisted: boolean;
  revision: number;
  updatedAt: number;
  updatedBy: Actor;
  fields: typeof REQUIREMENT_FIELDS;
  requirements: PlanningDoc['requirements'];
  itinerary: PlanningDoc['itinerary'];
  resources: PlanningDoc['resources'];
  budgetItems: PlanningDoc['budgetItems'];
  artifacts: PlanningDoc['artifacts'];
  /** 12 个方案模块，按顺序；没写的 section 为 null。 */
  /** facts：程序从策划数据生成的事实块（Markdown）；这个模块没有事实块、或正文是改造前写的（自带表格）时为 null。 */
  proposal: { key: string; title: string; section: PlanningDoc['proposal'][string] | null; facts: string | null }[];
  review: PlanningDoc['review'];
  safetyHold?: { blocked: true; releaseRole: 'safety_supervisor'; insuranceVerified: boolean; venueReplyVerified: boolean };
  tripDays: number | null;
  budget: BudgetSummary;
  quality: QualityReport;
  venues: ReturnType<typeof venueViews>;
  transfers: ReturnType<typeof transferViews>;
  stages: StageView[];
  /** 用户允许助手不等逐步确认、连续做到的阶段；null = 没有允许（到用户下一次确认或重开阶段为止）。 */
  ahead: AheadStage | null;
  events: PlanningDoc['events'];
  /** 下一步行动中心：按严重度排序的可执行动作（M3）。 */
  nextActions: NextAction[];
  /** 三层必填规则的完成度：报价前 / 资源确认前 / 执行前。 */
  layers: LayerReport[];
}

export function snapshotOf(doc: PlanningDoc, projectName: string, now: number, hub?: Map<string, HubItemStatus>, a5?: StudentA5Summary): Snapshot {
  const quality = runQuality(doc, beijingDay(now), hub);
  const budget = computeBudget(doc);
  return {
    projectId: doc.projectId, projectName, persisted: doc.revision > 0, revision: doc.revision, updatedAt: doc.updatedAt, updatedBy: doc.updatedBy,
    handbooks: handbookSummaries(doc),
    fields: REQUIREMENT_FIELDS,
    requirements: doc.requirements, itinerary: doc.itinerary, resources: doc.resources, budgetItems: doc.budgetItems, artifacts: doc.artifacts,
    proposal: PROPOSAL_MODULES.map((m) => ({ key: m.key, title: m.title, section: doc.proposal[m.key] ?? null, facts: sectionFacts(doc, m.key) })),
    review: doc.review,
    ...(doc.safetyHold && { safetyHold: {
      blocked: true as const, releaseRole: 'safety_supervisor' as const,
      insuranceVerified: doc.safetyHold.insuranceVerified === true,
      venueReplyVerified: doc.safetyHold.venueReplyVerified === true,
    } }),
    tripDays: tripDays(doc),
    budget,
    quality, venues: venueViews(doc, beijingDay(now)), transfers: transferViews(doc, beijingDay(now)),
    ...(a5 ? { studentA5Summary: a5 } : {}),
    stages: stageViews(doc, quality, a5),
    ahead: doc.ahead?.through ?? null,
    events: doc.events.slice(-20).reverse(),
    nextActions: computeNextActions(doc, { quality, budget }),
    layers: layerReports(doc),
  };
}

/**
 * 回写项目资料（单向）：策划工作台里**已确认**的学校、年级、学生人数、日期、目的地、主题，
 * 同步到项目记录（「项目数据」面板读的那一份），避免两份数据越走越远。
 * 待确认的值不回写；清空的值不回写（不用空值抹掉项目资料）；反方向不同步。
 * 返回需要更新的字段；没有差异时返回空对象。
 */
export function projectWriteBack(
  doc: PlanningDoc,
  project: { school: string | null; audience: string | null; headcount: number | null; activityDate: string | null; location: string | null; theme: string | null },
): { patch: Record<string, string | number>; labels: string[] } {
  const confirmed = (key: string): string | number | null => {
    const field = doc.requirements[key];
    return field && field.status === 'confirmed' && field.value !== null ? field.value : null;
  };
  const patch: Record<string, string | number> = {};
  const labels: string[] = [];
  const put = (target: keyof typeof project, value: string | number | null, label: string, max?: number) => {
    if (value === null || value === project[target]) return;
    if (typeof value === 'string' && max !== undefined && value.length > max) return; // 超出项目资料的长度限制时不回写，不截断
    patch[target] = value;
    labels.push(label);
  };
  put('school', confirmed('school'), '学校', 80);
  put('audience', confirmed('grade'), '年级', 60);
  put('location', confirmed('destination'), '目的地', 100);
  put('theme', confirmed('theme'), '课程主题', 80);
  const students = confirmed('students');
  if (typeof students === 'number' && students >= 1) put('headcount', students, '学生人数');
  const start = confirmed('startDate');
  const end = confirmed('endDate');
  if (typeof start === 'string') put('activityDate', typeof end === 'string' && end !== start ? `${start} 至 ${end}` : start, '活动日期', 40);
  return { patch, labels };
}
