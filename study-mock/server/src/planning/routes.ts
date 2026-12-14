import { metric, clientEvent, edits } from './metrics.ts';
import { actorOf, localBrowserMode } from '../browser-proof.ts';
import { carryStudentA5Review, studentA5Summary } from './student-a5/state.ts';
import { registerHandbookFiles } from './handbook-files.ts';
import { registerStudentA5AuthoringRoutes } from './student-a5/authoring-routes.ts';
import { studentA5RenderRuntime } from './student-a5/render-runtime.ts';
import { studentA5PaidRuntime } from './student-a5/paid-runtime.ts';
import { createStudentA5PaidJobs } from './student-a5/paid-jobs.ts';
import { registerStudentA5PaidRoutes } from './student-a5/paid-routes.ts';
import { acceptedStudentA5Assets } from './student-a5/approved-art.ts';
/**
 * 研学策划工作台路由，全部挂在项目下面：/api/projects/:id/planning/*。
 *
 * - 可见性和写权限沿用项目自己的规则（loadProject / assertProjectWrite）：
 *   跨租户或不存在一律 404，租户身份只来自平台签发的凭据，不看请求里的任何 id。
 * - 每个写操作都要带 expectedRevision；对不上返回 409 revision_conflict，不覆盖。
 * - 带 idempotencyKey 的写操作重复提交只生效一次。
 * - x-yx-actor: agent 由 Agent 工具带上，只用于记录「谁改的」和收紧 Agent 的权限
 *   （不能确认阶段、不能改已确认的值）；它不是身份凭据，不会放宽任何权限。
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { artifactAudience, audienceOf, editHandbook, handbookView, invalidateDelivery, verifyHandbookFile, type Audience } from './handbook.ts';
import { HttpError } from '../errors.ts';
import type { ProjectRecord } from '../projects/store.ts';
import { budgetCsv } from './budget.ts';
import { budgetXlsx, bundleZip, proposalDocx, proposalMarkdown, proposalStatus } from './export.ts';
import { ARTIFACT_LABEL, LIMITS, STAGES, STAGE_LABEL, appendEvent, isIsoDate, newId, parseDecimal, seedDoc, upgradeDoc, type Actor, type PlanningDoc, type PriceSource, type StageKey } from './model.ts';
import { hubItemStatus, hubItems, hubLocked, type HubItemStatus, type HubLookup, type PlanningHubBridge } from './hub.ts';
import { applyPatch, beijingDay, projectWriteBack, recordReview, registerArtifact, snapshotOf, stageViews } from './service.ts';
import { runQuality } from './quality.ts';
import { propose, decide, suggestionViews } from './suggestions.ts';
import type { PlanningStore } from './store.ts';

export interface PlanningRouteCtx {
  planningStore?: PlanningStore;
  loadProject(req: FastifyRequest, projectId: string): Promise<{ project: ProjectRecord }>;
  assertProjectWrite(req: FastifyRequest, project: ProjectRecord): Promise<void>;
  /** 把已确认的需求回写到项目记录；不提供时不回写。 */
  patchProject?(projectId: string, patch: Record<string, unknown>): Promise<void>;
  /** 企业供应商库（企业业务上下文中心）；不提供时 hub-* 路由返回 503。 */
  hub?: PlanningHubBridge;
  /** 测试用的时钟。 */
  now?: () => number;
}

type MutateResult = { doc: PlanningDoc; skipSync?: boolean; extra?: Record<string, unknown> } | null;

export function registerPlanningRoutes(app: FastifyInstance, ctx: PlanningRouteCtx): void {
  const now = ctx.now ?? (() => Date.now());
  const store = (): PlanningStore => {
    if (!ctx.planningStore) throw new HttpError(503, 'planning_store_unavailable', '策划工作台的存储没有配置');
    return ctx.planningStore;
  };
  const bodyOf = (req: FastifyRequest): Record<string, unknown> =>
    typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};

  const load = async (req: FastifyRequest): Promise<{ project: ProjectRecord; doc: PlanningDoc }> => {
    const { id } = req.params as { id: string };
    const { project } = await ctx.loadProject(req, id);
    const stored = await store().get(id);
    const doc = stored ? upgradeDoc(stored) : seedDoc(project, now());
    return { project, doc };
  };

  const a5DraftTenant = process.env.YX_STUDENT_A5_DRAFT_TENANT?.trim();
  const bookView = (doc: PlanningDoc, project: ProjectRecord, audience: Audience, render = false) => {
    const legacy = handbookView(doc, audience, render);
    const a5 = !render && audience === 'student' && studentA5Summary(doc, project, a5DraftTenant);
    return a5 ? { ...legacy, studentA5Summary: a5 } : legacy;
  };

  // ── 企业供应商库联动 ────────────────────────────────────────
  const hubStatuses = async (req: FastifyRequest, doc: PlanningDoc): Promise<HubItemStatus[]> => {
    if (!ctx.hub) return [];
    const today = beijingDay(now());
    const out: HubItemStatus[] = [];
    for (const item of hubItems(doc)) {
      const found = await ctx.hub.lookup(req, { serviceId: item.hubRef.serviceId, quoteId: item.hubRef.quoteId });
      out.push(hubItemStatus(doc, item, found, today));
    }
    return out;
  };
  /** 质量门要用的企业库状态；企业库读不到时不影响策划本身（只少两条提醒）。 */
  const hubStatusMap = async (req: FastifyRequest, doc: PlanningDoc): Promise<Map<string, HubItemStatus> | undefined> => {
    if (!ctx.hub || !doc.budgetItems.some((item) => item.hubRef)) return undefined;
    try {
      return new Map((await hubStatuses(req, doc)).map((s) => [s.itemId, s]));
    } catch (error) {
      console.error('[planning] hub status unavailable:', error instanceof Error ? error.message : 'unknown');
      return undefined;
    }
  };
  const planningView = async (req: FastifyRequest, project: ProjectRecord, doc: PlanningDoc) => ({
    ...snapshotOf(doc, project.name, now(), await hubStatusMap(req, doc), studentA5Summary(doc, project, a5DraftTenant)),
    suggestions: suggestionViews(doc),
  });
  const hub = (): PlanningHubBridge => {
    if (!ctx.hub) throw new HttpError(503, 'context_store_unavailable', '企业资料库没有配置');
    return ctx.hub;
  };
  const snapshotFromHub = (found: HubLookup) => ({
    supplierName: found.supplier!.name,
    serviceName: found.service!.name,
    billingUnit: found.service!.billingUnit,
    priceState: found.quote?.priceState ?? null,
    amountMinor: found.quote?.amountMinor ?? null,
    priceSource: found.quote?.priceSource ?? null,
    validUntil: found.quote?.validUntil ?? null,
    status: found.quote?.status ?? null,
    takenAt: now(),
  });
  const PLANNING_PRICE_SOURCES: PriceSource[] = ['reference', 'estimate', 'quote', 'confirmed', 'contract'];
  const itemPriceSource = (found: HubLookup): PriceSource =>
    found.quote && (PLANNING_PRICE_SOURCES as string[]).includes(found.quote.priceSource) ? found.quote.priceSource as PriceSource : 'estimate';

  /**
   * 写操作的统一外壳：权限 → 幂等 → 版本比较 → 应用 → 比较并写入。
   * fn 返回 null 表示这次请求没有实际变化（不推进版本）。
   */
  const mutate = async (
    req: FastifyRequest,
    fn: (doc: PlanningDoc, body: Record<string, unknown>, actor: Actor) => MutateResult | Promise<MutateResult>,
    audience?: Audience,
  ) => {
    const actor = actorOf(req);
    const stats = { action: req.method + ' ' + req.routeOptions.url, actor, conflict: false, rejected: false,
      reason: '', saved: false, written: 0, revised: 0 };
    try {
      const { project, doc: current } = await load(req);
      await ctx.assertProjectWrite(req, project);
      const body = bodyOf(req);
      const key = typeof body.idempotencyKey === 'string' && /^[A-Za-z0-9_.:-]{8,80}$/.test(body.idempotencyKey) ? body.idempotencyKey : null;
      if (body.idempotencyKey !== undefined && key === null) throw new HttpError(400, 'invalid_planning', 'idempotencyKey 需要是 8–80 位的字母、数字或 _ . : -');
      const view = async (doc: PlanningDoc) => audience ? bookView(doc, project, audience) : planningView(req, project, doc);
      if (key && current.idempotency.includes(key)) return { ...await view(current), changed: false, replayed: true };
      const expected = body.expectedRevision;
      if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0) throw new HttpError(400, 'invalid_planning', '需要带上 expectedRevision（你读到的策划版本号）');
      const conflict = () => new HttpError(409, 'revision_conflict', `策划数据已更新到第 ${current.revision} 版，你依据的是第 ${expected} 版。请重新读取后再修改。`);
      if (expected !== current.revision) throw conflict();
      const result = await fn(current, body, actorOf(req));
      // 试运行：只校验、不保存。Agent 工具用它在打扰用户审批之前先确认这次修改本身是合格的，
      // 以及是不是真的需要用户同意（overrideUsed）。
      if (body.dryRun === true) return {
        ...(result?.extra?.overrideUsed === true && !localBrowserMode() ? { browserApprovalRequired: true } : {}),
        dryRun: true, wouldChange: result !== null, overrideUsed: result?.extra?.overrideUsed === true, revision: current.revision };
      if (!result) return { ...await view(current), changed: false };
      if (key) result.doc.idempotency = [...result.doc.idempotency, key].slice(-LIMITS.idempotency);
      carryStudentA5Review(current, result.doc);
      const counts = edits(current, result.doc, actor);
      if (!(await store().save(result.doc, expected))) throw conflict();
      Object.assign(stats, counts, { saved: true });
      if (audience) return { ...bookView(result.doc, project, audience), changed: true };
      // 策划数据已经保存成功；回写项目资料失败不回滚它，只如实告诉界面，下次保存会再试。
      let projectSync: { updated: string[]; failed: boolean } = { updated: [], failed: false };
      if (!result.skipSync && ctx.patchProject) {
        const { patch, labels } = projectWriteBack(result.doc, project);
        if (labels.length) {
          try {
            await ctx.patchProject(project.projectId, { ...patch, updatedAt: now() });
            projectSync = { updated: labels, failed: false };
          } catch (error) {
            console.error('[planning] project write-back failed:', error instanceof Error ? error.message : 'unknown');
            projectSync = { updated: [], failed: true };
          }
        }
      }
      return { ...await planningView(req, project, result.doc), changed: true, projectSync, ...result.extra };
    } catch (error) {
      stats.rejected = !stats.saved;
      stats.reason = error instanceof HttpError ? error.code : 'internal';
      stats.conflict = stats.reason === 'revision_conflict';
      throw error;
    } finally { metric(stats); }
  };

  app.post('/api/projects/:id/planning/metrics', { bodyLimit: 512 }, async (req, reply) => {
    userOnly(actorOf(req), '记录操作');
    const event = clientEvent(bodyOf(req));
    if (!event) throw new HttpError(400, 'invalid_metric', '请检查事件类型和阶段');
    await load(req);
    metric(event);
    return reply.code(204).send();
  });

  const invalidateMissingDeliveryFile = (doc: PlanningDoc) => {
    const confirmation = doc.confirmations.delivery;
    if (!confirmation || confirmation.stale) return;
    if (!runQuality(doc, beijingDay(now())).issues.some(issue => issue.deliveryOnly)) return;
    confirmation.stale = true;
    confirmation.staleReason = '必需的交付文件已删除或撤回审核';
  };

  const userOnly = (actor: Actor, what: string) => {
    if (actor === 'agent') throw new HttpError(403, 'user_only', `${what}需要用户本人在策划工作台里操作`);
  };

  // 手册操作只返回一个受众的视图，不能经幂等重放或无变化分支返回全量预算和通讯录。
  registerHandbookFiles(app, ctx, load);
  const renderRuntime = studentA5RenderRuntime();
  const a5PaidRequired = process.env.YX_STUDENT_A5_PAID_PILOT_ON === '1';
  const a5Paid = a5PaidRequired && renderRuntime
    ? studentA5PaidRuntime() : null;
  const a5Jobs = a5Paid && renderRuntime && a5Paid.instance === renderRuntime.instance
    ? createStudentA5PaidJobs({journalRoot:a5Paid.journalRoot,
      gateway:{...a5Paid.gateway,
        available:async()=>await renderRuntime.available() && await a5Paid.gateway.available()},
      assertCurrent:async scope=>{
        const actual=await store().get(scope.project);
        if(!actual || actual.tenantId!==scope.tenant || actual.revision!==scope.planningRevision ||
            actual.studentA5?.draft.draftRevision!==scope.draftRevision ||
            actual.studentA5.draft.sourceRevision!==scope.planningRevision ||
            actual.studentA5.review.planningRevision!==scope.planningRevision)
          throw new HttpError(409,'student_a5_revision','手册已更新，请刷新核对后再试');
      }}) : null;
  if (a5DraftTenant) registerStudentA5AuthoringRoutes(app, {
    pilotTenant:a5DraftTenant, load, assertWrite:ctx.assertProjectWrite, store, now,
    renderRuntime:a5PaidRequired && !a5Jobs ? null : renderRuntime,
    ...(a5Jobs?{acceptedAssets:(doc:PlanningDoc,proof:boolean)=>acceptedStudentA5Assets(doc,a5Jobs,proof)}:{}),
  });
  if(a5Paid && a5Jobs)registerStudentA5PaidRoutes(app,{
    tenant:a5Paid.tenant,instance:a5Paid.instance,browserProofKey:a5Paid.browserProofKey,
    jobs:a5Jobs, load, assertWrite:ctx.assertProjectWrite, now,
  });
  const handbooks = '/api/projects/:id/planning/handbooks/:audience';
  const audienceFor = (req: FastifyRequest) => audienceOf((req.params as { audience: unknown }).audience);
  for (const suffix of ['', '/render']) app.get(handbooks + suffix, async req => {
    const { doc, project } = await load(req);
    return bookView(doc, project, audienceFor(req), !!suffix);
  });
  app.patch(handbooks, async req => {
    const audience = audienceFor(req);
    const result = await mutate(req, (doc, body, actor) => editHandbook(doc, audience, body, actor, now()), audience);
    return result;
  });

  app.post('/api/projects/:id/planning/suggestions', async req =>
    mutate(req, (doc, body, actor) => propose(doc, body, actor, now(), ref => hub().lookup(req, ref))));
  app.post('/api/projects/:id/planning/suggestions/:suggestionId/decision', async req => {
    const { suggestionId } = req.params as { suggestionId: string };
    return mutate(req, (doc, body, actor) => {
      userOnly(actor, '核对建议');
      return decide(doc, suggestionId, body.decision, now());
    });
  });

  app.get('/api/projects/:id/planning', async (req) => {
    const { project, doc } = await load(req);
    return planningView(req, project, doc);
  });

  /**
   * 从企业供应商库选用一项服务：服务端从企业库取名称、单位和报价（不是模型报的价），
   * 新增一条资源和一条成本项，并在成本项上留下报价快照。档期永远是 unknown（企业库不代表有档期）。
   */
  app.post('/api/projects/:id/planning/hub-select', async (req) => mutate(req, async (current, body, actor) => {
    const bridge = hub();
    const serviceId = typeof body.serviceId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(body.serviceId) ? body.serviceId : null;
    if (!serviceId) throw new HttpError(400, 'invalid_planning', '需要带上企业库里的服务编号 serviceId');
    const quoteId = body.quoteId === undefined || body.quoteId === null ? null : typeof body.quoteId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(body.quoteId) ? body.quoteId : null;
    if (body.quoteId !== undefined && body.quoteId !== null && quoteId === null) throw new HttpError(400, 'invalid_planning', 'quoteId 编号不正确');
    if (body.quantity === undefined || body.quantity === null || body.quantity === '') throw new HttpError(400, 'invalid_planning', '需要带上数量 quantity');
    parseDecimal(body.quantity, 3, '数量');
    const found = await bridge.lookup(req, { serviceId, quoteId });
    if (!found.service || !found.supplier) throw new HttpError(404, 'service_not_found', '企业库里找不到这项服务');
    if (quoteId && !found.quote) throw new HttpError(404, 'quote_not_found', '企业库里找不到这条报价');
    const service = found.service;
    const resourceId = newId('rs');
    const itemId = newId('bi');
    const validUntil = found.quote?.validUntil && isIsoDate(found.quote.validUntil) ? found.quote.validUntil : null;
    const patch = applyPatch(current, {
      resources: { upsert: [{
        resourceId, category: service.resourceCategory, name: service.name, provider: found.supplier.name,
        capacity: service.capacityNote ?? (service.capacity !== null ? `${service.capacity} 人` : null),
        availability: 'unknown', evidenceRef: '企业供应商库',
      }] },
      budget: { upsert: [{
        itemId, category: service.resourceCategory, name: service.name, resourceId, quantity: body.quantity, unit: service.billingUnitLabel,
        unitPriceMinor: found.quote?.amountMinor ?? null, priceSource: 'estimate', validUntil,
        note: found.quote ? null : '企业库里这项服务还没有报价',
      }] },
    }, actor, now());
    if (!patch) return null;
    const resource = patch.doc.resources.find((r) => r.resourceId === resourceId)!;
    resource.hubRef = { supplierId: found.supplier.supplierId, serviceId: service.serviceId };
    const item = patch.doc.budgetItems.find((i) => i.itemId === itemId)!;
    // 价格来源取企业库报价自己的来源：这是服务端从权威库取值，不是 Agent 自己标的。
    item.priceSource = itemPriceSource(found);
    item.hubRef = { supplierId: found.supplier.supplierId, serviceId: service.serviceId, quoteId: found.quote?.quoteId ?? null, quoteRevision: found.quote?.revision ?? null, snapshot: snapshotFromHub(found) };
    return { doc: patch.doc, extra: { impact: patch.impact, resourceId, itemId } };
  }));

  app.get('/api/projects/:id/planning/hub-status', async (req) => {
    const { doc } = await load(req);
    hub();
    return { items: (await hubStatuses(req, doc)).map(({ itemName: _name, ...rest }) => rest) };
  });

  /** 用企业库最新报价更新一条成本项和它的快照（只能用户操作；已确认的项不自动改）。 */
  app.post('/api/projects/:id/planning/hub-refresh', async (req) => mutate(req, async (current, body, actor) => {
    userOnly(actor, '按企业库更新报价');
    const bridge = hub();
    const item = current.budgetItems.find((i) => i.itemId === body.itemId);
    if (!item) throw new HttpError(404, 'item_not_found', '找不到这个成本项');
    if (!item.hubRef) throw new HttpError(409, 'not_from_hub', '这个成本项不是从企业库选的，没有可更新的报价');
    if (hubLocked(current, item)) throw new HttpError(409, 'snapshot_locked', '这一项已确认，不会自动改价；如需改价请先重新打开资源计调阶段');
    if (!item.hubRef.quoteId) throw new HttpError(409, 'hub_source_removed', '选用时企业库里还没有报价，请在企业库补上报价后重新选用');
    const found = await bridge.lookup(req, { serviceId: item.hubRef.serviceId, quoteId: item.hubRef.quoteId });
    if (!found.service || !found.supplier || !found.quote) throw new HttpError(409, 'hub_source_removed', '企业库里的这条报价已被删除，无法更新；这里保留的是当时的快照');
    const quote = found.quote;
    if (quote.revision === item.hubRef.quoteRevision && quote.amountMinor === item.hubRef.snapshot.amountMinor && quote.priceState === item.hubRef.snapshot.priceState) return null;
    const patch = applyPatch(current, { budget: { upsert: [{
      itemId: item.itemId, unitPriceMinor: quote.amountMinor, priceSource: itemPriceSource(found),
      validUntil: quote.validUntil && isIsoDate(quote.validUntil) ? quote.validUntil : null,
    }] } }, 'user', now());
    const doc = patch ? patch.doc : structuredClone(current);
    if (!patch) {
      doc.revision += 1; doc.updatedAt = now(); doc.updatedBy = actor;
      appendEvent(doc, 'budget', actor, `按企业库第 ${quote.revision} 版报价更新了「${item.name}」的快照（金额没变）`, now());
    }
    const next = doc.budgetItems.find((i) => i.itemId === item.itemId)!;
    next.hubRef = { ...item.hubRef, quoteRevision: quote.revision, snapshot: snapshotFromHub(found) };
    return { doc, extra: { impact: patch?.impact ?? null } };
  }));

  /** 轻量轮询：界面用它判断是否有新版本，再决定要不要重新取整份数据。 */
  app.get('/api/projects/:id/planning/revision', async (req) => {
    const { doc } = await load(req);
    return { revision: doc.revision, updatedAt: doc.updatedAt, updatedBy: doc.updatedBy };
  });

  app.patch('/api/projects/:id/planning', async (req) => mutate(req, (doc, body, actor) => {
    if (actor === 'agent' && body.overrideConfirmed === true && body.dryRun !== true && !localBrowserMode())
      throw new HttpError(403, 'user_only', '覆盖已确认内容需要本人在工作台操作，请保留原文并列出修改建议。');
    const result = applyPatch(doc, body, actor, now());
    return result ? { doc: result.doc, extra: { impact: result.impact, overrideUsed: result.overrideUsed } } : null;
  }));

  app.post('/api/projects/:id/planning/stages/:stage/confirm', async (req) => mutate(req, (current, _body, actor) => {
    userOnly(actor, '确认阶段');
    const stage = (req.params as { stage: string }).stage as StageKey;
    if (!STAGES.includes(stage)) throw new HttpError(404, 'stage_not_found', '没有这个阶段');
    const quality = runQuality(current, beijingDay(now()));
    if (stage === 'handbook' || stage === 'delivery') {
      for (const file of current.artifacts) if (!file.stale && file.handbookVersion !== undefined)
        verifyHandbookFile(current, file.type, file.handbookVersion, file.inputRevision, file.url);
    }
    const view = stageViews(current, quality).find((s) => s.key === stage)!;
    if (view.status === 'done') return null;
    const blockers = quality.issues.filter((i) => i.severity === 'blocker' && (stage === 'delivery' || (!i.deliveryOnly && i.stage === stage && i.gate === 'G1')));
    if (blockers.length) {
      throw new HttpError(409, 'stage_blocked', `「${view.label}」还有 ${blockers.length} 个问题没处理，不能确认：${blockers.slice(0, 3).map((i) => i.message).join('；')}${blockers.length > 3 ? '……' : ''}`);
    }
    if (view.status === 'not_started') throw new HttpError(409, 'stage_blocked', `「${view.label}」还没有内容，不能确认`);
    const doc = structuredClone(current);
    doc.revision += 1;
    doc.updatedAt = now();
    doc.updatedBy = actor;
    doc.confirmations[stage] = { revision: doc.revision, at: now(), stale: false, staleReason: null };
    appendEvent(doc, 'stage_confirmed', actor, `确认了「${STAGE_LABEL[stage]}」`, now());
    return { doc };
  }));

  app.post('/api/projects/:id/planning/stages/:stage/reopen', async (req) => mutate(req, (current, _body, actor) => {
    userOnly(actor, '撤回确认');
    const stage = (req.params as { stage: string }).stage as StageKey;
    if (!STAGES.includes(stage)) throw new HttpError(404, 'stage_not_found', '没有这个阶段');
    if (!current.confirmations[stage]) return null;
    const doc = structuredClone(current);
    doc.revision += 1;
    doc.updatedAt = now();
    doc.updatedBy = actor;
    delete doc.confirmations[stage];
    appendEvent(doc, 'stage_reopened', actor, `撤回了「${STAGE_LABEL[stage]}」的确认`, now());
    return { doc };
  }));

  app.post('/api/projects/:id/planning/artifacts', async (req) => mutate(req, (current, body, actor) => {
    if (current.revision === 0) throw new HttpError(409, 'stage_blocked', '还没有保存任何策划数据，不能登记成果');
    const { doc, artifact } = registerArtifact(current, body, actor, now());
    return { doc, extra: { artifact } };
  }));

  app.patch('/api/projects/:id/planning/artifacts/:artifactId', async (req) => mutate(req, (current, body, actor) => {
    userOnly(actor, '审核成果');
    const { artifactId } = req.params as { artifactId: string };
    const doc = structuredClone(current);
    const artifact = doc.artifacts.find((a) => a.artifactId === artifactId);
    if (!artifact) throw new HttpError(404, 'artifact_not_found', '找不到这份成果');
    if (body.reviewStatus !== 'approved' && body.reviewStatus !== 'draft') throw new HttpError(400, 'invalid_planning', 'reviewStatus 只能是 approved 或 draft');
    if (body.reviewStatus === artifact.reviewStatus) return null;
    if (body.reviewStatus === 'approved' && artifact.stale) throw new HttpError(409, 'stage_blocked', '这份成果已过期，不能通过审核；请先按当前版本重做');
    if (artifactAudience(artifact.type)) {
      if (body.reviewStatus === 'approved') verifyHandbookFile(doc, artifact.type, artifact.handbookVersion, artifact.inputRevision, artifact.url);
      if (body.reviewStatus === 'draft') invalidateDelivery(doc, '手册审核已撤回');
    }
    artifact.reviewStatus = body.reviewStatus;
    if (body.reviewStatus === 'draft') invalidateMissingDeliveryFile(doc);
    doc.revision += 1;
    doc.updatedAt = now();
    doc.updatedBy = actor;
    appendEvent(doc, 'artifact', actor, `${body.reviewStatus === 'approved' ? '审核通过了' : '撤回了审核：'}${ARTIFACT_LABEL[artifact.type]}「${artifact.title}」`, now());
    return { doc };
  }));

  app.post('/api/projects/:id/planning/artifacts/:artifactId/delete', async (req) => mutate(req, (current, _body, actor) => {
    userOnly(actor, '删除成果记录');
    const { artifactId } = req.params as { artifactId: string };
    const doc = structuredClone(current);
    const artifact = doc.artifacts.find((a) => a.artifactId === artifactId);
    if (!artifact) throw new HttpError(404, 'artifact_not_found', '找不到这份成果');
    if (artifactAudience(artifact.type) && !artifact.stale) invalidateDelivery(doc, '手册文件已删除');
    doc.artifacts = doc.artifacts.filter((a) => a.artifactId !== artifactId);
    invalidateMissingDeliveryFile(doc);
    doc.revision += 1;
    doc.updatedAt = now();
    doc.updatedBy = actor;
    appendEvent(doc, 'artifact', actor, `删除了${ARTIFACT_LABEL[artifact.type]}「${artifact.title}」的记录`, now());
    return { doc };
  }));

  /** 记录教学质量审查（G2）的意见。只是建议，不改变硬门槛。 */
  app.post('/api/projects/:id/planning/review', async (req) => mutate(req, (current, body, actor) => {
    if (current.revision === 0) throw new HttpError(409, 'stage_blocked', '还没有保存任何策划数据，没有可审查的内容');
    return { doc: recordReview(current, body, actor, now()) };
  }));

  app.post('/api/projects/:id/planning/review/delete', async (req) => mutate(req, (current, _body, actor) => {
    userOnly(actor, '删除审查意见');
    if (!current.review) return null;
    const doc = structuredClone(current);
    doc.review = null;
    doc.revision += 1;
    doc.updatedAt = now();
    doc.updatedBy = actor;
    appendEvent(doc, 'review', actor, '删除了教学质量审查意见', now());
    return { doc };
  }));

  // ── 导出：全部由当前数据确定性生成，不调用模型或外部服务 ──────────
  const attachment = (reply: { header(name: string, value: string): unknown }, type: string, ascii: string, name: string) => {
    reply.header('content-type', type);
    reply.header('content-disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  };
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  app.get('/api/projects/:id/planning/export/:file', async (req, reply) => {
    const { project, doc } = await load(req);
    const { file } = req.params as { file: string };
    const meta = { projectName: project.name, generatedAt: now() };
    const hasProposal = proposalStatus(doc).written > 0;
    const needProposal = () => { if (!hasProposal) throw new HttpError(409, 'stage_blocked', '方案还一个模块都没写，没有可导出的内容'); };
    const needBudget = () => { if (doc.budgetItems.length === 0) throw new HttpError(409, 'stage_blocked', '成本预算表还是空的，没有可导出的内容'); };
    if (file === 'proposal.docx') {
      needProposal();
      attachment(reply, DOCX, 'proposal.docx', `${project.name}-研学方案-v${doc.revision}.docx`);
      return proposalDocx(doc, meta);
    }
    if (file === 'proposal.md') {
      needProposal();
      attachment(reply, 'text/markdown; charset=utf-8', 'proposal.md', `${project.name}-研学方案-v${doc.revision}.md`);
      return proposalMarkdown(doc, meta);
    }
    if (file === 'budget.xlsx') {
      needBudget();
      attachment(reply, XLSX, 'budget.xlsx', `${project.name}-成本预算表-v${doc.revision}.xlsx`);
      return budgetXlsx(doc, meta);
    }
    if (file === 'all.zip') {
      if (!hasProposal && doc.budgetItems.length === 0) throw new HttpError(409, 'stage_blocked', '方案和预算表都还是空的，没有可打包的内容');
      attachment(reply, 'application/zip', 'planning.zip', `${project.name}-策划成果包-v${doc.revision}.zip`);
      return bundleZip(doc, meta, runQuality(doc, beijingDay(now())));
    }
    throw new HttpError(404, 'export_not_found', '没有这种导出文件');
  });

  /** 预算表导出：确定性生成的 CSV，不调用任何模型或外部服务。 */
  app.get('/api/projects/:id/planning/budget.csv', async (req, reply) => {
    const { project, doc } = await load(req);
    if (doc.budgetItems.length === 0) throw new HttpError(409, 'stage_blocked', '成本预算表还是空的，没有可导出的内容');
    void reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="budget.csv"; filename*=UTF-8''${encodeURIComponent(`${project.name}-成本预算表-v${doc.revision}.csv`)}`);
    return budgetCsv(doc, project.name);
  });
}
