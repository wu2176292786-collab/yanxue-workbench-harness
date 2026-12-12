/*
 * spike 专用副本（未做移植改造）
 * 来源：同事仓库 YanxueAgent（已获授权改编）lib/workbuddy/pptxSlideOrder.ts
 * 用途：验证「pptxgenjs 生成的 PPTX」能否被现有手术式编辑引擎直接操作
 * 说明：LLM 层与 Project 依赖用同目录桩文件替换，见 ../build-surgical.mjs
 */
import JSZip from "jszip";

export interface OrderedSlidePart {
  displayIndex: number;
  slidePath: string;
  relsPath: string;
  slideFileNo: number;
  rId: string;
  sldId: string;
}

function readXmlAttr(xml: string, attr: string): string {
  const m = xml.match(new RegExp(`\\s${attr}="([^"]+)"`));
  return m?.[1] || "";
}

function normalizeSlideTarget(target: string): string {
  const clean = target.trim().replace(/^\/+/, "");
  if (clean.startsWith("ppt/slides/")) return clean;
  if (clean.startsWith("slides/")) return `ppt/${clean}`;
  return clean;
}

export function sortedSlideFilePaths(zip: JSZip): string[] {
  return Object.keys(zip.files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => {
      const na = parseInt(a.match(/slide(\d+)/)![1], 10);
      const nb = parseInt(b.match(/slide(\d+)/)![1], 10);
      return na - nb;
    });
}

/**
 * 按 presentation.xml 中的真实放映顺序解析幻灯片，而不是天真地按 slideN 文件名排序。
 * 删除中间页后，slideN 文件名与视觉页码会错位，必须以 sldIdLst 顺序为准。
 */
export async function getOrderedSlideParts(zip: JSZip): Promise<OrderedSlidePart[]> {
  const presXml = (await zip.files["ppt/presentation.xml"]?.async("string")) || "";
  const relsXml = (await zip.files["ppt/_rels/presentation.xml.rels"]?.async("string")) || "";

  const relTargetById = new Map<string, string>();
  for (const m of Array.from(relsXml.matchAll(/<Relationship\b[^>]*>/g))) {
    const xml = m[0];
    const id = readXmlAttr(xml, "Id");
    const target = readXmlAttr(xml, "Target");
    const type = readXmlAttr(xml, "Type");
    if (!id || !target || !type.includes("/slide")) continue;
    relTargetById.set(id, normalizeSlideTarget(target));
  }

  const refs: OrderedSlidePart[] = [];
  const sldIdMatches = Array.from(presXml.matchAll(/<p:sldId\b[^>]*(?:\/>|>[\s\S]*?<\/p:sldId>)/g));
  sldIdMatches.forEach((m, idx) => {
    const xml = m[0];
    const rId = readXmlAttr(xml, "r:id");
    const target = relTargetById.get(rId) || "";
    const noMatch = target.match(/slide(\d+)\.xml$/);
    if (!rId || !target || !noMatch) return;
    if (!zip.files[target]) return;
    refs.push({
      displayIndex: idx + 1,
      slidePath: target,
      relsPath: target.replace("ppt/slides/", "ppt/slides/_rels/") + ".rels",
      slideFileNo: parseInt(noMatch[1], 10),
      rId,
      sldId: readXmlAttr(xml, "id"),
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
      sldId: "",
    };
  });
}
