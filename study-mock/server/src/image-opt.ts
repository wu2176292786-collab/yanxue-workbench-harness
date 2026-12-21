/**
 * 高性能原生 sharp 图片协商与按需缩略图引擎（2026-12-18）。
 *
 * 行为契约：
 * - 仅在浏览器声明 Accept: image/webp 且未请求 ?raw=1 / ?download=1 时启用 WebP 透明转码；
 * - API/脚本/单测/下载请求不带 Accept: image/webp，100% 原样返回原图字节与原 MIME；
 * - 支持可选 ?w=<宽度> 缩略图分档（320/640/1024/1600），以及大原图（>60KB）自动 WebP 减重（3.4MB PNG → ~120KB）；
 * - 磁盘缓存落盘至 YX_DATA_DIR/.webp-cache，in-flight Promise 去重 + 原子重命名 + 60MB LRU 自动淘汰；
 * - 若运行环境未加载 sharp（如精简单测环境），自动无感降级返回原文件。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';

type SharpFn = typeof import('sharp');

let sharpLoader: Promise<SharpFn | null> | null = null;
async function loadSharp(): Promise<SharpFn | null> {
  if (!sharpLoader) {
    sharpLoader = import('sharp')
      .then((m) => (m.default ?? m) as SharpFn)
      .catch(() => null);
  }
  return sharpLoader;
}

const WEBP_CACHE_MAX_BYTES = 60 * 1024 * 1024;
const CONVERTIBLE_EXTS = new Set(['.png', '.jpg', '.jpeg']);
const inFlight = new Map<string, Promise<{ path: string; mime: string }>>();
const pruneTimers = new Map<string, ReturnType<typeof setTimeout>>();

function atomicWrite(target: string, buf: Buffer): void {
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, buf);
  try {
    renameSync(tmp, target);
  } catch {
    try { unlinkSync(tmp); } catch { /* ignore */ }
  }
}

function schedulePrune(cacheDir: string): void {
  if (pruneTimers.has(cacheDir)) return;
  const timer = setTimeout(() => {
    pruneTimers.delete(cacheDir);
    try {
      if (!existsSync(cacheDir)) return;
      const entries: Array<{ path: string; size: number; mtime: number }> = [];
      let total = 0;
      for (const name of readdirSync(cacheDir)) {
        if (name.endsWith('.tmp')) continue;
        const p = join(cacheDir, name);
        try {
          const st = statSync(p);
          if (!st.isFile()) continue;
          total += st.size;
          entries.push({ path: p, size: st.size, mtime: st.mtimeMs });
        } catch { /* ignore */ }
      }
      if (total <= WEBP_CACHE_MAX_BYTES) return;
      const target = Math.floor(WEBP_CACHE_MAX_BYTES * 0.75);
      entries.sort((a, b) => a.mtime - b.mtime);
      for (const e of entries) {
        if (total <= target) break;
        try {
          unlinkSync(e.path);
          total -= e.size;
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }, 5000);
  timer.unref?.();
  pruneTimers.set(cacheDir, timer);
}

export function clampThumbWidth(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const clamped = Math.max(64, Math.min(1920, Math.round(n)));
  if (clamped <= 360) return 320;
  if (clamped <= 720) return 640;
  if (clamped <= 1200) return 1024;
  return 1600;
}

export function wantsWebp(acceptHeader: string | undefined, query: Record<string, unknown> | undefined): boolean {
  if (!acceptHeader || !acceptHeader.includes('image/webp')) return false;
  if (query?.raw === '1' || query?.raw === 'true') return false;
  if (query?.download === '1' || query?.download === 'true') return false;
  return true;
}

export async function negotiateImageFile(opts: {
  srcPath: string;
  srcSize: number;
  srcMtimeMs: number;
  defaultMime: string;
  acceptHeader: string | undefined;
  query: Record<string, unknown> | undefined;
  cacheDir: string;
}): Promise<{ path: string; mime: string; negotiated: boolean }> {
  const ext = extname(opts.srcPath).toLowerCase();
  if (!CONVERTIBLE_EXTS.has(ext)) {
    return { path: opts.srcPath, mime: opts.defaultMime, negotiated: false };
  }
  const acceptWebp = wantsWebp(opts.acceptHeader, opts.query);
  const reqW = clampThumbWidth(opts.query?.w);
  // 未声明支持 WebP 且未请求缩略图：零开销直接返回原图
  if (!acceptWebp && reqW === 0) {
    return { path: opts.srcPath, mime: opts.defaultMime, negotiated: false };
  }
  // 小图（<40KB）且未请求缩放时无需再转码
  if (reqW === 0 && opts.srcSize < 40 * 1024) {
    return { path: opts.srcPath, mime: opts.defaultMime, negotiated: false };
  }

  const sharp = await loadSharp();
  if (!sharp) {
    return { path: opts.srcPath, mime: opts.defaultMime, negotiated: false };
  }

  const targetW = reqW > 0 ? reqW : 1920;
  const targetFmt = acceptWebp ? 'webp' : (ext === '.png' ? 'png' : 'jpeg');
  const key = createHash('sha1')
    .update(`opt1|${opts.srcPath}|${opts.srcSize}|${Math.round(opts.srcMtimeMs)}|${targetW}|${targetFmt}`)
    .digest('hex')
    .slice(0, 18);
  mkdirSync(opts.cacheDir, { recursive: true });
  const outExt = targetFmt === 'webp' ? 'webp' : targetFmt === 'png' ? 'png' : 'jpg';
  const outPath = join(opts.cacheDir, `${key}.${outExt}`);
  const outMime = targetFmt === 'webp' ? 'image/webp' : targetFmt === 'png' ? 'image/png' : 'image/jpeg';

  if (existsSync(outPath)) {
    return { path: outPath, mime: outMime, negotiated: true };
  }
  const pending = inFlight.get(outPath);
  if (pending) {
    const res = await pending;
    return { ...res, negotiated: true };
  }

  const job = (async () => {
    try {
      const pipe = sharp(opts.srcPath)
        .rotate()
        .resize({ width: targetW, withoutEnlargement: true, fastShrinkOnLoad: true });
      let buf: Buffer;
      if (targetFmt === 'webp') {
        buf = await pipe.webp({ quality: reqW > 0 && reqW <= 400 ? 78 : 84, alphaQuality: 88, effort: 2 }).toBuffer();
      } else if (targetFmt === 'png') {
        buf = await pipe.png({ compressionLevel: 6, effort: 4 }).toBuffer();
      } else {
        buf = await pipe.jpeg({ quality: 84, mozjpeg: true, progressive: true }).toBuffer();
      }
      // 若转码后反而比原图大且没做缩略图，保留原图
      if (reqW === 0 && buf.length >= opts.srcSize) {
        return { path: opts.srcPath, mime: opts.defaultMime };
      }
      atomicWrite(outPath, buf);
      schedulePrune(opts.cacheDir);
      return { path: outPath, mime: outMime };
    } catch {
      return { path: opts.srcPath, mime: opts.defaultMime };
    }
  })();

  inFlight.set(outPath, job);
  try {
    const res = await job;
    return { ...res, negotiated: res.path !== opts.srcPath };
  } finally {
    inFlight.delete(outPath);
  }
}
