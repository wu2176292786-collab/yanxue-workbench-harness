// surgical-src/pptxXmlSurgicalEditor.ts
import fs from "fs/promises";
import path2 from "path";
import JSZip from "jszip";
import { z } from "zod";

// surgical-src/jobs.ts
import path from "path";
function getWorkBuddyPaths() {
  const syncDir = process.env.SPIKE_SYNC_DIR || path.join(process.cwd(), "output", "deck-snapshots");
  return { syncDir };
}

// surgical-src/bridge.ts
function invalidateWorkBuddySnapshotCache() {
}

// surgical-src/pptxTargetFinder.ts
var target = null;
function __setTargetPptx(fullPath) {
  target = { fullPath, fileName: fullPath.split("/").pop() || fullPath };
}
async function findTargetPptxFileForProject() {
  return target;
}

// surgical-src/pptxSlideOrder.ts
function readXmlAttr(xml, attr) {
  const m = xml.match(new RegExp(`\\s${attr}="([^"]+)"`));
  return m?.[1] || "";
}
function normalizeSlideTarget(target2) {
  const clean = target2.trim().replace(/^\/+/, "");
  if (clean.startsWith("ppt/slides/")) return clean;
  if (clean.startsWith("slides/")) return `ppt/${clean}`;
  return clean;
}
function sortedSlideFilePaths(zip) {
  return Object.keys(zip.files).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => {
    const na = parseInt(a.match(/slide(\d+)/)[1], 10);
    const nb = parseInt(b.match(/slide(\d+)/)[1], 10);
    return na - nb;
  });
}
async function getOrderedSlideParts(zip) {
  const presXml = await zip.files["ppt/presentation.xml"]?.async("string") || "";
  const relsXml = await zip.files["ppt/_rels/presentation.xml.rels"]?.async("string") || "";
  const relTargetById = /* @__PURE__ */ new Map();
  for (const m of Array.from(relsXml.matchAll(/<Relationship\b[^>]*>/g))) {
    const xml = m[0];
    const id = readXmlAttr(xml, "Id");
    const target2 = readXmlAttr(xml, "Target");
    const type = readXmlAttr(xml, "Type");
    if (!id || !target2 || !type.includes("/slide")) continue;
    relTargetById.set(id, normalizeSlideTarget(target2));
  }
  const refs = [];
  const sldIdMatches = Array.from(presXml.matchAll(/<p:sldId\b[^>]*(?:\/>|>[\s\S]*?<\/p:sldId>)/g));
  sldIdMatches.forEach((m, idx) => {
    const xml = m[0];
    const rId = readXmlAttr(xml, "r:id");
    const target2 = relTargetById.get(rId) || "";
    const noMatch = target2.match(/slide(\d+)\.xml$/);
    if (!rId || !target2 || !noMatch) return;
    if (!zip.files[target2]) return;
    refs.push({
      displayIndex: idx + 1,
      slidePath: target2,
      relsPath: target2.replace("ppt/slides/", "ppt/slides/_rels/") + ".rels",
      slideFileNo: parseInt(noMatch[1], 10),
      rId,
      sldId: readXmlAttr(xml, "id")
    });
  });
  if (refs.length > 0) {
    return refs.map((r, i) => ({ ...r, displayIndex: i + 1 }));
  }
  return sortedSlideFilePaths(zip).map((slidePath, idx) => {
    const noMatch = slidePath.match(/slide(\d+)\.xml$/);
    return {
      displayIndex: idx + 1,
      slidePath,
      relsPath: slidePath.replace("ppt/slides/", "ppt/slides/_rels/") + ".rels",
      slideFileNo: noMatch ? parseInt(noMatch[1], 10) : idx + 1,
      rId: "",
      sldId: ""
    };
  });
}

// surgical-src/pptxXmlSurgicalEditor.ts
var EMU_PER_IN = 914400;
function parseSpTreeDirectElements(slideXml) {
  const spTreeOpenMatch = slideXml.match(/<p:spTree\b[^>]*>/);
  const spTreeCloseIdx = slideXml.lastIndexOf("</p:spTree>");
  if (!spTreeOpenMatch || spTreeOpenMatch.index === void 0 || spTreeCloseIdx === -1) {
    return { spTreeStart: -1, spTreeEnd: -1, elements: [] };
  }
  const spTreeStart = spTreeOpenMatch.index + spTreeOpenMatch[0].length;
  const spTreeEnd = spTreeCloseIdx;
  const targetTags = [
    "p:sp",
    "p:pic",
    "p:graphicFrame",
    "p:cxnSp",
    "p:grpSp"
  ];
  const elements = [];
  let pos = spTreeStart;
  let seq = 0;
  while (pos < spTreeEnd) {
    const nextLt = slideXml.indexOf("<", pos);
    if (nextLt === -1 || nextLt >= spTreeEnd) break;
    let matchedTag = null;
    for (const t of targetTags) {
      if (slideXml.startsWith(`<${t}`, nextLt)) {
        const ch = slideXml[nextLt + 1 + t.length];
        if (ch === ">" || ch === " " || ch === "/" || ch === "	" || ch === "\n" || ch === "\r") {
          matchedTag = t;
          break;
        }
      }
    }
    if (!matchedTag) {
      pos = nextLt + 1;
      continue;
    }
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
        const gtIdx = slideXml.indexOf(">", nextOpen.index);
        if (gtIdx !== -1 && slideXml[gtIdx - 1] === "/") {
          if (depth === 0) {
            nodeEnd = gtIdx + 1;
            break;
          }
          scan = gtIdx + 1;
        } else {
          depth += 1;
          scan = gtIdx === -1 ? nextOpen.index + matchedTag.length + 1 : gtIdx + 1;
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
    const gradHexes = hasGradFill ? Array.from(spPrBodyXml.matchAll(/<a:srgbClr\s+val="([0-9A-Fa-f]{6})"/g)).map((g) => g[1].toUpperCase()) : [];
    const hasVisibleBorder = Boolean(lnXml) && !/<a:noFill\b/.test(lnXml);
    const borderColorMatch = hasVisibleBorder ? lnXml.match(/<a:solidFill>\s*<a:srgbClr\s+val="([0-9A-Fa-f]{6})"/) : null;
    const borderWMatch = hasVisibleBorder ? lnXml.match(/<a:ln\b[^>]*\bw="(\d+)"/) : null;
    const borderWidthPt = borderWMatch ? Number((parseInt(borderWMatch[1], 10) / 12700).toFixed(2)) : borderColorMatch ? 1 : 0;
    const dashMatch = hasVisibleBorder ? lnXml.match(/<a:prstDash\s+val="([^"]+)"/) : null;
    const texts = Array.from(rawXml.matchAll(/<a:t>([^<]*)<\/a:t>/g)).map((m) => m[1].trim()).filter(Boolean);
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
      fillHex: hasGradFill ? `GRAD(${gradHexes[0] || "MULTI"})` : fillMatch ? fillMatch[1].toUpperCase() : "",
      borderHex: borderColorMatch ? borderColorMatch[1].toUpperCase() : "",
      borderWidthPt,
      dash: dashMatch ? dashMatch[1] : "",
      text: texts.join(" ").slice(0, 140)
    });
    pos = nodeEnd;
  }
  return { spTreeStart, spTreeEnd, elements };
}
function escapeXmlText(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function replaceNodeTextPreservingStyle(nodeXml, newText) {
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
function updateNodeBounds(nodeXml, patch) {
  let out = nodeXml;
  if (patch.x !== void 0 || patch.y !== void 0) {
    out = out.replace(/<a:off\s+x="(-?\d+)"\s+y="(-?\d+)"/, (_, oldX, oldY) => {
      const nx = patch.x !== void 0 ? Math.round(patch.x * EMU_PER_IN) : parseInt(oldX, 10);
      const ny = patch.y !== void 0 ? Math.round(patch.y * EMU_PER_IN) : parseInt(oldY, 10);
      return `<a:off x="${nx}" y="${ny}"`;
    });
  }
  if (patch.w !== void 0 || patch.h !== void 0) {
    out = out.replace(/<a:ext\s+cx="(\d+)"\s+cy="(\d+)"/, (_, oldW, oldH) => {
      const nw = patch.w !== void 0 ? Math.max(2540, Math.round(patch.w * EMU_PER_IN)) : parseInt(oldW, 10);
      const nh = patch.h !== void 0 ? Math.max(2540, Math.round(patch.h * EMU_PER_IN)) : parseInt(oldH, 10);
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
function assignNewShapeId(nodeXml, id) {
  return nodeXml.replace(/(<p:cNvPr\b[^>]*\bid=")\d+(")/, `$1${id}$2`);
}
function countTextOccurrences(xml, text) {
  if (!text) return 0;
  const escaped = escapeXmlText(text);
  return (xml.match(new RegExp(escaped.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) || []).length;
}
function isVisualEffectOrDeleteInstruction(instruction, hasDeletes = false, hasGradientOrFill = false) {
  const text = (instruction || "").trim();
  if (!text) return true;
  const hasDeleteIntent = /(删除|删掉|删了|去掉|去除|移除|清除|撤掉|取消)/.test(text);
  const additionOnlyAsPastModifier = /(?:之前|刚才|刚刚|原|所|已|多出来的|多余的)?(?:添加|新增|加上|增加|补充)的/.test(text) && !/(再加|并新增|同时新增|再添加|再补一个|新加一个)/.test(text);
  if (hasDeleteIntent && (additionOnlyAsPastModifier || hasDeletes)) {
    return true;
  }
  if (hasGradientOrFill || /(渐变|渐隐|羽化|过渡层|遮罩|蒙版|透明到|阴影|边框|描边|圆角|分割线|虚线|实线|增加间距|增加留白|加大|加宽|加高|加粗|增加字号|增加高度|增加宽度)/.test(
    text
  )) {
    return true;
  }
  return false;
}
var NumericSchema = z.coerce.number();
var GradientStopSchema = z.object({
  posPct: NumericSchema.min(0).max(100),
  hex: z.string(),
  alphaPct: NumericSchema.min(0).max(100)
});
var GradientSpecSchema = z.object({
  direction: z.enum(["top_to_bottom", "bottom_to_top", "left_to_right", "right_to_left"]),
  stops: z.array(GradientStopSchema).min(2).max(6)
});
var TextUpdateSchema = z.object({
  idx: NumericSchema.int().min(0),
  newText: z.string()
});
var TextStyleUpdateSchema = z.object({
  idx: NumericSchema.int().min(0),
  fontFamily: z.string().optional(),
  fontSizePt: NumericSchema.optional(),
  colorHex: z.string().optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  align: z.enum(["l", "ctr", "r"]).optional()
});
var MoveResizeSchema = z.object({
  idx: NumericSchema.int().min(0),
  x: NumericSchema.optional(),
  y: NumericSchema.optional(),
  deltaX: NumericSchema.optional(),
  deltaY: NumericSchema.optional(),
  w: NumericSchema.optional(),
  h: NumericSchema.optional(),
  align: z.enum(["l", "ctr", "r"]).optional()
});
var ShiftBandItemSchema = z.object({
  minY: NumericSchema,
  maxY: NumericSchema,
  deltaY: NumericSchema.optional(),
  deltaX: NumericSchema.optional(),
  excludeIndices: z.array(NumericSchema.int().min(0)).optional()
});
var SwapVerticalBandsSchema = z.object({
  upperMinY: NumericSchema,
  upperMaxY: NumericSchema,
  lowerMinY: NumericSchema,
  lowerMaxY: NumericSchema,
  mode: z.enum(["swap", "move_lower_above_upper", "move_upper_below_lower"]).optional(),
  excludeIndices: z.array(NumericSchema.int().min(0)).optional()
});
var FillUpdateSchema = z.object({
  idx: NumericSchema.int().min(0),
  solidHex: z.string().optional(),
  solidAlphaPct: NumericSchema.min(0).max(100).optional(),
  gradient: GradientSpecSchema.optional(),
  removeBorder: z.boolean().optional(),
  borderHex: z.string().optional(),
  borderWidthPt: NumericSchema.min(0).max(12).optional()
});
var GradientRectSchema = z.object({
  x: NumericSchema,
  y: NumericSchema,
  w: NumericSchema,
  h: NumericSchema,
  direction: z.enum(["top_to_bottom", "bottom_to_top", "left_to_right", "right_to_left"]),
  stops: z.array(GradientStopSchema).min(2).max(6),
  insertAfterIdx: NumericSchema.int().min(0).optional()
});
var DuplicateElementSchema = z.object({
  sourceIdx: NumericSchema.int().min(0),
  x: NumericSchema,
  y: NumericSchema,
  w: NumericSchema.optional(),
  h: NumericSchema.optional(),
  align: z.enum(["l", "ctr", "r"]).optional(),
  newText: z.string().optional(),
  insertAfterIdx: NumericSchema.int().min(0).optional()
});
var PrimitiveElementSchema = z.object({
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
  insertAfterIdx: NumericSchema.int().min(0).optional()
});
var SurgicalPatchSchema = z.object({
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
  shiftBand: z.object({
    minY: NumericSchema,
    maxY: NumericSchema,
    deltaY: NumericSchema
  }).nullable().optional()
});
function cleanHex6(raw, fallback = "F8F5F0") {
  const c = (raw || "").replace(/^#/, "").trim().toUpperCase();
  return /^[0-9A-F]{6}$/.test(c) ? c : fallback;
}
function directionToOoxmlAng(dir) {
  switch (dir) {
    case "left_to_right":
      return 0;
    case "top_to_bottom":
      return 54e5;
    case "right_to_left":
      return 108e5;
    case "bottom_to_top":
      return 162e5;
  }
}
function buildOoxmlGradFillXml(spec) {
  const ang = directionToOoxmlAng(spec.direction);
  const sortedStops = [...spec.stops].sort((a, b) => a.posPct - b.posPct);
  const gsXml = sortedStops.map((s) => {
    const pos = Math.max(0, Math.min(1e5, Math.round(s.posPct * 1e3)));
    const alpha = Math.max(0, Math.min(1e5, Math.round(s.alphaPct * 1e3)));
    const hex = cleanHex6(s.hex, "F8F5F0");
    return `<a:gs pos="${pos}"><a:srgbClr val="${hex}"><a:alpha val="${alpha}"/></a:srgbClr></a:gs>`;
  }).join("");
  return `<a:gradFill rotWithShape="1"><a:gsLst>${gsXml}</a:gsLst><a:lin ang="${ang}" scaled="1"/></a:gradFill>`;
}
function buildBorderlessGradientRectNode(params) {
  const xEmu = Math.round(params.x * EMU_PER_IN);
  const yEmu = Math.round(params.y * EMU_PER_IN);
  const wEmu = Math.max(12700, Math.round(params.w * EMU_PER_IN));
  const hEmu = Math.max(12700, Math.round(params.h * EMU_PER_IN));
  const gradXml = buildOoxmlGradFillXml({ direction: params.direction, stops: params.stops });
  return `<p:sp><p:nvSpPr><p:cNvPr id="${params.id}" name="GradientOverlay_${params.id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${xEmu}" y="${yEmu}"/><a:ext cx="${wEmu}" cy="${hEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${gradXml}<a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
}
function normalizeOoxmlFontFamily(raw) {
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
function upsertXmlAttr(attrs, name, value) {
  const re = new RegExp(`\\b${name}="[^"]*"`);
  if (re.test(attrs)) return attrs.replace(re, `${name}="${value}"`);
  return `${attrs} ${name}="${value}"`;
}
function applyTextStylePatchToNode(nodeXml, patch) {
  let out = nodeXml;
  out = out.replace(/<a:r>(?!\s*<a:rPr\b)/g, `<a:r><a:rPr lang="zh-CN"></a:rPr>`);
  out = out.replace(/<a:rPr\b([^>]*?)\/>/g, `<a:rPr$1></a:rPr>`);
  const szStr = patch.fontSizePt !== void 0 ? String(Math.round(Math.max(5, Math.min(96, patch.fontSizePt)) * 100)) : void 0;
  const fontFace = patch.fontFamily ? escapeXmlText(normalizeOoxmlFontFamily(patch.fontFamily)) : void 0;
  const fillColorHex = patch.colorHex ? cleanHex6(patch.colorHex, "1F2937") : void 0;
  out = out.replace(/<a:rPr\b([^>]*)>([\s\S]*?)<\/a:rPr>/g, (_, rawAttrs, rawInner) => {
    let attrs = rawAttrs;
    let inner = rawInner;
    if (szStr !== void 0) attrs = upsertXmlAttr(attrs, "sz", szStr);
    if (patch.bold !== void 0) attrs = upsertXmlAttr(attrs, "b", patch.bold ? "1" : "0");
    if (patch.italic !== void 0) attrs = upsertXmlAttr(attrs, "i", patch.italic ? "1" : "0");
    if (patch.underline !== void 0) attrs = upsertXmlAttr(attrs, "u", patch.underline ? "sng" : "none");
    if (fillColorHex) {
      const fillXml = `<a:solidFill><a:srgbClr val="${fillColorHex}"/></a:solidFill>`;
      if (/<a:solidFill[\s\S]*?<\/a:solidFill>/.test(inner)) {
        inner = inner.replace(/<a:solidFill[\s\S]*?<\/a:solidFill>/, fillXml);
      } else {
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
  if (szStr !== void 0) {
    out = out.replace(/<a:endParaRPr\b([^>]*?)(\/?)>/g, (_, rawAttrs, slash) => {
      return `<a:endParaRPr${upsertXmlAttr(rawAttrs, "sz", szStr)}${slash}>`;
    });
  }
  if (patch.align) {
    out = updateNodeBounds(out, { align: patch.align });
  }
  return out;
}
function buildPrimitiveElementNode(params) {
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
  const txBody = text ? `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="${align}"/><a:r><a:rPr lang="zh-CN" sz="${Math.round(fontSize * 100)}"${styleAttrs}><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill><a:latin typeface="${fontFace}"/><a:ea typeface="${fontFace}"/></a:rPr><a:t>${escapeXmlText(text)}</a:t></a:r><a:endParaRPr lang="zh-CN" sz="${Math.round(fontSize * 100)}"/></a:p></p:txBody>` : "";
  const nameKind = params.kind === "checkbox" ? "Checkbox" : params.kind === "text" ? "TextBox" : "Rect";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${params.id}" name="${nameKind}_${params.id}"/><p:cNvSpPr${params.kind === "text" ? ' txBox="1"' : ""}/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${xEmu}" y="${yEmu}"/><a:ext cx="${wEmu}" cy="${hEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fillXml}${lineXml}</p:spPr>${txBody}</p:sp>`;
}
function applyFillPatchToNode(nodeXml, patch) {
  let out = nodeXml;
  let newFillXml = "";
  if (patch.gradient) {
    newFillXml = buildOoxmlGradFillXml(patch.gradient);
  } else if (patch.solidHex) {
    const hex = cleanHex6(patch.solidHex, "F8F5F0");
    if (patch.solidAlphaPct !== void 0 && patch.solidAlphaPct < 100) {
      const a = Math.max(0, Math.min(1e5, Math.round(patch.solidAlphaPct * 1e3)));
      newFillXml = `<a:solidFill><a:srgbClr val="${hex}"><a:alpha val="${a}"/></a:srgbClr></a:solidFill>`;
    } else {
      newFillXml = `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;
    }
  }
  if (newFillXml) {
    out = out.replace(/<p:spPr[\s\S]*?<\/p:spPr>/, (spPr) => {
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
  const shouldRemoveBorder = Boolean(patch.removeBorder) || Boolean(patch.gradient) || patch.borderWidthPt !== void 0 && patch.borderWidthPt <= 0;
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
  } else if (patch.borderHex !== void 0 || patch.borderWidthPt !== void 0) {
    out = out.replace(/<p:spPr[\s\S]*?<\/p:spPr>/, (spPr) => {
      const existingLn = spPr.match(/<a:ln\b[^>]*>[\s\S]*?<\/a:ln>/)?.[0] || spPr.match(/<a:ln\b[^>]*\/>/)?.[0] || "";
      const existingColor = existingLn.match(/<a:srgbClr\s+val="([0-9A-Fa-f]{6})"/)?.[1] || "CBD5E1";
      const existingW = existingLn.match(/\bw="(\d+)"/)?.[1];
      const existingDash = existingLn.match(/<a:prstDash\s+val="([^"]+)"/)?.[1];
      const finalHex = patch.borderHex ? cleanHex6(patch.borderHex, existingColor) : existingColor;
      const finalW = patch.borderWidthPt !== void 0 ? Math.max(2540, Math.round(patch.borderWidthPt * 12700)) : existingW ? parseInt(existingW, 10) : 6350;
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
async function backupSlideSnapshot(params) {
  try {
    const { syncDir } = getWorkBuddyPaths();
    const safeDir = params.fileName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]/g, "_");
    const backupDir = path2.join(syncDir, "backups", safeDir);
    await fs.mkdir(backupDir, { recursive: true });
    const snapPath = path2.join(backupDir, `slide${params.slideIndex}_${Date.now()}.json`);
    await fs.writeFile(
      snapPath,
      JSON.stringify({
        fileName: params.fileName,
        slideIndex: params.slideIndex,
        savedAt: (/* @__PURE__ */ new Date()).toISOString(),
        slideXml: params.slideXml,
        relsXml: params.relsXml
      }),
      "utf-8"
    );
    const files = (await fs.readdir(backupDir)).filter((f) => f.startsWith(`slide${params.slideIndex}_`) && f.endsWith(".json")).sort().reverse();
    for (const stale of files.slice(5)) {
      await fs.unlink(path2.join(backupDir, stale)).catch(() => {
      });
    }
  } catch {
  }
}
async function restoreSlideFromBackup(params) {
  const targetFile = await findTargetPptxFileForProject(
    params.project,
    params.hintText || "",
    params.preferredFileName
  );
  if (!targetFile) {
    throw new Error("\u6536\u4EF6\u7BB1\u4E2D\u672A\u627E\u5230\u5BF9\u5E94\u7684 .pptx \u6587\u4EF6\u3002");
  }
  const rawBuf = await fs.readFile(targetFile.fullPath);
  const zip = await JSZip.loadAsync(rawBuf);
  const orderedRestoreParts = await getOrderedSlideParts(zip);
  const totalSlides = orderedRestoreParts.length;
  const resolvedIdx = params.slideNumber === -1 ? totalSlides : Math.max(1, Math.min(totalSlides, params.slideNumber));
  const { syncDir } = getWorkBuddyPaths();
  const safeDir = targetFile.fileName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]/g, "_");
  const backupDir = path2.join(syncDir, "backups", safeDir);
  let snaps = [];
  try {
    snaps = (await fs.readdir(backupDir)).filter((f) => f.startsWith(`slide${resolvedIdx}_`) && f.endsWith(".json")).sort().reverse();
  } catch {
    snaps = [];
  }
  if (snaps.length === 0) {
    throw new Error(`\u7B2C ${resolvedIdx} \u9875\u6682\u65E0\u53EF\u64A4\u9500\u7684\u5386\u53F2\u5FEB\u7167\u3002`);
  }
  const latestSnapPath = path2.join(backupDir, snaps[0]);
  const snap = JSON.parse(await fs.readFile(latestSnapPath, "utf-8"));
  const restorePart = orderedRestoreParts[resolvedIdx - 1];
  if (!restorePart) {
    throw new Error(`\u7B2C ${resolvedIdx} \u9875\u5728\u5F53\u524D\u653E\u6620\u5E8F\u5217\u4E2D\u4E0D\u5B58\u5728\uFF0C\u65E0\u6CD5\u6062\u590D\u5FEB\u7167\u3002`);
  }
  zip.file(restorePart.slidePath, snap.slideXml);
  if (snap.relsXml) {
    zip.file(restorePart.relsPath, snap.relsXml);
  }
  const outBuf = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 }
  });
  const tmpPath = `${targetFile.fullPath}.tmp-${Date.now()}`;
  await fs.writeFile(tmpPath, outBuf);
  await fs.rename(tmpPath, targetFile.fullPath);
  invalidateWorkBuddySnapshotCache();
  return {
    fileName: targetFile.fileName,
    slideIndex: resolvedIdx,
    totalSlides,
    restoredFrom: snap.savedAt
  };
}
function isFullSlideBackgroundElement(el, slideWidthIn, slideHeightIn) {
  if (!el.hasCoords) return false;
  return el.wIn >= slideWidthIn * 0.82 && el.hIn >= slideHeightIn * 0.72;
}
function elementBelongsToVerticalBand(el, minY, maxY, slideWidthIn, slideHeightIn) {
  if (!el.hasCoords || isFullSlideBackgroundElement(el, slideWidthIn, slideHeightIn)) return false;
  const top = el.yIn;
  const bottom = el.yIn + el.hIn;
  const center = el.yIn + el.hIn / 2;
  const span = Math.max(0.05, maxY - minY);
  if (top >= minY - 0.04 && bottom <= maxY + 0.06) return true;
  if (center >= minY - 0.02 && center <= maxY + 0.02 && el.hIn <= span + 0.25) return true;
  return false;
}
function computeSwapVerticalBandsDeltas(params) {
  const { elements, deleteSet, spec, slideWidthIn, slideHeightIn } = params;
  const deltaMap = /* @__PURE__ */ new Map();
  const excludeSet = new Set(spec.excludeIndices || []);
  const uMin = Math.min(spec.upperMinY, spec.upperMaxY);
  const uMax = Math.max(spec.upperMinY, spec.upperMaxY);
  const lMin = Math.min(spec.lowerMinY, spec.lowerMaxY);
  const lMax = Math.max(spec.lowerMinY, spec.lowerMaxY);
  const uMid = (uMin + uMax) / 2;
  const lMid = (lMin + lMax) / 2;
  const upperEls = [];
  const lowerEls = [];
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
    const interveningBottom = middleEls.length > 0 ? Math.max(...middleEls.map((e) => e.yIn + e.hIn)) : uBottom;
    const dyDown = lBottom - interveningBottom;
    for (const el of lowerEls) deltaMap.set(el.idx, { dx: 0, dy: dyLower });
    for (const el of upperEls) deltaMap.set(el.idx, { dx: 0, dy: dyDown });
    for (const el of middleEls) deltaMap.set(el.idx, { dx: 0, dy: dyDown });
  } else if (mode === "move_upper_below_lower") {
    const dyUpper = lBottom - uBottom;
    const interveningTop = middleEls.length > 0 ? Math.min(...middleEls.map((e) => e.yIn)) : lTop;
    const dyUp = uTop - interveningTop;
    for (const el of upperEls) deltaMap.set(el.idx, { dx: 0, dy: dyUpper });
    for (const el of lowerEls) deltaMap.set(el.idx, { dx: 0, dy: dyUp });
    for (const el of middleEls) deltaMap.set(el.idx, { dx: 0, dy: dyUp });
  } else {
    const dyLower = uTop - lTop;
    const dyUpper = lBottom - uBottom;
    const dyMiddle = hLower - hUpper;
    for (const el of lowerEls) deltaMap.set(el.idx, { dx: 0, dy: dyLower });
    for (const el of upperEls) deltaMap.set(el.idx, { dx: 0, dy: dyUpper });
    if (Math.abs(dyMiddle) > 1e-3) {
      for (const el of middleEls) deltaMap.set(el.idx, { dx: 0, dy: dyMiddle });
    }
  }
  return deltaMap;
}
function applySurgicalPatchToSlideXml(params) {
  const { origSlideXml, patch, normalizedInstruction, useLegacyRegexAdditionGuard = false } = params;
  const elements = params.elements || parseSpTreeDirectElements(origSlideXml).elements;
  const maxElRight = elements.reduce((m, e) => e.hasCoords ? Math.max(m, e.xIn + e.wIn) : m, 0);
  const maxElBottom = elements.reduce((m, e) => e.hasCoords ? Math.max(m, e.yIn + e.hIn) : m, 0);
  const slideWidthIn = params.slideWidthIn || (maxElRight > 1 ? maxElRight : 13.333);
  const slideHeightIn = params.slideHeightIn || (maxElBottom > 1 ? maxElBottom : 7.5);
  const deleteSet = new Set(patch.deleteIndices || []);
  const textMap = /* @__PURE__ */ new Map();
  for (const item of patch.updateTexts || []) {
    if (!deleteSet.has(item.idx)) textMap.set(item.idx, item.newText);
  }
  const textStyleMap = /* @__PURE__ */ new Map();
  for (const item of patch.updateTextStyles || []) {
    if (!deleteSet.has(item.idx)) textStyleMap.set(item.idx, item);
  }
  const moveMap = /* @__PURE__ */ new Map();
  for (const item of patch.moveResize || []) {
    if (!deleteSet.has(item.idx)) moveMap.set(item.idx, item);
  }
  const swapDeltaMap = patch.swapVerticalBands ? computeSwapVerticalBandsDeltas({
    elements,
    deleteSet,
    spec: patch.swapVerticalBands,
    slideWidthIn,
    slideHeightIn
  }) : /* @__PURE__ */ new Map();
  const effectiveShiftBands = [];
  if (Array.isArray(patch.shiftBands) && patch.shiftBands.length > 0) {
    effectiveShiftBands.push(...patch.shiftBands);
  } else if (patch.shiftBand) {
    effectiveShiftBands.push(patch.shiftBand);
  }
  const fillMap = /* @__PURE__ */ new Map();
  for (const item of patch.updateFills || []) {
    if (!deleteSet.has(item.idx)) fillMap.set(item.idx, item);
  }
  let maxShapeId = 100;
  for (const idMatch of Array.from(origSlideXml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g))) {
    const idVal = parseInt(idMatch[1], 10);
    if (idVal > maxShapeId) maxShapeId = idVal;
  }
  const insertAfterMap = /* @__PURE__ */ new Map();
  const appendAtEndXmls = [];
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
      stops: gRect.stops
    });
    gradientAddedCount += 1;
    if (gRect.insertAfterIdx !== void 0 && gRect.insertAfterIdx >= 0 && gRect.insertAfterIdx < elements.length) {
      const list = insertAfterMap.get(gRect.insertAfterIdx) || [];
      list.push(gNodeXml);
      insertAfterMap.set(gRect.insertAfterIdx, list);
    } else {
      appendAtEndXmls.push(gNodeXml);
    }
  }
  let duplicatedCount = 0;
  for (const dup of patch.duplicateElements || []) {
    const source = elements.find((el) => el.idx === dup.sourceIdx);
    if (!source || deleteSet.has(dup.sourceIdx) || !source.hasCoords) continue;
    maxShapeId += 1;
    let dupXml = assignNewShapeId(source.rawXml, maxShapeId);
    if (dup.newText !== void 0) {
      dupXml = replaceNodeTextPreservingStyle(dupXml, dup.newText);
    }
    dupXml = updateNodeBounds(dupXml, { x: dup.x, y: dup.y, w: dup.w, h: dup.h, align: dup.align });
    const insertAfter = dup.insertAfterIdx !== void 0 ? dup.insertAfterIdx : dup.sourceIdx;
    if (insertAfter >= 0 && insertAfter < elements.length) {
      const list = insertAfterMap.get(insertAfter) || [];
      list.push(dupXml);
      insertAfterMap.set(insertAfter, list);
    } else {
      appendAtEndXmls.push(dupXml);
    }
    duplicatedCount += 1;
  }
  let primitiveAddedCount = 0;
  for (const prim of patch.addPrimitiveElements || []) {
    maxShapeId += 1;
    const primXml = buildPrimitiveElementNode({ id: maxShapeId, ...prim });
    if (prim.insertAfterIdx !== void 0 && prim.insertAfterIdx >= 0 && prim.insertAfterIdx < elements.length) {
      const list = insertAfterMap.get(prim.insertAfterIdx) || [];
      list.push(primXml);
      insertAfterMap.set(prim.insertAfterIdx, list);
    } else {
      appendAtEndXmls.push(primXml);
    }
    primitiveAddedCount += 1;
  }
  let updatedXml = origSlideXml;
  let deletedCount = 0;
  let movedCount = 0;
  let textUpdatedCount = 0;
  let textStyleUpdatedCount = 0;
  let fillUpdatedCount = 0;
  if (appendAtEndXmls.length > 0) {
    const closeIdx = updatedXml.lastIndexOf("</p:spTree>");
    if (closeIdx !== -1) {
      updatedXml = updatedXml.slice(0, closeIdx) + appendAtEndXmls.join("") + updatedXml.slice(closeIdx);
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
      const nextXml = replaceNodeTextPreservingStyle(nodeXml, textMap.get(el.idx));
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
    let targetX;
    let targetY;
    let hasBandMove = false;
    if (swapDelta && el.hasCoords) {
      targetX = el.xIn + swapDelta.dx;
      targetY = Math.max(0.05, Math.min(slideHeightIn - Math.min(el.hIn, 0.2) - 0.04, el.yIn + swapDelta.dy));
      hasBandMove = true;
    } else if (effectiveShiftBands.length > 0 && el.hasCoords && !isFullSlideBackgroundElement(el, slideWidthIn, slideHeightIn)) {
      for (const band of effectiveShiftBands) {
        if (band.excludeIndices?.includes(el.idx)) continue;
        if (elementBelongsToVerticalBand(el, band.minY, band.maxY, slideWidthIn, slideHeightIn)) {
          if (typeof band.deltaX === "number" && Math.abs(band.deltaX) > 1e-4) {
            targetX = (targetX ?? el.xIn) + band.deltaX;
            hasBandMove = true;
          }
          if (typeof band.deltaY === "number" && Math.abs(band.deltaY) > 1e-4) {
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
      const finalPatch = {};
      if (mv?.x !== void 0) {
        finalPatch.x = mv.x;
      } else if (mv?.deltaX !== void 0 && el.hasCoords) {
        finalPatch.x = (targetX ?? el.xIn) + mv.deltaX;
      } else if (targetX !== void 0) {
        finalPatch.x = targetX;
      }
      if (mv?.y !== void 0) {
        finalPatch.y = mv.y;
      } else if (mv?.deltaY !== void 0 && el.hasCoords) {
        finalPatch.y = Math.max(0.05, (targetY ?? el.yIn) + mv.deltaY);
      } else if (targetY !== void 0) {
        finalPatch.y = targetY;
      }
      if (mv?.w !== void 0) finalPatch.w = mv.w;
      if (mv?.h !== void 0) finalPatch.h = mv.h;
      if (mv?.align !== void 0) finalPatch.align = mv.align;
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
  const declaredNewTexts = (patch.expectedAddedTexts || []).map((t) => t.trim()).filter((t) => t.length >= 1);
  for (const expectedText of declaredNewTexts) {
    const beforeCount = countTextOccurrences(origSlideXml, expectedText);
    const afterCount = countTextOccurrences(updatedXml, expectedText);
    if (afterCount <= beforeCount) {
      throw new Error(`\u9884\u671F\u65B0\u589E\u6587\u6848\u300C${expectedText}\u300D\u672A\u771F\u5B9E\u5199\u5165\u9875\u9762 XML\uFF0C\u5DF2\u4E2D\u6B62\u6C47\u62A5\u6210\u529F\u4EE5\u4FDD\u62A4\u539F\u6587\u4EF6\u3002`);
    }
  }
  if (useLegacyRegexAdditionGuard) {
    const isNonTextOrDelete = isVisualEffectOrDeleteInstruction(
      normalizedInstruction,
      deletedCount > 0,
      gradientAddedCount > 0 || fillUpdatedCount > 0
    );
    const asksToAddElement = !isNonTextOrDelete && /(再加|新增|添加|加上|加一个|加一项|补充|补一个|增加)/.test(normalizedInstruction);
    if (asksToAddElement && duplicatedCount === 0 && primitiveAddedCount === 0 && gradientAddedCount === 0 && textUpdatedCount === 0) {
      throw new Error("\u5927\u6A21\u578B\u53EA\u6C47\u62A5\u8981\u65B0\u589E\u5143\u7D20\uFF0C\u4F46\u6CA1\u6709\u8F93\u51FA\u53EF\u6267\u884C\u7684\u65B0\u589E\u5143\u7D20\u6307\u4EE4\uFF0C\u5DF2\u4E2D\u6B62\u5199\u5165\u4EE5\u907F\u514D\u865A\u5047\u6210\u529F\u3002\u8BF7\u91CD\u8BD5\u6216\u628A\u8981\u65B0\u589E\u7684\u5185\u5BB9\u8BF4\u5F97\u66F4\u5177\u4F53\u3002");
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
    primitiveAddedCount
  };
}
export {
  __setTargetPptx,
  applySurgicalPatchToSlideXml,
  backupSlideSnapshot,
  getOrderedSlideParts,
  parseSpTreeDirectElements,
  restoreSlideFromBackup
};
