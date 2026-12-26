import { glyphsFor } from './glyphs.ts';
import { previewSet, createSet, redactReceipts } from './starter.ts';
import { longBannerEnabled } from './bannerSpec.ts';
import {paidPilot,paidSettings} from './paid.ts';
import { originalFrame } from './framing.ts';
import { measureFrame } from './measure.ts';
import { registerBundleRoute } from './bundle.ts';
import { redactResults, resultVisible } from './results.ts';
import { startQueue, submitBatch } from './batch.ts';
import { registerSampleRoute, type Delivery } from './sample.ts';
import { pressCapability, registerDeskPress, type Press } from './press.ts';
import { factChanges } from './factReview.ts';
import { jobs, submitGeneration, testResultPng } from './jobs.ts';
import { effectiveFinalIds } from './final.ts';
import { quoteCommands, generationView, expireChangedQuote, expireRepriced, quotes, verifiedApproval } from './quotes.ts';
import { printIssues, proofs, type PrintInput } from './proof.ts';
import { redactVisuals } from './visual.ts';
import { inputVersionOf, readDirections, regenerateDirections, resolveDirections, type ResolvedDirections } from './directiongen.ts';
import { studioSpecOf } from '../sheet.ts';
import type { WorkspaceStore } from '../../workspaces/store.ts';
import type { PlanningStore } from '../../planning/store.ts';
import { briefView } from './brief.ts';
import { createReadStream } from 'node:fs';
import { assetFileUrl } from '../../assets/routes.ts';
import { isAbsolute } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AssetStore } from '../../assets/store.ts';
import { config, FILES_DIR } from '../../config.ts';
import { HttpError } from '../../errors.ts';
import type { ProjectRecord, ProjectStore } from '../../projects/store.ts';
import type { StorageDriver } from '../../storage/index.ts';
import { hasScope } from '../../tenant/auth.ts';
import type { WorkspaceRole } from '../../workspaces/model.ts';
import type { StudioRouteCtx } from '../routes.ts';
import { actorOf } from '../../browser-proof.ts';
import { current, items, redactItems, type DeskItem, type Design } from './items.ts';
import { commands } from './commands.ts';
import { assertMigratedPilot, assertPrivateDesk, conflict, openDesk, tenantDeskKey } from './store.ts';
import type { DeskAccess, DeskAsset, DeskContext } from './types.ts';

interface Dependencies extends Pick<StudioRouteCtx, 'loadProject' | 'assertProjectWrite'> {
  press?: Press;
  requireProjectStore(): ProjectStore;
  roleInWorkspace(req: FastifyRequest, id: string): Promise<WorkspaceRole | null>;
  workspaceIdsOf(req: FastifyRequest): Promise<string[]>;
  workspaceStore?: WorkspaceStore;
  planningStore?: PlanningStore;
  assetStore?: AssetStore;
  storage: StorageDriver;
}

function facts(project: ProjectRecord) {
  const {projectId,name,school,theme,activityDate,location,audience,headcount,courses,brandColor,updatedAt} = project;
  return {projectId,name,school,theme,activityDate,location,audience,headcount,courses,brandColor,updatedAt};
}

export function registerDeskRoutes(app: FastifyInstance, ctx: Dependencies) {
  const path = process.env.YX_DESK_DB ?? '';
  const local = ['test', 'development'].includes(process.env.NODE_ENV ?? '');
  const tenant = process.env.YX_DESK_PILOT_TENANT ?? '';
  const instance = process.env.YX_DESK_PILOT_INSTANCE ?? '';
  const mode = process.env.YX_DESK_TENANT_MODE || 'off';
  const tenantKeys = mode === 'on' || mode === 'pilot';
  const key = process.env.YX_BROWSER_PROOF_KEY?.trim() ?? '';
  const production = process.env.NODE_ENV === 'production' && config.tenantAuth.mode === 'required' &&
    /^[a-f0-9]{64,128}$/.test(key);
  const pilot = production && /^t_[a-f0-9]{16}$/.test(tenant) && /^inst_[a-f0-9]{16}$/.test(instance);
  // The storage key changes before the rollout audience does. A missing migration must not open a blank pilot.
  if ((mode !== 'off' && !tenantKeys) || (mode === 'on' && (tenant || instance)) ||
      (mode === 'pilot' && !pilot) ||
      (tenantKeys && (!production || !isAbsolute(path) || process.env.YX_LOCAL_TRUST_BROWSER === '1' ||
        key === config.tenantAuth.secret || key === config.tenantAuth.previousSecret))) {
    throw new Error('YX_DESK_TENANT_MODE 需独立生产库和浏览器密钥，迁移试点须绑定原租户与实例');
  }
  const enabled = isAbsolute(path) && (local || pilot || mode === 'on');
  function boundPilot(req: FastifyRequest) {
    const claims = req.tenant;
    return pilot && !!claims && claims.sub === tenant && claims.inst === instance &&
      hasScope(claims, 'study:read') && hasScope(claims, 'study:write');
  }
  function allowed(req: FastifyRequest) {
    if (!enabled || local) return enabled;
    if (pilot) return boundPilot(req) && (!tenantKeys || actorOf(req) === 'user');
    const claims = req.tenant;
    if (!claims || !hasScope(claims,'study:read') || !hasScope(claims,'study:write')) return false;
    return /^t_[a-f0-9]{16}$/.test(claims.sub) && /^inst_[a-f0-9]{16}$/.test(claims.inst ?? '') &&
      actorOf(req) === 'user';
  }
  const unavailable = () => new HttpError(404,'desk_unavailable','物料设计台暂未开放');
  app.get('/api/studio/desk', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return local ? {enabled} : {enabled:allowed(req), hidden:!allowed(req)};
  });
  if (!enabled) return;
  if (tenantKeys) assertPrivateDesk(path, FILES_DIR);
  const settings = paidSettings(pilot);
  const migratedPaid = mode === 'pilot' && assertMigratedPilot(path, tenant);
  if (mode === 'pilot' && migratedPaid !== !!settings) {
    throw new Error('YX_DESK_TENANT_MODE 试点付费历史与运行配置不符');
  }
  const store = openDesk(path, tenantKeys, migratedPaid);
  if (local) startQueue(app,store,ctx);
  else app.addHook('onClose',async () => store.close());

  async function authorize(req: FastifyRequest, id: string, listing = false) {
    if (!allowed(req)) throw unavailable();
    const {project} = await ctx.loadProject(req, id);
    // A signed personal instance owns only its non-team tenant projects.
    if (!local && (project.workspaceId || project.userId || project.tenantId !== req.tenant?.sub ||
        (!listing && actorOf(req) !== 'user'))) throw unavailable();
    const role = !local && !listing ? 'owner' : req.tenant ? 'tenant' : project.workspaceId
      ? await ctx.roleInWorkspace(req, project.workspaceId)
      : req.user ? 'owner' : 'local';
    if (!role || project.status !== 'active' ||
        (!project.workspaceId && !req.tenant && project.userId !== (req.user?.id ?? null))) {
      throw new HttpError(404, 'project_not_found', '找不到项目');
    }
    if (req.tenant && !hasScope(req.tenant, 'study:read')) {
      throw new HttpError(403, 'tenant_scope_forbidden', '租户凭据的权限范围不足');
    }
    const access: DeskAccess = {
      actorId: req.tenant?.sub ?? req.user?.id ?? 'local',
      role, canWrite: role !== 'viewer' && (!req.tenant || hasScope(req.tenant, 'study:write')),
    };
    return { project, access, deskKey: tenantKeys ? tenantDeskKey(access.actorId, project.projectId) : project.projectId };
  }

  app.get('/api/studio/desk/projects', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    if (!allowed(req)) throw unavailable();
    if (config.auth.required && !req.user && !req.tenant) throw new HttpError(401, 'auth_required', '请先登录');
    const projectStore = ctx.requireProjectStore();
    const workspaceIds = await ctx.workspaceIdsOf(req);
    const projects = [];
    for (let offset = 0; ; offset += 100) {
      const page = await projectStore.listProjects({
        status: 'active', tenantId: req.tenant?.sub, userId: req.user?.id, workspaceIds, limit: 100, offset,
      });
      for (const item of page.projects) {
        try {
          const {project, deskKey} = await authorize(req, item.projectId, true);
          projects.push({...facts(project), deskUpdatedAt: store.updatedAt(deskKey)});
        } catch (err) {
          if (!(err instanceof HttpError && err.status === 404)) throw err;
        }
      }
      if (offset + 100 >= page.total) break;
    }
    return { projects };
  });

  const url = '/api/projects/:id/studio/desk';
  async function images(req: FastifyRequest, projectId: string) {
    if (!ctx.assetStore) return [];
    const tenantId = req.tenant?.sub ?? null;
    const rows = await ctx.assetStore.list(req.user?.id ?? null, {
      tenantId, projectId, workspaceIds: await ctx.workspaceIdsOf(req), trashed: false,
    });
    return rows.filter(a => a.projectId === projectId && (a.tenantId ?? null) === tenantId &&
      !a.trashedAt && /^a_[0-9a-f-]+$/.test(a.id) && ['image/png', 'image/jpeg'].includes(a.contentType));
  }

  function deskAssets(rows:Awaited<ReturnType<typeof images>>, projectId:string):DeskAsset[] {
    return rows.map(a=>({
      id: a.id, filename: a.filename, width: a.width, height: a.height,
      ownerId: a.tenantId ?? a.ownerUserId ?? a.workspaceId ?? 'local',
      version: a.updatedAt,
      // 只提供素材登记类别，不向设计台透传任意标签或备注。
      source: ['studio-background','studio-candidate','studio-print','agent','upload'].includes(a.source ?? '')
        ? a.source : 'other',
      url: '/study/api/projects/' + encodeURIComponent(projectId) + '/studio/desk/assets/' + a.id +
        '?version=' + encodeURIComponent(a.updatedAt),
    }));
  }


  const pilotKey = (id:string) => tenantKeys ? tenantDeskKey(tenant,id) : id;
  const loadPaid:Parameters<typeof paidPilot>[3]=async id=>{
    const project=await ctx.requireProjectStore().getProject(id);
    if(!project||project.userId||project.workspaceId||project.tenantId!==tenant||project.status!=='active')throw unavailable();
    const rows=(await ctx.assetStore?.list(null,{tenantId:tenant,projectId:id,workspaceIds:[],trashed:false})??[])
      .filter(a=>a.projectId===id&&a.tenantId===tenant&&!a.trashedAt&&/^a_[0-9a-f-]+$/.test(a.id)&&['image/png','image/jpeg'].includes(a.contentType));
    const assets=deskAssets(rows,id);
    const planning=await ctx.planningStore?.get(id);
    const sheetRows=await ctx.requireProjectStore().listMaterials(id);
    const {revision,state}=store.load(pilotKey(id));
    return {revision,ctx:{project,assets,state,sheetRows,brief:briefView(project,planning,state,null),directions:[],
      access:{role:'owner',actorId:tenant,canWrite:true},now:Date.now(),
      asset(id,version){const a=assets.find(a=>a.id===id&&a.version===version);if(!a)throw unavailable();return a}},
      file(id,version){
        const row=rows.find(a=>a.id===id&&a.updatedAt===version);
        const path=row&&ctx.storage.localPath(assetFileUrl(row).slice('/api/files/'.length));
        if(!path)throw unavailable();
        return path;
      }};
  };
  const paid=paidPilot(app,store,boundPilot,loadPaid,settings,pilotKey);
  const delivery:Delivery = async req=>{
    const {id} = req.params as {id:string};
    const {revision,actorId} = (req.body ?? {}) as Record<string,unknown>;
    const {project,access,deskKey} = await authorize(req,id);
    if (actorOf(req)!=='user' || access.role!=='owner' || actorId!==access.actorId) {
      throw new HttpError(403,'download_forbidden','仅项目所有者可下载，请核对账号和权限');
    }
    const planning = await ctx.planningStore?.get(id);
    const team = project.workspaceId ? await ctx.workspaceStore?.getWorkspace(project.workspaceId) : null;
    const rows = await images(req,id);
    const assets = deskAssets(rows,id);
    const snapshot = store.load(deskKey);
    if (snapshot.revision!==revision) conflict();
    const brief = briefView(project,planning,snapshot.state,team);
    return {
      ctx:{project,access,assets,state:snapshot.state,brief,directions:[],sheetRows:[],now:Date.now(),
        asset(assetId,version) {
          const asset = assets.find(a=>a.id===assetId && a.version===version);
          if (!asset) throw new HttpError(409,'asset_unavailable','项目图片授权已失效');
          return asset;
        }},
      printSource(ref) {
        const row = rows.find(a=>a.id===ref.id && a.updatedAt===ref.version);
        return !!row && row.materialId!=='keyvisual' && ['upload','studio-background','studio-candidate'].includes(row.source ?? 'upload');
      },
      file(ref) {
        const row = rows.find(a=>a.id===ref.id && a.updatedAt===ref.version);
        const path = row && ctx.storage.localPath(assetFileUrl(row).slice('/api/files/'.length));
        if (!path) throw new HttpError(409,'asset_unavailable','项目图片授权已失效');
        return path;
      },
    };
  };
  registerSampleRoute(app,url,delivery);
  registerBundleRoute(app,url,delivery);
  registerDeskPress(app,url,delivery,ctx.press);

  // 原文件地址只按租户隔离。设计台缩略图和旧链接每次还要检查当前项目、素材权限及版本。
  app.get(url + '/assets/:assetId', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const {id, assetId} = req.params as {id:string; assetId:string};
    await authorize(req, id);
    const {version} = req.query as {version?:string};
    const asset = (await images(req, id)).find(a => a.id === assetId && a.updatedAt === version);
    const file = asset && ctx.storage.localPath(assetFileUrl(asset).slice('/api/files/'.length));
    if (!asset || !file) throw new HttpError(404, 'asset_not_found', '找不到此版本的项目素材');
    return reply.header('X-Content-Type-Options', 'nosniff').type(asset.contentType).send(createReadStream(file));
  });

  app.get(url + '/results/:resultId', async (req,reply) => {
    reply.header('Cache-Control','private, no-store');
    const {id,resultId}=req.params as {id:string; resultId:string};
    const {access}=await authorize(req,id);
    if(!local){
      if(!paid)throw unavailable();
      const snapshot=await loadPaid(id);
      const file=paid.result(id,resultId,snapshot);
      if(!file)throw unavailable();
      return reply.header('X-Content-Type-Options','nosniff').type(file.type).send(file.bytes);
    }
    const {state}=store.load(id);
    const job=jobs(state).find(job=>job.status==='succeeded' && job.results.includes(resultId));
    if (!job || !resultVisible({state,access,assets:deskAssets(await images(req,id),id)},job)) {
      throw new HttpError(404,'result_not_found','找不到此测试结果');
    }
    reply.header('X-Content-Type-Options','nosniff');
    if (quotes(state).find(q=>q.id===job.quoteId)?.mode==='text') {
      // 与测试色卡一样使用隔离样本，不读取对话、名单或稿件正文。
      return reply.type('text/plain; charset=utf-8').send('模拟文案建议 · 把课堂搬到自然里，带着问题去探索。');
    }
    return reply.type('image/png').send(testResultPng(resultId));
  });

  app.route({
    method: ['GET', 'POST'], url,
    async handler(req, reply) {
      reply.header('Cache-Control', 'private, no-store');
      const {project, access, deskKey} = await authorize(req, (req.params as {id:string}).id);
      const {projectId} = project;
      const write = req.method === 'POST';
      if (write) {
        await ctx.assertProjectWrite(req, project);
        if (actorOf(req) !== 'user') throw new HttpError(403, 'user_only', '请在设计台中操作');
      }
      const rows = await images(req,projectId);
      const assets = deskAssets(rows,projectId);
      const team = project.workspaceId && !req.tenant ? await ctx.workspaceStore?.getWorkspace(project.workspaceId) : null;
      const planning = await ctx.planningStore?.get(projectId);
      const originals = await ctx.requireProjectStore().listMaterials(projectId);
      const sheetRows = originals
        .map(row => {
          const {id, materialId, quantity} = row;
          const spec = studioSpecOf(row)?.spec;
          const size = spec?.size;
          const custom = size && 'custom' in size ? size.custom : undefined;
          return {id, materialId, quantity, proposed: spec?.addedBy === 'agent' && !spec.confirmed,
            rev:spec?.rev, sizeIndex:size && 'index' in size ? size.index : undefined,
            customSize:custom && {w:custom.w,h:custom.h,unit:custom.unit}};
        });
      const details = { pressCapability:pressCapability(ctx.press), projectId, project: facts(project), access, assets, sheetRows, longBanner:longBannerEnabled() || undefined };
      const {revision, command, payload} = (req.body ?? {}) as Record<string, unknown>;
      if (!local && write && typeof command==='string' && (Object.hasOwn(quoteCommands,command) ||
          ['submitGeneration','submitBatch','cancelBatchJob','reconcileGeneration','adoptGeneration'].includes(command))) {
        throw new HttpError(403,'generation_disabled','请使用原图像工作台生成图片');
      }
      let measured:DeskContext['measured'];
      if (write && (command==='saveDraft' || command==='copyDraft') && access.canWrite) {
        const request=payload as {itemId?:string;design?:Design}|null;
        const design=request?.design, ref=design?.background;
        if (ref) {
          const basis=store.load(deskKey);
          if (basis.revision!==revision) conflict();
          const item=items(basis.state).find(i=>i.id===request?.itemId && !i.removedAt);
          const index=assets.findIndex(a=>a.id===ref.id && a.ownerId===ref.ownerId && a.version===ref.version);
          const row=rows[index];
          if (row && item && (item.materialId==='banner' || (item.materialId==='handbook' && !design.pictureText && design.fit!=='cover')) && !originalFrame(item,design)) {
            const file=ctx.storage.localPath(assetFileUrl(row).slice('/api/files/'.length));
            if (file) {
              measured=await measureFrame(file).catch(()=>undefined);
              // 解码大图期间可能撤权或换版。只认重新授权后仍可见的同一素材。
              const live=await authorize(req,projectId);
              await ctx.assertProjectWrite(req,live.project);
              if (!live.access.canWrite || live.access.actorId!==access.actorId ||
                !(await images(req,projectId)).some(a=>a.id===row.id && a.updatedAt===row.updatedAt)) conflict();
            }
          }
        }
      }
      const submit = write && (command==='submitGeneration' || command==='submitBatch');
      // 异步核对绑定批准编号，事务内重读同一编号；重放在复核前直接返回已建任务。
      const verifiedQuoteId = submit ? await verifiedApproval(project,ctx.workspaceStore,store.load(deskKey).state) : undefined;
      // 形状校验不依赖任何快照状态，先于方向解析拒绝畸形命令——它们不该为缓存未命中付出生成延迟。
      // 重新生成有内联校验、试点付费命令由独立分支校验分发，两者不在此拦截；其余写命令在这里挡住，
      // 修订号冲突仍在快照读出后核对，语义不变。
      const paidHandled = write && !!paid && typeof command==='string' && ['paidQuote','paidConfirm','paidCancel'].includes(command);
      const shapeChecked = write && command!=='regenerateDirections' && !paidHandled;
      const starting = write && (command==='previewSet' || command==='createSet');
      const recovery = !write && (req.query as {recovery?:string}).recovery==='1';
      const knownCommand = starting || typeof command === 'string' && Object.hasOwn(commands, command);
      if (shapeChecked && ((!knownCommand && !submit && command!=='checkPrint') ||
          typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 ||
          !payload || typeof payload !== 'object' || Array.isArray(payload))) {
        throw new HttpError(400, 'invalid_command', '请检查操作名称、项目版本和参数');
      }
      // 方向卡按命令前的简报惰性解析：确认命令核对的就是客户端预览的这份，缓存在版本链之外，
      // 缓存键是租户域 deskKey，跨租户绝不共享方向。
      // 任何返回路径（含付费命令）都先解析，视图才能同包返回方向与元信息。
      let pricing=store.load(deskKey);
      if (!starting && !recovery && local && expireRepriced(pricing.state)) {
        store.save(deskKey,pricing,Date.now());
        // 过期重价会推进版本号：重新读取，否则客户端按过期版本号的重生成会被误放行。
        pricing=store.load(deskKey);
      }
      const preBrief = briefView(project, planning, pricing.state, team);
      if (write && command==='regenerateDirections') {
        if (!payload || typeof payload!=='object' || Array.isArray(payload) || typeof revision!=='number' ||
            !Number.isSafeInteger(revision) || revision < 0) {
          throw new HttpError(400,'invalid_command','请检查操作名称、项目版本和参数');
        }
        if (revision!==pricing.revision) conflict();
        if (!access.canWrite) throw new HttpError(403,'write_forbidden','没有修改权限，无法重新生成方向');
        const regenerated: ResolvedDirections = await regenerateDirections(store,deskKey,preBrief);
        return respond(regenerated,true);
      }
      const resolved = starting || recovery ? readDirections(store,deskKey,preBrief) : await resolveDirections(store,deskKey,preBrief);
      if(write&&paid&&typeof command==='string'&&['paidQuote','paidConfirm','paidCancel'].includes(command)){
        const loaded=await loadPaid(projectId);
        if(loaded.revision!==revision||!payload||typeof payload!=='object'||Array.isArray(payload))conflict();
        await paid.action(loaded,command,payload as Record<string,unknown>);
        return respond(resolved,true);
      }
      return submit || command==='createSet' ? store.transaction(()=>respond(resolved)) : respond(resolved);

      function respond(resolved: ResolvedDirections, readOnly=false) {
        const snapshot = store.load(deskKey);
        const brief = () => briefView(project, planning, snapshot.state, team);
        const view = (preview:DeskItem[]=[]) => {
          const facts = brief();
          const source = {brief:facts,state:snapshot.state,assets};
          // 简报变了只标记 stale，不自动刷新方向卡；stale 对照响应时刻的简报字段值指纹，
          // 手改简报不改变 brief.version，但改变生成读取的输入。
          const directionsMeta = {stale:resolved.inputVersion!==inputVersionOf(facts), source:resolved.source,
            briefVersion:resolved.briefVersion, generatedAt:resolved.generatedAt, sparse:resolved.sparse, sceneType:resolved.sceneType,
            fingerprint:resolved.fingerprint};
          const glyphs=glyphsFor([...items(snapshot.state),...preview].filter(i=>!i.removedAt && !current(i).blocked)
            .map(item=>({item,design:current(item).design})),false)
          return {glyphs,paid:paid?.view({ctx:{...context,sheetRows:originals}}),generation:generationView({state:snapshot.state,access}),brief: facts,
            directions: resolved.directions, directionsMeta,
            factChanges:factChanges(source), proofs:proofs(source), effectiveFinalIds:effectiveFinalIds(source)};
        };
        const now = Date.now();
        const context: DeskContext = {
          brief: brief(),
          directions: resolved.directions,
          directionsFingerprint: resolved.fingerprint,
          state: snapshot.state, project, access, assets, sheetRows, now, verifiedQuoteId, measured,
          asset(id, version) {
            const item = assets.find(a => a.id === id && a.version === version);
            if (!item) throw new HttpError(404, 'asset_not_found', '找不到此版本的项目素材');
            return item;
          },
        };
        const preview = write && command==='previewSet';
        if (!write||readOnly||preview) {
          if (preview && revision!==snapshot.revision) conflict();
          const extra = preview ? {previewSet:previewSet(context,payload as Record<string,unknown>,snapshot.revision)} : {};
          if (local && !recovery) expireChangedQuote(context);
          redactReceipts(snapshot.state,access.actorId);
          redactResults(context);
          redactItems(snapshot.state, assets);
          redactVisuals(snapshot.state, assets);
          return { ...details, ...snapshot, ...view(extra.previewSet?.items), ...extra };
        }

        // 形状校验已在方向解析前完成，这里只剩依赖快照的核对与分发。
        const handler = typeof command === 'string' && Object.hasOwn(commands, command) ? commands[command] : undefined;
        if (!submit && !starting && revision !== snapshot.revision) conflict();
        if (command==='checkPrint') {
          const {itemId,version,print} = payload as {itemId:string;version:number;print:PrintInput};
          const item = items(snapshot.state).find(i=>i.id===itemId && !i.removedAt);
          if (!item || !version || current(item).version!==version) conflict();
          if (!print || typeof print!=='object') throw new HttpError(400,'invalid_print','请填写制版参数');
          return {issues:printIssues(item,print)};
        }
        const input = payload as Record<string, unknown>;
        let changed = true;
        if (submit) changed = (command==='submitBatch' ? submitBatch : submitGeneration)(context,input,revision===snapshot.revision);
        else if (command==='createSet') changed = createSet(context,input,snapshot.revision,revision);
        else handler!(context,input);
        if (local) expireChangedQuote({...context, brief:brief()});
        const saved = changed ? store.save(deskKey, snapshot, now) : snapshot;
        redactReceipts(saved.state,access.actorId);
        redactResults({...context,state:saved.state,brief:brief()});
        redactItems(saved.state, assets);
        redactVisuals(saved.state, assets);
        return { ...details, ...saved, ...view() };
      }
    },
  });
}
