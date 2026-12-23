import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, normalize } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config, DATA_DIR, FILES_DIR } from '../config.ts';
import { negotiateImageFile } from '../image-opt.ts';
import { HttpError } from '../errors.ts';
import type { StorageDriver } from '../storage/index.ts';
import { jpegDimensions, isJpeg, pngDimensions } from '../media.ts';
import { parseMultipart } from '../multipart.ts';
import type { Asset, AssetStore, Folder, Scope } from './store.ts';
import { can, type WorkspaceRole } from '../workspaces/model.ts';
import type { WorkspaceStore } from '../workspaces/store.ts';
import { anonKeyOf } from '../anon.ts';

export interface AssetRouteCtx {
  assetStore?: AssetStore;
  workspaceStore?: WorkspaceStore;
  storage: StorageDriver;
  scopeToUser: (req: FastifyRequest) => Scope;
  /** 已验签的 tenantId；null = 非租户请求。 */
  tenantIdOf: (req: FastifyRequest) => string | null;
}

const fileLimit = 32 * 1024 * 1024;
function invalid(field: string): never {
  throw new HttpError(400, 'invalid_field', `无效字段 ${field}`);
}
function text(value: unknown, field: string, limit = 255) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit || /[\x00-\x1f]/.test(value))
    invalid(field);
  return value.trim();
}
function folderRef(value: unknown, field: string) {
  return value === null || value === '' ? null : text(value, field);
}
function tags(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((t) => typeof t !== 'string')) invalid('tags');
  return [...new Set(value.filter((t) => t.trim()).map((t) => text(t, 'tags').toLowerCase()))];
}
function body(req: FastifyRequest, allowed: string[]) {
  const obj = req.body;
  if (
    !obj ||
    typeof obj !== 'object' ||
    Array.isArray(obj) ||
    !Object.keys(obj).length ||
    Object.keys(obj).some((k) => !allowed.includes(k))
  )
    invalid('body');
  return obj as Record<string, unknown>;
}
const EXT_OF: Record<Asset['contentType'], string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};
function key(a: Asset) {
  // 租户素材写到 tenants/<tenantId>/assets/；legacy 素材保持旧前缀。
  const dir = a.tenantId ? `tenants/${a.tenantId}/assets` : 'uploads-assets';
  return `${dir}/${a.id}.${EXT_OF[a.contentType] ?? 'bin'}`;
}
/** 素材文件的下载地址（/api/files/* 自己做租户隔离）。主视觉等跨模块的引用也走这里。 */
export function assetFileUrl(a: Asset): string {
  return `/api/files/${key(a)}`;
}
function assetView(a: Asset) {
  const { printRecipe: _recipe, ...visible } = a;
  return {
    ...visible,
    mediaKind: a.mediaKind ?? (a.contentType.startsWith('image/') ? 'image' : 'document'),
    url: assetFileUrl(a),
  };
}
function id(req: FastifyRequest) {
  return (req.params as { id: string }).id;
}

async function persistAsset(store:AssetStore, asset:Asset, bytes:Buffer) {
      const path = join(FILES_DIR, key(asset));
      await mkdir(dirname(path), { recursive: true });
      try {
        await writeFile(path, bytes, { flag: 'wx' });
        await store.create(asset);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') await rm(path, { force: true });
        throw err;
      }
}

export async function savePrintAsset(req: FastifyRequest, store:AssetStore|undefined, tenantId:string|null,
  materialId:string, name:string, recipe:NonNullable<Asset['printRecipe']>, png:Buffer) {
  if(!store)throw new HttpError(503,'asset_store_unavailable','素材存储未配置');
  if(config.auth.required&&!req.user&&!tenantId)throw new HttpError(401,'auth_required','请先登录');
  const now=new Date().toISOString();
  const asset:Asset={
    id:'a_'+randomUUID(),kind:'upload',source:'studio-print',filename:name.replaceAll('/','-').slice(0,90)+'-'+recipe.label+'.png',
    contentType:'image/png',mediaKind:'image',width:recipe.width,height:recipe.height,size:png.length,
    projectId:recipe.projectId,materialRowId:recipe.rowId,materialId,printRecipe:recipe,
    tags:[name,recipe.label],folderId:null,workspaceId:null,ownerUserId:req.user?.id??null,
    tenantId,anonKey:req.user?null:anonKeyOf(req),createdAt:now,updatedAt:now,trashedAt:null,
  };
  await persistAsset(store,asset,png);
  return {id:asset.id,url:assetFileUrl(asset)};
}

/** 印刷 PDF 的素材 id 由任务 id 决定：同一任务无论被观察到多少次，归档出的都是同一个素材。 */
export function pressAssetId(jobId: string): string {
  const hex = createHash('sha256').update('yx-press-pdf:' + jobId).digest('hex');
  return 'a_' + hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20, 32);
}

/**
 * 把制版完成的印刷 PDF 归档进素材库。离线工人没有平台凭据，这一步只能由数据服务器
 * 在物主本人的请求上下文里做（任务按物主哈希隔离，能观察到任务的就是物主）。
 * 素材 id 确定性派生 + 文件 wx 创建容忍 EEXIST + store 按 id 覆盖，并发/重入收敛到同一份。
 */
export async function savePressPdfAsset(req: FastifyRequest, store:AssetStore|undefined, tenantId:string|null,
  meta:{jobId:string;projectId:string;rowId:string;materialId:string;name:string;bleed:number;pageScale:number},
  pdf:Buffer) {
  if(!store)throw new HttpError(503,'asset_store_unavailable','素材存储未配置');
  if(config.auth.required&&!req.user&&!tenantId)throw new HttpError(401,'auth_required','请先登录');
  const now=new Date().toISOString();
  const asset:Asset={
    id:pressAssetId(meta.jobId),kind:'upload',source:'studio-press',
    filename:meta.name.replaceAll('/','-').slice(0,80)+'-印刷PDF-出血'+meta.bleed+'mm'+(meta.pageScale===10?'-1比10':'')+'.pdf',
    contentType:'application/pdf',mediaKind:'document',width:0,height:0,size:pdf.length,
    projectId:meta.projectId,materialRowId:meta.rowId,materialId:meta.materialId,
    tags:[meta.name,'印刷PDF'],folderId:null,workspaceId:null,ownerUserId:req.user?.id??null,
    tenantId,anonKey:req.user?null:anonKeyOf(req),createdAt:now,updatedAt:now,trashedAt:null,
  };
  const path=join(FILES_DIR,key(asset));
  await mkdir(dirname(path),{recursive:true});
  try{
    await writeFile(path,pdf,{flag:'wx'});
  }catch(err){
    if((err as NodeJS.ErrnoException).code!=='EEXIST')throw err;
    // 同一任务的重复归档：文件内容相同，已存在即完成。
  }
  await store.create(asset);
  return {id:asset.id,url:assetFileUrl(asset)};
}

export function registerAssetRoutes(app: FastifyInstance, ctx: AssetRouteCtx): void {
  const workspaceIdsOf = async (req: FastifyRequest): Promise<string[]> => {
    if (!ctx.workspaceStore || !req.user) return [];
    const memberships = await ctx.workspaceStore.listActiveForUser(req.user.id);
    return memberships.map((m) => m.workspace.id);
  };
  const roleIn = async (req: FastifyRequest, workspaceId: string): Promise<WorkspaceRole | null> => {
    if (!ctx.workspaceStore || !req.user) return null;
    const member = await ctx.workspaceStore.getMember(workspaceId, req.user.id);
    return member?.status === 'active' ? member.role : null;
  };
  async function access(req: FastifyRequest) {
    const tenantId = ctx.tenantIdOf(req);
    if (config.auth.required && !req.user && !tenantId) throw new HttpError(401, 'auth_required', '请先登录');
    if (!ctx.assetStore) throw new HttpError(503, 'asset_store_unavailable', '素材存储未配置');
    return {
      store: ctx.assetStore,
      scope: ctx.scopeToUser(req),
      workspaceIds: await workspaceIdsOf(req),
      tenantId,
    };
  }
  /** Team assets are editable by editor+ only; personal assets by their owner. */
  const assertMutable = async (req: FastifyRequest, asset: Asset) => {
    // 租户凭据已通过 tenantId 匹配（store.read 已校验），租户内不再叠加 legacy 角色。
    if (ctx.tenantIdOf(req)) return;
    if (!asset.workspaceId) {
      if (ctx.scopeToUser(req) !== undefined && asset.ownerUserId !== req.user?.id) {
        throw new HttpError(404, 'asset_not_found', '找不到素材');
      }
      return;
    }
    const role = await roleIn(req, asset.workspaceId);
    if (!role) throw new HttpError(404, 'asset_not_found', '找不到素材');
    if (!can(role, 'write')) throw new HttpError(403, 'role_not_permitted', '只读成员不能修改团队素材');
  };
  // The existing wildcard serves normalized paths under FILES_DIR. Apply the same normalization
  // before dispatch, so alternate spellings of a private asset never fall through to public serving.
  app.addHook('preHandler', async (req, reply) => {
    if (req.routeOptions.url !== '/api/files/*') return;
    const wildcard = (req.params as Record<string, string>)['*'] ?? '';
    const rel = normalize(decodeURIComponent(wildcard))
      .replace(/^(\.\.[/\\])+/, '')
      .replace(/^\/+/, '');
    const first = rel.split('/')[0]?.toLowerCase();
    // tenants/<id>/uploads 是普通上传，交给通用 /api/files 路由；这里只管素材文件。
    if (first !== 'uploads-assets' && first !== 'tenants') return;
    if (first === 'tenants' && !/^tenants\/[^/]+\/assets\//.test(rel)) return;
    const { store, scope, workspaceIds, tenantId } = await access(req);
    const tenantMatch = /^tenants\/([^/]+)\/assets\/(a_[0-9a-f-]+)\.(png|jpg|pdf|docx)$/.exec(rel);
    const legacyMatch = tenantMatch ? null : /^uploads-assets\/(a_[0-9a-f-]+)\.(png|jpg|pdf|docx)$/.exec(rel);
    if (!tenantMatch && !legacyMatch) throw new HttpError(404, 'asset_not_found', '找不到素材');
    const tenantSegment = tenantMatch ? tenantMatch[1]! : null;
    const assetId = tenantMatch ? tenantMatch[2]! : legacyMatch![1]!;
    if (tenantSegment && (!tenantId || tenantSegment !== tenantId)) {
      throw new HttpError(404, 'asset_not_found', '找不到素材');
    }
    const asset = await store.read(assetId, scope, workspaceIds, tenantId);
    if (asset.trashedAt || rel !== key(asset)) throw new HttpError(404, 'asset_not_found', '找不到素材');
    const absPath = join(FILES_DIR, rel);
    const srcStat = statSync(absPath);
    const opt = await negotiateImageFile({
      srcPath: absPath,
      srcSize: srcStat.size,
      srcMtimeMs: srcStat.mtimeMs,
      defaultMime: asset.contentType,
      acceptHeader: req.headers.accept,
      query: req.query as Record<string, unknown> | undefined,
      cacheDir: join(DATA_DIR, '.webp-cache'),
    });
    const outStat = opt.path === absPath ? srcStat : statSync(opt.path);
    const etag = `"a-${outStat.size.toString(36)}-${Math.round(outStat.mtimeMs).toString(36)}"`;
    const cacheControl = 'private, max-age=604800, immutable';
    if (req.headers['if-none-match'] === etag) {
      return reply
        .status(304)
        .header('etag', etag)
        .header('vary', 'Accept')
        .header('cache-control', cacheControl)
        .send();
    }
    return reply
      .header('content-type', opt.mime)
      .header('content-length', outStat.size)
      .header('etag', etag)
      .header('vary', 'Accept')
      .header('cache-control', cacheControl)
      .send(createReadStream(opt.path));
  });
  app.post(
    '/api/assets/upload',
    {
      bodyLimit: fileLimit + 64 * 1024,
      errorHandler(err, req, reply) {
        if ((err as { statusCode?: number }).statusCode === 413)
          return reply
            .code(413)
            .send({ error: 'file_too_large', message: '上传请求超出 32 MiB 文件及表单开销限制' });
        throw err;
      },
    },
    async (req, reply) => {
      const { store, scope, tenantId } = await access(req);
      const type = req.headers['content-type'] ?? '';
      if (!type.startsWith('multipart/form-data') || !Buffer.isBuffer(req.body)) invalid('multipart');
      let form;
      try {
        form = parseMultipart(req.body, type);
      } catch {
        invalid('multipart');
      }
      const file = form.files[0];
      if (form.files.length !== 1 || file?.fieldName !== 'file')
        throw new HttpError(400, 'missing_file', '需要单个 file 图片字段');
      if (file.data.length > fileLimit) throw new HttpError(413, 'file_too_large', '文件上限为 32 MiB');
      const declared = (file.contentType === 'image/jpg' ? 'image/jpeg' : file.contentType) as Asset['contentType'];
      const png =
        declared === 'image/png' &&
        file.data.length >= 33 &&
        file.data.readUInt32BE(8) === 13 &&
        file.data.toString('latin1', 12, 16) === 'IHDR';
      const jpeg = declared === 'image/jpeg' && isJpeg(file.data);
      // 文档登记：PDF 认 %PDF- 头；DOCX 是 ZIP 容器，认 PK 签名。
      const pdf = declared === 'application/pdf' && file.data.toString('latin1', 0, 5) === '%PDF-';
      const docx =
        declared === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' &&
        file.data.length >= 4 &&
        file.data.toString('latin1', 0, 2) === 'PK';
      const dims = png
        ? pngDimensions(file.data)
        : jpeg
          ? jpegDimensions(file.data)
          : pdf || docx
            ? { width: 0, height: 0 }
            : null;
      if (!dims)
        throw new HttpError(415, 'unsupported_file', '文件内容必须与声明的 PNG / JPEG / PDF / DOCX 类型一致');
      let rawTags: unknown = [];
      if (form.fields.tags) {
        if (form.fields.tags.trimStart().startsWith('[')) {
          try {
            rawTags = JSON.parse(form.fields.tags);
          } catch {
            invalid('tags');
          }
        } else rawTags = form.fields.tags.split(',');
      }
      const decodedFilename = new TextDecoder('utf-8', { fatal: true });
      let filename = file.filename;
      try {
        filename = decodedFilename.decode(Buffer.from(filename, 'latin1'));
      } catch {
        /* legacy Latin-1 filenames */
      }
      const projectId = form.fields.projectId?.trim() ? text(form.fields.projectId, 'projectId') : null;
      if (projectId !== null && !/^p_[0-9a-zA-Z]+$/.test(projectId)) invalid('projectId');
      const materialRowId = form.fields.materialRowId?.trim() ? text(form.fields.materialRowId, 'materialRowId') : null;
      if (materialRowId !== null && !/^pm_[0-9a-zA-Z]+$/.test(materialRowId)) invalid('materialRowId');
      const materialId = form.fields.materialId?.trim() ? text(form.fields.materialId, 'materialId').slice(0, 60) : null;
      const attachmentId = form.fields.attachmentId?.trim() ? text(form.fields.attachmentId, 'attachmentId', 200) : null;
      const now = new Date().toISOString();
      const asset: Asset = {
        id: `a_${randomUUID()}`,
        kind: 'upload',
        filename: text(form.fields.filename ?? basename(filename.replaceAll('\\', '/')), 'filename'),
        contentType: png
          ? 'image/png'
          : jpeg
            ? 'image/jpeg'
            : pdf
              ? 'application/pdf'
              : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        mediaKind: png || jpeg ? 'image' : 'document',
        size: file.data.length,
        ...dims,
        tags: tags(rawTags),
        folderId: folderRef(form.fields.folderId ?? null, 'folderId'),
        projectId,
        materialId,
        materialRowId,
        attachmentId,
        source: form.fields.source?.trim() ? text(form.fields.source, 'source', 40) : 'upload',
        // Record the uploader when a session exists, even in dev mode; isolation itself
        // still follows scopeToUser (shared when auth is optional), same as projects.
        ownerUserId: req.user?.id ?? scope ?? null,
        tenantId: tenantId ?? null,
        // New uploads start personal; sharing to a team is an explicit action.
        workspaceId: null,
        anonKey: req.user ? null : anonKeyOf(req),
        createdAt: now,
        updatedAt: now,
        trashedAt: null,
      };
      await persistAsset(store, asset, file.data);
      return reply.code(201).send({ asset: assetView(asset) });
    },
  );
  // Only trusted, fully outlined banner masters can be downloaded. Uploaded SVG is never served.
  app.get('/api/assets/:id/print-source',async(req,reply)=>{
    const {store,scope,workspaceIds,tenantId}=await access(req);
    const asset=await store.read(id(req),scope,workspaceIds,tenantId);
    const rec=asset.printRecipe;
    if(asset.trashedAt || !rec || rec.mode!=='ink' || rec.projectId!==asset.projectId || rec.rowId!==asset.materialRowId)
      throw new HttpError(404,'no_print_source','这份素材没有可下载的矢量条幅');
    return reply.header('Content-Disposition','attachment; filename="banner-'+asset.id+'.svg"')
      .header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff')
      .type('application/octet-stream').send(Buffer.from(rec.svg));
  });
  app.get('/api/assets', async (req) => {
    const { store, scope, workspaceIds, tenantId } = await access(req);
    const q = req.query as Record<string, unknown>;
    if (q.trashed !== undefined && q.trashed !== 'false' && q.trashed !== 'true') invalid('trashed');
    let workspaceId: string | undefined;
    if (q.workspaceId !== undefined && q.workspaceId !== '' && !tenantId) {
      workspaceId = text(q.workspaceId, 'workspaceId');
      // Filtering by a space you do not belong to must not confirm it exists.
      if (!workspaceIds.includes(workspaceId)) {
        throw new HttpError(404, 'workspace_not_found', '找不到该工作空间');
      }
    }
    let projectId: string | undefined;
    if (q.projectId !== undefined && q.projectId !== '') {
      projectId = text(q.projectId, 'projectId');
      if (!/^p_[0-9a-zA-Z]+$/.test(projectId)) invalid('projectId');
    }
    const assets = await store.list(scope, {
      folderId: q.folderId === undefined ? undefined : folderRef(q.folderId, 'folderId'),
      tag: q.tag ? text(q.tag, 'tag').toLowerCase() : undefined,
      q: q.q ? text(q.q, 'q').toLowerCase() : undefined,
      trashed: q.trashed === 'true',
      workspaceIds,
      tenantId,
      ...(workspaceId ? { workspaceId } : {}),
      ...(projectId ? { projectId } : {}),
    });
    return { assets: assets.map(assetView), total: assets.length };
  });
  app.patch('/api/assets/:id', async (req) => {
    const { store, scope, workspaceIds, tenantId } = await access(req);
    const b = body(req, ['filename', 'folderId', 'tags']);
    const current = await store.read(id(req), scope, workspaceIds, tenantId);
    await assertMutable(req, current);
    const asset = await store.patch(
      id(req),
      scope,
      {
        ...('filename' in b && { filename: text(b.filename, 'filename') }),
        ...('folderId' in b && { folderId: folderRef(b.folderId, 'folderId') }),
        ...('tags' in b && { tags: tags(b.tags) }),
      },
      workspaceIds,
      tenantId,
    );
    return { asset: assetView(asset) };
  });
  for (const verb of ['trash', 'restore'])
    app.post(`/api/assets/:id/${verb}`, async (req) => {
      const { store, scope, workspaceIds, tenantId } = await access(req);
      const current = await store.read(id(req), scope, workspaceIds, tenantId);
      await assertMutable(req, current);
      return { asset: assetView(await store.trash(id(req), scope, verb === 'trash', workspaceIds, tenantId)) };
    });
  app.delete('/api/assets/:id', async (req) => {
    const { store, scope, workspaceIds, tenantId } = await access(req);
    const current = await store.read(id(req), scope, workspaceIds, tenantId);
    await assertMutable(req, current);
    await store.purge(id(req), scope, (asset) => rm(join(FILES_DIR, key(asset)), { force: true }), workspaceIds, tenantId);
    return { ok: true };
  });
  /**
   * Share one asset into a team library (or pull it back to personal with
   * workspaceId:null). The uploader/editors decide; the target space must be a
   * team space the caller can write to.
   */
  app.post('/api/assets/:id/share', async (req) => {
    const { store, scope, workspaceIds, tenantId } = await access(req);
    const user = req.user;
    // 团队空间属于 legacy 登录体系；租户实例（单用户）不提供共享。
    if (!user) throw new HttpError(401, 'auth_required', '请先登录后再共享素材');
    if (!ctx.workspaceStore) throw new HttpError(503, 'workspace_store_unavailable', '工作空间存储未配置');
    const b = body(req, ['workspaceId']);
    const target =
      b.workspaceId === null || b.workspaceId === '' ? null : text(b.workspaceId, 'workspaceId');
    const asset = await store.read(id(req), scope, workspaceIds, tenantId);
    await assertMutable(req, asset);

    let sharedTo: { id: string; name: string } | null = null;
    if (target) {
      const workspace = await ctx.workspaceStore.getWorkspace(target);
      const member = await ctx.workspaceStore.getMember(target, user.id);
      if (!workspace || !member || member.status !== 'active') {
        throw new HttpError(404, 'workspace_not_found', '找不到该工作空间');
      }
      if (workspace.kind !== 'team') {
        throw new HttpError(409, 'personal_workspace_not_shareable', '个人空间不能作为共享目标');
      }
      if (!can(member.role, 'write')) {
        throw new HttpError(403, 'role_not_permitted', '只读成员不能向团队空间共享素材');
      }
      sharedTo = { id: workspace.id, name: workspace.name };
    }
    const changed = await store.setWorkspace(id(req), scope, target, workspaceIds, tenantId);
    return { asset: assetView(changed), sharedTo };
  });

  app.post('/api/assets/folders', async (req, reply) => {
    const { store, scope, tenantId } = await access(req);
    const b = body(req, ['name', 'parentId']);
    const folder: Folder = {
      id: `f_${randomUUID()}`,
      name: text(b.name, 'name'),
      parentId: folderRef(b.parentId ?? null, 'parentId'),
      ownerUserId: req.user?.id ?? scope ?? null,
      tenantId: tenantId ?? null,
      createdAt: new Date().toISOString(),
    };
    return reply.code(201).send({ folder: await store.createFolder(folder) });
  });
  app.get('/api/assets/folders', async (req) => {
    const { store, scope, tenantId } = await access(req);
    return { folders: await store.folders(scope, tenantId) };
  });
  app.patch('/api/assets/folders/:id', async (req) => {
    const { store, scope, tenantId } = await access(req);
    const b = body(req, ['name', 'parentId']);
    return {
      folder: await store.patchFolder(id(req), scope, {
        ...('name' in b && { name: text(b.name, 'name') }),
        ...('parentId' in b && { parentId: folderRef(b.parentId, 'parentId') }),
      }, tenantId),
    };
  });
  app.delete('/api/assets/folders/:id', async (req) => {
    const { store, scope, tenantId } = await access(req);
    await store.deleteFolder(id(req), scope, tenantId);
    return { ok: true };
  });
}
