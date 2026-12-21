/**
 * 超分驱动：把生成底图放大到印刷分辨率的可插拔接口。
 *
 * 为什么超分的是底图而不是成品：文字是矢量合成的，在最终 DPI 下光栅化，
 * 永远锐利——需要放大的只有插画层。扩散类超分会「创造性改写」像素，
 * 那是插画能容忍、文字不能容忍的；所以接口只接受底图。
 *
 * 部署形态：本地 ncnn animevideov3 ×4 链（CPU，生产机型实测海报 ×4 约 9 秒），
 * 或经 HTTP 调用自托管超分服务。未配置时不是降级——是如实 503：
 * 印刷级合成的承诺不能静默缩水。
 */

import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HttpError } from '../../errors.ts';

export interface UpscaleDriver {
  name: string;
  /** 把 image 放大/重采样到 targetWidth×targetHeight，返回 PNG。 */
  upscale(image: Buffer, targetWidth: number, targetHeight: number, contentCrop?: boolean): Promise<Buffer>;
}

/** HTTP 超分服务驱动：POST multipart（file + width + height），返回 PNG 字节。 */
export function httpUpscaleDriver(url: string, token?: string, timeoutMs = 120_000): UpscaleDriver {
  return {
    name: `http:${url}`,
    async upscale(image, targetWidth, targetHeight) {
      const form = new FormData();
      form.set('file', new Blob([new Uint8Array(image)], { type: 'image/png' }), 'base.png');
      form.set('width', String(targetWidth));
      form.set('height', String(targetHeight));
      const response = await fetch(url, {
        method: 'POST',
        headers: token ? { authorization: `Bearer ${token}` } : {},
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        throw new Error(`超分服务返回 ${response.status}`);
      }
      return Buffer.from(await response.arrayBuffer());
    },
  };
}

export interface UpscaleEnv {
  YX_UPSCALE_URL?: string;
  YX_UPSCALE_TOKEN?: string;
  YX_UPSCALE_LOCAL?: string;
}

/**
 * 本地 ncnn Real-ESRGAN animevideov3 ×4 链式驱动（artwork/upscale.py 的 fit 模式）。
 *
 * 链式 ×4 直到均匀覆盖目标，再 INTER_AREA 降采样并居中裁切到精确尺寸——
 * 输出里没有任何「超过模型产出的向上插值」。全彩深度超分，面向扁平插画内容；
 * 纯 CPU 多线程，生产机型（AMD EPYC 8vCPU）实测海报 ×4 约 9 秒，无需 GPU。
 * 显式开关（YX_UPSCALE_LOCAL=on）：无默认——印前承诺必须是有意的决策。
 */
export function ncnnUpscaleDriver(opts: { timeoutMs?: number; maxBuffer?: number } = {}): UpscaleDriver {
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const maxBuffer = opts.maxBuffer ?? 320 * 1024 ** 2;
  const root = fileURLToPath(new URL('../../../artwork/', import.meta.url));
  let running = 0;
  return {
    name: 'ncnn-animevideov3-x4chain',
    async upscale(image, targetWidth, targetHeight, contentCrop = false) {
      if (running >= 1) throw new HttpError(429, 'upscale_busy', '超分正在处理其他请求，请稍后再试');
      running++;
      try {
        return await new Promise<Buffer>((resolve, reject) => {
          const child = execFile(
            'python3',
            ['-P', 'upscale.py', String(targetWidth), String(targetHeight), ...(contentCrop ? ['crop'] : [])],
            {
              cwd: root,
              timeout: timeoutMs,
              killSignal: 'SIGKILL',
              maxBuffer,
              encoding: 'buffer',
              env: {
                PATH: process.env.PATH,
                OPENBLAS_NUM_THREADS: '1',
                OMP_NUM_THREADS: '1',
                PYTHONDONTWRITEBYTECODE: '1',
              },
            },
            (err, out) => {
              const fail = (message: string, status: number, code: string) =>
                reject(new HttpError(status, code, message));
              if (!err && out.length) return resolve(out);
              if (err?.killed) return fail(`超分超时（>${Math.round(timeoutMs / 1000)} 秒）——目标尺寸对本地 CPU 驱动过大，请降低 dpi 或分层处理`, 504, 'upscale_timeout');
              if (err?.code === 24)
                return fail('目标尺寸超出本地超分的能力链（×16 链、2600 万像素/程、单边 20000 像素封顶）——请降低 dpi、改用矢量稿或更大的底图', 413, 'upscale_unreachable');
              if (err?.code === 22) return fail('超分仅支持不透明底图', 422, 'opaque_required');
              if (err?.code === 'ENOENT')
                return fail('本机超分运行环境不可用（python3/ncnn/opencv 缺失），印刷级输出需要配置 YX_UPSCALE_URL 或部署含 artwork 运行时的镜像', 503, 'upscale_unavailable');
              return fail('超分处理失败，底图无法读取或输出异常', 502, 'upscale_failed');
            }
          );
          child.stdin?.on('error', () => {});
          child.stdin?.end(image);
        });
      } finally {
        running--;
      }
    },
  };
}

/** 从环境装配驱动。null = 没配置——调用方如实 503，不偷偷用低质量替代。 */
export function upscaleDriverFromEnv(env: UpscaleEnv = process.env): UpscaleDriver | null {
  const url = env.YX_UPSCALE_URL?.trim();
  if (url) return httpUpscaleDriver(url, env.YX_UPSCALE_TOKEN?.trim() || undefined);
  if (env.YX_UPSCALE_LOCAL?.trim() === 'on') return ncnnUpscaleDriver();
  return null;
}
