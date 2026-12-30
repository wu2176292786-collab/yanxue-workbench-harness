import { courseChecks } from './course-checks.ts';
import { CourseConfirmationRequired } from './course-fields.ts';
import { checkPendingBatch, suggestionIdentity, decideSuggestion, keepSuggestion, suggestionView } from './course-suggestions.ts';
import { changeCourseLock, courseAccess, courseLockView } from './course-lock.ts';
import type { DraftDecision } from './store.ts';
import { registerCourseDrafts, saveCourseDraft } from './course-drafts.ts';
import { checkCourseDraft, courseBatch, courseIdentity, courseComparisons, replayCourse } from './course-receipt.ts';
import { restore } from './restore.ts';
import { actorOf } from '../browser-proof.ts';
import { carryStudentA5Review, studentA5Summary } from './student-a5/state.ts';
import { registerHandbookFiles } from './handbook-files.ts';
import { registerA5Delivery } from '../student-a5/delivery/index.ts';
import { registerDeliveryRoutes } from './delivery-routes.ts';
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
import { budgetXlsx, bundleZip, exportDraftReason, proposalDocx, proposalMarkdown, proposalStatus } from './export.ts';
import { impactModules } from './dependency.ts';
import { diffRequirements } from './diff.ts';
import { ARTIFACT_LABEL, LIMITS, STAGES, STAGE_LABEL, appendEvent, isIsoDate, newId, parseDecimal, seedDoc, upgradeDoc, type Actor, type PlanningDoc, type PriceSource, type StageKey } from './model.ts';
import { hubItemStatus, hubItems, hubLocked, type HubItemStatus, type HubLookup, type PlanningHubBridge } from './hub.ts';
import { AHEAD_STAGES, applyPatch, stageGate, beijingDay, projectWriteBack, recordReview, registerArtifact, snapshotOf, stageViews, type AheadStage } from './service.ts';
import { runQuality } from './quality.ts';
import { InMemoryAuditStore, type AuditStore } from './audit.ts';
import { createExportJobQueue, type ExportJobKind, type ExportJobQueue } from './export-jobs.ts';
import { featureFlagsFromEnv, isFeatureEnabled, type FeatureFlagsConfig } from '../features.ts';
import { propose, decide, suggestionViews } from './suggestions.ts';
import { queryRoute, removeRoute, transportViews } from './transport.ts';
import type { MapClient } from './map-client.ts';
import type { PlanningStore } from './store.ts';

export interface PlanningRouteCtx {
  draftMembers?: (workspaceId: string) => Promise<import('../workspaces/model.ts').WorkspaceMember[]>;
  draftMemberName?: (userId: string) => Promise<string>;
  roleInWorkspace?: Parameters<typeof courseAccess>[2];
  planningStore?: PlanningStore;
  loadProject(req: FastifyRequest, projectId: string): Promise<{ project: ProjectRecord }>;
  assertProjectWrite(req: FastifyRequest, project: ProjectRecord): Promise<void>;
  /** 把已确认的需求回写到项目记录；不提供时不回写。 */
  patchProject?(projectId: string, patch: Record<string, unknown>): Promise<void>;
  /** 企业供应商库（企业业务上下文中心）；不提供时 hub-* 路由返回 503。 */
  hub?: PlanningHubBridge;
  /** 地图查询（路线/车程）；不提供或未配置时 transport/query 如实返回 503。 */
  map?: MapClient;
  /** 外发文件审计日志存储（M0 骨架，进程内）。 */
  auditStore?: AuditStore;
  /** 异步导出任务队列（M0 骨架，进程内）。 */
  exportJobs?: ExportJobQueue;
  /** Feature Flag 配置；缺省从环境变量读取。 */
  flags?: FeatureFlagsConfig;
  /** 测试用的时钟。 */
  now?: () => number;
}

/** 各类成果属于哪个阶段（「其他成果」不归任何阶段，不过闸门）。 */
const ARTIFACT_STAGE: Record<string, StageKey> = { proposal: 'proposal', student_handbook: 'handbook', teacher_handbook: 'handbook', budget_sheet: 'resources' };

type MutateResult = { doc: PlanningDoc; decision?: DraftDecision; skipSync?: boolean; restored?: boolean; extra?: Record<string, unknown> } | null;

export function registerPlanningRoutes(app: FastifyInstance, ctx: PlanningRouteCtx): void {
  const now = ctx.now ?? (() => Date.now());
  const flags = ctx.flags ?? featureFlagsFromEnv();
  const auditStore = ctx.auditStore ?? new InMemoryAuditStore();
  const jobQueue = ctx.exportJobs ?? createExportJobQueue();
  const store = (): PlanningStore => {
    if (!ctx.planningStore) throw new HttpError(503, 'planning_store_unavailable', '策划工作台的存储没有配置');
    return ctx.planningStore;
  };
  const bodyOf = (req: FastifyRequest): Record<string, unknown> =>
    typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};

  /** 登记一次外发文件生成；开关关闭时不落审计记录。 */
  const recordExport = (req: FastifyRequest, project: ProjectRecord, doc: PlanningDoc, kind: ExportJobKind, exported: boolean) => {
    if (!isFeatureEnabled(flags, 'exportAudit', project.tenantId)) return;
    auditStore.record({
      projectId: project.projectId,
      tenantId: project.tenantId,
      actor: actorOf(req),
      artifactType: kind,
      dataRevision: doc.revision,
      templateVersion: null,
      exported,
    }, now());
  };
  const asyncExportOn = (tenantId: string | null) => isFeatureEnabled(flags, 'asyncExport', tenantId);

  const load = async (req: FastifyRequest): Promise<{ project: ProjectRecord; doc: PlanningDoc }> => {
    const { id } = req.params as { id: string };
    const { project } = await ctx.loadProject(req, id);
    const stored = await store().get(id);
    const doc = stored ? upgradeDoc(stored) : seedDoc(project, now());
    return { project, doc };
  };

  const draftAccess = registerCourseDrafts(app, ctx, load);

  const comparisons = courseComparisons(now);
  app.get('/api/projects/:id/planning/course-check/:batch', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { batch } = req.params as { batch: string };
    const { project } = await load(req);
    await ctx.assertProjectWrite(req, project);
    const receipt = await store().courseReceipt(project.projectId, batch);
    const latest = await load(req);
    await ctx.assertProjectWrite(req, latest.project);
    const identity = { batch, ...courseIdentity(req, latest.project) };
    const { projectId, revision } = latest.doc;
    const browser = (await courseAccess(req, latest.project, ctx.roleInWorkspace)).actor === 'user';
    const { digest } = req.query as { digest?: string };
    const result = receipt ? replayCourse(receipt, { ...identity, actor: 'agent', digest: digest ?? receipt.digest }, projectId, revision)
      : { projectId, revision, unverified: true };
    if (!browser) return result;
    const { key, taskId } = suggestionIdentity(projectId, identity);
    if (!receipt && await store().drafts.get(key, taskId)) return result;
    return { ...result, ...comparisons.view(latest.doc, identity) };
  });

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
    transport: transportViews(doc),
    mapConfigured: ctx.map?.configured ?? false,
    suggestions: suggestionViews(doc),
    courseLocks: courseLockView(doc, await courseAccess(req, project, ctx.roleInWorkspace)),
    deliveryPack: isFeatureEnabled(flags, 'deliveryPack', project.tenantId),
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
    fn: (doc: PlanningDoc, body: Record<string, unknown>, actor: Actor, project: ProjectRecord) => MutateResult | Promise<MutateResult>,
    audience?: Audience,
  ) => {
    const { project, doc: current } = await load(req);
    await ctx.assertProjectWrite(req, project);
    const body = bodyOf(req);
    const key = typeof body.idempotencyKey === 'string' && /^[A-Za-z0-9_.:-]{8,80}$/.test(body.idempotencyKey) ? body.idempotencyKey : null;
    if (body.idempotencyKey !== undefined && key === null) throw new HttpError(400, 'invalid_planning', 'idempotencyKey 需要是 8–80 位的字母、数字或 _ . : -');
    const view = async (doc: PlanningDoc) => audience ? bookView(doc, project, audience) : planningView(req, project, doc);
    const batch = req.method === 'PATCH' && req.routeOptions.url === '/api/projects/:id/planning' && body.courseDraft === true
      ? courseBatch(req, project, body, key) : null;
    const replay = async () => {
      if (!batch) return null;
      const receipt = await store().courseReceipt(project.projectId, batch.batch);
      if (!receipt) return null;
      const latest = await load(req);
      await ctx.assertProjectWrite(req, latest.project);
      return replayCourse(receipt, courseBatch(req, latest.project, body, key), latest.project.projectId, latest.doc.revision);
    };
    const previous = await replay();
    if (previous) return previous;
    if (!batch && key && current.idempotency.includes(key)) return { ...await view(current), changed: false, replayed: true };
    const expected = body.expectedRevision;
    if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0) throw new HttpError(400, 'invalid_planning', '需要带上 expectedRevision（你读到的策划版本号）');
    const conflict = () => new HttpError(409, 'revision_conflict', `策划数据已更新到第 ${current.revision} 版，你依据的是第 ${expected} 版。请重新读取后再修改。`);
    if (batch && expected < current.revision) {
      const pending = batch.owner === 'local' ? null : await checkPendingBatch(store().drafts, project.projectId, batch, now());
      if (pending && pending.expiresAt > now()) {
        if (suggestionView(pending, current).changes.some(c => c.conflict))
          throw new HttpError(409, 'course_review_conflict', '建议涉及的课程内容已变化，请用户重新核对。');
        throw new HttpError(409, 'course_review_updated', '项目其他内容已变化，请用户在最新版本核对后采纳。');
      }
      comparisons.remember(project.projectId, batch, body);
    }
    if (expected !== current.revision) throw conflict();
    if (batch) {
      checkCourseDraft(body, current.itinerary);
      if (batch.owner !== 'local') await checkPendingBatch(store().drafts, project.projectId, batch, now());
    }
    let result: MutateResult;
    try {
      result = await fn(current, body, actorOf(req), project);
    } catch (error) {
      if (body.dryRun !== true && error instanceof CourseConfirmationRequired) {
        // Ordinary course edits can be reviewed too, but never turn mixed business
        // operations into a partial suggestion or grant expert-only actions.
        let suggestion = batch;
        if (!suggestion && key && body.itinerary && actorOf(req) === 'agent') {
          try {
            checkCourseDraft(body, current.itinerary);
            suggestion = courseBatch(req, project, { ...body, courseProjectId: project.projectId }, key);
          } catch (invalid) {
            if (!(invalid instanceof HttpError)) throw invalid;
          }
        }
        if (suggestion && suggestion.owner !== 'local')
          await keepSuggestion(store().drafts, suggestion, current, body, error.restricted, now());
      }
      throw error;
    }
    // 试运行：只校验、不保存。
    if (body.dryRun === true) return {
      dryRun: true, wouldChange: result !== null, revision: current.revision,
      ...(result?.decision && { pending: courseChecks(result.doc, beijingDay(now()))
        .filter(c => c.kind === 'pending').map(c => c.message) }),
    };
    if (!result && batch) return { projectId: project.projectId, revision: current.revision, changed: false };
    if (!result) return { ...await view(current), changed: false };
    if (!batch && key) result.doc.idempotency = [...result.doc.idempotency, key].slice(-LIMITS.idempotency);
    if (!result.restored) carryStudentA5Review(current, result.doc);
    const receipt = batch ? { ...batch, expectedRevision: expected, savedRevision: result.doc.revision, savedAt: result.doc.updatedAt } : undefined;
    if (batch) comparisons.remember(project.projectId, batch, body);
    if (!(await store().save(result.doc, expected, receipt, result.decision))) {
      const concurrent = await replay();
      if (concurrent) return concurrent;
      throw conflict();
    }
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
    if (receipt) return { projectId: project.projectId, revision: result.doc.revision, savedRevision: receipt.savedRevision, changed: true,
      courseChecks: courseChecks(result.doc, beijingDay(now())).map(({ kind, expert }) => ({ kind, expert })) };
    return { ...await planningView(req, project, result.doc), changed: true, projectSync, ...result.extra };
  };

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
  registerA5Delivery(app, { a5DraftTenant, load, ctx, store, now });
  registerDeliveryRoutes(app, { load, flags, auditStore, jobQueue, now });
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

  app.post('/api/projects/:id/planning/course-drafts/save', async req => {
    const access = await draftAccess(req);
    if (bodyOf(req).idempotencyKey !== undefined) throw new HttpError(400, 'invalid_course_draft', '请按原草稿提交。');
    return mutate(req, (doc, body) => saveCourseDraft(access, doc, body, now()));
  });

  app.post('/api/projects/:id/planning/course-drafts/suggestions', async req => {
    const access = await draftAccess(req);
    if (bodyOf(req).idempotencyKey !== undefined) throw new HttpError(400, 'invalid_selection', '请按原建议提交。');
    return mutate(req, (doc, body) => decideSuggestion(access, doc, body, now()));
  });

  app.post('/api/projects/:id/planning/course-lock', async req =>
    mutate(req, async (doc, body, _actor, project) =>
      changeCourseLock(doc, body, await courseAccess(req, project, ctx.roleInWorkspace), now())));

  app.post('/api/projects/:id/planning/suggestions', async req =>
    mutate(req, (doc, body, actor) => propose(doc, body, actor, now(), ref => hub().lookup(req, ref))));
  app.post('/api/projects/:id/planning/suggestions/:suggestionId/decision', async req => {
    userOnly(actorOf(req), '核对建议');
    const { suggestionId } = req.params as { suggestionId: string };
    return mutate(req, (doc, body) => decide(doc, suggestionId, body.decision, now()));
  });

  app.get('/api/projects/:id/planning', async (req) => {
    const { project, doc } = await load(req);
    return planningView(req, project, doc);
  });

  const mapClient = (): MapClient => {
    if (!ctx.map) throw new HttpError(503, 'map_not_configured', '地图服务还没有配置好，现在查不了。车程请写「待核实」，并如实告诉用户。');
    return ctx.map;
  };

  /**
   * 查一条路线（真实地图查询）并存进策划数据。车程数字的唯一写入路径：
   * 没有任何接口接受手工填写里程或时长，要记录车程就只能触发一次真实查询。
   * 对 Agent 来说这是资源计调阶段的工作，受阶段闸门约束；用户在界面上查不受限。
   * 包车价格仍由供应商报价人工录入成本项——路线只提供里程/车程/过路费依据，不参与算钱。
   */
  app.post('/api/projects/:id/planning/transport/query', async (req) => mutate(req, async (current, body, actor) => {
    stageGate(current, actor, 'resources');
    const { doc, route } = await queryRoute(current, body, actor, now(), mapClient());
    const view = transportViews(doc).find((item) => item.routeId === route.routeId) ?? { ...route, outdated: false };
    return { doc, extra: { transportRoute: view } };
  }));

  /** 删除一条路线记录（只能用户；Agent 连参数都没有）。 */
  app.post('/api/projects/:id/planning/transport/:routeId/delete', async (req) => mutate(req, (current, _body, actor) => {
    userOnly(actor, '删除路线记录');
    const { routeId } = req.params as { routeId: string };
    return { doc: removeRoute(current, routeId, actor, now()) };
  }));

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

  app.get('/api/projects/:id/planning/history', async (req, reply) => {
    userOnly(actorOf(req), '查看历史版本');
    const { project } = await load(req);
    await ctx.assertProjectWrite(req, project);
    reply.header('cache-control', 'private, no-store');
    return { versions: await store().history(project.projectId) };
  });

  /** 对比某个历史版本与当前版本的需求字段：前后值、来源、时间和受影响模块（M3）。 */
  app.get('/api/projects/:id/planning/diff', async (req) => {
    userOnly(actorOf(req), '查看版本对比');
    const { project, doc } = await load(req);
    await ctx.assertProjectWrite(req, project);
    const query = req.query as { revision?: string };
    const target = Number(query.revision);
    if (!Number.isInteger(target) || target < 0 || target >= doc.revision)
      throw new HttpError(400, 'invalid_diff', '要对比的版本号不正确');
    const base = target === 0 ? null : await store().snapshot(project.projectId, target);
    if (target > 0 && (!base || base.revision !== target)) throw new HttpError(404, 'revision_missing', '该历史版本不可用');
    const fields = diffRequirements(base ? upgradeDoc(base) : null, doc);
    const changed = new Set(fields.map((f) => f.dep));
    return {
      baseRevision: target,
      currentRevision: doc.revision,
      fields,
      impacts: impactModules(changed),
    };
  });

  app.post('/api/projects/:id/planning/restore', async req => mutate(req, async (current, body, actor) => {
    userOnly(actor, '恢复历史版本');
    const target = body.revision;
    if (typeof target !== 'number' || !Number.isSafeInteger(target) || target <= 0 || target >= current.revision)
      throw new HttpError(400, 'invalid_revision', '请选择比当前版本早的已保存版本');
    const saved = await store().snapshot(current.projectId, target);
    if (!saved || saved.projectId !== current.projectId || saved.tenantId !== current.tenantId || saved.revision !== target)
      throw new HttpError(404, 'revision_missing', '该历史版本不可用');
    return { doc: restore(current, upgradeDoc(saved), now()), restored: true };
  }));

  /** 轻量轮询：界面用它判断是否有新版本，再决定要不要重新取整份数据。 */
  app.get('/api/projects/:id/planning/revision', async (req) => {
    const { doc } = await load(req);
    return { revision: doc.revision, updatedAt: doc.updatedAt, updatedBy: doc.updatedBy };
  });

  app.patch('/api/projects/:id/planning', async (req) => mutate(req, (doc, body, actor) => {
    const result = applyPatch(doc, body, actor, now());
    return result ? { doc: result.doc, extra: { impact: result.impact } } : null;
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
    // 用户重新按阶段把关了：之前「先把后面的做出来」的同意到此为止。
    doc.ahead = null;
    appendEvent(doc, 'stage_confirmed', actor, `确认了「${STAGE_LABEL[stage]}」`, now());
    return { doc };
  }));

  // 用户允许（或收回）「助手不等逐步确认，连续做到某个阶段」。只有用户能开：Agent 这边没有对应的参数。
  app.post('/api/projects/:id/planning/ahead', async (req) => mutate(req, (current, body, actor) => {
    userOnly(actor, '允许助手连续往下做');
    const through = body.through === null || body.through === undefined ? null
      : AHEAD_STAGES.includes(body.through as AheadStage) ? body.through as AheadStage
      : (() => { throw new HttpError(400, 'invalid_planning', `through 只能是 ${AHEAD_STAGES.join(' / ')}，或 null（收回允许）`); })();
    if ((current.ahead?.through ?? null) === through) return null;
    const doc = structuredClone(current);
    doc.revision += 1;
    doc.updatedAt = now();
    doc.updatedBy = actor;
    doc.ahead = through ? { through, grantedAt: now() } : null;
    appendEvent(doc, 'ahead', actor, through ? `允许助手不等逐步确认，连续做到「${STAGE_LABEL[through]}」` : '收回了「助手连续往下做」的允许', now());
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
    doc.ahead = null;
    appendEvent(doc, 'stage_reopened', actor, `撤回了「${STAGE_LABEL[stage]}」的确认`, now());
    return { doc };
  }));

  app.post('/api/projects/:id/planning/artifacts', async (req) => mutate(req, (current, body, actor) => {
    if (current.revision === 0) throw new HttpError(409, 'stage_blocked', '还没有保存任何策划数据，不能登记成果');
    // 成果属于哪个阶段，就过哪个阶段的闸门：前一阶段没经用户确认，助手不能先把这个阶段的成果登记进来。
    const stage = ARTIFACT_STAGE[String(body.type)];
    if (stage) stageGate(current, actor, stage);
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
    appendEvent(doc, 'review', actor, '删除了审查意见', now());
    return { doc };
  }));

  // ── 导出：全部由当前数据确定性生成，不调用模型或外部服务 ──────────
  const prepareExport = (reply: { header(name: string, value: string): unknown }, project: ProjectRecord, doc: PlanningDoc) => {
    const generatedAt = now();
    const quality = runQuality(doc, beijingDay(generatedAt));
    const reason = exportDraftReason(doc, quality);
    const attachment = (type: string, base: string, label: string, ext: string) => {
      const ascii = `${base}${reason ? '-draft' : ''}.${ext}`;
      const name = `${project.name}-${label}${reason ? '-草案' : ''}-v${doc.revision}.${ext}`;
      reply.header('content-type', type);
      reply.header('content-disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    };
    return { meta: { projectName: project.name, generatedAt, quality }, attachment, reason };
  };
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  app.get('/api/projects/:id/planning/export/:file', async (req, reply) => {
    const { project, doc } = await load(req);
    const { file } = req.params as { file: string };
    const { meta, attachment } = prepareExport(reply, project, doc);
    const hasProposal = proposalStatus(doc).written > 0;
    const needProposal = () => { if (!hasProposal) throw new HttpError(409, 'stage_blocked', '方案还一个模块都没写，没有可导出的内容'); };
    const needBudget = () => { if (doc.budgetItems.length === 0) throw new HttpError(409, 'stage_blocked', '成本预算表还是空的，没有可导出的内容'); };
    if (file === 'proposal.docx') {
      needProposal();
      attachment(DOCX, 'proposal', '研学方案', 'docx');
      recordExport(req, project, doc, 'proposal.docx', true);
      return proposalDocx(doc, meta);
    }
    if (file === 'proposal.md') {
      needProposal();
      attachment('text/markdown; charset=utf-8', 'proposal', '研学方案', 'md');
      recordExport(req, project, doc, 'proposal.md', true);
      return proposalMarkdown(doc, meta);
    }
    if (file === 'budget.xlsx') {
      needBudget();
      attachment(XLSX, 'budget', '成本预算表', 'xlsx');
      recordExport(req, project, doc, 'budget.xlsx', true);
      return budgetXlsx(doc, meta);
    }
    if (file === 'all.zip') {
      if (!hasProposal && doc.budgetItems.length === 0) throw new HttpError(409, 'stage_blocked', '方案和预算表都还是空的，没有可打包的内容');
      attachment('application/zip', 'planning', '策划成果包', 'zip');
      recordExport(req, project, doc, 'all.zip', true);
      return bundleZip(doc, meta, meta.quality);
    }
    throw new HttpError(404, 'export_not_found', '没有这种导出文件');
  });

  /** 预算表导出：确定性生成的 CSV，不调用任何模型或外部服务。 */
  app.get('/api/projects/:id/planning/budget.csv', async (req, reply) => {
    const { project, doc } = await load(req);
    if (doc.budgetItems.length === 0) throw new HttpError(409, 'stage_blocked', '成本预算表还是空的，没有可导出的内容');
    const { attachment, reason } = prepareExport(reply, project, doc);
    attachment('text/csv; charset=utf-8', 'budget', '成本预算表', 'csv');
    recordExport(req, project, doc, 'budget.csv', true);
    return budgetCsv(doc, project.name, reason);
  });

  // ── 异步导出任务与下载中心（M0 骨架；开关关闭时回落同步导出） ──────────
  const requireAsyncExport = (tenantId: string | null) => {
    if (!asyncExportOn(tenantId)) throw new HttpError(503, 'async_export_off', '异步导出未开启，当前使用同步导出');
  };
  const auditOn = (tenantId: string | null) => isFeatureEnabled(flags, 'exportAudit', tenantId);

  app.get('/api/projects/:id/planning/export/audit', async (req) => {
    const { project } = await load(req);
    if (!auditOn(project.tenantId)) throw new HttpError(503, 'export_audit_off', '导出审计日志未开启');
    return { records: auditStore.byProject(project.projectId) };
  });

  app.get('/api/projects/:id/planning/export/jobs', async (req) => {
    const { project } = await load(req);
    requireAsyncExport(project.tenantId);
    return { jobs: jobQueue.list(project.projectId) };
  });

  app.get('/api/projects/:id/planning/export/jobs/:jobId', async (req) => {
    const { project } = await load(req);
    requireAsyncExport(project.tenantId);
    const { jobId } = req.params as { jobId: string };
    const job = jobQueue.get(jobId);
    if (!job || job.projectId !== project.projectId) throw new HttpError(404, 'export_job_not_found', '找不到这个导出任务');
    return { job };
  });

  /**
   * 登记一个异步导出任务（骨架）：渲染 worker 尚未接线，任务保持 pending，
   * 实际生成、重试与下载地址由后续迭代落地；开关关闭时此接口返回 503。
   */
  app.post('/api/projects/:id/planning/export/jobs', async (req) => {
    const { project, doc } = await load(req);
    requireAsyncExport(project.tenantId);
    const body = bodyOf(req);
    const kind = body.kind as ExportJobKind;
    const job = jobQueue.create({
      projectId: project.projectId,
      tenantId: project.tenantId,
      kind,
      inputRevision: doc.revision,
      templateVersion: null,
      triggeredBy: actorOf(req),
    }, now());
    return { job };
  });
}
