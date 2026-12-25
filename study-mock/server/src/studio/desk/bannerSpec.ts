// 加长规格仅供本地独立验收，试点环境即使误配开关也不开放。
export const longBannerEnabled = () =>
  ['development','test'].includes(process.env.NODE_ENV ?? '') && process.env.YX_DESK_PRESS_LONG==='on';

export const standardBanner = {mmW:8000, mmH:700, trimW:23622, trimH:2067, width:23640, height:2085};
export const longBanner = {mmW:12000, mmH:1000, trimW:35433, trimH:2953, width:35451, height:2971};
export function bannerSpec(index:number) {
  if (index===7) return standardBanner;
  if (index===8 && longBannerEnabled()) return longBanner;
}
