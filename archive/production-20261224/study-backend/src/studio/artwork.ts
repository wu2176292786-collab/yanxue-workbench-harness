import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { HttpError } from '../errors.ts';
import { imageSize } from './compositor/service.ts';
import { measurePrint } from './check.ts';
import type { MaterialSize } from './materials.ts';

const root = fileURLToPath(new URL('../../artwork/', import.meta.url));
let running = 0;
export function artworkEnabled() {
  const setting = process.env.YX_STUDIO_ARTWORK;
  return setting === 'on' || (setting === undefined && process.env.NODE_ENV !== 'production');
}

export function inspectInput(file: Buffer) {
  const size = imageSize(file);
  if (
    size.mimeType === 'image/png' &&
    (file.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      file.toString('ascii', 12, 16) !== 'IHDR' ||
      file.length < 45)
  ) {
    throw new HttpError(400, 'invalid_image', 'PNG 文件不完整');
  }
  const { width: w, height: h } = size;
  // 上限与入库归一化对齐：2K 原稿最大 12.6MP，attcap 后的存储天花板是 33.5MP——
  // 印刷链必须能吞下平台可能存储的任何原稿（2026-12-22 前为 4194304，2K 全部撞墙）。
  if (Math.min(w, h) < 8 || Math.max(w, h) > 8192 || w * h > 33554432) {
    throw new HttpError(413, 'pixel_limit', '单边须在 8–8192 像素之间，总像素不得超过 33554432');
  }
  return size;
}

async function processLayer(file: Buffer, sr: boolean, args: string[]) {
  if (running >= 1) throw new HttpError(429, 'artwork_busy', '正在处理其他素材，请稍后再试');
  running++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const child = execFile(
        sr ? 'python3' : process.execPath,
        args,
        {
          cwd: root,
          timeout: 45000,
          killSignal: 'SIGKILL',
          maxBuffer: sr ? 24 * 1024 ** 2 : 4 * 1024 ** 2,
          encoding: 'buffer',
          env: {
            PATH: process.env.PATH,
            OPENBLAS_NUM_THREADS: '1',
            OMP_NUM_THREADS: '1',
            PYTHONDONTWRITEBYTECODE: '1',
          },
        },
        (err, out) => {
          if (!err && out.length) return resolve(out);
          if (err?.killed) return reject(new HttpError(504, 'artwork_timeout', '处理超时，请缩小素材或分层处理'));
          if (err?.code === 24)
            return reject(new HttpError(422, 'print_limit', '裁切后太窄或高清稿超过 1200 万像素，请保留原尺寸版或分层处理'));
          if (err?.code === 22)
            return reject(new HttpError(422, 'opaque_required', '超分仅支持不透明底图，请保留原透明图层'));
          if (err?.code === 21 || err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
            return reject(
              new HttpError(
                422,
                'artwork_complex',
                '图片无法读取、没有可描摹内容或输出过大，请换用简洁的 8 位 PNG/JPEG'
              )
            );
          reject(new HttpError(503, 'artwork_unavailable', '图像处理服务不可用，已保留原图'));
        }
      );
      child.stdin?.on('error', () => {}); // execFile reports exit status, including missing runtime
      child.stdin?.end(file);
    });
  } finally {
    running--;
  }
}

export async function processArtwork(file: Buffer, mode: string, materialId: string, placement: MaterialSize) {
  if (!artworkEnabled()) throw new HttpError(503, 'artwork_off', '当前环境未开放素材处理');
  if (!['ink', 'color', 'upscale'].includes(mode)) throw new HttpError(400, 'invalid_mode', '请选择素材处理方式');
  const { width, height, mimeType } = inspectInput(file);
  const sr = mode === 'upscale';
  const out = await processLayer(
    file,
    sr,
    sr
      ? ['-P', 'upscale.py']
      : ['--max-old-space-size=384', 'trace.cjs', String(width), String(height), mimeType, mode]
  );
  const output = sr ? imageSize(out) : { width, height, mimeType: 'image/svg+xml' };
  if (sr && (output.mimeType !== 'image/png' || output.width !== width * 2 || output.height !== height * 2))
    throw new HttpError(502, 'wrong_scale', '超分尺寸校验失败，已保留原图');
  return {
    engine: sr ? 'Real-ESRGAN animevideov3 ×4→×2 · ncnn' : 'ImageTracerJS 1.2.6',
    mode,
    original: { width, height, sha256: createHash('sha256').update(file).digest('hex') },
    output,
    data: out.toString('base64'),
    paths: sr ? null : (out.toString().match(/<path /g) ?? []).length,
    placement,
    sourcePrint: measurePrint(materialId, placement, width, height),
    outputPrint: sr ? measurePrint(materialId, placement, output.width, output.height) : null,
    reviewRequired: true,
  };
}

// Only print proofs request trimming. Standalone artwork remains an exact 2× of the full source.
export async function enhanceForPrint(file: Buffer, ratio: number) {
  if (!artworkEnabled()) throw new HttpError(503,'artwork_off','素材处理未开启');
  const source = inspectInput(file);
  if (!Number.isFinite(ratio) || ratio <= 0) throw new HttpError(400,'invalid_size','无效的成品比例');
  const png = await processLayer(file,true,['-P','upscale.py',String(ratio)]);
  const {width, height, mimeType} = imageSize(png);
  const cropped = Math.abs(source.width/source.height/ratio-1) > 0.005;
  if (mimeType!=='image/png'||width*height>12000000||width%2||height%2||
    width>source.width*2||height>source.height*2||
    (!cropped && (width!==source.width*2 || height!==source.height*2))||
    (cropped && ((width!==source.width*2 && height!==source.height*2) || Math.abs(width/height/ratio-1)>0.01)))
    throw new HttpError(422,'print_ratio','无法按成品比例安全裁切，请核对底图');
  return {png,cropped};
}
