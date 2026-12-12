/*
 * spike 专用副本（未做移植改造）
 * 来源：同事仓库 YanxueAgent（已获授权改编）lib/workbuddy/pptxXmlSurgicalEditor.ts
 * 用途：验证「pptxgenjs 生成的 PPTX」能否被现有手术式编辑引擎直接操作
 * 说明：LLM 层与 Project 依赖用同目录桩文件替换，见 ../build-surgical.mjs
 */
import fs from "fs/promises";
import path from "path";
import JSZip from "jszip";
import { z } from "zod";
import { ChatMessage, Project } from "@/types/project";
import { callLLMJson, LLMRuntimeConfig, resolveLLMConfig } from "@/lib/agent/llm";
import { getWorkBuddyPaths } from "./jobs";
import { invalidateWorkBuddySnapshotCache } from "./bridge";
import { findTargetPptxFileForProject } from "./pptxTargetFinder";
import { getOrderedSlideParts } from "./pptxSlideOrder";
import {
  HANDBOOK_NO_PRICE_NO_SUPPLIER_RULE,
  normalizePhotoIntentText,
  resolveSlideIndices,
  userExplicitlyRequestedHandbookPriceOrSupplier,
} from "./slideEditUtils";
import { NATURAL_COPYWRITING_RULES } from "@/lib/agent/prompts/copywriting";

const EMU_PER_IN = 914400;

interface ParsedXmlNodeEntry {
  idx: number;
  tag: "p:sp" | "p:pic" | "p:graphicFrame" | "p:cxnSp" | "p:grpSp";
  start: number;
  end: number;
  rawXml: string;
  xIn: number;
  yIn: number;
  wIn: number;
  hIn: number;
  hasCoords: boolean;
  fillHex: string;
  borderHex: string;
  borderWidthPt: number;
  dash: string;
  text: string;
}

/**
 * 精确扫描 <p:spTree> 内的全部一级图形/文本/图片/表格元素（支持嵌套标签计数，绝不误切 XML！）
 */
export function parseSpTreeDirectElements(slideXml: string): {
  spTreeStart: number;
  spTreeEnd: number;
  elements: ParsedXmlNodeEntry[];
} {
  const spTreeOpenMatch = slideXml.match(/<p:spTree\b[^>]*>/);
  const spTreeCloseIdx = slideXml.lastIndexOf("</p:spTree>");
  if (!spTreeOpenMatch || spTreeOpenMatch.index === undefined || spTreeCloseIdx === -1) {
    return { spTreeStart: -1, spTreeEnd: -1, elements: [] };
  }

  const spTreeStart = spTreeOpenMatch.index + spTreeOpenMatch[0].length;
  const spTreeEnd = spTreeCloseIdx;
  const targetTags: Array<ParsedXmlNodeEntry["tag"]> = [
    "p:sp",
    "p:pic",
    "p:graphicFrame",
    "p:cxnSp",
    "p:grpSp",
  ];

  const elements: ParsedXmlNodeEntry[] = [];
  let pos = spTreeStart;
  let seq = 0;

  while (pos < spTreeEnd) {
    const nextLt = slideXml.indexOf("<", pos);
    if (nextLt === -1 || nextLt >= spTreeEnd) break;

    let matchedTag: ParsedXmlNodeEntry["tag"] | null = null;
    for (const t of targetTags) {
      if (slideXml.startsWith(`<${t}`, nextLt)) {
        const ch = slideXml[nextLt + 1 + t.length];
        if (ch === ">" || ch === " " || ch === "/" || ch === "\t" || ch === "\n" || ch === "\r") {
          matchedTag = t;
          break;
        }
      }
    }

    if (!matchedTag) {
      pos = nextLt + 1;
      continue;
    }

    // 找到与 matchedTag 配对的闭合标签（支持同标签嵌套如 p:grpSp）
    const openRe = new RegExp(`<${matchedTag}(?:\\s|>|\\/)`, "g");
    const closeStr = `</${matchedTag}>`;
    let depth = 0;
    let scan = nextLt;
    let nodeEnd = -1;

    while (scan < spTreeEnd) {
      const nextClose = slideXml.indexOf(closeStr, scan);
      openRe.lastIndex = scan;
      const nextOpen = openRe.exec(slideXml);

      if (nextOpen && (nextClose === -1 || nextOpen.index < nextClose)) {
        // 检查是否是自闭合标签 <p:sp .../>
        const gtIdx = slideXml.indexOf(">", nextOpen.index);
        if (gtIdx !== -1 && slideXml[gtIdx - 1] === "/") {
          if (depth === 0) {
            nodeEnd = gtIdx + 1;
            break;
          }
          scan = gtIdx + 1;
        } else {
          depth += 1;
          scan = (gtIdx === -1 ? nextOpen.index + matchedTag.length + 1 : gtIdx + 1);
        }
      } else if (nextClose !== -1) {
        depth -= 1;
        scan = nextClose + closeStr.length;
        if (depth <= 0) {
          nodeEnd = scan;
          break;
        }
      } else {
        break;
      }
    }

    if (nodeEnd === -1) {
      pos = nextLt + 1;
      continue;
    }

    const rawXml = slideXml.slice(nextLt, nodeEnd);
    const offMatch = rawXml.match(/<a:off\s+x="(-?\d+)"\s+y="(-?\d+)"/);
    const extMatch = rawXml.match(/<a:ext\s+cx="(\d+)"\s+cy="(\d+)"/);
    const hasCoords = Boolean(offMatch && extMatch);
    const rawWIn = extMatch ? parseInt(extMatch[1], 10) / EMU_PER_IN : 0;
    const rawHIn = extMatch ? parseInt(extMatch[2], 10) / EMU_PER_IN : 0;
    const xIn = offMatch ? Number((parseInt(offMatch[1], 10) / EMU_PER_IN).toFixed(2)) : 0;
    const yIn = offMatch ? Number((parseInt(offMatch[2], 10) / EMU_PER_IN).toFixed(2)) : 0;
    const wIn = extMatch ? Number(rawWIn.toFixed(rawWIn > 0 && rawWIn < 0.05 ? 3 : 2)) : 0;
    const hIn = extMatch ? Number(rawHIn.toFixed(rawHIn > 0 && rawHIn < 0.05 ? 3 : 2)) : 0;

    const spPrXml = rawXml.match(/<p:spPr[\s\S]*?<\/p:spPr>/)?.[0] || rawXml;
    const lnXml = spPrXml.match(/<a:ln\b[^>]*>[\s\S]*?<\/a:ln>/)?.[0] || "";
    const spPrBodyXml = lnXml ? spPrXml.replace(lnXml, "") : spPrXml;
    const hasGradFill = /<a:gradFill\b/.test(spPrBodyXml);
    const fillMatch = spPrBodyXml.match(/<a:solidFill>\s*<a:srgbClr\s+val="([0-9A-Fa-f]{6})"/);
    const gradHexes = hasGradFill
      ? Array.from(spPrBodyXml.matchAll(/<a:srgbClr\s+val="([0-9A-Fa-f]{6})"/g)).map((g) => g[1].toUpperCase())
      : [];
    const hasVisibleBorder = Boolean(lnXml) && !/<a:noFill\b/.test(lnXml);
    const borderColorMatch = hasVisibleBorder
      ? lnXml.match(/<a:solidFill>\s*<a:srgbClr\s+val="([0-9A-Fa-f]{6})"/)
      : null;
    const borderWMatch = hasVisibleBorder ? lnXml.match(/<a:ln\b[^>]*\bw="(\d+)"/) : null;
    const borderWidthPt = borderWMatch
      ? Number((parseInt(borderWMatch[1], 10) / 12700).toFixed(2))
      : borderColorMatch
      ? 1
      : 0;
    const dashMatch = hasVisibleBorder ? lnXml.match(/<a:prstDash\s+val="([^"]+)"/) : null;
    const texts = Array.from(rawXml.matchAll(/<a:t>([^<]*)<\/a:t>/g))
      .map((m) => m[1].trim())
      .filter(Boolean);

    elements.push({
      idx: seq++,
      tag: matchedTag,
      start: nextLt,
      end: nodeEnd,
      rawXml,
      xIn,
      yIn,
      wIn,
      hIn,
      hasCoords,
      fillHex: hasGradFill
        ? `GRAD(${gradHexes[0] || "MULTI"})`
        : fillMatch
        ? fillMatch[1].toUpperCase()
        : "",
      borderHex: borderColorMatch ? borderColorMatch[1].toUpperCase() : "",
      borderWidthPt,
      dash: dashMatch ? dashMatch[1] : "",
      text: texts.join(" ").slice(0, 140),
    });

    pos = nodeEnd;
  }

  return { spTreeStart, spTreeEnd, elements };
}

function sanitizeLayerText(text: string): string {
  return text.replace(/\s+/g, " ").replace(/"/g, "'").slice(0, 120);
}

function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * 原地修改单个形状节点内的文字（100% 保留原有字号、字体、颜色、粗细与样式！）
 */
function replaceNodeTextPreservingStyle(nodeXml: string, newText: string): string {
  const escaped = escapeXmlText(newText);
  let replacedFirst = false;
  return nodeXml.replace(/<a:t>[^<]*<\/a:t>/g, () => {
    if (!replacedFirst) {
      replacedFirst = true;
      return `<a:t>${escaped}</a:t>`;
    }
    return `<a:t></a:t>`;
  });
}

/**
 * 原地修改单个元素的坐标/尺寸/对齐方式（100% 保留所有圆角、边框、阴影、文字与字体！）
 */
function updateNodeBounds(
  nodeXml: string,
  patch: { x?: number; y?: number; w?: number; h?: number; align?: "l" | "ctr" | "r" }
): string {
  let out = nodeXml;
  if (patch.x !== undefined || patch.y !== undefined) {
    out = out.replace(/<a:off\s+x="(-?\d+)"\s+y="(-?\d+)"/, (_, oldX: string, oldY: string) => {
      const nx = patch.x !== undefined ? Math.round(patch.x * EMU_PER_IN) : parseInt(oldX, 10);
      const ny = patch.y !== undefined ? Math.round(patch.y * EMU_PER_IN) : parseInt(oldY, 10);
      return `<a:off x="${nx}" y="${ny}"`;
    });
  }
  if (patch.w !== undefined || patch.h !== undefined) {
    out = out.replace(/<a:ext\s+cx="(\d+)"\s+cy="(\d+)"/, (_, oldW: string, oldH: string) => {
      // 允许极细发丝线低至 2540 EMU（0.2pt / 0.0028in），不再强行顶回 12700 EMU（1pt）
      const nw = patch.w !== undefined ? Math.max(2540, Math.round(patch.w * EMU_PER_IN)) : parseInt(oldW, 10);
      const nh = patch.h !== undefined ? Math.max(2540, Math.round(patch.h * EMU_PER_IN)) : parseInt(oldH, 10);
      return `<a:ext cx="${nw}" cy="${nh}"`;
    });
  }
  if (patch.align) {
    out = out.replace(/(<a:pPr\b[^>]*?)\balgn="[^"]*"/g, `$1algn="${patch.align}"`);
    out = out.replace(/<a:pPr(?![^>]*\balgn=)([^>]*?)(\/?)>/g, `<a:pPr algn="${patch.align}"$1$2>`);
    out = out.replace(/<a:p>(?!\s*<a:pPr\b)/g, `<a:p><a:pPr algn="${patch.align}"/>`);
  }
  return out;
}

function assignNewShapeId(nodeXml: string, id: number): string {
  return nodeXml.replace(/(<p:cNvPr\b[^>]*\bid=")\d+(")/, `$1${id}$2`);
}

function countTextOccurrences(xml: string, text: string): number {
  if (!text) return 0;
  const escaped = escapeXmlText(text);
  return (xml.match(new RegExp(escaped.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) || []).length;
}

const NON_TEXT_ADDITION_STOPWORDS = new Set([
  "的",
  "了",
  "一",
  "一个",
  "一下",
  "一些",
  "一行",
  "一段",
  "一条",
  "一项",
  "一句",
  "个",
  "条",
  "项",
  "句",
  "行",
  "段",
  "排",
  "处",
  "组",
  "张",
  "块",
  "份",
  "枚",
  "类",
  "列",
  "层",
  "字",
  "文字",
  "字体",
  "文本",
  "内容",
  "颜色",
  "紫色",
  "蓝色",
  "红色",
  "绿色",
  "黄色",
  "黑色",
  "白色",
  "灰色",
  "金色",
  "渐变",
  "渐变层",
  "渐隐",
  "渐隐层",
  "羽化",
  "羽化层",
  "过渡",
  "过渡层",
  "遮罩",
  "遮罩层",
  "蒙版",
  "透明",
  "底色",
  "背景",
  "阴影",
  "边框",
  "描边",
  "圆角",
  "线条",
  "分割线",
  "横线",
  "竖线",
  "色块",
  "色带",
  "间距",
  "留白",
  "高度",
  "宽度",
  "字号",
  "效果",
  "样式",
]);

function isVisualEffectOrDeleteInstruction(instruction: string, hasDeletes = false, hasGradientOrFill = false): boolean {
  const text = (instruction || "").trim();
  if (!text) return true;
  // 1) 删除/移除语境下出现“之前添加的 / 刚新增的 / 添加的文字”属于过去时修饰语，绝不是要新增元素！
  const hasDeleteIntent = /(删除|删掉|删了|去掉|去除|移除|清除|撤掉|取消)/.test(text);
  const additionOnlyAsPastModifier =
    /(?:之前|刚才|刚刚|原|所|已|多出来的|多余的)?(?:添加|新增|加上|增加|补充)的/.test(text) &&
    !/(再加|并新增|同时新增|再添加|再补一个|新加一个)/.test(text);
  if (hasDeleteIntent && (additionOnlyAsPastModifier || hasDeletes)) {
    return true;
  }
  // 2) 视觉过渡/渐变/羽化/遮罩/阴影/边框/线条/间距/字号调整，绝不是新增文字标签！
  if (
    hasGradientOrFill ||
    /(渐变|渐隐|羽化|过渡层|遮罩|蒙版|透明到|阴影|边框|描边|圆角|分割线|虚线|实线|增加间距|增加留白|加大|加宽|加高|加粗|增加字号|增加高度|增加宽度)/.test(
      text
    )
  ) {
    return true;
  }
  return false;
}

function extractRequestedAdditionTerm(instruction: string): string {
  if (isVisualEffectOrDeleteInstruction(instruction)) return "";

  // 1) 优先提取显式引号内的目标文案（如：下面加一行“津南津彩”紫色字体 -> 「津南津彩」）
  const quotedMatch = instruction.match(
    /(?:再加|新增|添加|加上|增加|补充|补一个|加)[^“"「『\n]{0,12}[“"「『]([^”"」』\n]{1,30})[”"」』]/
  );
  if (quotedMatch?.[1]?.trim()) {
    return quotedMatch[1].trim();
  }

  // 2) 无引号时跳过全部中文量词（个/项/条/句/行/段/排/处/组/张/块等）与前置颜色/样式词
  const m = instruction.match(
    /(?:再加|新增|添加|加上|增加|补充|补一个|加)(?:一(?:个|项|条|句|行|段|排|处|组|张|块|份|枚)?|个|项|条|句|行|段|排|处|组|张|块|份|枚)?(?:(?:紫色|蓝色|红色|绿色|黄色|黑色|白色|灰色|金色|橙色|加粗|居中|大号|小号)(?:的)?(?:文字|字体|文本)?)?[“"「『']?\s*([\u4e00-\u9fa5A-Za-z0-9]{1,12})[”"」』']?/
  );
  const raw = (m?.[1] || "").trim();
  if (!raw || NON_TEXT_ADDITION_STOPWORDS.has(raw)) return "";
  // 若匹配到以“的”开头的过去时残片或含“透明/底色/渐变/过渡”描述语，直接视为非文本新增
  if (/^的/.test(raw) || /(渐变|渐隐|羽化|过渡|遮罩|透明|底色|背景|阴影|边框)/.test(raw)) {
    return "";
  }
  // 无引号输入“手机勾选项/手机标签”时，后缀是元素类型而不是物品名称，必须剥离；
  // 否则会把“手机勾选项”当成标签文字写进 PPT。
  const stripped = raw.replace(/(勾选框|勾选项|选项|标签|按钮|文本框|文本|文字|字体|模块)$/, "");
  const finalTerm = stripped || raw;
  if (!finalTerm || NON_TEXT_ADDITION_STOPWORDS.has(finalTerm)) return "";
  return finalTerm;
}

const NumericSchema = z.coerce.number();

const GradientStopSchema = z.object({
  posPct: NumericSchema.min(0).max(100),
  hex: z.string(),
  alphaPct: NumericSchema.min(0).max(100),
});

const GradientSpecSchema = z.object({
  direction: z.enum(["top_to_bottom", "bottom_to_top", "left_to_right", "right_to_left"]),
  stops: z.array(GradientStopSchema).min(2).max(6),
});

const TextUpdateSchema = z.object({
  idx: NumericSchema.int().min(0),
  newText: z.string(),
});

const TextStyleUpdateSchema = z.object({
  idx: NumericSchema.int().min(0),
  fontFamily: z.string().optional(),
  fontSizePt: NumericSchema.optional(),
  colorHex: z.string().optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  align: z.enum(["l", "ctr", "r"]).optional(),
});

const MoveResizeSchema = z.object({
  idx: NumericSchema.int().min(0),
  x: NumericSchema.optional(),
  y: NumericSchema.optional(),
  deltaX: NumericSchema.optional(),
  deltaY: NumericSchema.optional(),
  w: NumericSchema.optional(),
  h: NumericSchema.optional(),
  align: z.enum(["l", "ctr", "r"]).optional(),
});

const ShiftBandItemSchema = z.object({
  minY: NumericSchema,
  maxY: NumericSchema,
  deltaY: NumericSchema.optional(),
  deltaX: NumericSchema.optional(),
  excludeIndices: z.array(NumericSchema.int().min(0)).optional(),
});

const SwapVerticalBandsSchema = z.object({
  upperMinY: NumericSchema,
  upperMaxY: NumericSchema,
  lowerMinY: NumericSchema,
  lowerMaxY: NumericSchema,
  mode: z.enum(["swap", "move_lower_above_upper", "move_upper_below_lower"]).optional(),
  excludeIndices: z.array(NumericSchema.int().min(0)).optional(),
});

const FillUpdateSchema = z.object({
  idx: NumericSchema.int().min(0),
  solidHex: z.string().optional(),
  solidAlphaPct: NumericSchema.min(0).max(100).optional(),
  gradient: GradientSpecSchema.optional(),
  removeBorder: z.boolean().optional(),
  borderHex: z.string().optional(),
  borderWidthPt: NumericSchema.min(0).max(12).optional(),
});

const GradientRectSchema = z.object({
  x: NumericSchema,
  y: NumericSchema,
  w: NumericSchema,
  h: NumericSchema,
  direction: z.enum(["top_to_bottom", "bottom_to_top", "left_to_right", "right_to_left"]),
  stops: z.array(GradientStopSchema).min(2).max(6),
  insertAfterIdx: NumericSchema.int().min(0).optional(),
});

const DuplicateElementSchema = z.object({
  sourceIdx: NumericSchema.int().min(0),
  x: NumericSchema,
  y: NumericSchema,
  w: NumericSchema.optional(),
  h: NumericSchema.optional(),
  align: z.enum(["l", "ctr", "r"]).optional(),
  newText: z.string().optional(),
  insertAfterIdx: NumericSchema.int().min(0).optional(),
});

const PrimitiveElementSchema = z.object({
  kind: z.enum(["text", "rect", "checkbox"]),
  x: NumericSchema,
  y: NumericSchema,
  w: NumericSchema,
  h: NumericSchema,
  text: z.string().optional(),
  fontFamily: z.string().optional(),
  fontSizePt: NumericSchema.optional(),
  colorHex: z.string().optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  align: z.enum(["l", "ctr", "r"]).optional(),
  fillHex: z.string().optional(),
  borderHex: z.string().optional(),
  borderWidthPt: NumericSchema.optional(),
  insertAfterIdx: NumericSchema.int().min(0).optional(),
});

function sanitizeSurgicalPatchInput(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const obj = { ...(value as Record<string, unknown>) };

  const stripNullishOptionalKeys = (
    item: Record<string, unknown>,
    keepEmptyStringKeys: string[] = []
  ): Record<string, unknown> => {
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(item)) {
      if (v === null || v === undefined) continue;
      if (v === "" && !keepEmptyStringKeys.includes(k)) continue;
      cleaned[k] = v;
    }
    return cleaned;
  };

  const keepCompleteObjects = (
    raw: unknown,
    requiredKeys: string[],
    keepEmptyStringKeys: string[] = []
  ) => {
    if (!Array.isArray(raw)) return raw;
    return raw
      .filter((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return false;
        const rec = item as Record<string, unknown>;
        return requiredKeys.every((key) => {
          if (!(key in rec)) return false;
          const v = rec[key];
          if (v === null || v === undefined) return false;
          if (v === "" && !keepEmptyStringKeys.includes(key)) return false;
          return true;
        });
      })
      .map((item) => stripNullishOptionalKeys(item as Record<string, unknown>, keepEmptyStringKeys));
  };

  if (Array.isArray(obj.deleteIndices)) {
    obj.deleteIndices = obj.deleteIndices.filter(
      (item) => item !== null && item !== undefined && Number.isFinite(Number(item))
    );
  }
  obj.updateTexts = keepCompleteObjects(obj.updateTexts, ["idx", "newText"], ["newText"]);
  obj.updateTextStyles = keepCompleteObjects(obj.updateTextStyles, ["idx"]);
  obj.moveResize = keepCompleteObjects(obj.moveResize, ["idx"]);
  const rawFills = keepCompleteObjects(obj.updateFills, ["idx"]);
  obj.updateFills = Array.isArray(rawFills)
    ? rawFills.map((item) => {
        const rec = { ...(item as Record<string, unknown>) };
        if (rec.borderWidthPt !== undefined && Number.isFinite(Number(rec.borderWidthPt)) && Number(rec.borderWidthPt) <= 0) {
          rec.removeBorder = true;
          delete rec.borderWidthPt;
        }
        if (
          typeof rec.borderHex === "string" &&
          /^(none|transparent|null)$/i.test(rec.borderHex.trim())
        ) {
          rec.removeBorder = true;
          delete rec.borderHex;
        }
        return rec;
      })
    : rawFills;
  obj.addGradientRects = keepCompleteObjects(obj.addGradientRects, ["x", "y", "w", "h", "direction", "stops"]);
  if (Array.isArray(obj.expectedAddedTexts)) {
    obj.expectedAddedTexts = obj.expectedAddedTexts
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((s) => s.trim())
      .slice(0, 12);
  }
  obj.duplicateElements = keepCompleteObjects(obj.duplicateElements, ["sourceIdx", "x", "y"], ["newText"]);
  obj.addPrimitiveElements = keepCompleteObjects(obj.addPrimitiveElements, ["kind", "x", "y", "w", "h"], ["text"]);
  obj.shiftBands = keepCompleteObjects(obj.shiftBands, ["minY", "maxY"]);
  if (obj.swapVerticalBands && typeof obj.swapVerticalBands === "object" && !Array.isArray(obj.swapVerticalBands)) {
    const sw = obj.swapVerticalBands as Record<string, unknown>;
    const required = ["upperMinY", "upperMaxY", "lowerMinY", "lowerMaxY"];
    if (!required.every((k) => k in sw && sw[k] !== null && sw[k] !== undefined && Number.isFinite(Number(sw[k])))) {
      obj.swapVerticalBands = null;
    } else {
      obj.swapVerticalBands = stripNullishOptionalKeys(sw);
    }
  }
  return obj;
}

const SurgicalPatchSchema = z.object({
  changeSummary: z.string(),
  /** 由大模型直接推断本次是否要求向页面写入全新文本（为空数组表示删改/挪移/渐变/配色，无需校验新增文案） */
  expectedAddedTexts: z.array(z.string()).optional(),
  deleteIndices: z.array(NumericSchema.int().min(0)).optional(),
  updateTexts: z.array(TextUpdateSchema).optional(),
  updateTextStyles: z.array(TextStyleUpdateSchema).optional(),
  moveResize: z.array(MoveResizeSchema).optional(),
  updateFills: z.array(FillUpdateSchema).optional(),
  addGradientRects: z.array(GradientRectSchema).optional(),
  duplicateElements: z.array(DuplicateElementSchema).optional(),
  addPrimitiveElements: z.array(PrimitiveElementSchema).optional(),
  swapVerticalBands: SwapVerticalBandsSchema.nullable().optional(),
  shiftBands: z.array(ShiftBandItemSchema).optional(),
  shiftBand: z
    .object({
      minY: NumericSchema,
      maxY: NumericSchema,
      deltaY: NumericSchema,
    })
    .nullable()
    .optional(),
});

function cleanHex6(raw: string | undefined, fallback = "F8F5F0"): string {
  const c = (raw || "").replace(/^#/, "").trim().toUpperCase();
  return /^[0-9A-F]{6}$/.test(c) ? c : fallback;
}

function directionToOoxmlAng(dir: "top_to_bottom" | "bottom_to_top" | "left_to_right" | "right_to_left"): number {
  switch (dir) {
    case "left_to_right":
      return 0;
    case "top_to_bottom":
      return 5400000;
    case "right_to_left":
      return 10800000;
    case "bottom_to_top":
      return 16200000;
  }
}

function buildOoxmlGradFillXml(spec: z.infer<typeof GradientSpecSchema>): string {
  const ang = directionToOoxmlAng(spec.direction);
  const sortedStops = [...spec.stops].sort((a, b) => a.posPct - b.posPct);
  const gsXml = sortedStops
    .map((s) => {
      const pos = Math.max(0, Math.min(100000, Math.round(s.posPct * 1000)));
      const alpha = Math.max(0, Math.min(100000, Math.round(s.alphaPct * 1000)));
      const hex = cleanHex6(s.hex, "F8F5F0");
      return `<a:gs pos="${pos}"><a:srgbClr val="${hex}"><a:alpha val="${alpha}"/></a:srgbClr></a:gs>`;
    })
    .join("");
  return `<a:gradFill rotWithShape="1"><a:gsLst>${gsXml}</a:gsLst><a:lin ang="${ang}" scaled="1"/></a:gradFill>`;
}

function buildBorderlessGradientRectNode(params: {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  direction: "top_to_bottom" | "bottom_to_top" | "left_to_right" | "right_to_left";
  stops: Array<{ posPct: number; hex: string; alphaPct: number }>;
}): string {
  const xEmu = Math.round(params.x * EMU_PER_IN);
  const yEmu = Math.round(params.y * EMU_PER_IN);
  const wEmu = Math.max(12700, Math.round(params.w * EMU_PER_IN));
  const hEmu = Math.max(12700, Math.round(params.h * EMU_PER_IN));
  const gradXml = buildOoxmlGradFillXml({ direction: params.direction, stops: params.stops });
  return `<p:sp><p:nvSpPr><p:cNvPr id="${params.id}" name="GradientOverlay_${params.id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${xEmu}" y="${yEmu}"/><a:ext cx="${wEmu}" cy="${hEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${gradXml}<a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
}

function normalizeOoxmlFontFamily(raw: string | undefined): string {
  const s = (raw || "").trim().replace(/["'<>]/g, "");
  if (!s) return "PingFang SC";
  const lower = s.toLowerCase();
  if (/行楷|xingkai/.test(lower)) return "STXingkai";
  if (/楷体|楷书|kaiti/.test(lower)) return "STKaiti";
  if (/仿宋|fangsong/.test(lower)) return "STFangsong";
  if (/宋体|songti|simsun|stsong/.test(lower)) return "STSong";
  if (/圆体|幼圆|yuanti|youyuan/.test(lower)) return "Yuanti SC";
  if (/隶书|lisu|baoli/.test(lower)) return "LiSu";
  if (/微软雅黑|yahei/.test(lower)) return "Microsoft YaHei";
  if (/黑体|simhei|heiti/.test(lower)) return "PingFang SC";
  return s;
}

function upsertXmlAttr(attrs: string, name: string, value: string): string {
  const re = new RegExp(`\\b${name}="[^"]*"`);
  if (re.test(attrs)) return attrs.replace(re, `${name}="${value}"`);
  return `${attrs} ${name}="${value}"`;
}

/**
 * 原地修改节点内所有文字的字体、字号、颜色、粗细、斜体、下划线与对齐（绝不新建重复文本框，100% 保留坐标与背景！）
 */
function applyTextStylePatchToNode(
  nodeXml: string,
  patch: {
    fontFamily?: string;
    fontSizePt?: number;
    colorHex?: string;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    align?: "l" | "ctr" | "r";
  }
): string {
  let out = nodeXml;

  // 若 <a:r> 缺少 <a:rPr>，先补齐空 <a:rPr>
  out = out.replace(/<a:r>(?!\s*<a:rPr\b)/g, `<a:r><a:rPr lang="zh-CN"></a:rPr>`);
  // 展开自闭合 <a:rPr .../> 以便安全写入子节点
  out = out.replace(/<a:rPr\b([^>]*?)\/>/g, `<a:rPr$1></a:rPr>`);

  const szStr =
    patch.fontSizePt !== undefined
      ? String(Math.round(Math.max(5, Math.min(96, patch.fontSizePt)) * 100))
      : undefined;
  const fontFace = patch.fontFamily ? escapeXmlText(normalizeOoxmlFontFamily(patch.fontFamily)) : undefined;
  const fillColorHex = patch.colorHex ? cleanHex6(patch.colorHex, "1F2937") : undefined;

  out = out.replace(/<a:rPr\b([^>]*)>([\s\S]*?)<\/a:rPr>/g, (_, rawAttrs: string, rawInner: string) => {
    let attrs = rawAttrs;
    let inner = rawInner;

    if (szStr !== undefined) attrs = upsertXmlAttr(attrs, "sz", szStr);
    if (patch.bold !== undefined) attrs = upsertXmlAttr(attrs, "b", patch.bold ? "1" : "0");
    if (patch.italic !== undefined) attrs = upsertXmlAttr(attrs, "i", patch.italic ? "1" : "0");
    if (patch.underline !== undefined) attrs = upsertXmlAttr(attrs, "u", patch.underline ? "sng" : "none");

    if (fillColorHex) {
      const fillXml = `<a:solidFill><a:srgbClr val="${fillColorHex}"/></a:solidFill>`;
      if (/<a:solidFill[\s\S]*?<\/a:solidFill>/.test(inner)) {
        inner = inner.replace(/<a:solidFill[\s\S]*?<\/a:solidFill>/, fillXml);
      } else {
        // OOXML 规定 fillProperties 必须在 latin/ea 字体节点之前
        inner = `${fillXml}${inner}`;
      }
    }

    if (fontFace) {
      const latinTag = `<a:latin typeface="${fontFace}"/>`;
      const eaTag = `<a:ea typeface="${fontFace}"/>`;
      if (/<a:latin\b[^>]*\/?>/.test(inner)) {
        inner = inner.replace(/<a:latin\b[^>]*\/?>/, latinTag);
      } else {
        inner = `${inner}${latinTag}`;
      }
      if (/<a:ea\b[^>]*\/?>/.test(inner)) {
        inner = inner.replace(/<a:ea\b[^>]*\/?>/, eaTag);
      } else {
        inner = `${inner}${eaTag}`;
      }
    }

    return `<a:rPr${attrs}>${inner}</a:rPr>`;
  });

  if (szStr !== undefined) {
    out = out.replace(/<a:endParaRPr\b([^>]*?)(\/?)>/g, (_, rawAttrs: string, slash: string) => {
      return `<a:endParaRPr${upsertXmlAttr(rawAttrs, "sz", szStr)}${slash}>`;
    });
  }

  if (patch.align) {
    out = updateNodeBounds(out, { align: patch.align });
  }

  return out;
}

function buildPrimitiveElementNode(params: {
  id: number;
  kind: "text" | "rect" | "checkbox";
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  fontFamily?: string;
  fontSizePt?: number;
  colorHex?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: "l" | "ctr" | "r";
  fillHex?: string;
  borderHex?: string;
  borderWidthPt?: number;
}): string {
  const xEmu = Math.round(params.x * EMU_PER_IN);
  const yEmu = Math.round(params.y * EMU_PER_IN);
  const minSizeEmu = params.kind === "rect" ? 2540 : 12700;
  const wEmu = Math.max(minSizeEmu, Math.round(params.w * EMU_PER_IN));
  const hEmu = Math.max(minSizeEmu, Math.round(params.h * EMU_PER_IN));

  let fillXml = "<a:noFill/>";
  if (params.kind === "checkbox") {
    fillXml = `<a:solidFill><a:srgbClr val="${cleanHex6(params.fillHex, "FFFFFF")}"/></a:solidFill>`;
  } else if (params.kind === "rect" && params.fillHex) {
    fillXml = `<a:solidFill><a:srgbClr val="${cleanHex6(params.fillHex, "F8F5F0")}"/></a:solidFill>`;
  }

  let lineXml = "<a:ln><a:noFill/></a:ln>";
  if (params.kind === "checkbox" || params.borderHex) {
    const borderHex = cleanHex6(params.borderHex, params.kind === "checkbox" ? "1F2937" : "CBD5E1");
    const widthEmu = Math.max(6350, Math.round((params.borderWidthPt || (params.kind === "checkbox" ? 1 : 0.75)) * 12700));
    lineXml = `<a:ln w="${widthEmu}"><a:solidFill><a:srgbClr val="${borderHex}"/></a:solidFill></a:ln>`;
  }

  const fontSize = Math.max(5, Math.min(72, params.fontSizePt || 10));
  const fontFace = escapeXmlText(normalizeOoxmlFontFamily(params.fontFamily));
  const colorHex = cleanHex6(params.colorHex, "1F2937");
  const align = params.align || "l";
  const text = params.text || "";
  const styleAttrs = `${params.bold ? ' b="1"' : ""}${params.italic ? ' i="1"' : ""}${params.underline ? ' u="sng"' : ""}`;
  const txBody = text
    ? `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="${align}"/><a:r><a:rPr lang="zh-CN" sz="${Math.round(fontSize * 100)}"${styleAttrs}><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill><a:latin typeface="${fontFace}"/><a:ea typeface="${fontFace}"/></a:rPr><a:t>${escapeXmlText(text)}</a:t></a:r><a:endParaRPr lang="zh-CN" sz="${Math.round(fontSize * 100)}"/></a:p></p:txBody>`
    : "";

  const nameKind = params.kind === "checkbox" ? "Checkbox" : params.kind === "text" ? "TextBox" : "Rect";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${params.id}" name="${nameKind}_${params.id}"/><p:cNvSpPr${params.kind === "text" ? ' txBox="1"' : ""}/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${xEmu}" y="${yEmu}"/><a:ext cx="${wEmu}" cy="${hEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fillXml}${lineXml}</p:spPr>${txBody}</p:sp>`;
}

function applyFillPatchToNode(
  nodeXml: string,
  patch: {
    solidHex?: string;
    solidAlphaPct?: number;
    gradient?: z.infer<typeof GradientSpecSchema>;
    removeBorder?: boolean;
    borderHex?: string;
    borderWidthPt?: number;
  }
): string {
  let out = nodeXml;
  let newFillXml = "";
  if (patch.gradient) {
    newFillXml = buildOoxmlGradFillXml(patch.gradient);
  } else if (patch.solidHex) {
    const hex = cleanHex6(patch.solidHex, "F8F5F0");
    if (patch.solidAlphaPct !== undefined && patch.solidAlphaPct < 100) {
      const a = Math.max(0, Math.min(100000, Math.round(patch.solidAlphaPct * 1000)));
      newFillXml = `<a:solidFill><a:srgbClr val="${hex}"><a:alpha val="${a}"/></a:srgbClr></a:solidFill>`;
    } else {
      newFillXml = `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;
    }
  }

  if (newFillXml) {
    out = out.replace(/<p:spPr[\s\S]*?<\/p:spPr>/, (spPr) => {
      // 剥离 <a:ln> 单独保护，绝不误改边框里的 <a:solidFill>
      const lnMatch = spPr.match(/<a:ln\b[^>]*>[\s\S]*?<\/a:ln>/);
      const lnPlaceholder = "__LN_BLOCK_PLACEHOLDER__";
      let body = lnMatch ? spPr.replace(lnMatch[0], lnPlaceholder) : spPr;
      if (/<a:gradFill[\s\S]*?<\/a:gradFill>/.test(body)) {
        body = body.replace(/<a:gradFill[\s\S]*?<\/a:gradFill>/, newFillXml);
      } else if (/<a:solidFill[\s\S]*?<\/a:solidFill>/.test(body)) {
        body = body.replace(/<a:solidFill[\s\S]*?<\/a:solidFill>/, newFillXml);
      } else if (/<a:noFill\s*\/>/.test(body)) {
        body = body.replace(/<a:noFill\s*\/>/, newFillXml);
      } else {
        body = body.replace("</p:spPr>", `${newFillXml}</p:spPr>`);
      }
      return lnMatch ? body.replace(lnPlaceholder, lnMatch[0]) : body;
    });
  }

  const shouldRemoveBorder =
    Boolean(patch.removeBorder) ||
    Boolean(patch.gradient) ||
    (patch.borderWidthPt !== undefined && patch.borderWidthPt <= 0);

  if (shouldRemoveBorder) {
    out = out.replace(/<p:spPr[\s\S]*?<\/p:spPr>/, (spPr) => {
      if (/<a:ln\b[^>]*>[\s\S]*?<\/a:ln>/.test(spPr)) {
        return spPr.replace(/<a:ln\b[^>]*>[\s\S]*?<\/a:ln>/, "<a:ln><a:noFill/></a:ln>");
      }
      if (/<a:ln\b[^>]*\/>/.test(spPr)) {
        return spPr.replace(/<a:ln\b[^>]*\/>/, "<a:ln><a:noFill/></a:ln>");
      }
      return spPr.replace("</p:spPr>", "<a:ln><a:noFill/></a:ln></p:spPr>");
    });
  } else if (patch.borderHex !== undefined || patch.borderWidthPt !== undefined) {
    out = out.replace(/<p:spPr[\s\S]*?<\/p:spPr>/, (spPr) => {
      const existingLn =
        spPr.match(/<a:ln\b[^>]*>[\s\S]*?<\/a:ln>/)?.[0] ||
        spPr.match(/<a:ln\b[^>]*\/>/)?.[0] ||
        "";
      const existingColor = existingLn.match(/<a:srgbClr\s+val="([0-9A-Fa-f]{6})"/)?.[1] || "CBD5E1";
      const existingW = existingLn.match(/\bw="(\d+)"/)?.[1];
      const existingDash = existingLn.match(/<a:prstDash\s+val="([^"]+)"/)?.[1];
      const finalHex = patch.borderHex ? cleanHex6(patch.borderHex, existingColor) : existingColor;
      const finalW =
        patch.borderWidthPt !== undefined
          ? Math.max(2540, Math.round(patch.borderWidthPt * 12700))
          : existingW
          ? parseInt(existingW, 10)
          : 6350;
      const dashXml = existingDash ? `<a:prstDash val="${existingDash}"/>` : "";
      const nextLn = `<a:ln w="${finalW}"><a:solidFill><a:srgbClr val="${finalHex}"/></a:solidFill>${dashXml}</a:ln>`;
      if (existingLn) {
        return spPr.replace(existingLn, nextLn);
      }
      return spPr.replace("</p:spPr>", `${nextLn}</p:spPr>`);
    });
  }
  return out;
}

/**
 * 写入任何修改前，自动备份原幻灯片 XML 与 rels，支持随时撤销还原！
 */
export async function backupSlideSnapshot(params: {
  fileName: string;
  slideIndex: number;
  slideXml: string;
  relsXml: string;
}): Promise<void> {
  try {
    const { syncDir } = getWorkBuddyPaths();
    const safeDir = params.fileName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]/g, "_");
    const backupDir = path.join(syncDir, "backups", safeDir);
    await fs.mkdir(backupDir, { recursive: true });
    const snapPath = path.join(backupDir, `slide${params.slideIndex}_${Date.now()}.json`);
    await fs.writeFile(
      snapPath,
      JSON.stringify({
        fileName: params.fileName,
        slideIndex: params.slideIndex,
        savedAt: new Date().toISOString(),
        slideXml: params.slideXml,
        relsXml: params.relsXml,
      }),
      "utf-8"
    );
    // 每页仅保留最近 5 份快照
    const files = (await fs.readdir(backupDir))
      .filter((f) => f.startsWith(`slide${params.slideIndex}_`) && f.endsWith(".json"))
      .sort()
      .reverse();
    for (const stale of files.slice(5)) {
      await fs.unlink(path.join(backupDir, stale)).catch(() => {});
    }
  } catch {
    // non-fatal
  }
}

/**
 * 撤销恢复某页幻灯片到最近一次修改前的原版 XML 快照！
 */
export async function restoreSlideFromBackup(params: {
  project: Project;
  slideNumber: number;
  hintText?: string;
  preferredFileName?: string | null;
}): Promise<{ fileName: string; slideIndex: number; totalSlides: number; restoredFrom: string }> {
  const targetFile = await findTargetPptxFileForProject(
    params.project,
    params.hintText || "",
    params.preferredFileName
  );
  if (!targetFile) {
    throw new Error("收件箱中未找到对应的 .pptx 文件。");
  }

  const rawBuf = await fs.readFile(targetFile.fullPath);
  const zip = await JSZip.loadAsync(rawBuf);
  const orderedRestoreParts = await getOrderedSlideParts(zip);
  const totalSlides = orderedRestoreParts.length;
  const resolvedIdx =
    params.slideNumber === -1 ? totalSlides : Math.max(1, Math.min(totalSlides, params.slideNumber));

  const { syncDir } = getWorkBuddyPaths();
  const safeDir = targetFile.fileName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]/g, "_");
  const backupDir = path.join(syncDir, "backups", safeDir);

  let snaps: string[] = [];
  try {
    snaps = (await fs.readdir(backupDir))
      .filter((f) => f.startsWith(`slide${resolvedIdx}_`) && f.endsWith(".json"))
      .sort()
      .reverse();
  } catch {
    snaps = [];
  }

  if (snaps.length === 0) {
    throw new Error(`第 ${resolvedIdx} 页暂无可撤销的历史快照。`);
  }

  const latestSnapPath = path.join(backupDir, snaps[0]);
  const snap = JSON.parse(await fs.readFile(latestSnapPath, "utf-8")) as {
    slideXml: string;
    relsXml: string;
    savedAt: string;
  };

  const restorePart = orderedRestoreParts[resolvedIdx - 1];
  if (!restorePart) {
    throw new Error(`第 ${resolvedIdx} 页在当前放映序列中不存在，无法恢复快照。`);
  }
  zip.file(restorePart.slidePath, snap.slideXml);
  if (snap.relsXml) {
    zip.file(restorePart.relsPath, snap.relsXml);
  }

  const outBuf = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
  const tmpPath = `${targetFile.fullPath}.tmp-${Date.now()}`;
  await fs.writeFile(tmpPath, outBuf);
  await fs.rename(tmpPath, targetFile.fullPath);
  invalidateWorkBuddySnapshotCache();

  return {
    fileName: targetFile.fileName,
    slideIndex: resolvedIdx,
    totalSlides,
    restoredFrom: snap.savedAt,
  };
}



type SurgicalPatchValue = z.infer<typeof SurgicalPatchSchema>;

function isCheckboxLike(el: ParsedXmlNodeEntry): boolean {
  if (!el.hasCoords || el.text.trim()) return false;
  if (el.wIn < 0.08 || el.wIn > 0.36 || el.hIn < 0.08 || el.hIn > 0.36) return false;
  const ratio = el.wIn / Math.max(0.001, el.hIn);
  return ratio >= 0.72 && ratio <= 1.38;
}

function plannedAdditionAlreadyCoversTerm(
  patch: SurgicalPatchValue,
  elements: ParsedXmlNodeEntry[],
  term: string
): boolean {
  if ((patch.duplicateElements || []).some((d) => (d.newText || "").includes(term))) return true;
  if ((patch.addPrimitiveElements || []).some((p) => (p.text || "").includes(term))) return true;
  return (patch.updateTexts || []).some((u) => {
    if (!u.newText.includes(term)) return false;
    const source = elements.find((el) => el.idx === u.idx);
    const before = (source?.text || "").trim();
    // 覆盖原有“手册/作品”等非空标签并不是新增，只能算改名；
    // 且目标节点必须真实存在 <a:t> 文本节点，否则 updateTexts 在 XML 层面根本写不进去。
    const hasWritableTextRun = /<a:t[\s>]/.test(source?.rawXml || "");
    return hasWritableTextRun && (!before || /^(待补充|占位|空白|placeholder)$/i.test(before));
  });
}

/**
 * 大模型漏输出新增指令时的确定性执行补全器。
 * 原则：不是失败道歉，而是根据当前页真实图层自动补齐可执行新增计划。
 * 对“清单/勾选项”会识别小方框+标签行，复制原有样式并均匀重排；无清单模板时退化为原生勾选框/文本框。
 */
export function autoCompleteMissingAdditionPatch(params: {
  patch: SurgicalPatchValue;
  elements: ParsedXmlNodeEntry[];
  normalizedInstruction: string;
  slideWidthIn: number;
  slideHeightIn: number;
}): { autoCompleted: boolean; strategy: "existing_duplicate_retrofit" | "existing_checkbox_completion" | "checklist_row_clone" | "primitive_fallback" | null } {
  const { patch, elements, normalizedInstruction, slideWidthIn, slideHeightIn } = params;
  const hasDeletes = (patch.deleteIndices || []).length > 0;
  const hasGradOrFill = (patch.addGradientRects || []).length > 0 || (patch.updateFills || []).length > 0;
  if (isVisualEffectOrDeleteInstruction(normalizedInstruction, hasDeletes, hasGradOrFill)) {
    return { autoCompleted: false, strategy: null };
  }
  // 模型已经真实输出了带文字的原生新增元素或带新文字的复制元素，说明模型已完整落地新增任务，
  // 绝不再二次兜底凭空多造多余文本框！
  const modelAlreadyAddedText =
    (patch.addPrimitiveElements || []).some((p) => Boolean(p.text?.trim())) ||
    (patch.duplicateElements || []).some((d) => Boolean(d.newText?.trim()));
  if (modelAlreadyAddedText) {
    return { autoCompleted: false, strategy: null };
  }
  const asksToAdd = /(再加|新增|添加|加上|加一个|加一项|补充|补一个|增加)/.test(normalizedInstruction);
  if (!asksToAdd) return { autoCompleted: false, strategy: null };
  const term = extractRequestedAdditionTerm(normalizedInstruction);
  if (!term || !/[\u4e00-\u9fa5A-Za-z0-9]/.test(term)) return { autoCompleted: false, strategy: null };
  const deleteSet = new Set(patch.deleteIndices || []);
  const availableElements = elements.filter((el) => !deleteSet.has(el.idx));
  if (plannedAdditionAlreadyCoversTerm(patch, availableElements, term)) return { autoCompleted: false, strategy: null };

  patch.duplicateElements = patch.duplicateElements || [];
  patch.addPrimitiveElements = patch.addPrimitiveElements || [];
  patch.moveResize = patch.moveResize || [];

  // 1) 模型已经复制了一个文本元素但忘了写入目标文字：直接 retrofit，避免重复添加一组框。
  const retroTextDup = patch.duplicateElements.find((d) => {
    const source = availableElements.find((el) => el.idx === d.sourceIdx);
    return Boolean(source?.text.trim()) && !(d.newText || "").includes(term);
  });
  if (retroTextDup) {
    retroTextDup.newText = term;
    // 只复制文字并不等于完整新增勾选项；若模型没有同时复制小方框，系统自动补一个原生勾选框。
    const hasCheckboxDup = patch.duplicateElements.some((d) => {
      const source = availableElements.find((el) => el.idx === d.sourceIdx);
      return Boolean(source && isCheckboxLike(source));
    });
    if (!hasCheckboxDup && /(勾选|清单|检查|离场|物品|携带)/.test(normalizedInstruction)) {
      patch.addPrimitiveElements.push({
        kind: "checkbox",
        x: Math.max(0.2, retroTextDup.x - 0.24),
        y: retroTextDup.y + 0.02,
        w: 0.16,
        h: 0.16,
      });
    }
    patch.changeSummary = `${patch.changeSummary}（系统已自动补全新增文字「${term}」）`;
    return { autoCompleted: true, strategy: "existing_duplicate_retrofit" };
  }

  // 2) 模型只复制了小方框但没配文字：保留这个框，直接补齐真实文字标签，避免再多复制一组造成孤儿框。
  const checkboxDup = patch.duplicateElements.find((d) => {
    const source = availableElements.find((el) => el.idx === d.sourceIdx);
    return Boolean(source && isCheckboxLike(source));
  });
  if (checkboxDup) {
    patch.addPrimitiveElements.push({
      kind: "text",
      x: checkboxDup.x + (checkboxDup.w || 0.16) + 0.08,
      y: checkboxDup.y - 0.02,
      w: 0.9,
      h: 0.2,
      text: term,
      fontSizePt: 10,
      colorHex: "1F2937",
    });
    patch.changeSummary = `${patch.changeSummary}（系统已为新增勾选框补齐「${term}」文字）`;
    return { autoCompleted: true, strategy: "existing_checkbox_completion" };
  }

  // 3) 识别“同一行多个小方框 + 右侧文字标签”的清单结构，复制样式并重排。
  const boxCandidates = availableElements.filter(isCheckboxLike).sort((a, b) => a.yIn - b.yIn || a.xIn - b.xIn);
  const rows: Array<{ y: number; boxes: ParsedXmlNodeEntry[]; labels: ParsedXmlNodeEntry[] }> = [];
  for (const box of boxCandidates) {
    let row = rows.find((r) => Math.abs(r.y - box.yIn) <= 0.07);
    if (!row) {
      row = { y: box.yIn, boxes: [], labels: [] };
      rows.push(row);
    }
    row.boxes.push(box);
  }

  const scoredRows = rows
    .map((row) => {
      const boxes = [...row.boxes].sort((a, b) => a.xIn - b.xIn);
      const labels: ParsedXmlNodeEntry[] = [];
      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        const nextBoxX = boxes[i + 1]?.xIn ?? Number.POSITIVE_INFINITY;
        const boxCenterY = box.yIn + box.hIn / 2;
        const label = availableElements
          .filter((el) => {
            if (!el.hasCoords || !el.text.trim()) return false;
            const centerY = el.yIn + el.hIn / 2;
            return (
              Math.abs(centerY - boxCenterY) <= 0.16 &&
              el.xIn >= box.xIn + box.wIn - 0.03 &&
              el.xIn < nextBoxX + 0.18
            );
          })
          .sort((a, b) => a.xIn - b.xIn)[0];
        if (label) labels.push(label);
      }
      return { y: row.y, boxes, labels };
    })
    .filter((row) => row.boxes.length >= 2 && row.labels.length >= 2)
    .sort((a, b) => b.boxes.length - a.boxes.length || b.y - a.y);

  const checklistIntent = /(勾选|清单|检查|离场|物品|携带)/.test(normalizedInstruction);
  const row = scoredRows[0];
  if (checklistIntent && row) {
    const boxes = row.boxes;
    const firstBox = boxes[0];
    const lastBox = boxes[boxes.length - 1];
    const associated = boxes.map((box, i) => {
      const nextBoxX = boxes[i + 1]?.xIn ?? Number.POSITIVE_INFINITY;
      const centerY = box.yIn + box.hIn / 2;
      const label = row.labels
        .filter((el) => {
          const cy = el.yIn + el.hIn / 2;
          return Math.abs(cy - centerY) <= 0.16 && el.xIn >= box.xIn + box.wIn - 0.03 && el.xIn < nextBoxX + 0.18;
        })
        .sort((a, b) => a.xIn - b.xIn)[0];
      return { box, label };
    }).filter((pair): pair is { box: ParsedXmlNodeEntry; label: ParsedXmlNodeEntry } => Boolean(pair.label));

    if (associated.length >= 2) {
      const countAfter = associated.length + 1;
      const startX = firstBox.xIn;
      const contentRight = Math.max(
        ...associated.map((pair) => pair.label.xIn + pair.label.wIn),
        ...boxes.map((b) => b.xIn + b.wIn)
      );
      const rightLimit = Math.min(slideWidthIn - 0.5, Math.max(contentRight, slideWidthIn - 0.72));
      const slot = Math.max(0.72, (rightLimit - startX) / countAfter);
      const labelOffset = associated.reduce((acc, pair) => acc + (pair.label.xIn - pair.box.xIn), 0) / associated.length;
      const naturalLabelW = associated.reduce((acc, pair) => acc + pair.label.wIn, 0) / associated.length;
      const labelW = Math.max(0.45, Math.min(naturalLabelW, slot - labelOffset - 0.04));
      const lastPair = associated[associated.length - 1];

      associated.forEach((pair, i) => {
        const nx = startX + i * slot;
        patch.moveResize!.push({ idx: pair.box.idx, x: nx });
        patch.moveResize!.push({ idx: pair.label.idx, x: nx + labelOffset, w: labelW });
      });

      const newX = startX + (countAfter - 1) * slot;
      patch.duplicateElements.push({
        sourceIdx: lastPair.box.idx,
        x: newX,
        y: lastPair.box.yIn,
        w: lastPair.box.wIn,
        h: lastPair.box.hIn,
        insertAfterIdx: lastPair.box.idx,
      });
      patch.duplicateElements.push({
        sourceIdx: lastPair.label.idx,
        x: newX + labelOffset,
        y: lastPair.label.yIn,
        w: labelW,
        h: lastPair.label.hIn,
        newText: term,
        insertAfterIdx: lastPair.label.idx,
      });
      patch.changeSummary = `${patch.changeSummary}（系统已识别清单结构并自动补齐「${term}」勾选项）`;
      return { autoCompleted: true, strategy: "checklist_row_clone" };
    }
  }

  // 3) 通用兜底：没有可复制模板时，也创建真实原生元素，而不是让模型用 summary 伪装成功。
  const x = 0.55;
  const y = Math.max(0.65, slideHeightIn - 1.55);
  if (checklistIntent) {
    patch.addPrimitiveElements.push({ kind: "checkbox", x, y: y + 0.02, w: 0.16, h: 0.16 });
    patch.addPrimitiveElements.push({
      kind: "text",
      x: x + 0.24,
      y,
      w: Math.min(1.4, slideWidthIn - x - 0.8),
      h: 0.22,
      text: term,
      fontSizePt: 10,
      colorHex: "1F2937",
    });
  } else {
    patch.addPrimitiveElements.push({
      kind: "text",
      x,
      y,
      w: Math.min(3.2, slideWidthIn - 1.1),
      h: 0.28,
      text: term,
      fontSizePt: 11,
      colorHex: "1F2937",
    });
  }
  patch.changeSummary = `${patch.changeSummary}（系统已自动创建原生新增元素「${term}」）`;
  return { autoCompleted: true, strategy: "primitive_fallback" };
}

export interface SurgicalPatchApplicationResult {
  updatedXml: string;
  xmlChanged: boolean;
  deletedCount: number;
  movedCount: number;
  textUpdatedCount: number;
  textStyleUpdatedCount: number;
  fillUpdatedCount: number;
  gradientAddedCount: number;
  duplicatedCount: number;
  primitiveAddedCount: number;
}

function isFullSlideBackgroundElement(
  el: ParsedXmlNodeEntry,
  slideWidthIn: number,
  slideHeightIn: number
): boolean {
  if (!el.hasCoords) return false;
  return el.wIn >= slideWidthIn * 0.82 && el.hIn >= slideHeightIn * 0.72;
}

function elementBelongsToVerticalBand(
  el: ParsedXmlNodeEntry,
  minY: number,
  maxY: number,
  slideWidthIn: number,
  slideHeightIn: number
): boolean {
  if (!el.hasCoords || isFullSlideBackgroundElement(el, slideWidthIn, slideHeightIn)) return false;
  const top = el.yIn;
  const bottom = el.yIn + el.hIn;
  const center = el.yIn + el.hIn / 2;
  const span = Math.max(0.05, maxY - minY);
  if (top >= minY - 0.04 && bottom <= maxY + 0.06) return true;
  if (center >= minY - 0.02 && center <= maxY + 0.02 && el.hIn <= span + 0.25) return true;
  return false;
}

/**
 * 原子化纵向区块互换/重排计算器：
 * 自动囊括上下区间内的所有关联图形（含无文字底卡、分割线、下划线等），排除全页底色，
 * 通过封闭公式严格保持 [uTop .. lBottom] 总垂直跨度守恒，彻底杜绝漏移下划线或与上下模块碰撞重叠！
 */
function computeSwapVerticalBandsDeltas(params: {
  elements: ParsedXmlNodeEntry[];
  deleteSet: Set<number>;
  spec: z.infer<typeof SwapVerticalBandsSchema>;
  slideWidthIn: number;
  slideHeightIn: number;
}): Map<number, { dx: number; dy: number }> {
  const { elements, deleteSet, spec, slideWidthIn, slideHeightIn } = params;
  const deltaMap = new Map<number, { dx: number; dy: number }>();
  const excludeSet = new Set(spec.excludeIndices || []);

  const uMin = Math.min(spec.upperMinY, spec.upperMaxY);
  const uMax = Math.max(spec.upperMinY, spec.upperMaxY);
  const lMin = Math.min(spec.lowerMinY, spec.lowerMaxY);
  const lMax = Math.max(spec.lowerMinY, spec.lowerMaxY);
  const uMid = (uMin + uMax) / 2;
  const lMid = (lMin + lMax) / 2;

  const upperEls: ParsedXmlNodeEntry[] = [];
  const lowerEls: ParsedXmlNodeEntry[] = [];

  for (const el of elements) {
    if (deleteSet.has(el.idx) || excludeSet.has(el.idx)) continue;
    const inUpper = elementBelongsToVerticalBand(el, uMin, uMax, slideWidthIn, slideHeightIn);
    const inLower = elementBelongsToVerticalBand(el, lMin, lMax, slideWidthIn, slideHeightIn);
    if (inUpper && inLower) {
      const c = el.yIn + el.hIn / 2;
      if (Math.abs(c - uMid) <= Math.abs(c - lMid)) upperEls.push(el);
      else lowerEls.push(el);
    } else if (inUpper) {
      upperEls.push(el);
    } else if (inLower) {
      lowerEls.push(el);
    }
  }

  if (upperEls.length === 0 || lowerEls.length === 0) return deltaMap;

  const uTop = Math.min(...upperEls.map((e) => e.yIn));
  const uBottom = Math.max(...upperEls.map((e) => e.yIn + e.hIn));
  const lTop = Math.min(...lowerEls.map((e) => e.yIn));
  const lBottom = Math.max(...lowerEls.map((e) => e.yIn + e.hIn));
  if (lTop < uTop - 0.05) return deltaMap;

  const upperSet = new Set(upperEls.map((e) => e.idx));
  const lowerSet = new Set(lowerEls.map((e) => e.idx));
  const middleEls = elements.filter((el) => {
    if (deleteSet.has(el.idx) || excludeSet.has(el.idx)) return false;
    if (upperSet.has(el.idx) || lowerSet.has(el.idx)) return false;
    if (!el.hasCoords || isFullSlideBackgroundElement(el, slideWidthIn, slideHeightIn)) return false;
    return el.yIn >= uBottom - 0.05 && el.yIn + el.hIn <= lTop + 0.05;
  });

  const mode = spec.mode || "swap";
  const hUpper = uBottom - uTop;
  const hLower = lBottom - lTop;

  if (mode === "move_lower_above_upper") {
    const dyLower = uTop - lTop;
    const interveningBottom =
      middleEls.length > 0 ? Math.max(...middleEls.map((e) => e.yIn + e.hIn)) : uBottom;
    const dyDown = lBottom - interveningBottom;
    for (const el of lowerEls) deltaMap.set(el.idx, { dx: 0, dy: dyLower });
    for (const el of upperEls) deltaMap.set(el.idx, { dx: 0, dy: dyDown });
    for (const el of middleEls) deltaMap.set(el.idx, { dx: 0, dy: dyDown });
  } else if (mode === "move_upper_below_lower") {
    const dyUpper = lBottom - uBottom;
    const interveningTop =
      middleEls.length > 0 ? Math.min(...middleEls.map((e) => e.yIn)) : lTop;
    const dyUp = uTop - interveningTop;
    for (const el of upperEls) deltaMap.set(el.idx, { dx: 0, dy: dyUpper });
    for (const el of lowerEls) deltaMap.set(el.idx, { dx: 0, dy: dyUp });
    for (const el of middleEls) deltaMap.set(el.idx, { dx: 0, dy: dyUp });
  } else {
    // 默认原子互换：总跨度 [uTop .. lBottom] 精确守恒，零重叠
    const dyLower = uTop - lTop;
    const dyUpper = lBottom - uBottom;
    const dyMiddle = hLower - hUpper;
    for (const el of lowerEls) deltaMap.set(el.idx, { dx: 0, dy: dyLower });
    for (const el of upperEls) deltaMap.set(el.idx, { dx: 0, dy: dyUpper });
    if (Math.abs(dyMiddle) > 0.001) {
      for (const el of middleEls) deltaMap.set(el.idx, { dx: 0, dy: dyMiddle });
    }
  }

  return deltaMap;
}

/**
 * 真实执行一份结构化 OOXML 手术清单。该函数被生产编辑链路与批量回归测试共用，
 * 确保测试覆盖的不是模拟逻辑，而是会真正写入 PPTX 的同一段代码。
 */
export function applySurgicalPatchToSlideXml(params: {
  origSlideXml: string;
  patch: z.infer<typeof SurgicalPatchSchema>;
  normalizedInstruction: string;
  elements?: ParsedXmlNodeEntry[];
  slideWidthIn?: number;
  slideHeightIn?: number;
  /** 仅离线旧单测显式启用；生产路径使用大模型自检纠偏，绝不用中文正则臆断新增词 */
  useLegacyRegexAdditionGuard?: boolean;
}): SurgicalPatchApplicationResult {
  const { origSlideXml, patch, normalizedInstruction, useLegacyRegexAdditionGuard = false } = params;
  const elements = params.elements || parseSpTreeDirectElements(origSlideXml).elements;
  const maxElRight = elements.reduce((m, e) => (e.hasCoords ? Math.max(m, e.xIn + e.wIn) : m), 0);
  const maxElBottom = elements.reduce((m, e) => (e.hasCoords ? Math.max(m, e.yIn + e.hIn) : m), 0);
  const slideWidthIn = params.slideWidthIn || (maxElRight > 1 ? maxElRight : 13.333);
  const slideHeightIn = params.slideHeightIn || (maxElBottom > 1 ? maxElBottom : 7.5);

const deleteSet = new Set(patch.deleteIndices || []);
const textMap = new Map<number, string>();
for (const item of patch.updateTexts || []) {
  if (!deleteSet.has(item.idx)) textMap.set(item.idx, item.newText);
}
const textStyleMap = new Map<number, z.infer<typeof TextStyleUpdateSchema>>();
for (const item of patch.updateTextStyles || []) {
  if (!deleteSet.has(item.idx)) textStyleMap.set(item.idx, item);
}
const moveMap = new Map<
  number,
  { x?: number; y?: number; deltaX?: number; deltaY?: number; w?: number; h?: number; align?: "l" | "ctr" | "r" }
>();
for (const item of patch.moveResize || []) {
  if (!deleteSet.has(item.idx)) moveMap.set(item.idx, item);
}
const swapDeltaMap = patch.swapVerticalBands
  ? computeSwapVerticalBandsDeltas({
      elements,
      deleteSet,
      spec: patch.swapVerticalBands,
      slideWidthIn,
      slideHeightIn,
    })
  : new Map<number, { dx: number; dy: number }>();

const effectiveShiftBands: Array<{
  minY: number;
  maxY: number;
  deltaY?: number;
  deltaX?: number;
  excludeIndices?: number[];
}> = [];
if (Array.isArray(patch.shiftBands) && patch.shiftBands.length > 0) {
  effectiveShiftBands.push(...patch.shiftBands);
} else if (patch.shiftBand) {
  effectiveShiftBands.push(patch.shiftBand);
}
const fillMap = new Map<
  number,
  {
    solidHex?: string;
    solidAlphaPct?: number;
    gradient?: z.infer<typeof GradientSpecSchema>;
    removeBorder?: boolean;
    borderHex?: string;
    borderWidthPt?: number;
  }
>();
for (const item of patch.updateFills || []) {
  if (!deleteSet.has(item.idx)) fillMap.set(item.idx, item);
}

// 计算现有最大 cNvPr id，供新增渐变层分配唯一无冲突 ID
let maxShapeId = 100;
for (const idMatch of Array.from(origSlideXml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g))) {
  const idVal = parseInt(idMatch[1], 10);
  if (idVal > maxShapeId) maxShapeId = idVal;
}

// 组织要在指定元素之后插入的新增渐变矩形（保留精确 z-index！）
const insertAfterMap = new Map<number, string[]>();
const appendAtEndXmls: string[] = [];
let gradientAddedCount = 0;

for (const gRect of patch.addGradientRects || []) {
  maxShapeId += 1;
  const gNodeXml = buildBorderlessGradientRectNode({
    id: maxShapeId,
    x: gRect.x,
    y: gRect.y,
    w: gRect.w,
    h: gRect.h,
    direction: gRect.direction,
    stops: gRect.stops,
  });
  gradientAddedCount += 1;
  if (
    gRect.insertAfterIdx !== undefined &&
    gRect.insertAfterIdx >= 0 &&
    gRect.insertAfterIdx < elements.length
  ) {
    const list = insertAfterMap.get(gRect.insertAfterIdx) || [];
    list.push(gNodeXml);
    insertAfterMap.set(gRect.insertAfterIdx, list);
  } else {
    appendAtEndXmls.push(gNodeXml);
  }
}

// 复制现有元素以真实新增同类控件/标签（例如复选框 + 文案），100% 继承源元素样式。
let duplicatedCount = 0;
for (const dup of patch.duplicateElements || []) {
  const source = elements.find((el) => el.idx === dup.sourceIdx);
  if (!source || deleteSet.has(dup.sourceIdx) || !source.hasCoords) continue;
  maxShapeId += 1;
  let dupXml = assignNewShapeId(source.rawXml, maxShapeId);
  if (dup.newText !== undefined) {
    dupXml = replaceNodeTextPreservingStyle(dupXml, dup.newText);
  }
  dupXml = updateNodeBounds(dupXml, { x: dup.x, y: dup.y, w: dup.w, h: dup.h, align: dup.align });
  const insertAfter = dup.insertAfterIdx !== undefined ? dup.insertAfterIdx : dup.sourceIdx;
  if (insertAfter >= 0 && insertAfter < elements.length) {
    const list = insertAfterMap.get(insertAfter) || [];
    list.push(dupXml);
    insertAfterMap.set(insertAfter, list);
  } else {
    appendAtEndXmls.push(dupXml);
  }
  duplicatedCount += 1;
}

// 无任何可复制模板时，也允许真实创建原生文本框/矩形/勾选框，从能力上杜绝“理解新增却无法落地”。
let primitiveAddedCount = 0;
for (const prim of patch.addPrimitiveElements || []) {
  maxShapeId += 1;
  const primXml = buildPrimitiveElementNode({ id: maxShapeId, ...prim });
  if (
    prim.insertAfterIdx !== undefined &&
    prim.insertAfterIdx >= 0 &&
    prim.insertAfterIdx < elements.length
  ) {
    const list = insertAfterMap.get(prim.insertAfterIdx) || [];
    list.push(primXml);
    insertAfterMap.set(prim.insertAfterIdx, list);
  } else {
    appendAtEndXmls.push(primXml);
  }
  primitiveAddedCount += 1;
}

// 从后向前按字符偏移精确拼接新 XML，确保未修改节点字节级 100% 原封不动！
let updatedXml = origSlideXml;
let deletedCount = 0;
let movedCount = 0;
let textUpdatedCount = 0;
let textStyleUpdatedCount = 0;
let fillUpdatedCount = 0;

if (appendAtEndXmls.length > 0) {
  const closeIdx = updatedXml.lastIndexOf("</p:spTree>");
  if (closeIdx !== -1) {
    updatedXml =
      updatedXml.slice(0, closeIdx) + appendAtEndXmls.join("") + updatedXml.slice(closeIdx);
  }
}

for (let i = elements.length - 1; i >= 0; i--) {
  const el = elements[i];
  const trailingInserts = (insertAfterMap.get(el.idx) || []).join("");

  if (deleteSet.has(el.idx)) {
    updatedXml = updatedXml.slice(0, el.start) + trailingInserts + updatedXml.slice(el.end);
    deletedCount += 1;
    continue;
  }

  let nodeXml = el.rawXml;
  let changed = false;

  if (textMap.has(el.idx)) {
    const nextXml = replaceNodeTextPreservingStyle(nodeXml, textMap.get(el.idx)!);
    if (nextXml !== nodeXml) {
      nodeXml = nextXml;
      textUpdatedCount += 1;
      changed = true;
    }
  }

  const ts = textStyleMap.get(el.idx);
  if (ts) {
    const nextXml = applyTextStylePatchToNode(nodeXml, ts);
    if (nextXml !== nodeXml) {
      nodeXml = nextXml;
      textStyleUpdatedCount += 1;
      changed = true;
    }
  }

  const fp = fillMap.get(el.idx);
  if (fp) {
    const nextXml = applyFillPatchToNode(nodeXml, fp);
    if (nextXml !== nodeXml) {
      nodeXml = nextXml;
      fillUpdatedCount += 1;
      changed = true;
    }
  }

  const mv = moveMap.get(el.idx);
  const swapDelta = swapDeltaMap.get(el.idx);

  let targetX: number | undefined;
  let targetY: number | undefined;
  let hasBandMove = false;

  if (swapDelta && el.hasCoords) {
    targetX = el.xIn + swapDelta.dx;
    targetY = Math.max(0.05, Math.min(slideHeightIn - Math.min(el.hIn, 0.2) - 0.04, el.yIn + swapDelta.dy));
    hasBandMove = true;
  } else if (effectiveShiftBands.length > 0 && el.hasCoords && !isFullSlideBackgroundElement(el, slideWidthIn, slideHeightIn)) {
    for (const band of effectiveShiftBands) {
      if (band.excludeIndices?.includes(el.idx)) continue;
      if (elementBelongsToVerticalBand(el, band.minY, band.maxY, slideWidthIn, slideHeightIn)) {
        if (typeof band.deltaX === "number" && Math.abs(band.deltaX) > 0.0001) {
          targetX = (targetX ?? el.xIn) + band.deltaX;
          hasBandMove = true;
        }
        if (typeof band.deltaY === "number" && Math.abs(band.deltaY) > 0.0001) {
          targetY = Math.max(
            0.05,
            Math.min(slideHeightIn - Math.min(el.hIn, 0.2) - 0.04, (targetY ?? el.yIn) + band.deltaY)
          );
          hasBandMove = true;
        }
        break;
      }
    }
  }

  if (mv || hasBandMove) {
    const finalPatch: { x?: number; y?: number; w?: number; h?: number; align?: "l" | "ctr" | "r" } = {};
    if (mv?.x !== undefined) {
      finalPatch.x = mv.x;
    } else if (mv?.deltaX !== undefined && el.hasCoords) {
      finalPatch.x = (targetX ?? el.xIn) + mv.deltaX;
    } else if (targetX !== undefined) {
      finalPatch.x = targetX;
    }

    if (mv?.y !== undefined) {
      finalPatch.y = mv.y;
    } else if (mv?.deltaY !== undefined && el.hasCoords) {
      finalPatch.y = Math.max(0.05, (targetY ?? el.yIn) + mv.deltaY);
    } else if (targetY !== undefined) {
      finalPatch.y = targetY;
    }

    if (mv?.w !== undefined) finalPatch.w = mv.w;
    if (mv?.h !== undefined) finalPatch.h = mv.h;
    if (mv?.align !== undefined) finalPatch.align = mv.align;

    if (Object.keys(finalPatch).length > 0) {
      const nextXml = updateNodeBounds(nodeXml, finalPatch);
      if (nextXml !== nodeXml) {
        nodeXml = nextXml;
        movedCount += 1;
        changed = true;
      }
    }
  }

  if (changed || trailingInserts) {
    updatedXml = updatedXml.slice(0, el.start) + nodeXml + trailingInserts + updatedXml.slice(el.end);
  }
}

  // 1) 纯结构化校验：若大模型自己声明了本次必写的新增文案（expectedAddedTexts），校验其确实写入了 XML
  const declaredNewTexts = (patch.expectedAddedTexts || [])
    .map((t) => t.trim())
    .filter((t) => t.length >= 1);
  for (const expectedText of declaredNewTexts) {
    const beforeCount = countTextOccurrences(origSlideXml, expectedText);
    const afterCount = countTextOccurrences(updatedXml, expectedText);
    if (afterCount <= beforeCount) {
      throw new Error(`预期新增文案「${expectedText}」未真实写入页面 XML，已中止汇报成功以保护原文件。`);
    }
  }

  // 2) 离线旧单测兼容校验（生产链路默认关闭，不再靠中文正则截字猜测）
  if (useLegacyRegexAdditionGuard) {
    const isNonTextOrDelete = isVisualEffectOrDeleteInstruction(
      normalizedInstruction,
      deletedCount > 0,
      gradientAddedCount > 0 || fillUpdatedCount > 0
    );
    const asksToAddElement =
      !isNonTextOrDelete && /(再加|新增|添加|加上|加一个|加一项|补充|补一个|增加)/.test(normalizedInstruction);
    if (
      asksToAddElement &&
      duplicatedCount === 0 &&
      primitiveAddedCount === 0 &&
      gradientAddedCount === 0 &&
      textUpdatedCount === 0
    ) {
      throw new Error("大模型只汇报要新增元素，但没有输出可执行的新增元素指令，已中止写入以避免虚假成功。请重试或把要新增的内容说得更具体。");
    }
  }

  return {
    updatedXml,
    xmlChanged: updatedXml !== origSlideXml,
    deletedCount,
    movedCount,
    textUpdatedCount,
    textStyleUpdatedCount,
    fillUpdatedCount,
    gradientAddedCount,
    duplicatedCount,
    primitiveAddedCount,
  };
}

export interface SurgicalEditSlideResult {
  fileName: string;
  slideIndex: number;
  totalSlides: number;
  deletedCount: number;
  movedCount: number;
  textUpdatedCount: number;
  textStyleUpdatedCount: number;
  fillUpdatedCount: number;
  gradientAddedCount: number;
  duplicatedCount: number;
  primitiveAddedCount: number;
  changeSummary: string;
  updatedAt: string;
}

/**
 * 原位手术式 OOXML 幻灯片元素编辑器：
 * 真正读取当前页的每一个真实图形/文本框/表格/图片的精准坐标 (x, y, w, h) 与文字，
 * 只删除用户要求删掉的局部块、只移动/拉宽需要重构布局的剩余块、只改需要改的文字——
 * 其余 90%+ 的原页插画、表格、徽章、卡片、字号与精致排版 100% 原封不动！
 */
export async function surgicalEditPptxSlideXml(params: {
  project: Project;
  slideNumber: number;
  instruction: string;
  recentMessages?: ChatMessage[];
  llmConfig?: LLMRuntimeConfig;
  images?: string[];
  preferredFileName?: string | null;
}): Promise<SurgicalEditSlideResult> {
  const { project, slideNumber, instruction, llmConfig, images, preferredFileName } = params;
  const normalizedInstruction = normalizePhotoIntentText(instruction);

  const resolved = resolveLLMConfig(llmConfig);
  if (!resolved.enabled) {
    throw new Error("当前未配置大模型 API Key，无法解析该页元素布局。");
  }

  const targetFile = await findTargetPptxFileForProject(
    project,
    normalizedInstruction,
    preferredFileName
  );
  if (!targetFile) {
    throw new Error("收件箱中暂无可编辑的 .pptx 文件。");
  }

  const rawBuf = await fs.readFile(targetFile.fullPath);
  const zip = await JSZip.loadAsync(rawBuf);

  const slideParts = await getOrderedSlideParts(zip);

  const totalSlides = slideParts.length;
  if (totalSlides === 0) {
    throw new Error(`文件「${targetFile.fileName}」中未找到有效幻灯片。`);
  }

  const resolvedSlideIdx =
    slideNumber === -1 ? totalSlides : Math.max(1, Math.min(totalSlides, slideNumber));
  const targetSlidePart = slideParts[resolvedSlideIdx - 1];
  if (!targetSlidePart) {
    throw new Error(`第 ${resolvedSlideIdx} 页在当前放映序列中不存在。`);
  }

  const slideXmlPath = targetSlidePart.slidePath;
  const relsXmlPath = targetSlidePart.relsPath;
  const origSlideXml = (await zip.files[slideXmlPath]?.async("string")) || "";
  const origRelsXml = (await zip.files[relsXmlPath]?.async("string")) || "";

  if (!origSlideXml) {
    throw new Error(`未找到第 ${resolvedSlideIdx} 页 XML 内容。`);
  }

  let slideWidthIn = 13.333;
  let slideHeightIn = 7.5;
  const presXml = (await zip.files["ppt/presentation.xml"]?.async("string")) || "";
  const szMatch = presXml.match(/<p:sldSz[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
  if (szMatch) {
    slideWidthIn = Number((parseInt(szMatch[1], 10) / EMU_PER_IN).toFixed(2));
    slideHeightIn = Number((parseInt(szMatch[2], 10) / EMU_PER_IN).toFixed(2));
  }

  const { elements } = parseSpTreeDirectElements(origSlideXml);
  if (elements.length === 0) {
    throw new Error(`第 ${resolvedSlideIdx} 页无可编辑的图形元素。`);
  }

  // 识别页面内的容器卡片（宽>=2in、高>=0.8in、非整页底色），用于自动标注戳出卡片或溢出画布的子元素
  const containerCards = elements.filter(
    (c) =>
      c.hasCoords &&
      !isFullSlideBackgroundElement(c, slideWidthIn, slideHeightIn) &&
      c.wIn >= 2.0 &&
      c.hIn >= 0.8 &&
      c.tag === "p:sp" &&
      !c.text.trim()
  );

  // 预计算文本元素两两重叠关系（跳过大号背景装饰数字水印如 "02"），直接打标 [⚠️与#XX文字重叠]，让大模型一眼锁定真正碰撞的文字！
  const textEls = elements.filter(
    (e) =>
      e.hasCoords &&
      Boolean(e.text.trim()) &&
      !(e.hIn >= 0.72 && e.text.trim().length <= 3)
  );
  const overlapPeersMap = new Map<number, number[]>();
  for (let i = 0; i < textEls.length; i++) {
    const a = textEls[i];
    const aR = a.xIn + a.wIn;
    const aB = a.yIn + a.hIn;
    for (let j = i + 1; j < textEls.length; j++) {
      const b = textEls[j];
      const bR = b.xIn + b.wIn;
      const bB = b.yIn + b.hIn;
      const interW = Math.min(aR, bR) - Math.max(a.xIn, b.xIn);
      const interH = Math.min(aB, bB) - Math.max(a.yIn, b.yIn);
      if (interW > 0.06 && interH > 0.03) {
        const listA = overlapPeersMap.get(a.idx) || [];
        listA.push(b.idx);
        overlapPeersMap.set(a.idx, listA);
        const listB = overlapPeersMap.get(b.idx) || [];
        listB.push(a.idx);
        overlapPeersMap.set(b.idx, listB);
      }
    }
  }

  const layerInventory = elements
    .map((el) => {
      const rightIn = Number((el.xIn + el.wIn).toFixed(2));
      const bottomIn = Number((el.yIn + el.hIn).toFixed(2));
      const overflowFlags: string[] = [];
      if (el.hasCoords && !isFullSlideBackgroundElement(el, slideWidthIn, slideHeightIn)) {
        if (rightIn > slideWidthIn + 0.03) {
          overflowFlags.push(`右溢出画布${slideWidthIn}`);
        }
        if (bottomIn > slideHeightIn + 0.03) {
          overflowFlags.push(`下溢出画布${slideHeightIn}`);
        }
        const overlapPeers = overlapPeersMap.get(el.idx);
        if (overlapPeers && overlapPeers.length > 0) {
          overflowFlags.push(`与${overlapPeers.slice(0, 3).map((id) => `#${id}`).join("/")}文字重叠`);
        }
        // 查找纵向落在该容器内且起点在容器内的最窄包裹卡片，检测是否右/下超界
        const parentCard = containerCards
          .filter((c) => {
            if (c.idx === el.idx) return false;
            const cRight = c.xIn + c.wIn;
            const cBottom = c.yIn + c.hIn;
            return (
              el.yIn >= c.yIn - 0.02 &&
              bottomIn <= cBottom + 0.02 &&
              el.xIn >= c.xIn - 0.02 &&
              el.xIn < cRight - 0.05
            );
          })
          .sort((a, b) => a.wIn * a.hIn - b.wIn * b.hIn)[0];
        if (parentCard) {
          const cardRight = Number((parentCard.xIn + parentCard.wIn).toFixed(2));
          if (rightIn > cardRight + 0.02) {
            overflowFlags.push(`右超出容器#${parentCard.idx}右边界${cardRight}`);
          }
        }
      }

      const isThinHorizontalLine =
        !el.text.trim() && el.tag === "p:sp" && el.hIn > 0 && el.hIn <= 0.03 && el.wIn >= 0.3;
      const isThinVerticalLine =
        !el.text.trim() && el.tag === "p:sp" && el.wIn > 0 && el.wIn <= 0.03 && el.hIn >= 0.3;
      const isThinLine = isThinHorizontalLine || isThinVerticalLine;
      let thinLineStatus = "";
      if (isThinLine) {
        if (el.borderWidthPt >= 0.75) {
          overflowFlags.push("粗双描边线条");
        } else if (!el.borderHex && Math.min(el.wIn, el.hIn) <= 0.008) {
          thinLineStatus = "[已极细无描边]";
        }
      }

      const formatDim = (val: number) =>
        val > 0 && val < 0.05 ? `${val}(${(val * 72).toFixed(2)}pt)` : `${val}`;

      const borderDesc = el.borderHex
        ? `border=#${el.borderHex}(${el.borderWidthPt || 1}pt${el.dash ? `,${el.dash}` : ""})`
        : el.dash
        ? `border=${el.dash}`
        : "";
      const attrs = [
        `#${el.idx}`,
        el.tag.replace("p:", ""),
        el.hasCoords
          ? `(x=${el.xIn}..${rightIn}, y=${el.yIn}..${bottomIn}, w=${formatDim(el.wIn)}, h=${formatDim(el.hIn)})`
          : "(no-coords)",
        overflowFlags.length > 0 ? `[⚠️${overflowFlags.join(" / ")}]` : "",
        thinLineStatus,
        el.fillHex ? `fill=#${el.fillHex}` : "",
        borderDesc,
        el.text ? `text="${sanitizeLayerText(el.text)}"` : "(装饰/图形)",
      ]
        .filter(Boolean)
        .join(" ");
      return attrs;
    })
    .join("\n");

  const handbookRule =
    targetFile.kind === "handbook" &&
    !userExplicitlyRequestedHandbookPriceOrSupplier(project.userDirectives, normalizedInstruction)
      ? `\n- ${HANDBOOK_NO_PRICE_NO_SUPPLIER_RULE}`
      : "";

  const bgHexMatch = origSlideXml.match(/<p:bg>[\s\S]*?<a:srgbClr\s+val="([0-9A-Fa-f]{6})"/);
  const pageBgHex = bgHexMatch ? bgHexMatch[1].toUpperCase() : "F8F5F0";

  const attachedImageBlock =
    images && images.length > 0
      ? `\n## 【用户附带了 ${images.length} 张最新页面截图——以本张截图视觉主体为最高优先级！】
- 用户最新截图中清晰展示的视觉对象（例如截图正中仍显粗黑的四条横线、待调整的模块标题/卡片等）就是本次要操作的真实目标！
- 请先辨认截图中的标题、字段、横线/底卡等全部视觉元素，再在下方元素图层树中精确匹配对应的 \`idx\` 与 \`y\` 坐标范围；特别注意区分标注了 \`[⚠️粗双描边线条]\` 的粗线与已标注 \`[已极细无描边]\` 的极细线，切勿把时间浪费在早已改好的元素上而遗漏截图里真正突兀的未改元素！\n`
      : "";

  const prompt = `你是顶级 PPTX OOXML 版面精修专家。当前你要对「${targetFile.fileName}」**第 ${resolvedSlideIdx} 页（共 ${totalSlides} 页，画布尺寸宽 ${slideWidthIn}in × 高 ${slideHeightIn}in，页面底色 #${pageBgHex}）**执行**原位精准局部修改**。
${attachedImageBlock}
## 核心铁律（极其重要！）
${NATURAL_COPYWRITING_RULES}
（以上文案红线仅约束你新增或改写的文字；用户未要求改写的原有文字不要为了风格而擅自重写。）
1. **100% 尊重并保留原页设计**：绝不能把没要求删的顶部主视觉、问答卡片、评分表、徽章圆环、页脚删掉！只删用户点名不要的模块及其附属边框/装饰/小字！
2. **彻底清理关联元素**：如果用户要求删除某个区块（如「成长盖章处」虚线框、「底部红条和白字」），必须把该区块对应的**外框形状、内部标题、内部小字、装饰线**的 \`idx\` **全部**列入 \`deleteIndices\`，绝不留下孤零零的空框或残字！
3. **关联提示语同步修正**：如果页面上其他地方还残留了提到已删模块的提示字（例如删除“成长盖章处”后，上方还写着“完成后请老师在对应徽章上盖章”），请用 \`updateTexts\` 把它自然改成无盖章字样的贴合表述（如“完成后请同伴与老师共同点亮成长星徽”）。
4. **重构布局消除空洞**：删掉左边或下边一块后，用 \`moveResize\` 把旁边或剩下的对应模块（如把原本偏右的「写给自己，也写给未来」寄语区）**拉宽到完整安全宽度（如 x=0.45, w=${(slideWidthIn - 0.9).toFixed(2)}）并设为居中或舒展对齐**，让整页恢复视觉平衡，绝不留下尴尬的大片单侧空洞！
5. **删除页面上半部大块后的纵向收拢（极其关键！）**：
   - 若用户只是删除上部若干卡片/模块，**页眉主标题、副标题、页脚、页码以及用户没点名删除的下方模块必须全部保留**；
   - 优先使用 \`shiftBand\` / \`shiftBands\` 将被删区域下方的内容整体上移收拢：\`minY\` 设为被删区域底部略下方，\`maxY\` 设在页脚上方，\`deltaY\` 为负数；
   - 绝不要把页脚/页码也一起上移，避免页脚漂浮到页面中段；必要时再对保留下来的模块做少量 \`moveResize\` 拉宽或增高，而不是简单粗暴地删光整页。
6. **新增元素必须真实落地（严禁虚假汇报！）**：
   - 若用户要求“再加/新增/添加一个某项、标签、勾选框、按钮、文本”等，必须优先使用 \`duplicateElements\` 复制当前页中样式最接近的现有元素（例如复制已有勾选框与对应文字），为副本给出精准 \`x/y\`；如果没有合适模板，必须使用 \`addPrimitiveElements\` 真实创建原生文本框/矩形/勾选框，必要时用 \`moveResize\` 同步压缩或重排原有同类元素；
   - 如果横向空间不足，必须主动缩小间距/文字框宽度并均匀重排整行，绝不能把新元素放到页面外；
   - **空间方位与对齐精确落位**：当用户要求在整页或截图指定区域的「正中央 / 居中 / 中间」新增或放置文字时，必须结合上方/下方/左右相邻参照元素的真实坐标算出目标空白区 \`[regionLeft..regionRight, regionTop..regionBottom]\`，将文本框设为 \`x: regionLeft, w: regionRight - regionLeft, align: "ctr"\` 且 \`y: (regionTop + regionBottom - h) / 2\`，确保**水平和垂直同时严格居中**（绝不能给通栏文本框默认左对齐 \`align: "l"\`！）；若要求「靠右 / 右下角」，则设 \`align: "r"\`；
   - \`changeSummary\` 只允许汇报 JSON 中真实执行的新增、删除、移动或文字更新，严禁只写“已新增”但不在 \`duplicateElements\` 或 \`addPrimitiveElements\` 中落地。
7. **真正的平滑渐变与羽化过渡（绝不虚假汇报、严禁写说明汉字！）**：
   - 若用户要求在图片底部/边缘做**渐隐过渡到底色（如 #${pageBgHex}）或羽化衔接**，必须只使用 \`addGradientRects\`（新增无边框、**完全无文字**的原生 OOXML 渐变层，\`direction: "top_to_bottom"\`，stops 从 \`posPct: 0, hex: "${pageBgHex}", alphaPct: 0\` 平滑过渡到 \`posPct: 100, hex: "${pageBgHex}", alphaPct: 100\`），并设 \`insertAfterIdx\` 为对应主图或主图遮罩的 \`idx\`（确保渐变在图片之上、在白色文字之下，绝不遮挡文字！）；**严禁在 \`addPrimitiveElements\` 里创建写着「渐变过渡效果」「透明到页面底色」等描述汉字的文本框！**
   - 若已有暗色文字保护遮罩需要调整方向/颜色/透明度，使用 \`updateFills\` 修改该元素的 \`gradient\`（并设 \`removeBorder: true\`），**绝不要为了做底部羽化而把保护白色大标题的暗色遮罩删掉或挪走**，否则白色标题在亮背景上会看不清！
8. **【整块挪移 / 上下调换区块位置铁律（必须优先使用 \`swapVerticalBands\`！）】**：
   - 当用户要求把页面中部或下部的某个复合模块（例如「MY PROFILE · 我的研学档案 / 姓名 / 班级 / 小组」这类由标题 + 分割线 + 多个标签 + 多条下划线组成的整块区域）**调到当页上面 / 挪到上面 / 移到下方 / 与另一块互换位置**时：
   - **严禁**只用单条 \`shiftBand\` 硬往上推（会撞毁顶部内容或把页脚拉飞），也**严禁**手算 10+ 个零散 \`moveResize\` 坐标（极易漏掉无文字下划线或算错间距导致重叠）！
   - **必须使用 \`swapVerticalBands\`**：
     - 保留顶部主图、页眉主标题卡片、副标题信息条和底部页脚不动（除非用户明确要求连同顶部主图一起调换）；
     - 将「原本占据正文上部空间的板块」的精确起止 Y 范围填入 \`upperMinY\` / \`upperMaxY\`；
     - 将「要调到上面的目标复合板块（含其标题、分割线、所有字段标签、所有下划线与附注小字）」的完整起止 Y 范围填入 \`lowerMinY\` / \`lowerMaxY\`；
     - 设置 \`mode: "move_lower_above_upper"\`（把下方块提至上方、原本上方块及中间块顺移往下）或 \`mode: "swap"\`（上下两块对调）或 \`mode: "move_upper_below_lower"\`（把上方块降到下方）；
     - 系统会自动把区间内**所有关联图形与无文字下划线**按完全一致的位移量原子搬移，并保证总垂直高度 \`[uTop .. lBottom]\` 精确守恒，**绝不与上方页眉或下方其他板块（如「三个目标」、页脚）产生任何重叠！**
   - 若同一块内部有顺手可修复的小错位（例如附注小字略压左侧标签），可在 \`swapVerticalBands\` 之外额外配 1~2 条 \`moveResize\`（支持 \`x\` 或 \`deltaX\`）精细微调！
9. **【原位修改文字字体/字号/颜色/加粗/斜体/下划线（必须用 \`updateTextStyles\`！）】**：
   - 当用户要求修改现有文字的**字体**（如「改成行楷」→ \`fontFamily: "STXingkai"\`、「改成楷体」→ \`"STKaiti"\`、「改成宋体」→ \`"STSong"\`、「改成仿宋」→ \`"STFangsong"\`、「改成圆体」→ \`"Yuanti SC"\`、「改成隶书」→ \`"LiSu"\`、「改成黑体/苹方」→ \`"PingFang SC"\`）、**字号**（\`fontSizePt\`）、**字体颜色**（\`colorHex\`）、**加粗**（\`bold\`）、**斜体**（\`italic\`）、**下划线**（\`underline\`）或**对齐方式**（\`align\`）时：
   - **必须直接使用 \`updateTextStyles\` 对原元素的 \`idx\` 原地修改样式！严禁通过 \`addPrimitiveElements\` 新建一个重复文本框来模拟改字体！**
   - **【中文多音词消歧——「字重了」优先排查文字重叠！】**：用户口语说「字重了 / 重了 / 叠了 / 压住了 / 撞一起了」时，请第一时间检查图层树是否有 \`[⚠️与#XX文字重叠]\` 或截图中的文字重合；若存在文字重叠，指的是**「重叠（chóng dié）」**而非「字重（zì zhòng，字体太粗）」，必须通过收紧上方多余留白/卡片高度、上移被挤下去的区块（\`shiftBands\` / \`moveResize\`）来拉开安全间距消除重叠，**绝不要误把整页文字取消加粗！**仅当无重叠且用户明确说「字太粗/变细/取消加粗」时才改 \`bold: false\`。
   - **【横线/分割线/下划线变细与边框精调（极其关键！）】**：PPTX 里的横线通常是极扁矩形（\`h<=0.02\`），如果它带有 \`border=#333333(1pt)\` 这类四边描边（图层树中已标出 \`[⚠️粗双描边线条]\`），上下两条边叠加会显得又粗又黑！当用户要求「线条变细 / 越细越好 / 换浅色细线」时，**必须同时**：(1) 用 \`updateFills\` 对每条目标线设 \`removeBorder: true\`（若线条本身已有主题强调色如 \`#2E8B57\` 且用户未要求改色，可保留原色或微调柔化；若原填色是黑/深灰或卡片内淡分割线，则同步设柔和 \`solidHex\` 如 \`"B8CFC2"\` / \`"CBD5E1"\`）；(2) 用 \`moveResize\` 将矩形高度压细至 \`h: 0.005~0.007\`（约 \`0.36~0.5pt\`）。切勿对已标注 \`[已极细无描边]\` 的横线做无意义重复修改而遗漏 \`[⚠️粗双描边线条]\`！
   - 严禁在 \`changeSummary\` 里编造 JSON 中未实际执行的操作！${handbookRule}

## 第 ${resolvedSlideIdx} 页当前真实元素图层树（按 z-index 从底层到顶层排列，单位：英寸，左上角为 0,0）
${layerInventory}

## 用户修改指令
${normalizedInstruction}

## 字段速查（仅填写本次实际需要的字段，其余留 [] 或 null）
- \`updateTextStyles\`: \`[{ "idx": 44, "fontFamily"?: "STXingkai"|"STKaiti"|"STSong"|"STFangsong"|"Yuanti SC"|"LiSu"|"PingFang SC", "fontSizePt"?: 16, "colorHex"?: "7C3AED", "bold"?: true, "italic"?: false, "underline"?: false, "align"?: "l"|"ctr"|"r" }]\`
- \`moveResize\`: \`{ "idx": 21, "x"?: 3.72, "y"?: 3.03, "deltaX"?: 0, "deltaY"?: 0, "w"?: 1.66, "h"?: 0.14, "align"?: "l"|"ctr"|"r" }\`
- \`swapVerticalBands\`: \`{ "upperMinY": 2.38, "upperMaxY": 4.45, "lowerMinY": 4.48, "lowerMaxY": 5.65, "mode": "move_lower_above_upper" | "swap" | "move_upper_below_lower", "excludeIndices"?: [] }\`
- \`shiftBands\`: \`[{ "minY": 4.48, "maxY": 5.65, "deltaY": -2.1, "deltaX"?: 0, "excludeIndices"?: [] }]\`
- \`duplicateElements\`: \`[{ "sourceIdx": 48, "x": 6.5, "y": 9.43, "w"?: 1.2, "h"?: 0.24, "align"?: "l"|"ctr"|"r", "newText"?: "" }]\`
- \`addPrimitiveElements\`: \`[{ "kind": "text"|"rect"|"checkbox", "x": 0.36, "y": 6.95, "w": 5.11, "h": 0.3, "text"?: "示例文案", "fontFamily"?: "PingFang SC", "fontSizePt"?: 14, "colorHex"?: "1F2937", "bold"?: false, "italic"?: false, "underline"?: false, "align"?: "l"|"ctr"|"r", "fillHex"?: "FFFFFF", "borderHex"?: "CBD5E1" }]\`
- \`updateFills\`: \`[{ "idx": 21, "solidHex"?: "C5D8CE", "removeBorder"?: true, "borderHex"?: "CBD5E1", "borderWidthPt"?: 0.4, "gradient"?: { "direction": "top_to_bottom", "stops": [...] } }]\`
- \`addGradientRects\`: 支持 \`direction: "top_to_bottom"|"bottom_to_top"|"left_to_right"|"right_to_left"\` 与 \`stops: [{ "posPct": 0..100, "hex": "F8F5F0", "alphaPct": 0..100 }]\`

## 严格只输出合法 JSON（不需要的数组留空 []，不用的对象填 null）
{
  "changeSummary": "用一句话如实汇报本轮实际执行的操作",
  "expectedAddedTexts": [],
  "deleteIndices": [],
  "updateTexts": [],
  "updateTextStyles": [],
  "moveResize": [],
  "updateFills": [],
  "duplicateElements": [],
  "addPrimitiveElements": [],
  "addGradientRects": [],
  "swapVerticalBands": null,
  "shiftBands": [],
  "shiftBand": null
}
（说明：仅当用户明确要求新增新文案时，才把真正要写入的文字放进 \`expectedAddedTexts\`，例如 ["津南津彩"]；删除元素、移动位置、加渐变过渡层或改色时 \`expectedAddedTexts\` 必须留空 []！）`;

  let patch = await callLLMJson({
    prompt,
    images,
    schema: SurgicalPatchSchema,
    sanitizeParsed: sanitizeSurgicalPatchInput,
    config: llmConfig,
    maxTokens: 4096,
    disableThinking: true,
  });

  // LLM-First 结构自检与单轮大模型纠偏（彻底抛弃容易误拆量词/虚词的中文正则造框！）：
  // 1) 若大模型漏输出了任何可执行 XML 操作（空操作补丁），或声明的 expectedAddedTexts 未落入新增字段，
  //    直接请大模型自行复核并输出完整可执行补丁！
  const getStructuralGap = (p: SurgicalPatchValue): string | null => {
    const hasOps = Boolean(
      (p.deleteIndices && p.deleteIndices.length > 0) ||
        (p.updateTexts && p.updateTexts.length > 0) ||
        (p.updateTextStyles && p.updateTextStyles.length > 0) ||
        (p.moveResize && p.moveResize.length > 0) ||
        (p.updateFills && p.updateFills.length > 0) ||
        (p.addGradientRects && p.addGradientRects.length > 0) ||
        (p.duplicateElements && p.duplicateElements.length > 0) ||
        (p.addPrimitiveElements && p.addPrimitiveElements.length > 0) ||
        p.swapVerticalBands ||
        (p.shiftBands && p.shiftBands.length > 0) ||
        p.shiftBand
    );
    if (!hasOps) {
      return `你刚输出的补丁中所有操作数组都为空，未执行任何真实 XML 修改，但 changeSummary 却写着「${p.changeSummary}」。请根据用户指令给出真正可执行的 OOXML 操作字段。`;
    }
    const missingDeclared = (p.expectedAddedTexts || []).filter((txt) => {
      const clean = txt.trim();
      if (!clean) return false;
      const inPrim = (p.addPrimitiveElements || []).some((el) => (el.text || "").includes(clean));
      const inDup = (p.duplicateElements || []).some((el) => (el.newText || "").includes(clean));
      const inUpd = (p.updateTexts || []).some((el) => (el.newText || "").includes(clean));
      return !inPrim && !inDup && !inUpd;
    });
    if (missingDeclared.length > 0) {
      return `你声明要新增文案「${missingDeclared.join("、")}」，但未在 addPrimitiveElements / duplicateElements / updateTexts 中真正写入。请补齐对应的新增元素坐标与文字。`;
    }
    return null;
  };

  const structuralGap = getStructuralGap(patch);
  if (structuralGap) {
    patch = await callLLMJson({
      prompt: `${prompt}\n\n## 【自检纠偏要求】\n${structuralGap}\n请重新输出完整合法的修正版 JSON。`,
      images,
      schema: SurgicalPatchSchema,
      sanitizeParsed: sanitizeSurgicalPatchInput,
      config: llmConfig,
      maxTokens: 4096,
      disableThinking: true,
    });
    const gapAfterRetry = getStructuralGap(patch);
    if (gapAfterRetry) {
      throw new Error(`大模型两次均未输出有效的可执行页面修改操作，已中止写入以保护原文件。`);
    }
  }

  let appliedPatch = applySurgicalPatchToSlideXml({
    origSlideXml,
    patch,
    normalizedInstruction,
    elements,
    slideWidthIn,
    slideHeightIn,
    useLegacyRegexAdditionGuard: false,
  });

  // 真实 XML 字节级变更守卫：绝不允许「patch 数组非空但实际 0 字节变化（例如误改已经完成的 [已极细无描边] 元素或写入与现状完全一致的值）」却向用户虚假汇报 ✅ 成功！
  if (!appliedPatch.xmlChanged) {
    const thickLineHint = elements
      .filter(
        (el) =>
          !el.text.trim() &&
          el.tag === "p:sp" &&
          ((el.hIn > 0 && el.hIn <= 0.03 && el.wIn >= 0.3) || (el.wIn > 0 && el.wIn <= 0.03 && el.hIn >= 0.3)) &&
          el.borderWidthPt >= 0.75
      )
      .map((el) => `#${el.idx}(y=${el.yIn}, h=${el.hIn}, border=#${el.borderHex}(${el.borderWidthPt}pt))`)
      .slice(0, 12)
      .join("、");

    const zeroDiffFeedback = `你上一轮输出的 JSON 补丁在应用到第 ${resolvedSlideIdx} 页真实 OOXML 后产生了【0 字节实际变更】（可能命中了早已改好的元素，或写入的坐标/高度/描边与现状完全一致，例如漏改了截图里真正突兀的元素）。${
      thickLineHint ? `\n当前页仍带有粗描边的细条元素包括：${thickLineHint}。` : ""
    }\n请重新对照用户最新截图与图层树，锁定真正尚未修改的目标 \`idx\`，输出能产生真实 XML 变更的修正版 JSON！`;

    patch = await callLLMJson({
      prompt: `${prompt}\n\n## 【真实变更自检纠偏（极其重要！）】\n${zeroDiffFeedback}\n请重新输出完整合法的修正版 JSON。`,
      images,
      schema: SurgicalPatchSchema,
      sanitizeParsed: sanitizeSurgicalPatchInput,
      config: llmConfig,
      maxTokens: 4096,
      disableThinking: true,
    });

    const retryGap = getStructuralGap(patch);
    if (retryGap) {
      throw new Error("大模型自检重试后仍未输出可执行修改操作，已中止写入以保护原文件。");
    }

    appliedPatch = applySurgicalPatchToSlideXml({
      origSlideXml,
      patch,
      normalizedInstruction,
      elements,
      slideWidthIn,
      slideHeightIn,
      useLegacyRegexAdditionGuard: false,
    });

    if (!appliedPatch.xmlChanged) {
      throw new Error(
        `本轮修改未对第 ${resolvedSlideIdx} 页产生任何实际 XML 变更（目标元素与当前状态已一致，未命中需要调整的新对象），已中止虚假汇报成功。请再具体说明要改的区块或换更聚焦的局部截图重试。`
      );
    }
  }

  const {
    updatedXml,
    deletedCount,
    movedCount,
    textUpdatedCount,
    textStyleUpdatedCount,
    fillUpdatedCount,
    gradientAddedCount,
    duplicatedCount,
    primitiveAddedCount,
  } = appliedPatch;

  // 确认存在真实 XML 变更后再保存修改前快照，避免失败/无变更尝试刷爆近 5 份撤销快照！
  await backupSlideSnapshot({
    fileName: targetFile.fileName,
    slideIndex: resolvedSlideIdx,
    slideXml: origSlideXml,
    relsXml: origRelsXml,
  });

  zip.file(slideXmlPath, updatedXml);

  const outBuf = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });

  const tmpPath = `${targetFile.fullPath}.tmp-${Date.now()}`;
  await fs.writeFile(tmpPath, outBuf);
  await fs.rename(tmpPath, targetFile.fullPath);
  invalidateWorkBuddySnapshotCache();

  return {
    fileName: targetFile.fileName,
    slideIndex: resolvedSlideIdx,
    totalSlides,
    deletedCount,
    movedCount,
    textUpdatedCount,
    textStyleUpdatedCount,
    fillUpdatedCount,
    gradientAddedCount,
    duplicatedCount,
    primitiveAddedCount,
    changeSummary: patch.changeSummary,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * 批量顺序执行多页原位手术式修改
 */
export async function surgicalEditMultiplePptxSlides(params: {
  project: Project;
  slideNumbers: number[];
  instruction: string;
  recentMessages?: ChatMessage[];
  llmConfig?: LLMRuntimeConfig;
  images?: string[];
  preferredFileName?: string | null;
}): Promise<SurgicalEditSlideResult[]> {
  const results: SurgicalEditSlideResult[] = [];
  const seen = new Set<number>();

  let targets = params.slideNumbers;
  if (params.slideNumbers.some((n) => n === -2 || n === -3)) {
    const tf = await findTargetPptxFileForProject(
      params.project,
      params.instruction,
      params.preferredFileName
    );
    if (tf) {
      const zip = await JSZip.loadAsync(await fs.readFile(tf.fullPath));
      const total = (await getOrderedSlideParts(zip)).length || 8;
      targets = resolveSlideIndices(params.slideNumbers, total);
    }
  }

  for (const num of targets) {
    const res = await surgicalEditPptxSlideXml({
      project: params.project,
      slideNumber: num,
      instruction: params.instruction,
      recentMessages: params.recentMessages,
      llmConfig: params.llmConfig,
      images: params.images,
      preferredFileName: params.preferredFileName,
    });
    if (!seen.has(res.slideIndex)) {
      seen.add(res.slideIndex);
      results.push(res);
    }
  }
  return results;
}
