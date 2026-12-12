/**
 * 企业业务上下文中心路由：/api/context/*（契约 docs/context-hub/CONTRACT.md §2）。
 *
 * - 作用域 scope 只由服务端决定（app.ts 注入 scopeOf）：tenant:<id> → user:<id> → local；
 *   请求里的任何 tenantId 一律忽略；跨作用域访问和不存在是同一个 404。
 * - x-yx-actor: agent 的所有写操作 403 user_only；Agent 读到的供应商不含电话、地址。
 * - 写入带 expectedRevision，对不上 409 revision_conflict；导入提交按 batchId 幂等。
 * - 不调用任何模型或外部服务；上传文件里的公式只取缓存值，超链接、宏忽略。
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HttpError } from '../errors.ts';
import { parseMultipart, type MultipartFile } from '../multipart.ts';
import { hubLocked } from '../planning/hub.ts';
import type { PlanningDoc } from '../planning/model.ts';
import {
  FIELD_KEYS, FIELD_LABEL, aliasConflict, failuresCsv, guessMapping, mappingComplete, proposeTable, sheetPreview, sheetToRows, summarize, tableNotices, templateRows, validateRow,
  type ImportBatch, type ImportRow, type ParsedRow,
} from './import.ts';
import {
  AGE_GROUPS, AUDIENCES, BUILTIN_CATEGORIES, ID_RE, LIMITS, PROFILE_FIELDS, PROFILE_NOTICE, SEASONS,
  agentSupplier, bad, beijingDay, budgetable, categoryLabel, emptyProfile, isObj, newId, newQuoteRevision, normalizeCategory, normalizeProfile,
  normalizeService, normalizeSupplier, normSupplierName, oneOf, optInt, optText, profileFilled, quoteView, resourceCategoryOf,
  type EnterpriseProfile, type QuoteRevision, type StoredQuote, type Supplier, type SupplierQuote, type SupplierService,
  deriveRegion } from './model.ts';
import { DOC_TYPES, INDEXABLE, extOf, extractChunks, search, type ChunkSet, type ReferenceDocument } from './references.ts';
import type { ContextStore, Stored } from './store.ts';
import { readCsv, readXlsxAll, writeXlsx } from './xlsx.ts';

export const HUB_NOTICE = '企业库登记的容量和报价不代表活动日期有档期，也不代表已询价/已预订。';

export interface ContextRouteCtx {
  contextStore?: ContextStore;
  /** 当前请求的作用域；未登录且要求登录时抛 401。 */
  scopeOf(req: FastifyRequest): string;
  /** 参考库原文的存放目录（不在 /api/files 公开目录下，只能经由带作用域检查的下载接口读取）。 */
  filesDir: string;
  /** 当前请求能看到的策划文档（用于报价影响分析）；不提供时 impact 返回空列表。 */
  visiblePlanning?(req: FastifyRequest): Promise<{ doc: PlanningDoc; projectName: string }[]>;
  now?: () => number;
}

type Actor = 'user' | 'agent';
const SUPPLIER_404 = () => new HttpError(404, 'supplier_not_found', '找不到这个供应商');
const SERVICE_404 = () => new HttpError(404, 'service_not_found', '找不到这项服务');
const QUOTE_404 = () => new HttpError(404, 'quote_not_found', '找不到这条报价');
const IMPORT_404 = () => new HttpError(404, 'import_not_found', '找不到这次导入');
const REFERENCE_404 = () => new HttpError(404, 'reference_not_found', '找不到这份参考资料');
const conflict = (what: string, current: number, expected: number) =>
  new HttpError(409, 'revision_conflict', `${what}已更新到第 ${current} 版，你依据的是第 ${expected} 版。请刷新后再修改。`);

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MIME: Record<string, string> = {
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', md: 'text/markdown; charset=utf-8', txt: 'text/plain; charset=utf-8',
  xlsx: XLSX_TYPE, pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
};

/** multipart 的文件名按 latin1 解出来；浏览器实际发的是 UTF-8 字节，这里还原。 */
function fileNameOf(file: MultipartFile): string {
  const raw = file.filename || 'file';
  const utf8 = Buffer.from(raw, 'latin1').toString('utf8');
  const name = /[^\x00-\x7f]/.test(raw) && !utf8.includes('�') ? utf8 : raw;
  return name.replace(/[\\/\u0000-\u001f]/g, '_').slice(-120);
}

const attachment = (reply: FastifyReply, type: string, ascii: string, name: string) => {
  void reply.header('content-type', type);
  void reply.header('content-disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
};

export function registerContextRoutes(app: FastifyInstance, ctx: ContextRouteCtx): void {
  const now = ctx.now ?? (() => Date.now());
  const today = () => beijingDay(now());
  const store = (): ContextStore => {
    if (!ctx.contextStore) throw new HttpError(503, 'context_store_unavailable', '企业资料库的存储没有配置');
    return ctx.contextStore;
  };
  const actorOf = (req: FastifyRequest): Actor => (req.headers['x-yx-actor'] === 'agent' ? 'agent' : 'user');
  const bodyOf = (req: FastifyRequest): Record<string, unknown> => (isObj(req.body) ? req.body : {});
  const queryOf = (req: FastifyRequest): Record<string, string | undefined> => (req.query ?? {}) as Record<string, string | undefined>;
  const paramOf = (req: FastifyRequest, key: string): string => {
    const value = (req.params as Record<string, string>)[key] ?? '';
    return ID_RE.test(value) ? value : '';
  };

  // Agent 只读：企业库里的写操作都要用户本人在界面上做。
  // 唯一的例外是给导入批次提「表头行 + 列对应」的建议（不碰企业库，导入仍由用户确认）。
  const AGENT_WRITABLE = /^\/api\/context\/imports\/[A-Za-z0-9_-]+\/proposal$/;
  app.addHook('preHandler', async (req) => {
    if (!req.url.startsWith('/api/context/')) return;
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    if (actorOf(req) === 'agent' && !AGENT_WRITABLE.test(req.url.split('?')[0] ?? '')) throw new HttpError(403, 'user_only', '企业资料库只能由用户本人在界面上修改，Agent 只能读取');
  });

  const expectRev = (value: unknown, current: number, what: string): number => {
    const n = typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : value;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return bad('需要带上 expectedRevision（你读到的版本号）');
    if (n !== current) throw conflict(what, current, n);
    return n;
  };
  const saved = (rev: number | null, what: string) => {
    if (rev === null) throw new HttpError(409, 'revision_conflict', `${what}刚被别人改过，请刷新后再修改`);
    return rev;
  };

  // ── 读取帮助 ───────────────────────────────────────────
  const getSupplier = async (scope: string, id: string) => {
    const row = id ? await store().get<Supplier>(scope, 'supplier', id) : null;
    if (!row) throw SUPPLIER_404();
    return row;
  };
  const getService = async (scope: string, id: string) => {
    const row = id ? await store().get<SupplierService>(scope, 'service', id) : null;
    if (!row) throw SERVICE_404();
    return row;
  };
  const getQuote = async (scope: string, id: string) => {
    const row = id ? await store().get<StoredQuote>(scope, 'quote', id) : null;
    if (!row) throw QUOTE_404();
    return row;
  };
  const allOf = async (scope: string) => {
    const [suppliers, services, quotes] = await Promise.all([
      store().list<Supplier>(scope, 'supplier'), store().list<SupplierService>(scope, 'service'), store().list<StoredQuote>(scope, 'quote'),
    ]);
    return { suppliers: suppliers.map((s) => s.record), services: services.map((s) => s.record), quotes: quotes.map((q) => q.record) };
  };
  const view = (req: FastifyRequest) => <T extends Supplier>(supplier: T): T => (actorOf(req) === 'agent' ? agentSupplier(supplier) : supplier);

  // ── 分类 ──────────────────────────────────────────────
  app.get('/api/context/categories', async (req) => {
    const scope = ctx.scopeOf(req);
    const { suppliers } = await allOf(scope);
    const custom = [...new Set(suppliers.map((s) => s.category).filter((c) => c.startsWith('custom:')).map((c) => c.slice(7)))].sort();
    return { builtin: BUILTIN_CATEGORIES, custom };
  });

  // ── 供应商 ────────────────────────────────────────────
  const summaryOf = (supplier: Supplier, services: SupplierService[], quotes: StoredQuote[]) => {
    const own = services.filter((s) => s.supplierId === supplier.supplierId);
    const ownQuotes = quotes.filter((q) => q.supplierId === supplier.supplierId).map((q) => quoteView(q, today()));
    return {
      ...supplier,
      // 所在地没填时从地址里推出来（省市级），列表和检索都用这个值；Agent 视图同样可见——
      // 它是省市级粗粒度信息（region 字段本身对 Agent 可见），不含门牌号。
      regionDisplay: deriveRegion(supplier.region, supplier.contact?.address),
      serviceCount: own.length,
      quoteCount: ownQuotes.length,
      expiredQuoteCount: ownQuotes.filter((q) => q.expired).length,
      // 「缺价格」：还没有任何可进预算的报价（有报价/免费）的服务数。
      missingPriceCount: own.filter((s) => !ownQuotes.some((q) => q.serviceId === s.serviceId && budgetable(q.current))).length,
    };
  };

  app.get('/api/context/suppliers', async (req) => {
    const scope = ctx.scopeOf(req);
    const q = queryOf(req);
    const { suppliers, services, quotes } = await allOf(scope);
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
    const offset = Math.max(Number(q.offset) || 0, 0);
    const needle = (q.q ?? '').trim().toLowerCase();
    let list = suppliers;
    if (q.category) list = list.filter((s) => s.category === q.category);
    if (q.status) list = list.filter((s) => s.status === q.status);
    if (q.region) list = list.filter((s) => `${deriveRegion(s.region, s.contact?.address) ?? ''} ${s.serviceRegions ?? ''}`.includes(q.region!));
    if (needle) {
      list = list.filter((s) => [s.name, s.region, deriveRegion(s.region, s.contact?.address), s.serviceRegions, s.purpose, s.note, s.contact.person, s.contact.phone, s.contact.address, s.registry?.taxId, s.registry?.bankName, s.registry?.legalPerson, categoryLabel(s.category), ...services.filter((v) => v.supplierId === s.supplierId).map((v) => v.name)]
        .some((text) => (text ?? '').toLowerCase().includes(needle)));
    }
    list.sort((a, b) => b.updatedAt - a.updatedAt || a.supplierId.localeCompare(b.supplierId));
    return { items: list.slice(offset, offset + limit).map((s) => view(req)(summaryOf(s, services, quotes))), total: list.length };
  });

  const detailOf = async (req: FastifyRequest, scope: string, supplier: Supplier) => {
    const { services, quotes } = await allOf(scope);
    return {
      supplier: view(req)(supplier),
      services: services.filter((s) => s.supplierId === supplier.supplierId).sort((a, b) => a.createdAt - b.createdAt || a.serviceId.localeCompare(b.serviceId))
        .map((s) => ({ ...s, quotes: quotes.filter((q) => q.serviceId === s.serviceId).map((q) => quoteView(q, today())) })),
    };
  };

  app.get('/api/context/suppliers/:id', async (req) => {
    const scope = ctx.scopeOf(req);
    const { record } = await getSupplier(scope, paramOf(req, 'id'));
    return detailOf(req, scope, record);
  });

  const assertUniqueSupplier = async (scope: string, name: string, category: string, exceptId: string | null) => {
    const { suppliers } = await allOf(scope);
    const dup = suppliers.find((s) => s.name === name && s.category === category && s.supplierId !== exceptId);
    if (dup) throw new HttpError(409, 'supplier_exists', `「${name}」（${categoryLabel(category)}）已经在供应商库里了`);
  };

  app.post('/api/context/suppliers', async (req, reply) => {
    const scope = ctx.scopeOf(req);
    const fields = normalizeSupplier(bodyOf(req), null);
    await assertUniqueSupplier(scope, fields.name, fields.category, null);
    const at = now();
    const supplier: Supplier = { supplierId: newId('sp'), ...fields, revision: 1, createdAt: at, updatedAt: at, source: { kind: 'manual', batchId: null } };
    saved(await store().put(scope, 'supplier', supplier.supplierId, supplier, 0), '供应商');
    void reply.status(201);
    return { supplier };
  });

  app.patch('/api/context/suppliers/:id', async (req) => {
    const scope = ctx.scopeOf(req);
    const row = await getSupplier(scope, paramOf(req, 'id'));
    const body = bodyOf(req);
    expectRev(body.expectedRevision, row.record.revision, '供应商资料');
    const fields = normalizeSupplier(body, row.record);
    await assertUniqueSupplier(scope, fields.name, fields.category, row.record.supplierId);
    const supplier: Supplier = { ...row.record, ...fields, revision: row.record.revision + 1, updatedAt: now() };
    saved(await store().put(scope, 'supplier', supplier.supplierId, supplier, row.rev), '供应商资料');
    return { supplier };
  });

  app.delete('/api/context/suppliers/:id', async (req) => {
    const scope = ctx.scopeOf(req);
    const row = await getSupplier(scope, paramOf(req, 'id'));
    expectRev(queryOf(req).expectedRevision, row.record.revision, '供应商资料');
    const { services, quotes } = await allOf(scope);
    // 连带删除服务和报价；项目里已经存下的快照不受影响。
    for (const q of quotes.filter((q) => q.supplierId === row.record.supplierId)) await store().delete(scope, 'quote', q.quoteId);
    for (const s of services.filter((s) => s.supplierId === row.record.supplierId)) await store().delete(scope, 'service', s.serviceId);
    await store().delete(scope, 'supplier', row.record.supplierId);
    return { ok: true };
  });

  /**
   * 批量删除：body { items: [{ supplierId, expectedRevision }] }（最多 100 家）。
   * 每家独立结算——版本对不上或已不存在的那家跳过并在结果里说明，其余照删；
   * 连带删除服务和报价的规则和单个删除一致，项目里已存的价格快照不受影响。
   */
  app.post('/api/context/suppliers/batch-delete', async (req) => {
    const scope = ctx.scopeOf(req);
    const body = isObj(req.body) ? req.body as Record<string, unknown> : {};
    if (!Array.isArray(body.items) || body.items.length === 0) bad('请选择要删除的供应商');
    const items = body.items as unknown[];
    if (items.length > 100) bad('一次最多删除 100 家供应商');
    const { services, quotes } = await allOf(scope);
    const results: { supplierId: string; outcome: 'deleted' | 'skipped'; reason?: string }[] = [];
    const seen = new Set<string>();
    for (const raw of items) {
      if (!isObj(raw)) continue;
      const supplierId = typeof raw.supplierId === 'string' ? raw.supplierId : '';
      if (!ID_RE.test(supplierId) || seen.has(supplierId)) continue;
      seen.add(supplierId);
      const row = await store().get<Supplier>(scope, 'supplier', supplierId);
      if (!row) {
        results.push({ supplierId, outcome: 'skipped', reason: '这条已经不存在了（可能刚被删除）' });
        continue;
      }
      if (raw.expectedRevision !== row.record.revision) {
        results.push({ supplierId, outcome: 'skipped', reason: '资料刚被改过，请刷新后再删' });
        continue;
      }
      for (const q of quotes.filter((x) => x.supplierId === supplierId)) await store().delete(scope, 'quote', q.quoteId);
      for (const s of services.filter((x) => x.supplierId === supplierId)) await store().delete(scope, 'service', s.serviceId);
      await store().delete(scope, 'supplier', supplierId);
      results.push({ supplierId, outcome: 'deleted' });
    }
    return { results, deleted: results.filter((r) => r.outcome === 'deleted').length, skipped: results.filter((r) => r.outcome === 'skipped').length };
  });

  // ── 服务 ──────────────────────────────────────────────
  const assertUniqueService = async (scope: string, supplierId: string, name: string, exceptId: string | null) => {
    const { services } = await allOf(scope);
    if (services.some((s) => s.supplierId === supplierId && s.name === name && s.serviceId !== exceptId)) throw new HttpError(409, 'service_exists', `这个供应商已经有「${name}」这项服务了`);
  };

  app.post('/api/context/suppliers/:id/services', async (req, reply) => {
    const scope = ctx.scopeOf(req);
    const { record: supplier } = await getSupplier(scope, paramOf(req, 'id'));
    const fields = normalizeService(bodyOf(req), null);
    await assertUniqueService(scope, supplier.supplierId, fields.name, null);
    const at = now();
    const service: SupplierService = { serviceId: newId('sv'), supplierId: supplier.supplierId, ...fields, revision: 1, createdAt: at, updatedAt: at };
    saved(await store().put(scope, 'service', service.serviceId, service, 0), '服务');
    void reply.status(201);
    return { service };
  });

  app.patch('/api/context/services/:serviceId', async (req) => {
    const scope = ctx.scopeOf(req);
    const row = await getService(scope, paramOf(req, 'serviceId'));
    const body = bodyOf(req);
    expectRev(body.expectedRevision, row.record.revision, '服务');
    const fields = normalizeService(body, row.record);
    await assertUniqueService(scope, row.record.supplierId, fields.name, row.record.serviceId);
    const service: SupplierService = { ...row.record, ...fields, revision: row.record.revision + 1, updatedAt: now() };
    saved(await store().put(scope, 'service', service.serviceId, service, row.rev), '服务');
    return { service };
  });

  app.delete('/api/context/services/:serviceId', async (req) => {
    const scope = ctx.scopeOf(req);
    const row = await getService(scope, paramOf(req, 'serviceId'));
    expectRev(queryOf(req).expectedRevision, row.record.revision, '服务');
    const { quotes } = await allOf(scope);
    for (const q of quotes.filter((q) => q.serviceId === row.record.serviceId)) await store().delete(scope, 'quote', q.quoteId);
    await store().delete(scope, 'service', row.record.serviceId);
    return { ok: true };
  });

  // ── 报价 ──────────────────────────────────────────────
  app.post('/api/context/services/:serviceId/quotes', async (req, reply) => {
    const scope = ctx.scopeOf(req);
    const { record: service } = await getService(scope, paramOf(req, 'serviceId'));
    const body = bodyOf(req);
    const audience = oneOf(body.audience, AUDIENCES, '价格对象', 'any');
    const season = oneOf(body.season, SEASONS, '淡旺季', 'any');
    const { quotes } = await allOf(scope);
    if (quotes.some((q) => q.serviceId === service.serviceId && q.audience === audience && q.season === season)) {
      throw new HttpError(409, 'quote_exists', '这项服务已经有同一价格对象和季节的报价了；改价请在那条报价上追加新版本');
    }
    const quote: StoredQuote = { quoteId: newId('qt'), serviceId: service.serviceId, supplierId: service.supplierId, audience, season, revisions: [newQuoteRevision(body, 1, 'user', null, now())] };
    saved(await store().put(scope, 'quote', quote.quoteId, quote, 0), '报价');
    void reply.status(201);
    return { quote: quoteView(quote, today()) };
  });

  app.post('/api/context/quotes/:quoteId/revisions', async (req, reply) => {
    const scope = ctx.scopeOf(req);
    const row = await getQuote(scope, paramOf(req, 'quoteId'));
    const current = row.record.revisions[row.record.revisions.length - 1]!;
    const body = bodyOf(req);
    expectRev(body.expectedRevision, current.revision, '报价');
    if (row.record.revisions.length >= LIMITS.revisions) return bad(`一条报价最多保留 ${LIMITS.revisions} 个版本`);
    // 追加新版本，旧版本原样保留；新版本默认待确认。
    const quote: StoredQuote = { ...row.record, revisions: [...row.record.revisions, newQuoteRevision(body, current.revision + 1, 'user', null, now())] };
    saved(await store().put(scope, 'quote', quote.quoteId, quote, row.rev), '报价');
    void reply.status(201);
    return { quote: quoteView(quote, today()) };
  });

  app.post('/api/context/quotes/:quoteId/confirm', async (req) => {
    const scope = ctx.scopeOf(req);
    const row = await getQuote(scope, paramOf(req, 'quoteId'));
    const current = row.record.revisions[row.record.revisions.length - 1]!;
    expectRev(bodyOf(req).expectedRevision, current.revision, '报价');
    if (current.status === 'confirmed') return { quote: quoteView(row.record, today()) };
    const quote: StoredQuote = { ...row.record, revisions: [...row.record.revisions.slice(0, -1), { ...current, status: 'confirmed' }] };
    saved(await store().put(scope, 'quote', quote.quoteId, quote, row.rev), '报价');
    return { quote: quoteView(quote, today()) };
  });

  app.get('/api/context/quotes/:quoteId/impact', async (req) => {
    const scope = ctx.scopeOf(req);
    const quote = quoteView((await getQuote(scope, paramOf(req, 'quoteId'))).record, today());
    const projects: Record<string, unknown>[] = [];
    for (const { doc, projectName } of (await ctx.visiblePlanning?.(req)) ?? []) {
      for (const item of doc.budgetItems) {
        if (item.hubRef?.quoteId !== quote.quoteId) continue;
        const snap = item.hubRef.snapshot.amountMinor;
        const cur = budgetable(quote.current) ? quote.current.amountMinor : null;
        const delta = snap !== null && cur !== null ? cur - snap : null;
        projects.push({
          projectId: doc.projectId, projectName, itemId: item.itemId, itemName: item.name,
          snapshotRevision: item.hubRef.quoteRevision, snapshotAmountMinor: snap, currentAmountMinor: cur, deltaMinor: delta,
          quantityMilli: item.quantityMilli,
          deltaTotalMinor: delta === null ? null : Number((BigInt(delta) * BigInt(item.quantityMilli) * 2n + (delta >= 0 ? 1000n : -1000n)) / 2000n),
          locked: hubLocked(doc, item),
        });
      }
    }
    return { quote, projects };
  });

  // ── 匹配（Agent 工具用的确定性过滤）─────────────────────
  app.get('/api/context/match', async (req) => {
    const scope = ctx.scopeOf(req);
    const q = queryOf(req);
    const { suppliers, services, quotes } = await allOf(scope);
    const headcount = q.headcount ? optInt(q.headcount, '人数', 1_000_000) : null;
    const ageGroup = q.ageGroup ? oneOf(q.ageGroup, AGE_GROUPS, '学段') : null;
    const limit = Math.min(Math.max(Number(q.limit) || 20, 1), 100);
    const region = (q.region ?? '').trim();
    const items = [];
    let suppliersWithoutServices = 0;
    for (const supplier of suppliers.filter((s) => s.status === 'active')) {
      if (q.category && supplier.category !== q.category && resourceCategoryOf(supplier.category) !== q.category) continue;
      if (!services.some((s) => s.supplierId === supplier.supplierId)) suppliersWithoutServices += 1;
      const area = `${supplier.region ?? ''} ${supplier.serviceRegions ?? ''}`.trim();
      // 没给筛选条件的维度是「未筛选」，不是「符合」——否则模型会把没核对过的事当成核对过。
      const regionFit = !region ? 'not_checked' : !area ? 'unknown' : area.includes(region) || (supplier.region !== null && region.includes(supplier.region)) ? 'ok' : 'mismatch';
      for (const service of services.filter((s) => s.supplierId === supplier.supplierId)) {
        const capacity = headcount === null ? 'not_checked' : service.capacity === null ? 'unknown' : service.capacity >= headcount ? 'ok' : 'insufficient';
        const age = !ageGroup ? 'not_checked' : service.ageGroups.length === 0 ? 'unknown' : service.ageGroups.includes(ageGroup) ? 'ok' : 'mismatch';
        const reasons: string[] = [];
        if (capacity === 'unknown') reasons.push('容量未登记');
        if (capacity === 'insufficient') reasons.push(`接待上限 ${service.capacity} 人，少于 ${headcount} 人`);
        if (regionFit === 'unknown') reasons.push('没有登记所在地或服务区域');
        if (regionFit === 'mismatch') reasons.push(`所在地 / 服务区域不含「${region}」`);
        if (age === 'unknown') reasons.push('没有登记适用学段');
        if (age === 'mismatch') reasons.push('适用学段不符');
        items.push({
          supplier: view(req)(supplier), service,
          quotes: quotes.filter((qt) => qt.serviceId === service.serviceId).map((qt) => quoteView(qt, today())),
          fit: { capacity, region: regionFit, ageGroup: age }, reasons,
        });
      }
    }
    const rank = (fit: Record<string, string>) => Object.values(fit).reduce((n, v) => n + (v === 'ok' || v === 'not_checked' ? 0 : v === 'unknown' ? 1 : 3), 0);
    items.sort((a, b) => rank(a.fit) - rank(b.fit) || a.supplier.name.localeCompare(b.supplier.name, 'zh'));
    return { items: items.slice(0, limit), total: items.length, suppliersWithoutServices, notice: HUB_NOTICE };
  });

  // ── 导入 ──────────────────────────────────────────────
  const fileOf = (req: FastifyRequest, what: string, emptyMessage?: string): { file: MultipartFile; fields: Record<string, string> } => {
    const contentType = String(req.headers['content-type'] ?? '');
    if (!contentType.startsWith('multipart/form-data')) throw new HttpError(400, 'invalid_multipart', '需要用 multipart/form-data 上传文件');
    let parsed;
    try { parsed = parseMultipart(req.body as Buffer, contentType); } catch (error) { throw new HttpError(400, 'invalid_multipart', (error as Error).message); }
    const file = parsed.files.find((f) => f.fieldName === 'file') ?? parsed.files[0];
    if (!file) throw new HttpError(400, 'missing_file', `需要上传${what}`);
    if (file.data.length === 0) throw new HttpError(400, 'empty_file', emptyMessage ?? `需要上传${what}`);
    return { file, fields: parsed.fields };
  };

  /** 按当前映射和库里现有数据重新校验每一行、标重复、定默认决定。 */
  const revalidate = async (scope: string, batch: ImportBatch): Promise<void> => {
    const { suppliers, services, quotes } = await allOf(scope);
    const seen = new Map<string, number>();
    let seasonal = 0;
    let usedDefault = 0;
    const categoryColumn = Object.keys(batch.mapping).find((c) => batch.mapping[c] === 'category');
    for (const row of batch.rows) {
      const { parsed, issues } = validateRow(row, batch.mapping, batch.defaultCategory);
      row.parsed = parsed;
      row.issues = issues;
      row.duplicate = null;
      row.adds = null;
      if (parsed?.supplierName && parsed.category) {
        const name = normSupplierName(parsed.supplierName);
        const supplier = suppliers.find((s) => normSupplierName(s.name) === name && s.category === parsed.category);
        if (supplier) {
          row.duplicate = { kind: 'supplier', supplierId: supplier.supplierId, confirmed: false };
          const service = parsed.serviceName ? services.find((s) => s.supplierId === supplier.supplierId && s.name === parsed.serviceName) : undefined;
          if (service) {
            row.duplicate = { kind: 'service', supplierId: supplier.supplierId, serviceId: service.serviceId, confirmed: false };
            const priced = parsed.prices.filter((p) => p.priceState !== 'missing');
            const matched = priced
              .map((p) => quotes.find((q) => q.serviceId === service.serviceId && q.audience === p.audience && q.season === parsed.season))
              .filter((q): q is StoredQuote => Boolean(q));
            if (matched.length) {
              row.duplicate = {
                kind: 'quote', supplierId: supplier.supplierId, serviceId: service.serviceId, quoteId: matched[0]!.quoteId,
                confirmed: matched.some((q) => q.revisions[q.revisions.length - 1]!.status === 'confirmed'),
              };
            }
            // 这项服务库里还没有的报价：提交后是新增一条报价，不覆盖任何东西。
            row.adds = priced.length > matched.length ? 'quote' : null;
          } else if (parsed.serviceName) {
            row.adds = 'service';
          }
        } else {
          const sameName = suppliers.find((s) => normSupplierName(s.name) === name);
          if (sameName) {
            row.duplicate = { kind: 'supplier', supplierId: sameName.supplierId, confirmed: false, categoryDiffers: true };
            row.issues.push({ level: 'warning', field: 'category', message: `库里已有同名供应商「${sameName.name}」，但类别是「${categoryLabel(sameName.category)}」，这一行是「${categoryLabel(parsed.category)}」。默认跳过；选「新增」会另建一家。` });
          } else {
            row.adds = 'supplier';
          }
        }
        // 同一个文件里重复的报价（同供应商、同服务、同价格对象、同季节）。
        if (parsed.serviceName) {
          for (const price of parsed.prices.filter((p) => p.priceState !== 'missing')) {
            const key = [parsed.supplierName, parsed.category, parsed.serviceName, price.audience, parsed.season].join('\u0000');
            const first = seen.get(key);
            if (first !== undefined && first !== row.rowNo) row.issues.push({ level: 'error', field: price.column, message: `和第 ${first} 行是同一条报价（${parsed.serviceName}），重复了` });
            else seen.set(key, row.rowNo);
          }
        }
        if (parsed.season !== 'any') seasonal += 1;
        if (batch.defaultCategory && (categoryColumn === undefined || !(row.raw[categoryColumn] ?? '').trim())) usedDefault += 1;
      }
      const chosen = row.userDecision;
      if (chosen === 'create' && row.duplicate && !row.adds && !row.duplicate.categoryDiffers) {
        row.issues.push({ level: 'error', field: 'supplierName', message: '库里已经有这一条了，不能重复新建；请选择「更新」或「跳过」' });
        row.decision = 'create';
      } else if (chosen) row.decision = chosen === 'update' && (!row.duplicate || row.duplicate.categoryDiffers) ? (row.duplicate ? 'skip' : 'create') : chosen;
      // 默认：会新增服务或报价的行默认「新增」（不覆盖已有数据）；库里都有的行默认跳过，禁止默认覆盖。
      else row.decision = row.duplicate ? (row.adds ? 'create' : 'skip') : 'create';
    }
    batch.summary = summarize(batch.rows);
    const notices = [...(batch.tableNotes ?? [])];
    if (usedDefault > 0 && batch.defaultCategory) notices.push(`表里没有填类别的 ${usedDefault} 行，整批按「${categoryLabel(batch.defaultCategory)}」导入。`);
    if (seasonal > 0) notices.push(`有 ${seasonal} 行填了旺季或淡季：系统只记标签、不记日期范围，出行日期落在哪个季要人工确认。`);
    batch.notices = notices;
  };

  const redactBatch = (req: FastifyRequest, batch: ImportBatch): ImportBatch => {
    if (actorOf(req) !== 'agent') return batch;
    // Agent 不需要原始单元格：原表和每一行的原值都不给，只留解析结果（电话、地址置空）和校验结论。
    const { sheet: _sheet, ...rest } = batch;
    return {
      ...rest,
      rows: batch.rows.map((row) => ({ ...row, raw: {}, parsed: row.parsed ? { ...row.parsed, phone: null, address: null } : null })),
    };
  };
  const publicBatch = (batch: ImportBatch): ImportBatch => ({ ...batch, rows: batch.rows.map(({ userDecision: _u, ...row }) => row) });

  app.get('/api/context/imports/template', async (_req, reply) => {
    const rows = templateRows();
    const buf = await writeXlsx('供应商导入', rows, rows[0]!.map((h) => Math.max(10, h.length * 2 + 4)), new Set([0]));
    attachment(reply, XLSX_TYPE, 'supplier-import-template.xlsx', '供应商导入模板.xlsx');
    return buf;
  });

  app.post('/api/context/imports', { bodyLimit: 6 * 1024 * 1024 }, async (req, reply) => {
    const scope = ctx.scopeOf(req);
    const { file, fields } = fileOf(req, '供应商表格（.xlsx 或 .csv）', '这个文件是空的（0 字节），请确认已经保存后再上传。');
    if (file.data.length > 5 * 1024 * 1024) throw new HttpError(400, 'file_too_large', '导入文件不能超过 5MB');
    const fileName = fileNameOf(file);
    if (/^(~\$|\.~)/.test(fileName)) throw new HttpError(400, 'lock_file', '这是表格软件打开文件时留下的临时锁文件（文件名以 ~ 开头），里面没有数据。请到原文件夹里选真正的 .xlsx 文件。');
    const ext = extOf(fileName);
    if (ext === 'xls') throw new HttpError(400, 'unsupported_format', '暂不支持旧版 .xls 文件，请在 Excel 里另存为 .xlsx 再上传');
    if (ext !== 'xlsx' && ext !== 'csv') throw new HttpError(400, 'unsupported_format', '只支持 .xlsx 或 .csv 文件');
    const sheets = ext === 'xlsx' ? readXlsxAll(file.data) : [readCsv(file.data)];
    // 多工作表：fields.sheet 指定表名、fields.sheetIndex 指定第几张（从 1 开始）；都不给就取第一张有内容的表。
    const wanted = (fields.sheet ?? '').trim();
    const wantedIndex = fields.sheetIndex ? Number(fields.sheetIndex) : NaN;
    let sheet = Number.isInteger(wantedIndex) && wantedIndex >= 1 ? sheets[wantedIndex - 1] : wanted ? sheets.find((s) => s.sheetName === wanted) : undefined;
    if (!sheet) {
      if (wanted || Number.isInteger(wantedIndex)) throw new HttpError(400, 'sheet_not_found', `这个文件里没有「${wanted || `第 ${wantedIndex} 张`}」工作表`);
      sheet = sheets.find((s) => s.rows.some((r) => r.cells.some((c) => c.trim() !== ''))) ?? sheets[0]!;
    }
    const table = sheetToRows(sheet);
    if ('error' in table) throw new HttpError(400, 'invalid_import_file', table.error);
    const mapping = guessMapping(table.columns);
    // 第一行就认得出「供应商名称」时照常出预览；认不出时不拒绝：保留原表，等 Agent 或用户指定表头行（见 /sheet 和 /proposal）。
    // 必填列没对应全（通常是缺「类别」）时也留着原表，这样还能让 Agent 帮忙看，或者让用户整批指定一个类别。
    const headerOk = Object.values(mapping).includes('supplierName');
    const batch: ImportBatch = {
      batchId: newId('ib'), fileName, fileSize: file.data.length, sheetName: sheet.sheetName, status: 'previewed', operator: 'user',
      createdAt: now(), committedAt: null, columns: headerOk ? table.columns : [], mapping: headerOk ? mapping : {}, rows: headerOk ? table.rows : [], summary: summarize([]),
      sheets: sheets.map((s) => ({ name: s.sheetName, rows: s.rows.filter((r) => r.cells.some((c) => c.trim() !== '')).length })),
      tableNotes: tableNotices(table, sheet),
      twoLevel: table.twoLevel,
      ...(sheet.delimiter ? { csv: { delimiter: sheet.delimiter, encoding: sheet.encoding ?? 'utf-8' } } : {}),
    };
    const withData = batch.sheets!.filter((s) => s.rows > 0);
    if (withData.length > 1) batch.tableNotes!.unshift(`这个文件有 ${withData.length} 张工作表都有数据，当前读取的是「${sheet.sheetName ?? '第一张'}」；其它工作表没有导入，可以在上方切换。`);
    batch.notices = [...batch.tableNotes!];
    // 疑似两级表头时也留着原表：用户（或 Agent）可以把表头行改成下面那一行。
    if (!mappingComplete(mapping) || table.twoLevel) batch.sheet = { rows: sheet.rows };
    if (headerOk) await revalidate(scope, batch);
    saved(await store().put(scope, 'import', batch.batchId, batch, 0), '导入批次');
    void reply.status(201);
    return publicBatch(batch);
  });

  /** 表格结构预览（已脱敏）：给 Agent 判断表头行和列的含义，用户自己看原表。 */
  app.get('/api/context/imports/:batchId/sheet', async (req) => {
    const scope = ctx.scopeOf(req);
    const batch = (await getBatch(scope, paramOf(req, 'batchId'))).record;
    if (!batch.sheet) throw new HttpError(409, 'import_analysis_closed', '这次导入的表头已经确认，不需要再分析；如需调整对应关系请在导入窗口里修改');
    const q = queryOf(req);
    const from = Math.min(Math.max(Number(q.from) || 1, 1), 1_000_000);
    const count = Math.min(Math.max(Number(q.rows) || 12, 1), 40);
    return {
      batchId: batch.batchId, fileName: batch.fileName, sheetName: batch.sheetName,
      ...sheetPreview({ sheetName: batch.sheetName, rows: batch.sheet.rows }, from, count),
      fields: FIELD_KEYS.map((key) => ({ key, label: FIELD_LABEL[key], required: key === 'supplierName' || key === 'category' })),
      notice: '预览只用于判断表头在第几行、每列是什么：连续 4 位以上的数字、10 位以上的编号已隐去，长文本只留开头 8 个字。',
    };
  });

  /** 表头行 + 列对应建议：Agent 或用户给；后端校验后重算整批预览。不写企业库，导入仍由用户确认。 */
  app.post('/api/context/imports/:batchId/proposal', async (req) => {
    const scope = ctx.scopeOf(req);
    const row = await getBatch(scope, paramOf(req, 'batchId'));
    const batch = row.record;
    if (batch.status !== 'previewed') throw new HttpError(409, 'import_committed', '这次导入已经提交过了，不能再修改；如需调整请重新上传');
    if (!batch.sheet) throw new HttpError(409, 'import_analysis_closed', '这次导入的表头已经确认，不需要再分析；如需调整对应关系请在导入窗口里修改');
    const body = bodyOf(req);
    const headerRow = Number(body.headerRow);
    if (!Number.isInteger(headerRow) || headerRow < 1) return bad('headerRow 需要是表头所在的行号（从 1 开始的整数）');
    let mapping: Record<string, string | null> | null = null;
    if (body.mapping !== undefined && body.mapping !== null) {
      if (!isObj(body.mapping)) return bad('mapping 需要是「列字母 → 字段键」的对象，例如 { "A": "supplierName", "B": null }');
      mapping = {};
      for (const [letter, key] of Object.entries(body.mapping)) {
        if (!/^[A-Z]{1,2}$/.test(letter)) return bad(`「${letter}」不是列字母（应写 A、B、C…）`);
        if (key !== null && !(FIELD_KEYS as readonly string[]).includes(key as string)) return bad(`没有「${String(key)}」这个字段`);
        mapping[letter] = key as string | null;
      }
    }
    // 两级表头改用第二行时，第一行里空着的列名沿用分组行的。
    const parentRow = batch.twoLevel && headerRow === batch.twoLevel.subRow ? batch.twoLevel.headerRow : undefined;
    const table = proposeTable({ sheetName: batch.sheetName, rows: batch.sheet.rows }, headerRow, mapping, parentRow);
    if ('error' in table) return bad(table.error);
    // Agent 的建议不替用户硬凑：列名本身就是某个字段的列，不能对应到别的字段（比如把「用途/别称」当成服务名称）。
    if (actorOf(req) === 'agent') {
      const conflict = aliasConflict(table.columns, table.mapping);
      if (conflict) return bad(conflict);
    }
    if ('defaultCategory' in body) {
      batch.defaultCategory = body.defaultCategory === null || body.defaultCategory === '' ? null : normalizeCategory(body.defaultCategory);
    }
    batch.columns = table.columns;
    batch.rows = table.rows;
    batch.mapping = table.mapping;
    batch.tableNotes = tableNotices(table, { sheetName: batch.sheetName, rows: batch.sheet.rows, ...(batch.csv ?? {}) });
    batch.twoLevel = table.twoLevel;
    await revalidate(scope, batch);
    const notes = Array.isArray(body.notes)
      ? body.notes.filter((n): n is string => typeof n === 'string' && n.trim() !== '').map((n) => n.trim().slice(0, 200)).slice(0, 8)
      : [];
    batch.proposal = { headerRow: table.headerRow, notes, proposedAt: now(), by: actorOf(req) };
    if (mappingComplete(batch.mapping, batch.defaultCategory)) delete batch.sheet;
    saved(await store().put(scope, 'import', batch.batchId, batch, row.rev), '导入批次');
    return publicBatch(batch);
  });

  app.get('/api/context/imports', async (req) => {
    const scope = ctx.scopeOf(req);
    const limit = Math.min(Math.max(Number(queryOf(req).limit) || 20, 1), 100);
    const list = (await store().list<ImportBatch>(scope, 'import')).map((b) => b.record).sort((a, b) => b.createdAt - a.createdAt);
    return { items: list.slice(0, limit).map(({ rows: _rows, sheet, ...rest }) => ({ ...rest, sheetPending: sheet !== undefined })), total: list.length };
  });

  /** 删除一条导入记录（只是记录，不动已经导入的供应商）。 */
  app.delete('/api/context/imports/:batchId', async (req) => {
    const scope = ctx.scopeOf(req);
    const row = await getBatch(scope, paramOf(req, 'batchId'));
    await store().delete(scope, 'import', row.record.batchId);
    return { ok: true };
  });

  const getBatch = async (scope: string, id: string) => {
    const row = id ? await store().get<ImportBatch>(scope, 'import', id) : null;
    if (!row) throw IMPORT_404();
    return row;
  };

  app.get('/api/context/imports/:batchId', async (req) => {
    const scope = ctx.scopeOf(req);
    return publicBatch(redactBatch(req, (await getBatch(scope, paramOf(req, 'batchId'))).record));
  });

  app.patch('/api/context/imports/:batchId', async (req) => {
    const scope = ctx.scopeOf(req);
    const row = await getBatch(scope, paramOf(req, 'batchId'));
    const batch = row.record;
    if (batch.status !== 'previewed') throw new HttpError(409, 'import_committed', '这次导入已经提交过了，不能再修改；如需调整请重新上传');
    const body = bodyOf(req);
    if (body.mapping !== undefined) {
      if (!isObj(body.mapping)) return bad('mapping 需要是「表头 → 字段」的对象');
      for (const [column, key] of Object.entries(body.mapping)) {
        if (!batch.columns.includes(column)) return bad(`表格里没有「${column}」这一列`);
        if (key !== null && !(FIELD_KEYS as readonly string[]).includes(key as string)) return bad(`没有「${String(key)}」这个字段`);
        batch.mapping[column] = key as string | null;
      }
      const used = Object.values(batch.mapping).filter(Boolean);
      if (new Set(used).size !== used.length) return bad('同一个字段不能对应两列');
    }
    if ('defaultCategory' in body) {
      batch.defaultCategory = body.defaultCategory === null || body.defaultCategory === '' ? null : normalizeCategory(body.defaultCategory);
    }
    if (body.rowEdits !== undefined) {
      if (!isObj(body.rowEdits)) return bad('rowEdits 需要是「行号 → { 列名: 新值 }」的对象');
      for (const [rowNo, edits] of Object.entries(body.rowEdits)) {
        const target = batch.rows.find((r) => r.rowNo === Number(rowNo));
        if (!target) return bad(`没有第 ${rowNo} 行`);
        if (!isObj(edits)) return bad(`第 ${rowNo} 行的修改格式不正确`);
        for (const [column, value] of Object.entries(edits)) {
          if (!batch.columns.includes(column)) return bad(`表格里没有「${column}」这一列`);
          if (typeof value !== 'string') return bad(`「${column}」的新值需要是文字`);
          target.raw[column] = value.trim().slice(0, 2000);
          // 用户手填的值不再受原表里「按数字录入 / 公式 / 错误值」的影响。
          target.numericColumns = target.numericColumns.filter((c) => c !== column);
          target.errorColumns = target.errorColumns.filter((c) => c !== column);
          target.formulaColumns = target.formulaColumns.filter((c) => c !== column);
        }
      }
    }
    if (body.rowDecisions !== undefined) {
      if (!isObj(body.rowDecisions)) return bad('rowDecisions 需要是「行号 → create/update/skip」的对象');
      for (const [rowNo, decision] of Object.entries(body.rowDecisions)) {
        const target = batch.rows.find((r) => r.rowNo === Number(rowNo));
        if (!target) return bad(`没有第 ${rowNo} 行`);
        target.userDecision = oneOf(decision, ['create', 'update', 'skip'] as const, '处理方式');
      }
    }
    await revalidate(scope, batch);
    if (mappingComplete(batch.mapping, batch.defaultCategory)) delete batch.sheet;
    saved(await store().put(scope, 'import', batch.batchId, batch, row.rev), '导入批次');
    return publicBatch(batch);
  });

  /** 把这批导入的报价标成「已确认」（只能用户本人做；导入之后又改过价的报价不动）。 */
  app.post('/api/context/imports/:batchId/confirm-quotes', async (req) => {
    const scope = ctx.scopeOf(req);
    const batch = (await getBatch(scope, paramOf(req, 'batchId'))).record;
    if (batch.status !== 'committed') throw new HttpError(409, 'import_not_committed', '这次导入还没有完成，不能确认报价');
    let confirmed = 0;
    let already = 0;
    let moved = 0;
    for (const row of batch.rows) {
      for (const quoteId of row.result?.quoteIds ?? []) {
        const stored = await store().get<StoredQuote>(scope, 'quote', quoteId);
        if (!stored) { moved += 1; continue; }
        const current = stored.record.revisions[stored.record.revisions.length - 1]!;
        if (current.status === 'confirmed') { already += 1; continue; }
        if (current.batchId !== batch.batchId) { moved += 1; continue; }
        const quote: StoredQuote = { ...stored.record, revisions: [...stored.record.revisions.slice(0, -1), { ...current, status: 'confirmed' }] };
        saved(await store().put(scope, 'quote', quoteId, quote, stored.rev), '报价');
        confirmed += 1;
      }
    }
    return { confirmed, already, moved };
  });

  const committing = new Set<string>();
  app.post('/api/context/imports/:batchId/commit', async (req) => {
    const scope = ctx.scopeOf(req);
    const id = paramOf(req, 'batchId');
    const lockKey = `${scope}\u0000${id}`;
    if (committing.has(lockKey)) throw new HttpError(409, 'import_in_progress', '这次导入正在提交，请稍候刷新查看结果');
    committing.add(lockKey);
    try {
      const row = await getBatch(scope, id);
      if (row.record.status !== 'previewed') return { ...publicBatch(row.record), replayed: true };
      const batch = row.record;
      await revalidate(scope, batch); // 预览之后库里可能又变了，按提交时的数据再判一次重复
      for (const importRow of batch.rows) {
        try {
          importRow.result = await commitRow(scope, batch, importRow);
        } catch (error) {
          importRow.result = { outcome: 'failed', message: error instanceof HttpError ? error.message : '写入失败，请重试' };
        }
      }
      batch.status = 'committed';
      batch.committedAt = now();
      batch.summary = summarize(batch.rows);
      saved(await store().put(scope, 'import', batch.batchId, batch, row.rev), '导入批次');
      return publicBatch(batch);
    } finally {
      committing.delete(lockKey);
    }
  });

  app.get('/api/context/imports/:batchId/failures.csv', async (req, reply) => {
    const scope = ctx.scopeOf(req);
    const batch = redactBatch(req, (await getBatch(scope, paramOf(req, 'batchId'))).record);
    attachment(reply, 'text/csv; charset=utf-8', 'import-failures.csv', `${batch.fileName.replace(/\.[^.]+$/, '')}-失败行.csv`);
    return failuresCsv(batch);
  });

  /** 提交一行：创建或更新供应商 / 服务，报价只追加新版本。 */
  const commitRow = async (scope: string, batch: ImportBatch, row: ImportRow): Promise<NonNullable<ImportRow['result']>> => {
    if (row.decision === 'skip') return { outcome: 'skipped', message: row.duplicate ? '库里已有，按你的选择跳过' : '按你的选择跳过' };
    const errors = row.issues.filter((i) => i.level === 'error');
    if (errors.length || !row.parsed) return { outcome: 'failed', message: errors.map((i) => i.message).join('；') || '这一行看不懂' };
    const p: ParsedRow = row.parsed;
    const update = row.decision === 'update' && row.duplicate !== null;
    const at = now();
    const notes: string[] = [];
    let touchedExisting = false;
    let createdAnything = false;
    let supplierChanged = false;
    const quoteIds: string[] = [];

    // 供应商
    const { suppliers, services, quotes } = await allOf(scope);
    let supplierRow: Stored<Supplier> | null = null;
    const existing = suppliers.find((s) => normSupplierName(s.name) === normSupplierName(p.supplierName) && s.category === p.category);
    if (existing) supplierRow = await store().get<Supplier>(scope, 'supplier', existing.supplierId);
    const incoming: Record<string, unknown> = {
      name: p.supplierName, category: p.category, region: p.region, status: p.status, serviceRegions: p.serviceRegions, purpose: p.servicePurpose,
      contact: { person: p.contactPerson, phone: p.phone, address: p.address },
      commercial: { payment: p.payment, prepay: p.prepay, cancellation: p.cancellation }, discounts: p.discounts, note: p.note,
      registry: { taxId: p.taxId, bankName: p.bankName, bankAccount: p.bankAccount, legalPerson: p.legalPerson, otherCode: p.otherCode },
      qualifications: p.qualification ? [{ name: p.qualification, validUntil: p.qualificationValidUntil, verified: 'unverified' }] : [],
    };
    let supplier: Supplier;
    if (!supplierRow) {
      const fields = normalizeSupplier(incoming, null);
      supplier = { supplierId: newId('sp'), ...fields, revision: 1, createdAt: at, updatedAt: at, source: { kind: 'import', batchId: batch.batchId } };
      saved(await store().put(scope, 'supplier', supplier.supplierId, supplier, 0), '供应商');
      createdAnything = true;
    } else {
      supplier = supplierRow.record;
      const createdHere = supplier.source.kind === 'import' && supplier.source.batchId === batch.batchId;
      if (update || createdHere) {
        // 更新只写表里填了的格子，不用空格子抹掉库里的值；本批次刚建的只补空字段。
        const merged = structuredClone(supplier);
        const fill = <T>(current: T | null, next: T | null) => (next === null ? current : createdHere && current !== null ? current : next);
        merged.region = fill(merged.region, p.region);
        merged.serviceRegions = fill(merged.serviceRegions, p.serviceRegions);
        merged.contact = { person: fill(merged.contact.person, p.contactPerson), phone: fill(merged.contact.phone, p.phone), address: fill(merged.contact.address, p.address) };
        merged.commercial = { ...merged.commercial, payment: fill(merged.commercial.payment, p.payment), prepay: fill(merged.commercial.prepay, p.prepay), cancellation: fill(merged.commercial.cancellation, p.cancellation) };
        merged.discounts = fill(merged.discounts, p.discounts);
        merged.note = fill(merged.note, p.note);
        merged.purpose = fill(merged.purpose ?? null, p.servicePurpose);
        merged.registry = {
          taxId: fill(merged.registry?.taxId ?? null, p.taxId),
          bankName: fill(merged.registry?.bankName ?? null, p.bankName),
          bankAccount: fill(merged.registry?.bankAccount ?? null, p.bankAccount),
          legalPerson: fill(merged.registry?.legalPerson ?? null, p.legalPerson),
          otherCode: fill(merged.registry?.otherCode ?? null, p.otherCode),
        };
        const statusColumn = Object.keys(batch.mapping).find((c) => batch.mapping[c] === 'status');
        const statusGiven = statusColumn !== undefined && (row.raw[statusColumn] ?? '') !== '' && !row.issues.some((i) => i.field === 'status');
        if (update && statusGiven) merged.status = p.status;
        if (p.qualification && !merged.qualifications.some((q) => q.name === p.qualification) && merged.qualifications.length < LIMITS.qualifications) {
          merged.qualifications.push({ name: p.qualification, validUntil: p.qualificationValidUntil, verified: 'unverified' });
        }
        if (JSON.stringify(merged) !== JSON.stringify(supplier)) {
          merged.revision += 1;
          merged.updatedAt = at;
          saved(await store().put(scope, 'supplier', merged.supplierId, merged, supplierRow.rev), '供应商');
          supplier = merged;
          supplierChanged = true;
          if (!createdHere) touchedExisting = true;
        }
      }
    }
    // 结果如实计数：真的建了东西才算「新增」；只补了字段算「更新」；什么都没变算「跳过」。
    if (!p.serviceName) {
      const outcome = createdAnything ? 'created' : touchedExisting || supplierChanged ? 'updated' : 'skipped';
      return { outcome, ...(outcome === 'skipped' ? { message: '和库里一样，没有变化' } : {}), supplierId: supplier.supplierId };
    }

    // 服务
    let service: SupplierService | undefined = services.find((s) => s.supplierId === supplier.supplierId && s.name === p.serviceName);
    const unitGiven = !row.issues.some((i) => i.field === 'billingUnit');
    if (!service) {
      const fields = normalizeService({ name: p.serviceName, billingUnit: p.billingUnit ?? 'per_item', capacity: p.capacity, capacityNote: p.capacityNote, durationMinutes: p.durationMinutes, ageGroups: p.ageGroups }, null);
      service = { serviceId: newId('sv'), supplierId: supplier.supplierId, ...fields, revision: 1, createdAt: at, updatedAt: at };
      saved(await store().put(scope, 'service', service.serviceId, service, 0), '服务');
      createdAnything = true;
    } else if (update) {
      const merged: SupplierService = {
        ...service,
        billingUnit: unitGiven && p.billingUnit ? p.billingUnit : service.billingUnit,
        capacity: p.capacity ?? service.capacity,
        capacityNote: p.capacityNote ?? service.capacityNote,
        durationMinutes: p.durationMinutes ?? service.durationMinutes,
        ageGroups: p.ageGroups.length ? p.ageGroups : service.ageGroups,
      };
      if (JSON.stringify(merged) !== JSON.stringify(service)) {
        const current = await getService(scope, service.serviceId);
        merged.revision = current.record.revision + 1;
        merged.updatedAt = at;
        saved(await store().put(scope, 'service', merged.serviceId, merged, current.rev), '服务');
        service = merged;
        touchedExisting = true;
      }
    }

    // 报价：已有的只追加新版本；当前版本已确认的，确认价保留为历史版本。
    for (const price of p.prices.filter((x) => x.priceState !== 'missing')) {
      const found = quotes.find((q) => q.serviceId === service!.serviceId && q.audience === price.audience && q.season === p.season);
      const base = { priceState: price.priceState, amountMinor: price.amountMinor, priceSource: p.priceSource, inquiredAt: p.inquiredAt, validFrom: null, validUntil: p.validUntil, status: 'pending' as const, note: null, createdAt: at, createdBy: 'import' as const, batchId: batch.batchId };
      if (!found) {
        const quote: StoredQuote = { quoteId: newId('qt'), serviceId: service.serviceId, supplierId: supplier.supplierId, audience: price.audience, season: p.season, revisions: [{ revision: 1, ...base }] };
        saved(await store().put(scope, 'quote', quote.quoteId, quote, 0), '报价');
        quoteIds.push(quote.quoteId);
        createdAnything = true;
        continue;
      }
      if (!update) continue;
      const stored = await getQuote(scope, found.quoteId);
      const current = stored.record.revisions[stored.record.revisions.length - 1]!;
      const same = current.priceState === base.priceState && current.amountMinor === base.amountMinor && current.priceSource === base.priceSource && current.validUntil === base.validUntil;
      if (same) { notes.push(`${price.column}和库里一样，没有新建版本`); continue; }
      const next: QuoteRevision = { revision: current.revision + 1, ...base };
      saved(await store().put(scope, 'quote', found.quoteId, { ...stored.record, revisions: [...stored.record.revisions, next] }, stored.rev), '报价');
      quoteIds.push(found.quoteId);
      touchedExisting = true;
      if (current.status === 'confirmed') notes.push(`${price.column}：原确认价保留为历史版本，新价格待确认`);
    }
    const outcome = createdAnything ? 'created' : touchedExisting || supplierChanged ? 'updated' : 'skipped';
    if (outcome === 'skipped') notes.unshift('和库里一样，没有变化');
    return { outcome, ...(notes.length ? { message: notes.join('；') } : {}), supplierId: supplier.supplierId, serviceId: service.serviceId, quoteIds };
  };

  // ── 方案参考库 ────────────────────────────────────────
  const scopeDir = (scope: string) => join(ctx.filesDir, createHash('sha256').update(scope).digest('hex').slice(0, 32));
  const filePathOf = (scope: string, doc: ReferenceDocument) => join(scopeDir(scope), `${doc.documentId}${doc.fileType ? `.${doc.fileType}` : ''}`);

  const tagsOf = (value: unknown): string[] => {
    const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，、]/) : value === undefined || value === null ? [] : bad('标签格式不正确');
    const tags = [...new Set(list.map((t) => (typeof t === 'string' ? t.trim() : bad('标签需要是文字'))).filter(Boolean))];
    if (tags.length > LIMITS.tags) return bad(`标签最多 ${LIMITS.tags} 个`);
    for (const tag of tags) if (tag.length > LIMITS.tag) return bad(`标签「${tag}」超过 ${LIMITS.tag} 个字`);
    return tags;
  };
  const docTypeOf = (value: unknown) => (value === undefined || value === null || value === '' ? null : oneOf(value, DOC_TYPES, '资料类型'));
  const metaOf = (value: unknown): ReferenceDocument['meta'] => {
    if (value === undefined || value === null) return {};
    if (!isObj(value)) return bad('meta 格式不正确');
    const meta: ReferenceDocument['meta'] = {};
    const stage = optText(value.stage, 20, '学段'); if (stage) meta.stage = stage;
    const region = optText(value.region, 40, '地区'); if (region) meta.region = region;
    const days = optInt(value.days, '天数', 60); if (days !== null) meta.days = days;
    const scale = optInt(value.scale, '规模', 100000); if (scale !== null) meta.scale = scale;
    const courseType = optText(value.courseType, 40, '课程类型'); if (courseType) meta.courseType = courseType;
    const version = optText(value.version, 40, '版本'); if (version) meta.version = version;
    return meta;
  };

  app.post('/api/context/references', { bodyLimit: 21 * 1024 * 1024 }, async (req, reply) => {
    const scope = ctx.scopeOf(req);
    const { file, fields } = fileOf(req, '参考资料文件');
    if (file.data.length > 20 * 1024 * 1024) throw new HttpError(400, 'file_too_large', '参考资料不能超过 20MB');
    const fileName = fileNameOf(file);
    const fileType = extOf(fileName);
    const title = optText(fields.title ?? null, 120, '标题') ?? fileName.replace(/\.[^.]+$/, '').slice(0, 120);
    const tags = tagsOf(fields.tags);
    const docType = docTypeOf(fields.docType);
    const extracted = extractChunks(fileType, file.data);
    const at = now();
    const document: ReferenceDocument = {
      documentId: newId('rd'), title, fileName, fileType, fileSize: file.data.length, docType, tags, meta: {},
      indexStatus: extracted.status, indexError: extracted.status === 'failed' ? extracted.error : null,
      chunkCount: extracted.status === 'indexed' ? extracted.chunks.length : 0, confirmed: false, revision: 1, createdAt: at, updatedAt: at,
    };
    mkdirSync(scopeDir(scope), { recursive: true });
    writeFileSync(filePathOf(scope, document), file.data);
    if (extracted.status === 'indexed') saved(await store().put<ChunkSet>(scope, 'chunks', document.documentId, { documentId: document.documentId, chunks: extracted.chunks }, 0), '索引');
    saved(await store().put(scope, 'reference', document.documentId, document, 0), '参考资料');
    void reply.status(201);
    return { document, ...(extracted.status === 'unsupported' ? { message: '已保存，暂不支持搜索这种格式' } : {}) };
  });

  app.get('/api/context/references', async (req) => {
    const scope = ctx.scopeOf(req);
    const q = queryOf(req);
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
    const offset = Math.max(Number(q.offset) || 0, 0);
    const needle = (q.q ?? '').trim().toLowerCase();
    let list = (await store().list<ReferenceDocument>(scope, 'reference')).map((r) => r.record);
    if (q.tag) list = list.filter((d) => d.tags.includes(q.tag!));
    if (needle) list = list.filter((d) => [d.title, d.fileName, ...d.tags, d.docType ?? '', ...Object.values(d.meta).map(String)].some((t) => t.toLowerCase().includes(needle)));
    list.sort((a, b) => b.updatedAt - a.updatedAt || a.documentId.localeCompare(b.documentId));
    return { items: list.slice(offset, offset + limit), total: list.length };
  });

  app.get('/api/context/references/search', async (req) => {
    const scope = ctx.scopeOf(req);
    const q = queryOf(req);
    const query = (q.q ?? '').trim();
    if (!query) return bad('需要检索词 q');
    if (query.length > 200) return bad('检索词不能超过 200 个字');
    const limit = Math.min(Math.max(Number(q.limit) || 8, 1), 20);
    const docs = (await store().list<ReferenceDocument>(scope, 'reference')).map((r) => r.record).filter((d) => d.indexStatus === 'indexed');
    const chunkSets = new Map((await store().list<ChunkSet>(scope, 'chunks')).map((c) => [c.record.documentId, c.record.chunks]));
    return { query, hits: search(query, docs.map((document) => ({ document, chunks: chunkSets.get(document.documentId) ?? [] })), limit) };
  });

  const getReference = async (scope: string, id: string) => {
    const row = id ? await store().get<ReferenceDocument>(scope, 'reference', id) : null;
    if (!row) throw REFERENCE_404();
    return row;
  };

  app.get('/api/context/references/:id', async (req) => {
    const scope = ctx.scopeOf(req);
    const { record: document } = await getReference(scope, paramOf(req, 'id'));
    const chunks = (await store().get<ChunkSet>(scope, 'chunks', document.documentId))?.record.chunks ?? [];
    const raw = queryOf(req).chunkIds;
    const wanted = raw ? new Set(raw.split(',').map((s) => s.trim()).filter(Boolean)) : null;
    const limit = Math.min(Math.max(Number(queryOf(req).limit) || 200, 1), 500);
    return { document, chunks: (wanted ? chunks.filter((c) => wanted.has(c.chunkId)) : chunks).slice(0, limit) };
  });

  app.patch('/api/context/references/:id', async (req) => {
    const scope = ctx.scopeOf(req);
    const row = await getReference(scope, paramOf(req, 'id'));
    const body = bodyOf(req);
    expectRev(body.expectedRevision, row.record.revision, '参考资料');
    const next: ReferenceDocument = { ...row.record };
    if ('title' in body) next.title = optText(body.title, 120, '标题') ?? bad('标题不能为空');
    if ('tags' in body) next.tags = tagsOf(body.tags);
    if ('docType' in body) next.docType = docTypeOf(body.docType);
    if ('meta' in body) next.meta = metaOf(body.meta);
    if ('confirmed' in body) next.confirmed = body.confirmed === true;
    next.revision += 1;
    next.updatedAt = now();
    saved(await store().put(scope, 'reference', next.documentId, next, row.rev), '参考资料');
    return { document: next };
  });

  app.delete('/api/context/references/:id', async (req) => {
    const scope = ctx.scopeOf(req);
    const row = await getReference(scope, paramOf(req, 'id'));
    expectRev(queryOf(req).expectedRevision, row.record.revision, '参考资料');
    // 原文、索引、记录一起删；删完检索不到。
    await store().delete(scope, 'chunks', row.record.documentId);
    await store().delete(scope, 'reference', row.record.documentId);
    rmSync(filePathOf(scope, row.record), { force: true });
    return { ok: true };
  });

  app.get('/api/context/references/:id/file', async (req, reply) => {
    const scope = ctx.scopeOf(req);
    const { record: document } = await getReference(scope, paramOf(req, 'id'));
    const path = filePathOf(scope, document);
    if (!existsSync(path) || !statSync(path).isFile()) throw new HttpError(404, 'file_not_found', '原文文件不见了');
    attachment(reply, MIME[document.fileType] ?? 'application/octet-stream', `reference${document.fileType ? `.${document.fileType}` : ''}`, document.fileName);
    void reply.header('content-length', statSync(path).size);
    return reply.send(createReadStream(path));
  });

  // ── 企业经营档案 ──────────────────────────────────────
  const getProfile = async (scope: string) => (await store().get<EnterpriseProfile>(scope, 'profile', 'profile')) ?? null;

  app.get('/api/context/profile', async (req) => {
    const scope = ctx.scopeOf(req);
    return { profile: (await getProfile(scope))?.record ?? emptyProfile(), notice: PROFILE_NOTICE };
  });

  app.put('/api/context/profile', async (req) => {
    const scope = ctx.scopeOf(req);
    const row = await getProfile(scope);
    const current = row?.record ?? emptyProfile();
    const body = bodyOf(req);
    expectRev(body.expectedRevision, current.revision, '企业档案');
    const profile: EnterpriseProfile = { ...normalizeProfile(body, current), revision: current.revision + 1, updatedAt: now() };
    saved(await store().put(scope, 'profile', 'profile', profile, row?.rev ?? 0), '企业档案');
    return { profile, notice: PROFILE_NOTICE };
  });

  // ── 概览 ──────────────────────────────────────────────
  app.get('/api/context/overview', async (req) => {
    const scope = ctx.scopeOf(req);
    const { suppliers, services, quotes } = await allOf(scope);
    const views: SupplierQuote[] = quotes.map((q) => quoteView(q, today()));
    const refs = (await store().list<ReferenceDocument>(scope, 'reference')).map((r) => r.record);
    const profile = (await getProfile(scope))?.record ?? emptyProfile();
    const latest = (list: { updatedAt: number }[]) => (list.length ? Math.max(...list.map((x) => x.updatedAt)) : null);
    return {
      suppliers: {
        count: suppliers.length,
        updatedAt: latest([...suppliers, ...services]),
        expiredQuotes: views.filter((q) => q.expired).length,
        missingPrices: services.filter((s) => !views.some((q) => q.serviceId === s.serviceId && budgetable(q.current))).length,
      },
      references: { count: refs.length, indexed: refs.filter((r) => r.indexStatus === 'indexed').length, updatedAt: latest(refs) },
      profile: { revision: profile.revision, filledFields: profileFilled(profile), totalFields: PROFILE_FIELDS.length, updatedAt: profile.updatedAt },
    };
  });

}
