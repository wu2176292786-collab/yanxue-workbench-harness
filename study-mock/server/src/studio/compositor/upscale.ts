/**
 * 超分驱动：把生成底图放大到印刷分辨率的可插拔接口。
 *
 * 为什么超分的是底图而不是成品：文字是矢量合成的，在最终 DPI 下光栅化，
 * 永远锐利——需要放大的只有插画层。扩散类超分会「创造性改写」像素，
 * 那是插画能容忍、文字不能容忍的；所以接口只接受底图。
 *
 * 部署形态：自托管 Real-ESRGAN 服务（GPU 实例，采购决策待定），
 * 经 HTTP 调用。未配置时不是降级——是如实 503：印刷级合成的承诺不能静默缩水。
 */

export interface UpscaleDriver {
  name: string;
  /** 把 image 放大/重采样到 targetWidth×targetHeight，返回 PNG。 */
  upscale(image: Buffer, targetWidth: number, targetHeight: number): Promise<Buffer>;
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
}

/** 从环境装配驱动。null = 没配置——调用方如实 503，不偷偷用低质量替代。 */
export function upscaleDriverFromEnv(env: UpscaleEnv = process.env): UpscaleDriver | null {
  const url = env.YX_UPSCALE_URL?.trim();
  if (!url) return null;
  return httpUpscaleDriver(url, env.YX_UPSCALE_TOKEN?.trim() || undefined);
}
