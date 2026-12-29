/**
 * 图像工作台物料层的路由。
 *
 *   GET  /api/studio/materials  物料目录（规格、字段、预留区、风格选项）
 *   POST /api/studio/prompt     按物料 + 填写内容拼出生图提示词
 *
 *   物料任务单（项目物料清单在工作台里的样子，规则见 sheet.ts）：
 *   GET   /api/projects/:id/studio/sheet                      整张清单 + 每行状态
 *   POST  /api/projects/:id/studio/sheet/items                加物料（Agent 加的待确认）
 *   PATCH /api/projects/:id/studio/sheet/items/:rowId         改内容、尺寸、份数
 *   POST  /api/projects/:id/studio/sheet/items/:rowId/confirm 用户确认（不带 rowId 的 /sheet/confirm 确认全部）
 *   POST  /api/projects/:id/studio/sheet/items/:rowId/reopen  用户撤回归档
 *   POST  /api/projects/:id/studio/sheet/items/:rowId/prompt  按这一行拼提示词并记下「已发起生成」
 *   POST  /api/projects/:id/studio/sheet/runs                 用户批准一个生成批次（哪几行可以交给助手生成）
 *   POST  /api/projects/:id/studio/sheet/runs/:runId/cancel   用户停掉批次里还没发起的行
 *   归档仍走 /api/projects/:id/materials/:rowId/complete，删除仍走 DELETE /api/projects/:id/materials/:rowId。
 *   谁是用户由浏览器操作证明决定（../browser-proof.ts）：没有实例代理签名的请求一律按 Agent 处理。
 *
 * 提示词可以不带项目（纯规格）；带 projectId 时走项目自己的可见性规则（跨租户或不存在一律 404），
 * 并用上这个项目的资料和视觉规范——Agent 和界面因此拿到的是同一套。只读，不改任何数据。
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../errors.ts';
import type { MaterialRow, ProjectRecord, ProjectStore } from '../projects/store.ts';
import { loadImageCapabilities } from '../templates/image-capabilities.ts';
import { VISUAL_LIMITS, type ScenePlan } from '../visual/model.ts';
import type { VisualStore } from '../visual/store.ts';
import { buildStudioPrompt, studioCatalog } from './service.ts';
import { bannerModel, bannerPrompt, bannerSize, bannerType } from './banner-press.ts';
import { dualOffer, dualOrder } from './dual-press.ts';
import { modelTextMode } from './prompts.ts';
import { registerPress } from './press.ts';
import { printContext, renderPrint, staleProof, type PrintRecipe } from './print-proof.ts';
import { titleBanner } from './artwork-banner.ts';
import { processArtwork } from './artwork.ts';
import { composeMaterial, composePrint } from './compositor/service.ts';
import { upscaleDriverFromEnv } from './compositor/upscale.ts';
import { scanTextResidue } from './compositor/ocr.ts';
import { parseMultipart } from '../multipart.ts';
import { approveRun, approvalInputs, cancelRun, confirmRow, contentKey, sizeFromSpec, dispatchInput, editRow, fieldStats, generationKey, itemView, newRows, reopenRow, requestInput, sheetView, studioSpecOf, withDispatch, withGenerationKey, withRequest, type StudioRowSpec } from './sheet.ts';
import { noteTelemetry } from '../telemetry/index.ts';
import {verifyBackground,finishBackground} from './background.ts';
import { actorOf } from '../browser-proof.ts';

export interface StudioRouteCtx {
  backgroundAsset?: (req:FastifyRequest,pid:string,row:MaterialRow,id:string,raw:boolean)=>Promise<string>;
  savePrint?: (req:FastifyRequest,materialId:string,name:string,recipe:PrintRecipe,png:Buffer)=>Promise<{id:string;url:string}>;
  /** 把制版完成的印刷 PDF 归档进素材库；不配置时任务状态照常返回，只是素材库没有 PDF。 */
  savePressPdf?: (req:FastifyRequest,meta:{jobId:string;projectId:string;rowId:string;materialId:string;name:string;bleed:number;pageScale:number},pdf:Buffer)=>Promise<{id:string;url:string}>;
  visualStore?: VisualStore;
  loadProject(req: FastifyRequest, projectId: string): Promise<{ project: ProjectRecord; projectStore: ProjectStore }>;
  assertProjectWrite(req: FastifyRequest, project: ProjectRecord): Promise<void>;
  now?: () => number;
}

/**
 * 调用方带来的画面方案：模型写的那份在生成时已经过了「没编造事实」检查，用户之后可能亲手改过。
 * 这里只看结构和长度——用户自己写的内容不按模型输出的规则去拦。
 */
function scenePlanOf(raw: unknown): ScenePlan {
  const invalid = (what: string): never => { throw new HttpError(400, 'invalid_studio', `画面方案的${what}不对`); };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return invalid('格式');
  const r = raw as Record<string, unknown>;
  const text = (value: unknown, max: number, what: string): string => {
    if (typeof value !== 'string') return invalid(what);
    const cleaned = value.replace(/\s+/g, ' ').trim();
    return [...cleaned].length > max * 2 ? invalid(`${what}长度`) : cleaned;
  };
  if (!Array.isArray(r.coreElements) || r.coreElements.length > VISUAL_LIMITS.coreElements * 2) return invalid('核心元素');
  return {
    mainVisual: text(r.mainVisual, VISUAL_LIMITS.mainVisual, '主视觉'),
    coreElements: r.coreElements.map((item) => text(item, VISUAL_LIMITS.element, '核心元素')).filter(Boolean),
    primaryColor: text(r.primaryColor, VISUAL_LIMITS.color, '主色'),
    secondaryColor: text(r.secondaryColor, VISUAL_LIMITS.color, '辅色'),
    titleDirection: text(r.titleDirection, VISUAL_LIMITS.titleDirection, '标题设计方向'),
    mood: text(r.mood, VISUAL_LIMITS.mood, '整体氛围'),
    styleSummary: text(r.styleSummary, VISUAL_LIMITS.styleSummary, '风格总结'),
  };
}


export function registerStudioRoutes(app: FastifyInstance, ctx: StudioRouteCtx) {
  const capabilities = loadImageCapabilities();
  // 超分驱动在进程级装配一次：没配置不等于不能用——原生分辨率合成照走，印刷级请求才如实 503
  const upscale = upscaleDriverFromEnv();
  const press = registerPress(app,ctx);

  app.get('/api/studio/materials', async () => studioCatalog());

  app.post('/api/studio/prompt', async (req) => {
    const body = typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    let project: ProjectRecord | null = null;
    if (body.projectId !== undefined && body.projectId !== null) {
      if (typeof body.projectId !== 'string') throw new HttpError(400, 'invalid_studio', 'projectId 需要是文字');
      ({ project } = await ctx.loadProject(req, body.projectId));
    }
    const visualSpec = project && ctx.visualStore && body.useVisualSpec !== false ? (await ctx.visualStore.get(project.projectId)).spec : null;
    const scenePlan = body.scenePlan === undefined || body.scenePlan === null ? null : scenePlanOf(body.scenePlan);
    return buildStudioPrompt(body, { capabilities, facts: project, visualSpec, scenePlan });
  });

  // ── 物料任务单 ──────────────────────────────────────────────
  const now = ctx.now ?? (() => Date.now());
  const bodyOf = (req: FastifyRequest): Record<string, unknown> =>
    typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};

  const visualOf = async (projectId: string) => {
    const doc = ctx.visualStore ? await ctx.visualStore.get(projectId) : null;
    return { doc, summary: { specRevision: doc?.spec?.revision ?? null, hasHero: Boolean(doc?.hero) } };
  };
  const sheetOf = async (project: ProjectRecord, projectStore: ProjectStore) =>
    ({ projectId: project.projectId, ...sheetView(await projectStore.listMaterials(project.projectId), (await visualOf(project.projectId)).summary) });

  const open = async (req: FastifyRequest, write: boolean) => {
    const { id } = req.params as { id: string };
    const { project, projectStore } = await ctx.loadProject(req, id);
    if (write) await ctx.assertProjectWrite(req, project);
    return { project, projectStore };
  };
  const rowOf = async (req: FastifyRequest, projectStore: ProjectStore, projectId: string): Promise<MaterialRow> => {
    const { rowId } = req.params as { rowId: string };
    const row = (await projectStore.listMaterials(projectId)).find((r) => r.id === rowId);
    if (!row) throw new HttpError(404, 'material_not_found', '找不到该物料行');
    return row;
  };
  const freshItem = async (projectStore: ProjectStore, projectId: string, rowId: string) =>
    itemView((await projectStore.listMaterials(projectId)).find((r) => r.id === rowId)!);

  app.get('/api/projects/:id/studio/sheet', async (req,reply) => {
    const { project, projectStore } = await open(req, false);
    if (!press) return sheetOf(project, projectStore);
    reply.header('Cache-Control','private, no-store');
    const pid = project.projectId;
    const rows = await projectStore.listMaterials(pid);
    const {doc,summary} = await visualOf(pid);
    const sheet = sheetView(rows,summary);
    const jobs = await press.list(req,pid,rows,doc);
    return { projectId:pid,...sheet,items:sheet.items.map(item=>({...item,press:jobs.get(item.rowId)})) };
  });

  app.post('/api/projects/:id/studio/sheet/items', async (req, reply) => {
    const { project, projectStore } = await open(req, true);
    const existing = await projectStore.listMaterials(project.projectId);
    const rows = newRows(bodyOf(req).items, actorOf(req), project, existing.length, now());
    await projectStore.addMaterials(project.projectId, rows);
    noteTelemetry(req, { rows: rows.length, agentFieldsWritten: rows.reduce((n, row) => n + fieldStats(null, row.specs.studio as StudioRowSpec, actorOf(req)).agentFieldsWritten, 0) });
    void reply.status(201);
    return { added: rows.map(itemView), sheet: await sheetOf(project, projectStore) };
  });

  app.patch('/api/projects/:id/studio/sheet/items/:rowId', async (req) => {
    const { project, projectStore } = await open(req, true);
    const row = await rowOf(req, projectStore, project.projectId);
    const patch = editRow(row, bodyOf(req), actorOf(req), project);
    if (patch) await projectStore.patchMaterial(project.projectId, row.id, patch, row);
    if (patch?.specs) noteTelemetry(req, fieldStats(studioSpecOf(row)?.spec ?? null, patch.specs.studio as StudioRowSpec, actorOf(req)));
    return { changed: patch !== null, item: await freshItem(projectStore, project.projectId, row.id) };
  });

  app.post('/api/projects/:id/studio/sheet/items/:rowId/confirm', async (req) => {
    const { project, projectStore } = await open(req, true);
    const row = await rowOf(req, projectStore, project.projectId);
    const patch = confirmRow(row, actorOf(req), bodyOf(req).expectedRevision);
    if (patch) await projectStore.patchMaterial(project.projectId, row.id, patch, row);
    return { changed: patch !== null, item: await freshItem(projectStore, project.projectId, row.id) };
  });

  app.post('/api/projects/:id/studio/sheet/confirm', async (req) => {
    const { project, projectStore } = await open(req, true);
    if (actorOf(req) !== 'user') throw new HttpError(403, 'user_only', '确认物料清单只能由用户在界面上操作');
    let confirmed = 0;
    for (const row of await projectStore.listMaterials(project.projectId)) {
      const item = itemView(row);
      if (!item.supported || item.confirmed) continue;
      const patch = confirmRow(row, 'user');
      if (patch) { await projectStore.patchMaterial(project.projectId, row.id, patch, row); confirmed += 1; }
    }
    return { confirmed, sheet: await sheetOf(project, projectStore) };
  });

  app.post('/api/projects/:id/studio/sheet/items/:rowId/reopen', async (req) => {
    const { project, projectStore } = await open(req, true);
    const row = await rowOf(req, projectStore, project.projectId);
    const patch = reopenRow(row, bodyOf(req), actorOf(req));
    if (patch) await projectStore.patchMaterial(project.projectId, row.id, patch, row);
    return { changed: patch !== null, item: await freshItem(projectStore, project.projectId, row.id) };
  });

  app.post('/api/projects/:id/studio/sheet/items/:rowId/prompt', async (req) => {
    const { project, projectStore } = await open(req, true);
    const row = await rowOf(req, projectStore, project.projectId);
    const body = bodyOf(req);
    const actor = actorOf(req);
    const { material, spec, body: content, claim } = requestInput(row, actor, body.expectedRevision);
    const { doc } = await visualOf(project.projectId);
    const scenePlan = body.scenePlan === undefined || body.scenePlan === null ? null : scenePlanOf(body.scenePlan);
    const separate = body.bannerLayout === true;
    const offered = Array.isArray(body.ratios) ? body.ratios : [];
    const bannerAspect = ['3:1','2:1','16:9','3:2'].find(r => offered.includes(r));
    if (separate) {
      if (actor !== 'user') throw new HttpError(403,'user_only','请在条幅面板中确认生图');
      if (!press?.dualOnline()) throw new HttpError(503,'dual_offline','双阶段制版服务暂不可用，未发起生图');
      if (body.model !== bannerModel || !bannerAspect)
        throw new HttpError(422,'banner_model','请选择支持横向画幅的 GPT Image 2.6 Flare');
      const size=bannerSize(material.id,sizeFromSpec(material,spec.size),spec.values);
      bannerType(spec.values,size.trimW,size.trimH);
    }
    const built = separate ? {
      bannerLayout:true, prompt:bannerPrompt(spec.values,spec.extra,bannerAspect!),aspectRatio:bannerAspect!,exactRatio:false,
      notes:[],visualSpecRevision:doc?.spec?.revision??null
    } : buildStudioPrompt({ ...content, model: body.model, ratios: body.ratios }, { capabilities, facts: project, visualSpec: doc?.spec ?? null, scenePlan });
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : null;
    // 助手预览是只读的：不再记「已发起」。真正的付费授权由一次性派单消费，
    // 防止“先读提示词”和“实际交给生图工具”在并发或中断后被拆成两次扣费。
    if (actor === 'user' && claim !== 'repeat') {
      await projectStore.patchMaterial(project.projectId, row.id, withRequest(row, spec, {
        at: now(), by: actor, aspectRatio: built.aspectRatio, exactRatio: built.exactRatio, model, visualSpecRevision: built.visualSpecRevision,
      }, claim), row);
    }
    noteTelemetry(req, { claim: claim ?? 'user' });
    return { ...built, rowId: row.id, hasHero: Boolean(doc?.hero), alreadyRequested: false, readOnly: actor === 'agent', item: await freshItem(projectStore, project.projectId, row.id) };
  });

  // 一次性派单：助手拿这张派单去调用被授权的生成工具。这里重新按服务端事实构造
  // 最终提示词和参数指纹，然后用整行快照做比较并写入；并发或重复请求只有第一笔成功。
  app.post('/api/projects/:id/studio/sheet/items/:rowId/dispatch', async (req) => {
    const { project, projectStore } = await open(req, true);
    const row = await rowOf(req, projectStore, project.projectId);
    const actor = actorOf(req);
    const { spec, run } = dispatchInput(row, actor);
    const body=bodyOf(req);
    if (body.runId!==undefined && body.runId!==run.id) throw new HttpError(409,'approval_outdated','批准已更换');
    const batch = run.background ? await projectStore.listMaterials(project.projectId) : null;
    const inputs = run.inputs!;
    const { doc } = await visualOf(project.projectId);
    if (batch) {
      if (!req.tenant || project.status!=='active') throw new HttpError(403,'tenant_required','项目不可执行后台任务');
      verifyBackground(batch,row.id,run,doc,body);
    }
    const scenePlan = inputs.scenePlan === undefined || inputs.scenePlan === null ? null : scenePlanOf(inputs.scenePlan);
    const built = buildStudioPrompt({
      materialId: spec.materialId,
      ...('custom' in spec.size ? { customSize: spec.size.custom } : { sizeIndex: spec.size.index }),
      values: spec.values, style: spec.style, extra: spec.extra, fillFromProject: false,
      model: inputs.model, ratios: inputs.ratios,
    }, { capabilities, facts: project, visualSpec: doc?.spec ?? null, scenePlan });
    const heroAssetId = inputs.useHero ? doc?.hero?.assetId ?? null : null;
    if (inputs.useHero && heroAssetId !== inputs.heroAssetId) {
      throw new HttpError(409, 'approval_outdated', '项目主视觉在用户批准之后变化了，之前的批准不算数。请用户核对后重新批准。');
    }
    const key = generationKey({
      unitPrice: run.background?.price, materialId: spec.materialId, prompt: built.prompt, aspectRatio: built.aspectRatio, exactRatio: built.exactRatio,
      model: inputs.model, visualSpecRevision: built.visualSpecRevision, heroAssetId, scenePlan,
    });
    if (key !== run.generationKey) {
      throw new HttpError(409, 'approval_outdated', '这份批准对应的生图参数已经和当前项目事实不一致，之前的批准不算数。请用户核对后重新批准。');
    }
    const request = {
      at: now(), by: actor, aspectRatio: built.aspectRatio, exactRatio: built.exactRatio,
      model: inputs.model, visualSpecRevision: built.visualSpecRevision,
    };
    if(body.preview!==true) {
      const patch=withDispatch(row,spec,run,request);
      if(batch) {
        if (body.generationKey!==key) throw new HttpError(409,'approval_outdated','预检与派单不一致');
        // Compare all siblings in the same transaction. A simultaneous cancel/edit must win or lose as a whole.
        await projectStore.patchMaterials(project.projectId,batch.filter(r=>studioSpecOf(r)?.spec.run?.id===run.id)
          .sort((a,b)=>a.id.localeCompare(b.id)).map(r=>r.id===row.id?{rowId:r.id,patch,expectedRow:row}:
            {rowId:r.id,patch:{specs:r.specs},expectedRow:r}));
      } else await projectStore.patchMaterial(project.projectId,row.id,patch,row);
      noteTelemetry(req, { dispatch: 'claimed' });
    }
    return {
      ...built,
      rowId: row.id,
      runId: run.id,
      generationKey: key,
      model: inputs.model,
      hero: inputs.useHero && doc?.hero ? { assetId: doc.hero.assetId, url: doc.hero.url } : null,
      item: await freshItem(projectStore, project.projectId, row.id),
    };
  });

  app.post('/api/projects/:id/studio/sheet/items/:rowId/background', async req=>{
    if (!req.tenant || actorOf(req)!=='agent'||!ctx.backgroundAsset) throw new HttpError(403,'tenant_required','后台任务需要实例身份');
    const {project,projectStore}=await open(req,true);
    const pid=project.projectId;
    const rows=await projectStore.listMaterials(pid);
    const row=rows.find(r=>r.id===(req.params as {rowId:string}).rowId);
    if(!row)throw new HttpError(404,'material_not_found','清单行已删除');
    return finishBackground(projectStore,pid,rows,row.id,bodyOf(req),(await visualOf(pid)).doc,
      (id,raw)=>ctx.backgroundAsset!(req,pid,row,id,raw));
  });

  app.post('/api/projects/:id/studio/sheet/runs', async (req, reply) => {
    const { project, projectStore } = await open(req, true);
    const rows = await projectStore.listMaterials(project.projectId);
    const runId = `run_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const body = bodyOf(req);
    if(body.background===true && (!req.tenant||project.status!=='active'))throw new HttpError(403,'tenant_required','后台任务需要有效的实例和项目');
    const patches = approveRun(rows, body, actorOf(req), runId, now());
    const inputs = approvalInputs(body);
    const scenePlan = inputs.scenePlan === undefined || inputs.scenePlan === null ? null : scenePlanOf(inputs.scenePlan);
    const { doc } = await visualOf(project.projectId);
    if ((doc?.spec?.revision ?? 0) !== (inputs.visualSpecRevision ?? 0)) {
      throw new HttpError(409, 'visual_changed', '视觉规范在你批准之前刚改过，请刷新后重新核对生成内容和费用。');
    }
    if (inputs.useHero && (doc?.hero?.assetId !== inputs.heroAssetId || (body.background===true && doc?.hero?.setAt!==body.heroSetAt))) {
      throw new HttpError(409, 'visual_changed', '项目主视觉在你批准之前刚改过，请刷新后重新核对生成内容和费用。');
    }
    // 批准不是一句“同意”：服务端按当前视觉事实和这一行的内容把最终提示词算出来，
    // 指纹随批准一起原子写入。任何一行构造失败或过期，整批都不写。
    const keyed = patches.map((patch,index) => {
      const studio = studioSpecOf(patch.row);
      if (!studio) throw new HttpError(409, 'unsupported_material', '图像工作台还没有这种物料的规格，不能批准生成');
      const built = buildStudioPrompt({
        materialId: studio.spec.materialId,
        ...('custom' in studio.spec.size ? { customSize: studio.spec.size.custom } : { sizeIndex: studio.spec.size.index }),
        values: studio.spec.values, style: studio.spec.style, extra: studio.spec.extra, fillFromProject: false,
        model: inputs.model, ratios: inputs.ratios,
      }, { capabilities, facts: project, visualSpec: doc?.spec ?? null, scenePlan });
      const heroAssetId = inputs.useHero ? doc?.hero?.assetId ?? null : null;
      const key = generationKey({
        unitPrice: body.background===true ? body.unitPrice as number : undefined,
        materialId: studio.spec.materialId, prompt: built.prompt, aspectRatio: built.aspectRatio, exactRatio: built.exactRatio,
        model: inputs.model, visualSpecRevision: built.visualSpecRevision, heroAssetId, scenePlan,
      });
      if (body.background===true) {
        const seen=(body.rows as Record<string,unknown>[])[index]!;
        if(seen.prompt!==built.prompt || seen.aspectRatio!==built.aspectRatio)
          throw new HttpError(409,'approval_outdated','清单内容与预览不符，未批准本批');
      }
      return { rowId: patch.rowId, patch: { specs: withGenerationKey(patch.specs, key) }, expectedRow: patch.row };
    });
    await projectStore.patchMaterials(project.projectId, keyed);
    noteTelemetry(req, { rows: patches.length });
    void reply.status(201);
    return { runId, sheet: await sheetOf(project, projectStore) };
  });

  app.post('/api/projects/:id/studio/sheet/runs/:runId/cancel', async (req) => {
    const { project, projectStore } = await open(req, true);
    const { runId } = req.params as { runId: string };
    const rows = await projectStore.listMaterials(project.projectId);
    const patches = cancelRun(rows, runId, actorOf(req));
    await projectStore.patchMaterials(project.projectId, patches.map((patch) => ({
      rowId: patch.rowId,
      patch: { specs: patch.specs },
      expectedRow: rows.find((row) => row.id === patch.rowId)!,
    })));
    return { cancelled: patches.length, sheet: await sheetOf(project, projectStore) };
  });
  // Preview is read-only. Only an explicit save with a matching proof can create a draft asset.
  app.post(
    '/api/projects/:id/studio/sheet/items/:rowId/artwork',
    // 2K 原稿 PNG 可达 16MiB + multipart 开销余量（2026-12-22 前为 12MiB，装不下 2K）。
    { bodyLimit: 18 * 1024 * 1024 },
    async (req, reply) => {
      const { project, projectStore } = await open(req, true);
      if (actorOf(req) !== 'user') throw new HttpError(403, 'user_only', '请在物料清单中选择素材处理');
      const current = async () => studioSpecOf(await rowOf(req, projectStore, project.projectId));
      const studio = await current();
      if (!studio) throw new HttpError(409, 'unsupported_material', '物料不支持素材处理');
      const type = req.headers['content-type'] ?? '';
      if (!type.startsWith('multipart/form-data') || !Buffer.isBuffer(req.body))
        throw new HttpError(400, 'invalid_multipart', '需要上传一张 PNG 或 JPEG');
      let form;
      try {
        form = parseMultipart(req.body, type);
      } catch {
        throw new HttpError(400, 'invalid_multipart', '素材上传不完整');
      }
      const file = form.files[0];
      if (
        form.files.length !== 1 ||
        !file ||
        file.fieldName !== 'file' ||
        !['image/png', 'image/jpeg'].includes(file.contentType)
      )
        throw new HttpError(400, 'invalid_file', '请仅上传一张 PNG 或 JPEG');
      const stale = () => new HttpError(409, 'stale_artwork', '物料已经变化，请刷新清单再处理');
      if (String(studio.spec.rev) !== form.fields.expectedRevision) throw stale();
      if (form.fields.printAction!==undefined) {
        reply.header('Cache-Control','private, no-store');
        const action=form.fields.printAction;
        const dual=dualOrder(form.fields);
        if(action!=='preview'&&action!=='save'&&action!=='press') throw new HttpError(400,'invalid_print_action','未知操作');
        const pid=project.projectId;
        const row=await rowOf(req,projectStore,pid);
        const {doc}=await visualOf(pid);
        const independent=form.fields.mode==='banner';
        const start=printContext(pid,row,doc,false,independent);
        if(String(start.spec.rev)!==form.fields.expectedRevision) throw stale();
        if(form.fields.mode==='banner' && (action==='save'||(action==='press'&&(!dual||form.fields.checked!=='yes'))))
          throw new HttpError(422,'banner_check','请核对独立排版后提交双阶段制版');
        if(action==='press'&&(!press||!['standard','banner'].includes(form.fields.mode??'')||!['0','3','5'].includes(form.fields.bleed??'')))
          throw new HttpError(422,'invalid_press','请在已启用的印刷服务中选择原底图及出血');
        if(action==='save' && (!/^[0-9a-f]{64}$/.test(form.fields.proofId??'') || form.fields.checked!=='yes'))
          throw new HttpError(409,'proof_required','请先预览并逐字核对成稿');
        const {meta,recipe,png,paper}=await renderPrint(pid,row,doc,form.fields.mode??'',file.data,upscale);
        const latest=await rowOf(req,projectStore,pid);
        if (printContext(pid,latest,(await visualOf(pid)).doc,false,independent).key!==recipe.contextKey) throw staleProof();
        if(action==='preview') return {...meta,pressAvailable:press?.online(),
          dualPress:press?.dualOnline()?dualOffer(start.material.id,start.placement,recipe):undefined,
          modelText:!independent && modelTextMode(),data:png.toString('base64'),vector:meta.mode==='ink'?recipe.svg:undefined};
        if(meta.proofId!==form.fields.proofId)throw staleProof();
        if(action==='press'&&press){
          const job=press.enqueue(req,latest,doc,recipe,paper??file.data,Number(form.fields.bleed),dual);
          return reply.code(202).send({...meta,job});
        }
        if(!ctx.savePrint)throw new HttpError(503,'asset_store_unavailable','素材存储未配置');
        const asset=await ctx.savePrint(req,row.materialId,studio.material.name,recipe,png);
        return {...meta,asset};
      }
      const result = await processArtwork(
        file.data,
        form.fields.mode ?? '',
        studio.material.id,
        sizeFromSpec(studio.material, studio.spec.size)
      );
      let draft: { mimeType: string; data: string } | null = null;
      let draftWarning: string | null = null;
      try {
        if (
          studio.spec.confirmed &&
          studio.spec.values.title &&
          result.mode === 'ink' &&
          studio.material.id === 'banner' &&
          result.placement.unit !== 'px' &&
          result.placement.w / result.placement.h >= 3 &&
          result.placement.w / result.placement.h <= 20
        ) {
          const { doc } = await visualOf(project.projectId);
          const svg = titleBanner(
            Buffer.from(result.data, 'base64').toString(),
            result.placement,
            studio.spec.values,
            doc?.spec
          );
          draft = { mimeType: 'image/svg+xml', data: Buffer.from(svg).toString('base64') };
        }
        // Optional, non-mutating proof. Do not compose when the aspect ratio needs adjustment.
        if (
          form.fields.layout === 'yes' &&
          result.mode === 'upscale' &&
          studio.spec.confirmed &&
          studio.material.id !== 'keyvisual' &&
          result.output.width * result.output.height <= 6000000 &&
          Math.abs(result.output.width / result.output.height / (result.placement.w / result.placement.h) - 1) < 0.01
        ) {
          const { doc } = await visualOf(project.projectId);
          const proof = composeMaterial({
            materialId: studio.material.id,
            values: studio.spec.values,
            baseImage: Buffer.from(result.data, 'base64'),
            visualSpec: doc?.spec ?? null,
          });
          if (proof.slotsRendered) draft = { mimeType: 'image/png', data: proof.png.toString('base64') };
        }
      } catch (error) {
        draftWarning =
          error instanceof HttpError
            ? error.message
            : '套版未完成，请检查服务器字体与排版配置。已保留处理后的素材。';
      }
      const latest = await current();
      if (!latest || latest.spec.rev !== studio.spec.rev || contentKey(latest.spec) !== contentKey(studio.spec))
        throw stale();
      reply.header('Cache-Control', 'private, no-store');
      return {
        ...result,
        draft,
        draftWarning,
        rowId: (req.params as { rowId: string }).rowId,
        revision: studio.spec.rev,
        projectId: project.projectId,
      };
    }
  );

  // 文字层倒置的最后一环：生成回来的底图（无字插画）在这里叠上精确文字。
  // 文字只认行里的 values——调用方传什么都不算数；合成配方（内容指纹）随行存档，
  // 之后行内容再改，指纹对不上就是「合成稿已过期」，界面可以据实提示。
  app.post('/api/projects/:id/studio/compose', { bodyLimit: 34 * 1024 * 1024 }, async (req, reply) => {
    const { project, projectStore } = await open(req, true);
    const type = req.headers['content-type'] ?? '';
    if (!type.startsWith('multipart/form-data') || !Buffer.isBuffer(req.body)) {
      throw new HttpError(400, 'invalid_multipart', '需要 multipart/form-data：file 底图 + materialRowId 字段');
    }
    let form;
    try {
      form = parseMultipart(req.body, type);
    } catch {
      throw new HttpError(400, 'invalid_multipart', 'multipart 解析失败');
    }
    const file = form.files[0];
    if (form.files.length !== 1 || file?.fieldName !== 'file') {
      throw new HttpError(400, 'missing_file', '需要单个 file 底图字段');
    }
    const rowId = (form.fields.materialRowId ?? '').trim();
    if (!rowId) throw new HttpError(400, 'missing_row', '需要 materialRowId 字段');
    const rows = await projectStore.listMaterials(project.projectId);
    const row = rows.find((r) => r.id === rowId);
    if (!row) throw new HttpError(404, 'material_not_found', '找不到该物料行');
    const studio = studioSpecOf(row);
    if (!studio) throw new HttpError(409, 'unsupported_material', '图像工作台还没有这种物料的规格，不能合成');
    if (form.fields.expectedRevision !== undefined &&
        (form.fields.expectedRevision !== String(studio.spec.rev) || row.assetId)) throw staleProof();
    const { doc } = await visualOf(project.projectId);
    // 底图文字残留反检（M3）：模型偶尔不听「不要画字」——残留会和我们的精确文字重影。
    // 这是建议性质检不是正确性闸门（文字正确性已由合成构造保证）：扫描结果如实记录+响应头告知，
    // 不拦合成。语言数据缺失时如实记 unavailable——不静默跳过。
    let baseScan: Record<string, unknown>;
    try {
      const scan = await scanTextResidue(file.data);
      baseScan = { ...scan, verdict: scan.words > 0 ? 'residue' : 'clean' };
    } catch (err) {
      if (err instanceof Error && err.message === 'ocr_data_missing') {
        baseScan = { unavailable: true, why: 'ocrdata 未下载（跑 scripts/fetch-ocrdata.mjs）' };
      } else {
        baseScan = { unavailable: true, why: '扫描失败：' + (err instanceof Error ? err.message : String(err)) };
      }
    }
    // 印刷级请求：dpi 字段存在即按成品物理尺寸×DPI出图——底图先超分，文字在最终分辨率一次光栅化。
    // dpi 缺省 = 原生分辨率合成（画布预览/打样够用的那张）。
    const dpiRaw = (form.fields.dpi ?? '').trim();
    const dpi = dpiRaw ? Number.parseInt(dpiRaw, 10) : null;
    const bleedMm = Number.parseFloat((form.fields.bleed ?? '').trim() || '0') || 0;
    let result;
    try {
      if (dpi) {
        const physical = sizeFromSpec(studio.material, studio.spec.size);
        if (physical.unit === 'px') throw new HttpError(422, 'not_print_material', '这种物料的尺寸是屏幕像素，没有印刷意义');
        result = await composePrint({
          materialId: studio.spec.materialId, values: studio.spec.values, baseImage: file.data,
          visualSpec: doc?.spec ?? null, size: { w: physical.w, h: physical.h, unit: physical.unit },
          dpi, bleedMm, upscale,
        });
      } else {
        result = composeMaterial({ materialId: studio.spec.materialId, values: studio.spec.values, baseImage: file.data, visualSpec: doc?.spec ?? null });
      }
    } catch (err) {
      // 字体文件缺失是部署事故不是用户错误——如实报 503，不出豆腐块骗人
      if (err instanceof Error && err.message.includes('字体文件缺失')) {
        throw new HttpError(503, 'fonts_missing', '文字合成服务缺少字体文件，请联系运维跑 fetch-fonts 脚本');
      }
      throw err;
    }
    // 一个文字槽位都没渲染出来（值全空且无固定文案）时，合成只会给底图平添无意义的衬底——
    // 如实告诉调用方「没东西可叠」（204），由它直接用原图。
    if (result.slotsRendered === 0) {
      void reply.status(204);
      return reply.send();
    }
    const composite = {
      at: now(), engine: 'resvg-1', contentKey: contentKey(studio.spec),
      width: result.width, height: result.height, svg: result.svg,
      baseScan,
      ...('dpi' in result ? { dpi: (result as { dpi?: number }).dpi, bleedMm: (result as { bleedMm?: number }).bleedMm } : {}),
    };
    await projectStore.patchMaterial(project.projectId, row.id, { specs: { ...row.specs, composite } }, row);
    noteTelemetry(req, { composed: studio.spec.materialId, slots: result.slotsRendered });
    reply.header('x-composite-width', String(result.width));
    reply.header('x-composite-height', String(result.height));
    if (typeof baseScan.words === 'number') {
      reply.header('x-base-text-residue', String(baseScan.words));
      if ((baseScan.words as number) > 0) reply.header('x-base-text-sample', encodeURIComponent(String(baseScan.sample ?? '')));
    }
    void reply.type('image/png');
    return reply.send(result.png);
  });
  return press;
}
