/**
 * 物料版式模板库：把《研学物料设计与印刷交付规范》的版式知识结构化。
 *
 * 设计原则：
 * - 坐标/字号全部是画布比例——分辨率无关，同一模板服务所有尺寸档位；
 * - 版式固定是特性不是限制：印刷品的品牌一致性靠标题位置/字级/配色稳定（印刷厂工作方式）；
 * - 文字避开画面中段主视觉区——底图插画在那里，文字区上下分布；
 * - 压字区配衬底（scrim）保可读性，但克制使用，不糊掉插画；
 * - variable data（姓名/编号等 reserve 字段）不在模板里——那是批量套印的后续增强。
 */
import type { MaterialTemplate } from './compose.ts';

export const MATERIAL_TEMPLATES: Record<string, MaterialTemplate> = {
  /** 研学条幅 500×70cm（7.1:1 超宽）。实物惯例：主标题巨大居中，辅信息让位。 */
  banner: {
    materialId: 'banner',
    slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.44, fontSize: 0.42, color: 'paper', maxWidth: 0.9, letterSpacingEm: 0.06, strokeColor: 'ink', strokeWidthEm: 0.02 },
      { field: 'subtitle', font: 'sans-bold', x: 0.5, y: 0.84, fontSize: 0.15, color: 'paper', maxWidth: 0.7, letterSpacingEm: 0.1 },
      { field: 'organization', font: 'sans', x: 0.985, y: 0.85, fontSize: 0.11, color: 'paper', anchor: 'end', maxWidth: 0.3, opacity: 0.9 },
      { field: 'date', font: 'sans', x: 0.015, y: 0.85, fontSize: 0.11, color: 'paper', anchor: 'start', maxWidth: 0.25, opacity: 0.9 },
    ],
  },

  /** 活动背景板 600×300cm（2:1）。舞台视觉惯例：主题大字中上，主办/日期底部。 */
  backdrop: {
    materialId: 'backdrop',
    slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.3, fontSize: 0.14, color: 'paper', maxWidth: 0.86, letterSpacingEm: 0.05, strokeColor: 'ink', strokeWidthEm: 0.018 },
      { field: 'organization', font: 'sans-bold', x: 0.5, y: 0.52, fontSize: 0.055, color: 'paper', maxWidth: 0.7, letterSpacingEm: 0.06 },
      { field: 'hosts', font: 'sans', x: 0.5, y: 0.9, fontSize: 0.038, color: 'paper', maxWidth: 0.8, opacity: 0.92 },
      { field: 'date', font: 'sans', x: 0.5, y: 0.96, fontSize: 0.038, color: 'paper', maxWidth: 0.6, opacity: 0.92 },
    ],
  },

  /** 队旗/营旗 90×60cm（3:2）。旗帜惯例：队名巨大居中一眼可辨，口号/编号次要。 */
  flag: {
    materialId: 'flag',
    slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.44, fontSize: 0.26, color: 'paper', maxWidth: 0.88, letterSpacingEm: 0.06, strokeColor: 'ink', strokeWidthEm: 0.02 },
      { field: 'slogan', font: 'sans-bold', x: 0.5, y: 0.74, fontSize: 0.08, color: 'paper', maxWidth: 0.8, letterSpacingEm: 0.08 },
      { field: 'teamNo', font: 'sans-bold', x: 0.94, y: 0.1, fontSize: 0.09, color: 'paper', anchor: 'end', maxWidth: 0.3 },
      { field: 'camp', font: 'sans', x: 0.5, y: 0.92, fontSize: 0.05, color: 'paper', maxWidth: 0.7, opacity: 0.9 },
    ],
  },

  /** 手举牌 40×30cm（4:3）。拍照道具：一句话大字，边缘留白防手持遮挡。 */
  sign: {
    materialId: 'sign',
    slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.46, fontSize: 0.16, color: 'paper', maxWidth: 0.84, letterSpacingEm: 0.04, strokeColor: 'ink', strokeWidthEm: 0.02 },
    ],
  },

  /** 易拉宝 80×180cm（4:9 竖长）。经典三段：顶部主题、中段主视觉（无字）、底部信息带。 */
  rollup: {
    materialId: 'rollup',
    scrims: [
      { x: 0, y: 0.68, w: 1, h: 0.32, color: 'ink', opacity: 0.38 },
    ],
    slots: [
      { field: 'brand', font: 'sans-bold', x: 0.5, y: 0.045, fontSize: 0.02, color: 'paper', maxWidth: 0.86, letterSpacingEm: 0.08, opacity: 0.95 },
      { field: 'title', font: 'display', x: 0.5, y: 0.115, fontSize: 0.052, color: 'paper', maxWidth: 0.88, letterSpacingEm: 0.04, strokeColor: 'ink', strokeWidthEm: 0.016 },
      { field: 'highlights', font: 'sans', x: 0.5, y: 0.76, fontSize: 0.024, color: 'paper', maxWidth: 0.84, multiline: true, lineHeightEm: 1.55 },
      { field: 'date', font: 'sans-bold', x: 0.5, y: 0.895, fontSize: 0.024, color: 'accent', maxWidth: 0.84 },
      { field: 'place', font: 'sans', x: 0.5, y: 0.935, fontSize: 0.02, color: 'paper', maxWidth: 0.84, opacity: 0.95 },
    ],
  },

  /** 胸牌/工作证 70×100mm。顶部活动标识带，中部留给姓名等 variable data。 */
  badge: {
    materialId: 'badge',
    slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.1, fontSize: 0.062, color: 'paper', maxWidth: 0.9, letterSpacingEm: 0.02, strokeColor: 'ink', strokeWidthEm: 0.014 },
      { field: 'role', font: 'sans-bold', x: 0.5, y: 0.21, fontSize: 0.045, color: 'paper', maxWidth: 0.8, opacity: 0.95 },
    ],
  },

  /** 分队手环 250×19mm（13:1 细长）。带上文字一行居中，字高占带高大半。 */
  wristband: {
    materialId: 'wristband',
    slots: [
      { field: 'title', font: 'sans-bold', x: 0.5, y: 0.5, fontSize: 0.52, color: 'paper', maxWidth: 0.62, letterSpacingEm: 0.08, strokeColor: 'ink', strokeWidthEm: 0.02 },
      { field: 'activity', font: 'sans', x: 0.94, y: 0.5, fontSize: 0.3, color: 'paper', anchor: 'end', maxWidth: 0.28, opacity: 0.85 },
    ],
  },

  /** 研学证书 A4 横版。证书惯例：顶部署名大字（宽字距），正文区留白给 variable data，落款右下。 */
  certificate: {
    materialId: 'certificate',
    slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.17, fontSize: 0.11, color: 'paper', maxWidth: 0.7, letterSpacingEm: 0.22, strokeColor: 'ink', strokeWidthEm: 0.014 },
      { field: 'issuer', font: 'kai', x: 0.86, y: 0.82, fontSize: 0.042, color: 'paper', anchor: 'end', maxWidth: 0.42, strokeColor: 'ink', strokeWidthEm: 0.012 },
    ],
  },

  /** 结营奖状 A4 横版。与证书同族，标题更张扬。 */
  award: {
    materialId: 'award',
    slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.16, fontSize: 0.12, color: 'paper', maxWidth: 0.7, letterSpacingEm: 0.2, strokeColor: 'ink', strokeWidthEm: 0.014 },
      { field: 'issuer', font: 'kai', x: 0.86, y: 0.83, fontSize: 0.042, color: 'paper', anchor: 'end', maxWidth: 0.42, strokeColor: 'ink', strokeWidthEm: 0.012 },
    ],
  },

  /** 桌牌/座签 200×100mm（2:1）。折叠三角立牌：上半面名字区（variable data），机构信息底部。 */
  'tent-card': {
    materialId: 'tent-card',
    slots: [
      { field: 'title', font: 'sans-bold', x: 0.5, y: 0.88, fontSize: 0.075, color: 'paper', maxWidth: 0.86, letterSpacingEm: 0.04, opacity: 0.95, strokeColor: 'ink', strokeWidthEm: 0.012 },
    ],
  },

  /** 研学手册封面 A5。书上位构图：主题大字上三分之一，对象/机构下部。 */
  handbook: {
    materialId: 'handbook',
    slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.2, fontSize: 0.085, color: 'paper', maxWidth: 0.86, letterSpacingEm: 0.05, strokeColor: 'ink', strokeWidthEm: 0.016 },
      { field: 'audience', font: 'sans-bold', x: 0.5, y: 0.32, fontSize: 0.04, color: 'paper', maxWidth: 0.7, letterSpacingEm: 0.06 },
      { field: 'organization', font: 'sans', x: 0.5, y: 0.92, fontSize: 0.035, color: 'paper', maxWidth: 0.8, opacity: 0.92 },
    ],
  },

  /** 行程单 A4。文档型物料：仅页眉标题，正文为 variable data 表格区。 */
  itinerary: {
    materialId: 'itinerary',
    slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.075, fontSize: 0.055, color: 'paper', maxWidth: 0.84, letterSpacingEm: 0.06, strokeColor: 'ink', strokeWidthEm: 0.014 },
    ],
  },

  /** 打卡任务卡 A6。小卡片：顶部任务主题，其余为任务内容留白。 */
  checkin: {
    materialId: 'checkin',
    slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.1, fontSize: 0.075, color: 'paper', maxWidth: 0.86, letterSpacingEm: 0.04, strokeColor: 'ink', strokeWidthEm: 0.015 },
    ],
  },

  /** 宣传海报 60×90cm（2:3）。规范四段式：上部品牌主题、中部主视觉、下部卖点信息、底部报名区。 */
  poster: {
    materialId: 'poster',
    scrims: [
      { x: 0, y: 0.62, w: 1, h: 0.38, color: 'ink', opacity: 0.34 },
    ],
    slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.1, fontSize: 0.082, color: 'paper', maxWidth: 0.88, letterSpacingEm: 0.04, strokeColor: 'ink', strokeWidthEm: 0.018 },
      { field: 'subtitle', font: 'sans-bold', x: 0.5, y: 0.19, fontSize: 0.036, color: 'accent', maxWidth: 0.82, letterSpacingEm: 0.08 },
      { field: 'highlights', font: 'sans', x: 0.5, y: 0.72, fontSize: 0.03, color: 'paper', maxWidth: 0.84, multiline: true, lineHeightEm: 1.6 },
      { field: 'date', font: 'sans-bold', x: 0.5, y: 0.868, fontSize: 0.032, color: 'paper', maxWidth: 0.8 },
      { field: 'place', font: 'sans', x: 0.5, y: 0.912, fontSize: 0.026, color: 'paper', maxWidth: 0.8, opacity: 0.95 },
      { field: 'audience', font: 'sans', x: 0.5, y: 0.952, fontSize: 0.026, color: 'paper', maxWidth: 0.8, opacity: 0.95 },
    ],
  },

  /** 朋友圈海报 1080×1440（3:4）。手机阅读：主标题缩略图可辨，信息精简。 */
  social: {
    materialId: 'social',
    scrims: [
      { x: 0, y: 0.66, w: 1, h: 0.34, color: 'ink', opacity: 0.32 },
    ],
    slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.12, fontSize: 0.095, color: 'paper', maxWidth: 0.88, letterSpacingEm: 0.04, strokeColor: 'ink', strokeWidthEm: 0.018 },
      { field: 'highlights', font: 'sans-bold', x: 0.5, y: 0.75, fontSize: 0.036, color: 'paper', maxWidth: 0.84, multiline: true, lineHeightEm: 1.55 },
      { field: 'date', font: 'sans', x: 0.5, y: 0.9, fontSize: 0.03, color: 'accent', maxWidth: 0.8 },
      { field: 'audience', font: 'sans', x: 0.5, y: 0.945, fontSize: 0.026, color: 'paper', maxWidth: 0.8, opacity: 0.95 },
    ],
  },
};

/** keyvisual 是纯插画参考图（context-only），永远不进合成器。 */
export function templateFor(materialId: string): MaterialTemplate | null {
  return MATERIAL_TEMPLATES[materialId] ?? null;
}
