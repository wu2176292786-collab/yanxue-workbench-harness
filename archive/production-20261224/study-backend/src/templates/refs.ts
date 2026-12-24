/**
 * 平台级模板参考图（shared platform assets）。
 *
 * 13 个官方模板是代码内置的只读配方（`origin='seed'`）；平台策展参考图（物料级 + 官方模板专属）则是
 * 平台内容，不属于任何租户。云上实例没有外网，也不保证镜像里带仓库根目录，
 * 因此这些图由**共享研学后端**统一提供：
 *
 *   GET /api/template-refs/manifest   → 文件清单（材质 → 文件名）
 *   GET /api/template-refs/<material>/<file>
 *
 * 目录来自 `YX_TEMPLATE_REFS_DIR`（容器内 /opt/template-refs，本机为仓库根
 * template-refs/）。只允许「一层材质目录 + jpg/jpeg/png/webp」，并做路径穿越
 * 校验；任何非法路径按 404 处理，不泄露宿主机目录结构。
 *
 * 该路由不是租户数据：租户 required 模式下仍要求携带实例 JWT（app.ts 的统一
 * 租户门），但内容本身对全部租户一致，不做 tenant_id 过滤。
 */
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from '../config.ts';
import { negotiateImageFile } from '../image-opt.ts';
import { extname, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { HttpError } from '../errors.ts';

const MEDIA_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/** material/file 形式；材质目录与文件名都只允许安全字符。 */
const SAFE_REL = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._-]*\.(?:jpe?g|png|webp)$/;

export interface TemplateRefsManifest {
  /** 参考图总数（物料级 44 + 官方模板专属 39）。 */
  total: number;
  /** materialId → 相对路径列表（`banner/01.jpg`）。 */
  materials: Record<string, string[]>;
}

function notFound(message = '参考图不存在'): never {
  throw new HttpError(404, 'template_ref_not_found', message);
}

/** 列出平台参考图。目录不存在时返回空清单（本地未同步素材时不是 500）。 */
export function listTemplateRefs(root: string): TemplateRefsManifest {
  const materials: Record<string, string[]> = {};
  let total = 0;
  if (!existsSync(root) || !statSync(root).isDirectory()) return { total, materials };
  const dirs = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^[a-z0-9][a-z0-9-]*$/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  for (const material of dirs) {
    const files = readdirSync(resolve(root, material), { withFileTypes: true })
      .filter((entry) => entry.isFile() && !!MEDIA_TYPES[extname(entry.name).toLowerCase()])
      .map((entry) => entry.name)
      .sort();
    if (!files.length) continue;
    materials[material] = files;
    total += files.length;
  }
  return { total, materials };
}

/** 解析一个安全路径；非法/越界/不存在的文件一律 404。 */
export function resolveTemplateRef(root: string, relativePath: string): { file: string; contentType: string } {
  let decoded: string;
  try {
    decoded = decodeURIComponent(relativePath);
  } catch {
    notFound();
  }
  if (!SAFE_REL.test(decoded)) notFound();
  const rootResolved = resolve(root);
  const file = resolve(rootResolved, decoded);
  if (!file.startsWith(rootResolved + sep)) notFound();
  const contentType = MEDIA_TYPES[extname(file).toLowerCase()];
  if (!contentType || !existsSync(file) || !statSync(file).isFile()) notFound();
  return { file, contentType };
}

export function registerTemplateRefRoutes(app: FastifyInstance, root: string): void {
  let cachedManifest: { body: string; etag: string; untilMs: number } | null = null;
  const webpCacheDir = join(DATA_DIR, '.webp-cache');

  app.get('/api/template-refs/manifest', async (req, reply) => {
    const now = Date.now();
    if (!cachedManifest || cachedManifest.untilMs <= now) {
      const manifest = listTemplateRefs(root);
      const body = JSON.stringify({ ...manifest, version: 1 });
      const etag = `"tref-m-${body.length.toString(36)}"`;
      cachedManifest = { body, etag, untilMs: now + 60_000 };
    }
    if (req.headers['if-none-match'] === cachedManifest.etag) {
      void reply.status(304).header('etag', cachedManifest.etag).header('cache-control', 'public, max-age=300').send();
      return;
    }
    void reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('etag', cachedManifest.etag)
      .header('cache-control', 'public, max-age=300');
    return reply.send(cachedManifest.body);
  });

  app.get('/api/template-refs/*', async (req, reply) => {
    const wildcard = (req.params as Record<string, string>)['*'] ?? '';
    const { file, contentType } = resolveTemplateRef(root, wildcard);
    const srcStat = statSync(file);
    const opt = await negotiateImageFile({
      srcPath: file,
      srcSize: srcStat.size,
      srcMtimeMs: srcStat.mtimeMs,
      defaultMime: contentType,
      acceptHeader: req.headers.accept,
      query: req.query as Record<string, unknown> | undefined,
      cacheDir: webpCacheDir,
    });
    const outStat = opt.path === file ? srcStat : statSync(opt.path);
    const etag = `"tref-${outStat.size.toString(36)}-${Math.round(outStat.mtimeMs).toString(36)}"`;
    if (req.headers['if-none-match'] === etag) {
      void reply
        .status(304)
        .header('etag', etag)
        .header('vary', 'Accept')
        .header('cache-control', 'public, max-age=86400, immutable')
        .header('x-platform-asset', 'template-refs')
        .send();
      return;
    }
    void reply
      .header('content-type', opt.mime)
      .header('content-length', outStat.size)
      .header('etag', etag)
      .header('vary', 'Accept')
      .header('cache-control', 'public, max-age=86400, immutable')
      .header('x-platform-asset', 'template-refs');
    return reply.send(createReadStream(opt.path));
  });
}
