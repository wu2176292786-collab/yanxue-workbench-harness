import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, normalize } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config, FILES_DIR } from '../config.ts';
import { HttpError } from '../errors.ts';
import type { StorageDriver } from '../storage/index.ts';
import { jpegDimensions, isJpeg, pngDimensions } from '../media.ts';
import { parseMultipart } from '../multipart.ts';
import type { Asset, AssetStore, Folder, Scope } from './store.ts';

export interface AssetRouteCtx {
  assetStore?: AssetStore;
  storage: StorageDriver;
  scopeToUser: (req: FastifyRequest) => Scope;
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
function key(a: Asset) {
  return `uploads-assets/${a.id}.${a.contentType === 'image/png' ? 'png' : 'jpg'}`;
}
function assetView(a: Asset) {
  return { ...a, url: `/api/files/${key(a)}` };
}
function id(req: FastifyRequest) {
  return (req.params as { id: string }).id;
}

export function registerAssetRoutes(app: FastifyInstance, ctx: AssetRouteCtx): void {
  function access(req: FastifyRequest) {
    if (config.auth.required && !req.user) throw new HttpError(401, 'auth_required', '请先登录');
    if (!ctx.assetStore) throw new HttpError(503, 'asset_store_unavailable', '素材存储未配置');
    return { store: ctx.assetStore, scope: ctx.scopeToUser(req) };
  }
  // The existing wildcard serves normalized paths under FILES_DIR. Apply the same normalization
  // before dispatch, so alternate spellings of a private asset never fall through to public serving.
  app.addHook('preHandler', async (req, reply) => {
    if (req.routeOptions.url !== '/api/files/*') return;
    const wildcard = (req.params as Record<string, string>)['*'] ?? '';
    const rel = normalize(decodeURIComponent(wildcard))
      .replace(/^(\.\.[/\\])+/, '')
      .replace(/^\/+/, '');
    if (rel.split('/')[0]?.toLowerCase() !== 'uploads-assets') return;
    const { store, scope } = access(req);
    const match = /^uploads-assets\/(a_[0-9a-f-]+)\.(png|jpg)$/.exec(rel);
    if (!match) throw new HttpError(404, 'asset_not_found', '找不到素材');
    const asset = await store.read(match[1]!, scope);
    if (asset.trashedAt || rel !== key(asset)) throw new HttpError(404, 'asset_not_found', '找不到素材');
    return reply.type(asset.contentType).send(createReadStream(join(FILES_DIR, rel)));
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
      const { store, scope } = access(req);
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
      const png =
        file.contentType === 'image/png' &&
        file.data.length >= 33 &&
        file.data.readUInt32BE(8) === 13 &&
        file.data.toString('latin1', 12, 16) === 'IHDR';
      const dims = png
        ? pngDimensions(file.data)
        : file.contentType === 'image/jpeg' && isJpeg(file.data)
          ? jpegDimensions(file.data)
          : null;
      if (!dims?.width || !dims.height)
        throw new HttpError(415, 'unsupported_image', '图片内容必须与声明的 PNG/JPEG 类型一致');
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
      const now = new Date().toISOString();
      const asset: Asset = {
        id: `a_${randomUUID()}`,
        kind: 'upload',
        filename: text(form.fields.filename ?? basename(filename.replaceAll('\\', '/')), 'filename'),
        contentType: png ? 'image/png' : 'image/jpeg',
        size: file.data.length,
        ...dims,
        tags: tags(rawTags),
        folderId: folderRef(form.fields.folderId ?? null, 'folderId'),
        // Record the uploader when a session exists, even in dev mode; isolation itself
        // still follows scopeToUser (shared when auth is optional), same as projects.
        ownerUserId: req.user?.id ?? scope ?? null,
        createdAt: now,
        updatedAt: now,
        trashedAt: null,
      };
      const path = join(FILES_DIR, key(asset));
      await mkdir(dirname(path), { recursive: true });
      try {
        await writeFile(path, file.data, { flag: 'wx' });
        await store.create(asset);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') await rm(path, { force: true });
        throw err;
      }
      return reply.code(201).send({ asset: assetView(asset) });
    },
  );
  app.get('/api/assets', async (req) => {
    const { store, scope } = access(req);
    const q = req.query as Record<string, unknown>;
    if (q.trashed !== undefined && q.trashed !== 'false' && q.trashed !== 'true') invalid('trashed');
    const assets = await store.list(scope, {
      folderId: q.folderId === undefined ? undefined : folderRef(q.folderId, 'folderId'),
      tag: q.tag ? text(q.tag, 'tag').toLowerCase() : undefined,
      q: q.q ? text(q.q, 'q').toLowerCase() : undefined,
      trashed: q.trashed === 'true',
    });
    return { assets: assets.map(assetView), total: assets.length };
  });
  app.patch('/api/assets/:id', async (req) => {
    const { store, scope } = access(req);
    const b = body(req, ['filename', 'folderId', 'tags']);
    const asset = await store.patch(id(req), scope, {
      ...('filename' in b && { filename: text(b.filename, 'filename') }),
      ...('folderId' in b && { folderId: folderRef(b.folderId, 'folderId') }),
      ...('tags' in b && { tags: tags(b.tags) }),
    });
    return { asset: assetView(asset) };
  });
  for (const verb of ['trash', 'restore'])
    app.post(`/api/assets/:id/${verb}`, async (req) => {
      const { store, scope } = access(req);
      return { asset: assetView(await store.trash(id(req), scope, verb === 'trash')) };
    });
  app.delete('/api/assets/:id', async (req) => {
    const { store, scope } = access(req);
    await store.purge(id(req), scope, (asset) => rm(join(FILES_DIR, key(asset)), { force: true }));
    return { ok: true };
  });
  app.post('/api/assets/folders', async (req, reply) => {
    const { store, scope } = access(req);
    const b = body(req, ['name', 'parentId']);
    const folder: Folder = {
      id: `f_${randomUUID()}`,
      name: text(b.name, 'name'),
      parentId: folderRef(b.parentId ?? null, 'parentId'),
      ownerUserId: req.user?.id ?? scope ?? null,
      createdAt: new Date().toISOString(),
    };
    return reply.code(201).send({ folder: await store.createFolder(folder) });
  });
  app.get('/api/assets/folders', async (req) => {
    const { store, scope } = access(req);
    return { folders: await store.folders(scope) };
  });
  app.patch('/api/assets/folders/:id', async (req) => {
    const { store, scope } = access(req);
    const b = body(req, ['name', 'parentId']);
    return {
      folder: await store.patchFolder(id(req), scope, {
        ...('name' in b && { name: text(b.name, 'name') }),
        ...('parentId' in b && { parentId: folderRef(b.parentId, 'parentId') }),
      }),
    };
  });
  app.delete('/api/assets/folders/:id', async (req) => {
    const { store, scope } = access(req);
    await store.deleteFolder(id(req), scope);
    return { ok: true };
  });
}
