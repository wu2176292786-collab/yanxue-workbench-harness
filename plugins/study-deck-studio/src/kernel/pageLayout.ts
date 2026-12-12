/**
 * 出处：同事仓库 YanxueAgent `lib/export/pageLayout.ts`（已获授权改编）。
 * 改动只有一处：原文件从 `@/types/project` 取 `PageLayoutMode`，这里改成本地声明。
 */
export type PageLayoutMode = "landscape_16_9" | "portrait_a4" | "portrait_a5";

export interface PageLayoutSpec {
  mode: PageLayoutMode;
  shortLabel: string;
  description: string;
  widthIn: number;
  heightIn: number;
  widthMm: number;
  heightMm: number;
  cssPageSize: string;
  pptxLayoutName: string;
  docxWidthTwips?: number;
  docxHeightTwips?: number;
  isLandscape: boolean;
  isPortrait: boolean;
}

const SPECS: Record<PageLayoutMode, PageLayoutSpec> = {
  landscape_16_9: {
    mode: "landscape_16_9",
    shortLabel: "横版 16:9",
    description: "横版 16:9（PPT 汇报宽屏比例 · 297×167mm / 13.33×7.5in）",
    widthIn: 13.33,
    heightIn: 7.5,
    widthMm: 297,
    heightMm: 167,
    cssPageSize: "297mm 167mm",
    pptxLayoutName: "LAYOUT_WIDE",
    isLandscape: true,
    isPortrait: false,
  },
  portrait_a4: {
    mode: "portrait_a4",
    shortLabel: "竖版 A4",
    description: "竖版 A4（印刷装订比例 · 210×297mm / 8.27×11.69in）",
    widthIn: 8.27,
    heightIn: 11.69,
    widthMm: 210,
    heightMm: 297,
    cssPageSize: "A4 portrait",
    pptxLayoutName: "A4_PORTRAIT",
    docxWidthTwips: 11906,
    docxHeightTwips: 16838,
    isLandscape: false,
    isPortrait: true,
  },
  portrait_a5: {
    mode: "portrait_a5",
    shortLabel: "竖版 A5",
    description: "竖版 A5（便携口袋手册比例 · 148×210mm / 5.83×8.27in）",
    widthIn: 5.83,
    heightIn: 8.27,
    widthMm: 148,
    heightMm: 210,
    cssPageSize: "148mm 210mm",
    pptxLayoutName: "A5_PORTRAIT",
    docxWidthTwips: 8391,
    docxHeightTwips: 11906,
    isLandscape: false,
    isPortrait: true,
  },
};

export function getPageLayoutSpec(mode?: PageLayoutMode | null): PageLayoutSpec {
  return SPECS[mode || "portrait_a4"] || SPECS.portrait_a4;
}

export function pageLayoutLabel(mode?: PageLayoutMode | null): string {
  return getPageLayoutSpec(mode).shortLabel;
}

export function isPortraitPageLayout(mode?: PageLayoutMode | null): boolean {
  return getPageLayoutSpec(mode).isPortrait;
}
