/**
 * 模板中心的「灵感参考图」索引（P14）。
 *
 * 图片由 `template-refs/<materialId>/` 提供，经插件静态路由
 * `/study/template-refs/*` 读取；来源与版权说明见仓库根目录 SOURCES.md。
 * 这些图只作为设计参考展示，模板产出的设计仍由 AI 按提示词重新生成，
 * 不会复制原图。
 */
import type { TemplateReferenceImage } from './api-templates.ts';

export const templateRefs: Record<string, string[]> = {
  banner: [
    '/study/template-refs/banner/01.jpg',
    '/study/template-refs/banner/02.jpg',
    '/study/template-refs/banner/03.jpg',
  ],
  poster: [
    '/study/template-refs/poster/01.jpg',
    '/study/template-refs/poster/02.jpg',
    '/study/template-refs/poster/03.jpg',
    '/study/template-refs/poster/04.jpg',
  ],
  backdrop: [
    '/study/template-refs/backdrop/01.jpg',
    '/study/template-refs/backdrop/02.jpg',
    '/study/template-refs/backdrop/03.jpg',
  ],
  flag: [
    '/study/template-refs/flag/01.jpg',
    '/study/template-refs/flag/02.jpg',
    '/study/template-refs/flag/03.jpg',
  ],
  sign: [
    '/study/template-refs/sign/01.jpg',
    '/study/template-refs/sign/02.jpg',
    '/study/template-refs/sign/03.jpg',
  ],
  badge: [
    '/study/template-refs/badge/01.jpg',
    '/study/template-refs/badge/02.jpg',
    '/study/template-refs/badge/03.jpg',
  ],
  handbook: [
    '/study/template-refs/handbook/01.jpg',
    '/study/template-refs/handbook/02.jpg',
    '/study/template-refs/handbook/03.jpg',
    '/study/template-refs/handbook/04.jpg',
  ],
  certificate: [
    '/study/template-refs/certificate/01.jpg',
    '/study/template-refs/certificate/02.jpg',
    '/study/template-refs/certificate/03.jpg',
  ],
  wristband: [
    '/study/template-refs/wristband/01.jpg',
    '/study/template-refs/wristband/02.jpg',
    '/study/template-refs/wristband/03.jpg',
  ],
  award: [
    '/study/template-refs/award/01.jpg',
    '/study/template-refs/award/02.jpg',
  ],
  'tent-card': [
    '/study/template-refs/tent-card/01.jpg',
    '/study/template-refs/tent-card/02.jpg',
  ],
  itinerary: [
    '/study/template-refs/itinerary/01.jpg',
    '/study/template-refs/itinerary/02.jpg',
    '/study/template-refs/itinerary/03.jpg',
  ],
  checkin: [
    '/study/template-refs/checkin/01.jpg',
    '/study/template-refs/checkin/02.jpg',
    '/study/template-refs/checkin/03.jpg',
  ],
  rollup: [
    '/study/template-refs/rollup/01.jpg',
    '/study/template-refs/rollup/02.jpg',
  ],
  social: [
    '/study/template-refs/social/01.jpg',
    '/study/template-refs/social/02.jpg',
    '/study/template-refs/social/03.jpg',
  ],
}

/** Reference images for a material; empty when we have no curated refs. */
export function inspirationFor(materialId: string): string[] {
  return templateRefs[materialId] ?? []
}

/**
 * References to show for one template.
 *
 * Official templates carry their own hand-curated references matched to the
 * template's direction (theme + style), including attribution. Older seeds and
 * user templates have none, so fall back to the material-level inspiration set
 * that shipped with the template center — the same images, just without a
 * per-work credit line.
 */
export function refsForTemplate(t: {
  materialId: string
  referenceImages?: TemplateReferenceImage[] | null
}): TemplateReferenceImage[] {
  if (t.referenceImages?.length) return t.referenceImages
  return inspirationFor(t.materialId).map((src) => ({
    src,
    sourceUrl: src,
    author: '',
    sourceName: '',
    capturedAt: '',
    note: '',
  }))
}
