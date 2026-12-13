/**
 * 出处：同事仓库 YanxueAgent `lib/export/vectorPrint.ts`（已获授权改编）。
 *
 * 移植范围：整份矢量排版引擎——主题配色、矢量场景、目录页、表格页、分页正文页、封面与尾页。
 * 版式逻辑一行未改，改的只是「数据从哪来」和「文案写什么」：
 *   ① 原实现从 `Project/StudyDocument/AppSettings` 取数（那是他产品自己的数据模型），
 *      这里改成 harness 侧的显式入参：名称、主题、目的地、封面事实、机构名、字体、文案；
 *   ② 原实现写死的「印刷矢量版」产品文案改成 `copy` 入参，由调用方给；
 *   ③ 原实现写死的字体改成 `fontFace` 入参（本仓库字体由插件配置决定）；
 *   ④ 封面信息卡不再从表单字段拼「待定学校 / 学生 0 人」这类占位，
 *      改成调用方传什么就显示什么，没传就不显示——不编造事实。
 */
import PptxGenJSImport from "pptxgenjs";

/**
 * pptxgenjs 的类型声明把「类 + 命名空间」合并在一起，在 NodeNext 下默认导入拿不到
 * `PptxSlide` 这类嵌套类型。这里按本文件实际用到的部分重新声明，运行时行为不变。
 */
interface PptxSlide {
  background?: unknown;
  addText(text: unknown, options?: Record<string, unknown>): unknown;
  addShape(type: unknown, options?: Record<string, unknown>): unknown;
  addTable(rows: unknown[], options?: Record<string, unknown>): unknown;
  addImage(options: Record<string, unknown>): unknown;
}

interface PptxInstance {
  defineLayout(layout: { name: string; width: number; height: number }): void;
  layout: string;
  author: string;
  company: string;
  subject: string;
  title: string;
  addSlide(): PptxSlide;
  readonly ShapeType: Record<string, string>;
  write(props: { outputType: string }): Promise<Buffer | string | ArrayBuffer>;
}

type PptxTableRow = Array<{ text: string; options?: Record<string, unknown> }>;

const PptxGenJS = PptxGenJSImport as unknown as new () => PptxInstance;
import { getPageLayoutSpec, type PageLayoutMode } from "./pageLayout.ts";

export interface VectorPrintSection {
  title: string;
  content: string;
}

export interface VectorPrintDoc {
  title: string;
  sections: VectorPrintSection[];
}

/** 页面上的文案，全部由调用方给，引擎本身不带任何产品口径。 */
export interface VectorPrintCopy {
  /** 封面顶部的小字眉标。 */
  coverKicker: string;
  /** 封面主标签，例如「研 学 手 册」。 */
  coverLabel: string;
  /** 页脚跟在名称后面的版本标记，可为空串。 */
  editionTag: string;
  /** 封面底部说明。 */
  coverFootnote: string;
  /** 尾页大字。 */
  endMotto: string;
  /** 尾页副标题。 */
  endThanks: string;
  /** 尾页底部说明。 */
  endNote: string;
}

export interface VectorPrintParams {
  doc: VectorPrintDoc;
  /** 项目/手册名称，缺省用 doc.title。 */
  name?: string;
  /** 主题词，决定配色与矢量场景（红色/传统·文化/自然·生态/其它）。 */
  theme: string;
  /** 目的地，用于矢量场景里的地标剪影。 */
  destination?: string;
  /** 封面副标题行；不给就不显示。 */
  coverTagline?: string;
  /** 封面信息卡，每项 [标签, 值]；没数据就不要传，不要填占位。 */
  coverFacts?: Array<[string, string]>;
  orgName?: string;
  contactPhone?: string;
  pageLayout?: PageLayoutMode;
  /** 横版方案用于投屏；不改变手册和竖版印刷的原版式。 */
  proposalPresentation?: boolean;
  /** 结构化校方汇报：每个提炼好的主题独占一页，不附加目录、套话尾页。 */
  schoolBrief?: boolean;
  /** 正文字体，必须是目标机器上装了的字体。 */
  fontFace: string;
  copy: VectorPrintCopy;
}

type Palette = {
  bg: string;
  bgDeep: string;
  primary: string;
  accent: string;
  accentSoft: string;
  ink: string;
  muted: string;
  paper: string;
  line: string;
};

type BulletItem = { text: string; isHeading?: boolean; continued?: boolean };

function stripMarkdownInline(raw: string): string {
  return raw
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^>\s*/, "")
    .replace(/^[-*]\s+/, "")
    .replace(/^\[\s*[xX ]?\s*\]\s*/, "")
    .trim();
}

function parseSectionForSlide(md: string): { bullets: BulletItem[]; tables: string[][][] } {
  const lines = md.split("\n");
  const bullets: BulletItem[] = [];
  const tables: string[][][] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("## ") || trimmed.startsWith("# ") || trimmed === "---" || trimmed.startsWith("```")) {
      i++;
      continue;
    }

    if (trimmed.startsWith("|")) {
      const tableRows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const rowLine = lines[i].trim();
        if (!/^\|[\s:|-]+\|$/.test(rowLine)) {
          const cells = rowLine
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((c) => stripMarkdownInline(c));
          if (cells.length > 0) tableRows.push(cells);
        }
        i++;
      }
      if (tableRows.length > 0) tables.push(tableRows);
      continue;
    }

    if (trimmed.startsWith("### ")) {
      bullets.push({ text: stripMarkdownInline(trimmed.replace(/^###\s*/, "")), isHeading: true });
    } else {
      const cleaned = stripMarkdownInline(trimmed);
      if (cleaned) bullets.push({ text: cleaned });
    }
    i++;
  }

  return { bullets, tables };
}

const isNatureTheme = (theme: string) => /自然|生态|湿地|水循环|观鸟|潮间带/.test(theme);

function resolvePrintPalette(theme: string): Palette {
  if (theme.includes("红色")) {
    return {
      bg: "5B1518",
      bgDeep: "341010",
      primary: "B4232A",
      accent: "F2B84B",
      accentSoft: "FCE8C8",
      ink: "251B18",
      muted: "71645F",
      paper: "FBF7EF",
      line: "E8DCCB",
    };
  }
  if (theme.includes("传统") || theme.includes("文化")) {
    return {
      bg: "3D2C29",
      bgDeep: "241B19",
      primary: "A65321",
      accent: "D9A441",
      accentSoft: "F7E8C9",
      ink: "29211D",
      muted: "75665D",
      paper: "FBF6EC",
      line: "E8DCCA",
    };
  }
  if (isNatureTheme(theme)) {
    return {
      bg: "0B4A3A",
      bgDeep: "073327",
      primary: "12805C",
      accent: "8BC34A",
      accentSoft: "DDF2D5",
      ink: "1D2A24",
      muted: "64746B",
      paper: "F6FAF4",
      line: "DCE9DC",
    };
  }
  return {
    bg: "123E70",
    bgDeep: "081F3D",
    primary: "2472C8",
    accent: "63C7E8",
    accentSoft: "D9F1FA",
    ink: "182536",
    muted: "637083",
    paper: "F7FAFC",
    line: "DDE8F0",
  };
}

function visualTheme(theme: string): "tech" | "red" | "culture" | "nature" {
  if (theme.includes("红色")) return "red";
  if (theme.includes("传统") || theme.includes("文化")) return "culture";
  if (isNatureTheme(theme)) return "nature";
  return "tech";
}

function noLine(color: string) {
  return { color, transparency: 100 };
}

function addLine(slide: PptxSlide, x: number, y: number, w: number, h: number, color: string, width = 1) {
  slide.addShape("line", {
    x,
    y,
    w,
    h,
    line: { color, width, beginArrowType: "none", endArrowType: "none" },
  });
}

function addRouteLine(
  slide: PptxSlide,
  pptx: PptxInstance,
  x: number,
  y: number,
  w: number,
  color: string
) {
  const seg = w / 5;
  for (let i = 0; i < 5; i++) {
    addLine(slide, x + i * seg, y, seg * 0.58, 0, color, 2);
  }
  [x, x + w].forEach((cx) => {
    slide.addShape(pptx.ShapeType.ellipse, {
      x: cx - 0.055,
      y: y - 0.055,
      w: 0.11,
      h: 0.11,
      fill: { color },
      line: noLine(color),
    });
  });
}

function addRocket(
  slide: PptxSlide,
  pptx: PptxInstance,
  x: number,
  y: number,
  s: number,
  palette: Palette
) {
  slide.addShape(pptx.ShapeType.triangle, {
    x: x + s * 0.22,
    y,
    w: s * 0.56,
    h: s * 0.28,
    fill: { color: "FFFFFF" },
    line: noLine("FFFFFF"),
  });
  slide.addShape(pptx.ShapeType.roundRect, {
    x: x + s * 0.18,
    y: y + s * 0.22,
    w: s * 0.64,
    h: s * 0.82,
    fill: { color: "EAF6FF" },
    line: { color: palette.accent, width: 1.2 },
    rectRadius: 0.08,
  });
  slide.addShape(pptx.ShapeType.ellipse, {
    x: x + s * 0.35,
    y: y + s * 0.4,
    w: s * 0.3,
    h: s * 0.3,
    fill: { color: palette.primary },
    line: { color: "FFFFFF", width: 1.2 },
  });
  slide.addShape(pptx.ShapeType.rtTriangle, {
    x: x + s * 0.02,
    y: y + s * 0.72,
    w: s * 0.28,
    h: s * 0.42,
    fill: { color: palette.accent },
    line: noLine(palette.accent),
    rotate: 180,
  });
  slide.addShape(pptx.ShapeType.rtTriangle, {
    x: x + s * 0.7,
    y: y + s * 0.72,
    w: s * 0.28,
    h: s * 0.42,
    fill: { color: palette.accent },
    line: noLine(palette.accent),
    rotate: 180,
    flipH: true,
  });
  slide.addShape(pptx.ShapeType.trapezoid, {
    x: x + s * 0.32,
    y: y + s * 1.02,
    w: s * 0.36,
    h: s * 0.28,
    fill: { color: "F8C85A" },
    line: noLine("F8C85A"),
    rotate: 180,
  });
}

function addLandmarkSilhouette(
  slide: PptxSlide,
  pptx: PptxInstance,
  x: number,
  y: number,
  w: number,
  h: number,
  palette: Palette
) {
  const base = y + h * 0.9;
  const silhouette = palette.accentSoft;
  slide.addShape(pptx.ShapeType.rect, {
    x: x + w * 0.1,
    y: base - h * 0.06,
    w: w * 0.8,
    h: h * 0.06,
    fill: { color: silhouette },
    line: noLine(silhouette),
  });
  [0.72, 0.56, 0.4].forEach((rw, idx) => {
    const roofW = w * rw;
    const rx = x + (w - roofW) / 2;
    const ry = base - h * (0.18 + idx * 0.16);
    slide.addShape(pptx.ShapeType.trapezoid, {
      x: rx,
      y: ry,
      w: roofW,
      h: h * 0.12,
      fill: { color: idx === 0 ? palette.accent : silhouette },
      line: noLine(idx === 0 ? palette.accent : silhouette),
    });
    slide.addShape(pptx.ShapeType.rect, {
      x: rx + roofW * 0.17,
      y: ry + h * 0.1,
      w: roofW * 0.66,
      h: h * 0.07,
      fill: { color: silhouette },
      line: noLine(silhouette),
    });
  });
  slide.addShape(pptx.ShapeType.ellipse, {
    x: x + w * 0.47,
    y: base - h * 0.63,
    w: w * 0.06,
    h: w * 0.06,
    fill: { color: "F8D77B" },
    line: noLine("F8D77B"),
  });
}

function addCitySilhouette(
  slide: PptxSlide,
  pptx: PptxInstance,
  x: number,
  y: number,
  w: number,
  h: number,
  palette: Palette
) {
  const base = y + h * 0.9;
  const c1 = palette.accentSoft;
  const c2 = palette.accent;
  const widths = [0.15, 0.2, 0.17, 0.24, 0.14];
  const heights = [0.34, 0.48, 0.4, 0.56, 0.31];
  let cursor = x + w * 0.05;
  widths.forEach((rw, idx) => {
    const bw = w * rw;
    const bh = h * heights[idx];
    slide.addShape(pptx.ShapeType.rect, {
      x: cursor,
      y: base - bh,
      w: bw,
      h: bh,
      fill: idx % 2 ? { color: c2, transparency: 22 } : { color: c1 },
      line: noLine(idx % 2 ? c2 : c1),
    });
    if (idx === 3) {
      slide.addShape(pptx.ShapeType.triangle, {
        x: cursor,
        y: base - bh - h * 0.1,
        w: bw,
        h: h * 0.1,
        fill: { color: palette.accent },
        line: noLine(palette.accent),
      });
    }
    for (let r = 0; r < 3; r++) {
      addLine(
        slide,
        cursor + bw * 0.18,
        base - bh + bh * (0.25 + r * 0.22),
        bw * 0.64,
        0,
        "FFFFFF",
        0.7
      );
    }
    cursor += bw + w * 0.025;
  });
  slide.addShape(pptx.ShapeType.rect, {
    x: x + w * 0.04,
    y: base - h * 0.035,
    w: w * 0.9,
    h: h * 0.035,
    fill: { color: c1 },
    line: noLine(c1),
  });
}

function addVectorScene(
  slide: PptxSlide,
  pptx: PptxInstance,
  x: number,
  y: number,
  w: number,
  h: number,
  palette: Palette,
  theme: string,
  destination = ""
) {
  const kind = visualTheme(theme);
  const groundY = y + h * 0.86;

  slide.addShape(pptx.ShapeType.ellipse, {
    x: x + w * 0.64,
    y: y + h * 0.04,
    w: w * 0.22,
    h: w * 0.22,
    fill: { color: palette.accent, transparency: 72 },
    line: noLine(palette.accent),
  });
  slide.addShape(pptx.ShapeType.ellipse, {
    x: x + w * 0.08,
    y: y + h * 0.12,
    w: w * 0.45,
    h: w * 0.22,
    fill: { color: "FFFFFF", transparency: 100 },
    line: { color: palette.accent, width: 1.1, transparency: 28 },
    rotate: -14,
  });
  slide.addShape(pptx.ShapeType.ellipse, {
    x: x + w * 0.1,
    y: y + h * 0.14,
    w: w * 0.45,
    h: w * 0.22,
    fill: { color: "FFFFFF", transparency: 100 },
    line: { color: "FFFFFF", width: 0.8, transparency: 48 },
    rotate: 18,
  });

  addRouteLine(slide, pptx, x + w * 0.18, y + h * 0.18, w * 0.5, palette.accent);

  if (kind === "tech") {
    addRocket(slide, pptx, x + w * 0.09, y + h * 0.23, Math.min(w, h) * 0.24, palette);
  } else if (kind === "red") {
    slide.addShape(pptx.ShapeType.rect, {
      x: x + w * 0.12,
      y: y + h * 0.22,
      w: w * 0.05,
      h: h * 0.55,
      fill: { color: "E7D6B5" },
      line: noLine("E7D6B5"),
    });
    slide.addShape(pptx.ShapeType.chevron, {
      x: x + w * 0.17,
      y: y + h * 0.2,
      w: w * 0.3,
      h: h * 0.2,
      fill: { color: palette.primary },
      line: noLine(palette.primary),
    });
    slide.addShape(pptx.ShapeType.star5, {
      x: x + w * 0.21,
      y: y + h * 0.23,
      w: w * 0.055,
      h: w * 0.055,
      fill: { color: palette.accent },
      line: noLine(palette.accent),
    });
  } else if (kind === "culture") {
    slide.addShape(pptx.ShapeType.cloud, {
      x: x + w * 0.08,
      y: y + h * 0.25,
      w: w * 0.34,
      h: h * 0.2,
      fill: { color: "FFFFFF", transparency: 82 },
      line: { color: palette.accent, width: 1.2 },
    });
    slide.addShape(pptx.ShapeType.arc, {
      x: x + w * 0.14,
      y: y + h * 0.36,
      w: w * 0.36,
      h: h * 0.24,
      fill: { color: "FFFFFF", transparency: 100 },
      line: { color: palette.accent, width: 2 },
    });
  } else {
    slide.addShape(pptx.ShapeType.triangle, {
      x: x + w * 0.08,
      y: y + h * 0.43,
      w: w * 0.3,
      h: h * 0.34,
      fill: { color: "75A98B" },
      line: noLine("75A98B"),
    });
    slide.addShape(pptx.ShapeType.triangle, {
      x: x + w * 0.24,
      y: y + h * 0.35,
      w: w * 0.36,
      h: h * 0.42,
      fill: { color: "4C8B68" },
      line: noLine("4C8B68"),
    });
    slide.addShape(pptx.ShapeType.moon, {
      x: x + w * 0.16,
      y: y + h * 0.18,
      w: w * 0.12,
      h: w * 0.12,
      fill: { color: "F6D87B" },
      line: noLine("F6D87B"),
    });
  }

  const isBeijing = destination.includes("北京");
  if (isBeijing || kind === "culture") {
    addLandmarkSilhouette(slide, pptx, x + w * 0.52, y + h * 0.3, w * 0.42, h * 0.55, palette);
  } else {
    addCitySilhouette(slide, pptx, x + w * 0.52, y + h * 0.28, w * 0.42, h * 0.57, palette);
  }

  const nestX = x + w * 0.16;
  const nestY = groundY - h * 0.15;
  const nestW = w * 0.38;
  if (isBeijing) {
    slide.addShape(pptx.ShapeType.ellipse, {
      x: nestX,
      y: nestY,
      w: nestW,
      h: h * 0.16,
      fill: { color: "FFFFFF", transparency: 90 },
      line: { color: "D5EDF7", width: 1.6 },
    });
    for (let i = 0; i < 7; i++) {
      const lx = nestX + nestW * (0.08 + i * 0.13);
      addLine(slide, lx, nestY + h * 0.015, nestW * 0.11, h * 0.12, "A9D6E8", 0.8);
      addLine(slide, lx + nestW * 0.1, nestY + h * 0.015, -nestW * 0.08, h * 0.12, "A9D6E8", 0.8);
    }
  } else {
    const cx = nestX + nestW * 0.42;
    const cy = nestY + h * 0.05;
    slide.addShape(pptx.ShapeType.ellipse, {
      x: cx - w * 0.11,
      y: cy - w * 0.11,
      w: w * 0.22,
      h: w * 0.22,
      fill: { color: "FFFFFF", transparency: 88 },
      line: { color: "D5EDF7", width: 1.5 },
    });
    slide.addShape(pptx.ShapeType.star4, {
      x: cx - w * 0.07,
      y: cy - w * 0.07,
      w: w * 0.14,
      h: w * 0.14,
      fill: { color: palette.accent },
      line: noLine(palette.accent),
      rotate: 18,
    });
    slide.addShape(pptx.ShapeType.ellipse, {
      x: cx - w * 0.018,
      y: cy - w * 0.018,
      w: w * 0.036,
      h: w * 0.036,
      fill: { color: palette.primary },
      line: noLine(palette.primary),
    });
  }

  slide.addShape(pptx.ShapeType.rect, {
    x,
    y: groundY,
    w,
    h: h * 0.035,
    fill: { color: palette.accent, transparency: 18 },
    line: noLine(palette.accent),
  });

  for (let i = 0; i < 4; i++) {
    const px = x + w * (0.28 + i * 0.075);
    const py = groundY - h * 0.08;
    slide.addShape(pptx.ShapeType.ellipse, {
      x: px,
      y: py,
      w: w * 0.032,
      h: w * 0.032,
      fill: { color: "FFE6C7" },
      line: noLine("FFE6C7"),
    });
    slide.addShape(pptx.ShapeType.roundRect, {
      x: px - w * 0.006,
      y: py + w * 0.028,
      w: w * 0.044,
      h: h * 0.07,
      fill: { color: i % 2 ? palette.primary : palette.accent },
      line: noLine(i % 2 ? palette.primary : palette.accent),
      rectRadius: 0.04,
    });
  }
}

function splitLongText(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > maxChars) {
    let cut = maxChars;
    const window = rest.slice(0, maxChars + 1);
    const punctuation = Math.max(
      window.lastIndexOf("。"),
      window.lastIndexOf("；"),
      window.lastIndexOf(";"),
      window.lastIndexOf("，"),
      window.lastIndexOf("、")
    );
    if (punctuation > maxChars * 0.55) cut = punctuation + 1;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}

function estimateLines(text: string, charsPerLine: number): number {
  return Math.max(1, Math.ceil(text.length / charsPerLine));
}

function paginateBullets(items: BulletItem[], portrait: boolean, presentation = false): BulletItem[][] {
  const charsPerLine = portrait ? 34 : presentation ? 36 : 66;
  const maxChars = portrait ? 96 : presentation ? 72 : 150;
  const expanded: BulletItem[] = [];
  for (const item of items) {
    const parts = splitLongText(item.text, maxChars);
    parts.forEach((part, idx) => expanded.push({ ...item, text: part, continued: idx > 0 }));
  }

  const capacity = portrait ? 29 : presentation ? 10.2 : 18;
  const pages: BulletItem[][] = [];
  let current: BulletItem[] = [];
  let used = 0;
  for (const item of expanded) {
    const cost = estimateLines(item.text, charsPerLine) + (item.isHeading ? 1.1 : 0.55);
    if (current.length > 0 && used + cost > capacity) {
      pages.push(current);
      current = [];
      used = 0;
    }
    current.push(item);
    used += cost;
  }
  if (current.length > 0) pages.push(current);
  return pages.length > 0 ? pages : [[]];
}

function addTextFit(
  slide: PptxSlide,
  items: BulletItem[],
  x: number,
  y: number,
  w: number,
  h: number,
  palette: Palette,
  portrait: boolean,
  fontFace: string,
  presentation = false
) {
  const fontSize = portrait ? 10.8 : presentation ? 20 : 12;
  const lineH = portrait ? 0.225 : presentation ? 0.42 : 0.27;
  let cursorY = y;
  for (const item of items) {
    const charsPerLine = portrait ? 34 : presentation ? 36 : 66;
    const lines = estimateLines(item.text, charsPerLine);
    const itemH = Math.min(h - (cursorY - y), lines * lineH + (item.isHeading ? 0.12 : 0.07));
    if (itemH <= 0.05) break;
    if (item.isHeading) {
      slide.addShape("rect", {
        x,
        y: cursorY + 0.04,
        w: 0.06,
        h: Math.max(0.18, itemH - 0.08),
        fill: { color: item.continued ? palette.accent : palette.primary },
        line: noLine(item.continued ? palette.accent : palette.primary),
      });
    }
    slide.addText(item.text, {
      x: x + (item.isHeading ? 0.16 : 0),
      y: cursorY,
      w: w - (item.isHeading ? 0.16 : 0),
      h: itemH,
      fontSize: item.isHeading ? fontSize + 1.2 : fontSize,
      bold: Boolean(item.isHeading),
      color: item.isHeading ? palette.primary : palette.ink,
      fontFace,
      valign: "top",
      margin: 0,
      breakLine: true,
      ...(presentation ? {} : { fit: "shrink" }),
    });
    cursorY += itemH + (item.isHeading ? 0.08 : 0.055);
    if (cursorY > y + h) break;
  }
}

export async function buildVectorPrintHandbookPptx(params: VectorPrintParams): Promise<Buffer> {
  const {
    doc,
    name,
    theme,
    destination = "",
    coverTagline,
    coverFacts = [],
    orgName,
    contactPhone,
    pageLayout = "landscape_16_9",
    fontFace,
    copy,
  } = params;
  const layoutSpec = getPageLayoutSpec(pageLayout);
  const portrait = layoutSpec.isPortrait;
  const presentation = !portrait && params.proposalPresentation === true;
  const schoolPresentation = presentation && params.schoolBrief === true;
  // 内部始终使用成熟的 A4/16:9 逻辑坐标系排版；A5 仅在最终写入 PPT 对象时整体等比缩放。
  const pageW = portrait ? 8.27 : 13.33;
  const pageH = portrait ? 11.69 : 7.5;
  const marginX = portrait ? 0.56 : 0.62;
  const contentW = pageW - marginX * 2;
  const contentTop = portrait ? 1.06 : presentation ? 1.28 : 0.98;
  const contentBottom = pageH - (portrait ? 0.72 : 0.62);
  const contentH = contentBottom - contentTop;
  const palette = resolvePrintPalette(theme);
  const FONT = fontFace;
  const pptx = new PptxGenJS();

  if (portrait) {
    const layoutName = `${layoutSpec.pptxLayoutName}_VECTOR`;
    pptx.defineLayout({ name: layoutName, width: layoutSpec.widthIn, height: layoutSpec.heightIn });
    pptx.layout = layoutName;
  } else {
    pptx.layout = "LAYOUT_WIDE";
  }
  pptx.author = orgName?.trim() || "";
  pptx.company = orgName?.trim() || "";
  pptx.subject = copy.coverLabel.replace(/\s+/g, "");
  pptx.title = doc.title;

  // A4 与 A5 同为 1:√2 纸张比例。矢量母版原本按 A4 坐标系精细排版；
  // 对 A5 输出时统一缩放几何、字号、线宽与表格边距，避免小画幅下元素越界。
  const a4PortraitWidthIn = 8.27;
  const vectorScale = layoutSpec.mode === "portrait_a5" ? layoutSpec.widthIn / a4PortraitWidthIn : 1;
  const scaledNumericKeys = new Set([
    "x",
    "y",
    "w",
    "h",
    "width",
    "height",
    "fontSize",
    "margin",
    "rectRadius",
    "pt",
    "colW",
    "rowH",
  ]);
  const scalePrintValue = (value: unknown, key = ""): unknown => {
    if (typeof value === "number" && scaledNumericKeys.has(key)) {
      return Number((value * vectorScale).toFixed(3));
    }
    if (Array.isArray(value)) {
      return value.map((item) => scalePrintValue(item, key));
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([childKey, childValue]) => [
          childKey,
          scalePrintValue(childValue, childKey),
        ])
      );
    }
    return value;
  };
  const wrapScaledMethod = <T extends (...args: unknown[]) => unknown>(fn: T) =>
    ((...args: unknown[]) => fn(...args.map((arg) => scalePrintValue(arg)))) as T;
  const addVectorSlide = (): PptxSlide => {
    const slide = pptx.addSlide();
    if (vectorScale === 1) return slide;
    const mutable = slide as unknown as {
      addText: (...args: unknown[]) => unknown;
      addShape: (...args: unknown[]) => unknown;
      addTable: (...args: unknown[]) => unknown;
    };
    mutable.addText = wrapScaledMethod(mutable.addText.bind(slide) as (...args: unknown[]) => unknown);
    mutable.addShape = wrapScaledMethod(mutable.addShape.bind(slide) as (...args: unknown[]) => unknown);
    mutable.addTable = wrapScaledMethod(mutable.addTable.bind(slide) as (...args: unknown[]) => unknown);
    return slide;
  };

  const cover = addVectorSlide();
  cover.background = { color: palette.bgDeep };
  cover.addShape(pptx.ShapeType.rect, {
    x: 0,
    y: 0,
    w: pageW,
    h: pageH,
    fill: { color: palette.bgDeep },
    line: noLine(palette.bgDeep),
  });
  cover.addShape(pptx.ShapeType.ellipse, {
    x: pageW * 0.48,
    y: -pageH * 0.1,
    w: pageW * 0.75,
    h: pageW * 0.75,
    fill: { color: palette.primary, transparency: 64 },
    line: noLine(palette.primary),
  });
  cover.addShape(pptx.ShapeType.ellipse, {
    x: -pageW * 0.28,
    y: pageH * 0.56,
    w: pageW * 0.72,
    h: pageW * 0.72,
    fill: { color: palette.accent, transparency: 82 },
    line: noLine(palette.accent),
  });

  if (schoolPresentation) {
    cover.addText("校方汇报 · 研学课程", {
      x: marginX, y: 0.68, w: contentW, h: 0.38,
      fontSize: 20, bold: true, color: palette.accent, fontFace: FONT, margin: 0,
    });
    cover.addText(name || doc.title, {
      x: marginX, y: 1.28, w: contentW, h: 2.12,
      fontSize: 48, bold: true, color: "FFFFFF", fontFace: FONT, margin: 0,
      breakLine: false, valign: "middle",
    });
    if (coverTagline) cover.addText(coverTagline, {
      x: marginX, y: 3.53, w: contentW, h: 0.44,
      fontSize: 22, color: "EAF6FF", fontFace: FONT, margin: 0,
    });
    // Exact date and headcounts stay on the overview slide; avoid crowding the cover
    // with mini-type fact badges. The visual scene never sits behind essential type.
    addVectorScene(cover, pptx, marginX + 6.65, 4.06, 5.35, 2.88, palette, theme, destination);
  } else {
    cover.addText(copy.coverKicker, {
      x: marginX,
      y: portrait ? 0.55 : 0.48,
      w: contentW,
      h: 0.3,
      fontSize: portrait ? 8.5 : 9.5,
      color: palette.accent,
      fontFace: FONT,
      bold: true,
    });
    addLine(cover, marginX, portrait ? 0.98 : 0.88, portrait ? 1.25 : 1.55, 0, palette.accent, 2.4);

    cover.addText(copy.coverLabel, {
      x: marginX,
      y: portrait ? 1.16 : 1.05,
      w: contentW,
      h: portrait ? 0.82 : 0.95,
      fontSize: portrait ? 34 : 40,
      bold: true,
      color: "FFFFFF",
      fontFace: FONT,
      margin: 0,
    });
    cover.addText(name || doc.title, {
      x: marginX,
      y: portrait ? 2.12 : 2.1,
      w: portrait ? contentW : pageW * 0.56,
      h: portrait ? 0.62 : 0.78,
      fontSize: portrait ? 16 : 19,
      bold: true,
      color: "EAF6FF",
      fontFace: FONT,
      margin: 0,
      fit: "shrink",
    });
    if (coverTagline) {
      cover.addText(coverTagline, {
        x: marginX,
        y: portrait ? 2.84 : 2.95,
        w: portrait ? contentW : pageW * 0.54,
        h: 0.38,
        fontSize: portrait ? 10.5 : 12,
        color: "B9DCEB",
        fontFace: FONT,
        margin: 0,
      });
    }

    const metaY = portrait ? 3.55 : 3.55;
    const metaW = portrait ? contentW : pageW * 0.45;
    const pillW = (metaW - 0.24) / 2;
    coverFacts.forEach(([label, value], idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const px = marginX + col * (pillW + 0.24);
      const py = metaY + row * 0.66;
      cover.addShape(pptx.ShapeType.roundRect, {
        x: px,
        y: py,
        w: pillW,
        h: 0.5,
        fill: { color: "FFFFFF", transparency: 88 },
        line: { color: "FFFFFF", transparency: 72, width: 0.8 },
        rectRadius: 0.06,
      });
      cover.addText(`${label}  ${value}`, {
        x: px + 0.12,
        y: py + 0.08,
        w: pillW - 0.24,
        h: 0.32,
        fontSize: portrait ? 8.8 : 9.4,
        color: "FFFFFF",
        fontFace: FONT,
        margin: 0,
        fit: "shrink",
      });
    });

    const sceneX = portrait ? 0.38 : pageW * 0.52;
    const sceneY = portrait ? 5.05 : 1.0;
    const sceneW = portrait ? pageW - 0.76 : pageW * 0.44;
    const sceneH = portrait ? 5.7 : 5.95;
    addVectorScene(cover, pptx, sceneX, sceneY, sceneW, sceneH, palette, theme, destination);

    cover.addText(copy.coverFootnote, {
      x: marginX,
      y: pageH - 0.48,
      w: contentW,
      h: 0.22,
      fontSize: 7.8,
      color: "A9CBDD",
      fontFace: FONT,
      align: portrait ? "left" : "left",
      margin: 0,
    });

  }

  const validSections = doc.sections.filter((s) => s.content.trim().length > 0);
  let pageNo = 2;

  const addChrome = (slide: PptxSlide, title: string, sectionNo?: number) => {
    slide.background = { color: palette.paper };
    slide.addShape(pptx.ShapeType.rect, {
      x: 0,
      y: 0,
      w: pageW,
      h: 0.12,
      fill: { color: palette.primary },
      line: noLine(palette.primary),
    });
    if (sectionNo !== undefined && !schoolPresentation) {
      slide.addShape(pptx.ShapeType.roundRect, {
        x: marginX,
        y: 0.32,
        w: 0.52,
        h: 0.34,
        fill: { color: palette.primary },
        line: noLine(palette.primary),
        rectRadius: 0.05,
      });
      slide.addText(String(sectionNo).padStart(2, "0"), {
        x: marginX,
        y: 0.32,
        w: 0.52,
        h: 0.34,
        fontSize: 10,
        bold: true,
        color: "FFFFFF",
        align: "center",
        valign: "middle",
        fontFace: FONT,
        margin: 0,
      });
    }
    slide.addText(title, {
      x: marginX + (sectionNo !== undefined && !schoolPresentation ? 0.68 : 0),
      y: 0.28,
      w: schoolPresentation ? contentW : pageW - marginX * 2 - (sectionNo !== undefined ? presentation ? 0.82 : 1.1 : 0) - (presentation && orgName?.trim() ? 1.85 : 0),
      h: schoolPresentation ? 0.9 : presentation ? 0.68 : 0.42,
      fontSize: schoolPresentation ? 36 : portrait ? 15 : presentation ? 30 : 17,
      bold: true,
      color: palette.ink,
      fontFace: FONT,
      margin: 0,
      ...(schoolPresentation ? {} : { fit: "shrink" as const }),
    });
    if (orgName?.trim() && !schoolPresentation) {
      slide.addText(orgName.trim(), {
        x: pageW - marginX - 1.65,
        y: 0.33,
        w: 1.65,
        h: 0.25,
        fontSize: 7.5,
        color: palette.muted,
        align: "right",
        fontFace: FONT,
        margin: 0,
      });
    }
    addLine(slide, marginX, pageH - 0.48, contentW, 0, palette.line, 0.8);
    slide.addText(`${name || doc.title}${copy.editionTag ? `｜${copy.editionTag}` : ""}`, {
      x: marginX,
      y: pageH - 0.39,
      w: contentW - 0.7,
      h: 0.2,
      fontSize: schoolPresentation ? 12 : 7.3,
      color: palette.muted,
      fontFace: FONT,
      margin: 0,
    });
    slide.addText(String(pageNo), {
      x: pageW - marginX - 0.38,
      y: pageH - 0.4,
      w: 0.38,
      h: 0.2,
      fontSize: schoolPresentation ? 12 : 8,
      bold: true,
      color: palette.primary,
      align: "right",
      fontFace: FONT,
      margin: 0,
    });
    pageNo++;
  };

  if (schoolPresentation) {
    validSections.forEach((section, index) => {
      const slide = addVectorSlide();
      addChrome(slide, section.title, index + 1);
      const lines = section.content.split("\n").map(line => line.replace(/^- /, "").trim()).filter(Boolean);
      const gap = 0.14;
      const rowH = (contentH - gap * (lines.length - 1)) / lines.length;
      lines.forEach((line, i) => {
        const y = contentTop + i * (rowH + gap);
        const lead = i === 0 && lines.length <= 3;
        const fill = lead ? palette.bgDeep : "FFFFFF";
        slide.addShape(pptx.ShapeType.roundRect, {
          x: marginX, y, w: contentW, h: rowH, rectRadius: 0.09,
          fill: { color: fill }, line: { color: lead ? fill : palette.line, width: 0.8 },
        });
        slide.addText(line, {
          x: marginX + 0.32, y: y + 0.04, w: contentW - 0.64, h: rowH - 0.08,
          fontFace: FONT, fontSize: lines.length === 1 ? 32 : lead ? 28 : 24,
          bold: lead, color: lead ? "FFFFFF" : palette.ink, valign: "middle", margin: 0,
        });
      });
    });
    return Buffer.from((await pptx.write({ outputType: "nodebuffer" })) as Buffer);
  }

  const tocSlide = addVectorSlide();
  addChrome(tocSlide, "目录 / CONTENTS");
  const tocItems = validSections.slice(0, portrait ? 8 : 10);
  // 移植改动⑥：章节多于目录上限时，原实现只是少列几章，读的人无从知道后面还有内容。
  // 这里在目录末尾补一行「另有 N 章未列在目录」，并为它预留高度，行高仍然按可用高度反推。
  const tocOmitted = validSections.slice(tocItems.length);
  const tocNoteH = tocOmitted.length > 0 ? 0.32 : 0;
  // 移植改动⑤：原实现写死行高（横版 0.66），放满 10 章时最后一行会掉到画布外
  // （实测：底边 7.62in > 页高 7.5in）。这里按可用高度反推行高，只有放不下时才收紧。
  const tocRowH = Math.min(portrait ? 0.78 : 0.66, (contentBottom - contentTop - 0.22 - tocNoteH) / Math.max(1, tocItems.length));
  tocItems.forEach((sec, idx) => {
    const rowH = tocRowH;
    const y = contentTop + 0.22 + idx * rowH;
    tocSlide.addShape(pptx.ShapeType.roundRect, {
      x: marginX,
      y,
      w: contentW,
      h: rowH - 0.12,
      fill: { color: "FFFFFF" },
      line: { color: palette.line, width: 0.8 },
      rectRadius: 0.06,
    });
    tocSlide.addShape(pptx.ShapeType.ellipse, {
      x: marginX + 0.16,
      y: y + 0.12,
      w: 0.32,
      h: 0.32,
      fill: { color: palette.accentSoft },
      line: noLine(palette.accentSoft),
    });
    tocSlide.addText(String(idx + 1).padStart(2, "0"), {
      x: marginX + 0.16,
      y: y + 0.12,
      w: 0.32,
      h: 0.32,
      fontSize: 8.5,
      bold: true,
      color: palette.primary,
      align: "center",
      valign: "middle",
      fontFace: FONT,
      margin: 0,
    });
    tocSlide.addText(sec.title.replace(/^#+\s*/, ""), {
      x: marginX + 0.62,
      y: y + 0.1,
      w: contentW - 0.9,
      h: rowH - 0.28,
      fontSize: portrait ? 10.5 : 11.5,
      bold: true,
      color: palette.ink,
      fontFace: FONT,
      valign: "middle",
      margin: 0,
      fit: "shrink",
    });
  });
  if (tocOmitted.length > 0) {
    const omittedTitles = tocOmitted.map((sec) => sec.title.replace(/^#+\s*/, ""));
    const listed = omittedTitles.slice(0, 6).join("、");
    const more = omittedTitles.length > 6 ? ` 等 ${omittedTitles.length} 章` : "";
    tocSlide.addText(`另有 ${tocOmitted.length} 章未列在目录：${listed}${more}`, {
      x: marginX,
      y: contentTop + 0.22 + tocItems.length * tocRowH,
      w: contentW,
      h: tocNoteH - 0.06,
      fontSize: portrait ? 8.6 : 9.2,
      color: palette.muted,
      fontFace: FONT,
      valign: "middle",
      margin: 0,
      fit: "shrink",
    });
  }

  /** 行程按天展示，少拿宽表挤小字；仍是可编辑的文本和形状。 */
  const addPresentationItinerary = (rows: string[][], sectionNo: number): void => {
    const groups = new Map<string, string[][]>();
    for (const row of rows) {
      const day = row[0] || "日期待确认";
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day)!.push(row);
    }
    for (const [day, entries] of groups) {
      const details = entries.flatMap((row) => {
        const title = splitLongText(row[3] || "安排待确认", 28);
        const meta = [row[4] ? `地点：${row[4]}` : "", row[5] ? `学习目标：${row[5]}` : ""]
          .filter(Boolean).flatMap((line) => splitLongText(line, 39));
        const pieces: { time: string; title: string; meta: string[] }[] = [];
        for (let i = 0; i < Math.max(title.length, Math.ceil(meta.length / 2), 1); i++) {
          pieces.push({ time: i === 0 ? [row[1], row[2]].filter(Boolean).join("\n") : "续",
            title: title[i] ?? "行程说明（续）", meta: meta.slice(i * 2, i * 2 + 2) });
        }
        return pieces;
      });
      for (let i = 0; i < details.length; i += 3) {
        const slide = addVectorSlide();
        const suffix = details.length > 3 ? ` · ${Math.floor(i / 3) + 1}/${Math.ceil(details.length / 3)}` : "";
        addChrome(slide, `课程行程 · ${day}${suffix}`, sectionNo);
        details.slice(i, i + 3).forEach((card, idx) => {
          const y = contentTop + idx * 1.79;
          slide.addShape(pptx.ShapeType.roundRect, { x: marginX, y, w: contentW, h: 1.59,
            fill: { color: "FFFFFF" }, line: { color: palette.line, width: 0.8 }, rectRadius: 0.08 });
          slide.addShape(pptx.ShapeType.rect, { x: marginX, y: y + 0.1, w: 0.06, h: 1.39,
            fill: { color: palette.primary }, line: noLine(palette.primary) });
          slide.addText(card.time, { x: marginX + 0.2, y: y + 0.29, w: 2.05, h: 0.95,
            fontSize: 17, bold: true, color: palette.primary, fontFace: FONT, valign: "middle", margin: 0 });
          slide.addText(card.title, { x: marginX + 2.38, y: y + 0.19, w: contentW - 2.67, h: 0.41,
            fontSize: 23, bold: true, color: palette.ink, fontFace: FONT, valign: "middle", margin: 0 });
          card.meta.forEach((line, metaIndex) => slide.addText(line, { x: marginX + 2.38,
            y: y + 0.77 + metaIndex * 0.36, w: contentW - 2.67, h: 0.35,
            fontSize: 17, color: palette.muted, fontFace: FONT, valign: "middle", margin: 0 }));
        });
      }
    }
  };

  validSections.forEach((sec, secIdx) => {
    const cleanTitle = sec.title.replace(/^#+\s*/, "");
    const { bullets, tables } = parseSectionForSlide(sec.content);

    if (tables.length > 0) {
      const table = tables[0];
      const header = table[0] || [];
      const rows = table.slice(1);
      if (presentation && !bullets.length && rows.length && header.join("|") === "日期|时间|类型|安排|地点|学习目标") {
        addPresentationItinerary(rows, secIdx + 1);
        return;
      }
      const rowsPerPage = portrait ? 11 : 6;
      const chunks = Math.max(1, Math.ceil(rows.length / rowsPerPage));
      for (let c = 0; c < chunks; c++) {
        const slide = addVectorSlide();
        addChrome(slide, chunks > 1 ? `${cleanTitle}（${c + 1}/${chunks}）` : cleanTitle, secIdx + 1);
        let curY = contentTop + 0.1;
        if (c === 0 && bullets.length > 0) {
          const intro = bullets.slice(0, 2).map((b) => b.text).join(" ｜ ");
          slide.addShape(pptx.ShapeType.roundRect, {
            x: marginX,
            y: curY,
            w: contentW,
            h: portrait ? 0.62 : 0.55,
            fill: { color: palette.accentSoft },
            line: noLine(palette.accentSoft),
            rectRadius: 0.06,
          });
          slide.addText(intro, {
            x: marginX + 0.16,
            y: curY + 0.08,
            w: contentW - 0.32,
            h: portrait ? 0.45 : 0.38,
            fontSize: portrait ? 9.2 : 10,
            color: palette.ink,
            fontFace: FONT,
            margin: 0,
            fit: "shrink",
          });
          curY += portrait ? 0.78 : 0.68;
        }

        const slice = rows.slice(c * rowsPerPage, (c + 1) * rowsPerPage);
        const colCount = Math.max(1, header.length);
        const tableRows: PptxTableRow[] = [
          header.map((cell) => ({
            text: cell,
            options: {
              bold: true,
              fill: { color: palette.primary },
              color: "FFFFFF",
              fontSize: colCount >= 5 ? 8.2 : 9.2,
              fontFace: FONT,
              valign: "middle" as const,
            },
          })),
          ...slice.map((r, rIdx) =>
            Array.from({ length: colCount }).map((_, ci) => ({
              text: r[ci] || "",
              options: {
                fill: { color: rIdx % 2 ? palette.paper : "FFFFFF" },
                color: palette.ink,
                fontSize: colCount >= 5 ? 7.8 : 8.8,
                fontFace: FONT,
                valign: "middle" as const,
              },
            }))
          ),
        ];
        slide.addTable(tableRows, {
          x: marginX,
          y: curY,
          w: contentW,
          colW: Array.from({ length: colCount }, () => contentW / colCount),
          border: { pt: 0.65, color: palette.line },
          margin: [0.05, 0.06, 0.05, 0.06],
        });

        if (c === chunks - 1 && bullets.length > 2) {
          const rest = bullets.slice(2);
          const pages = paginateBullets(rest, portrait);
          if (pages[0]?.length) {
            addTextFit(
              slide,
              pages[0].slice(0, 4),
              marginX,
              pageH - (portrait ? 1.65 : 1.35),
              contentW,
              portrait ? 0.95 : 0.72,
              palette,
              portrait,
              FONT
            );
          }
        }
      }
    } else {
      const pages = paginateBullets(bullets, portrait, presentation);
      pages.forEach((pageItems, pageIdx) => {
        const slide = addVectorSlide();
        addChrome(slide, pages.length > 1 ? `${cleanTitle}（${pageIdx + 1}/${pages.length}）` : cleanTitle, secIdx + 1);
        slide.addShape(pptx.ShapeType.roundRect, {
          x: marginX,
          y: contentTop,
          w: contentW,
          h: contentH,
          fill: { color: "FFFFFF" },
          line: { color: palette.line, width: 0.8 },
          rectRadius: 0.08,
        });
        slide.addShape(pptx.ShapeType.rect, {
          x: marginX,
          y: contentTop,
          w: 0.08,
          h: contentH,
          fill: { color: palette.primary },
          line: noLine(palette.primary),
        });
        addTextFit(
          slide,
          pageItems,
          marginX + 0.28,
          contentTop + 0.24,
          contentW - 0.56,
          contentH - 0.48,
          palette,
          portrait,
          FONT,
          presentation
        );
      });
    }
  });

  const endSlide = addVectorSlide();
  endSlide.background = { color: palette.bgDeep };
  endSlide.addShape(pptx.ShapeType.rect, {
    x: 0,
    y: 0,
    w: pageW,
    h: pageH,
    fill: { color: palette.bgDeep },
    line: noLine(palette.bgDeep),
  });
  addVectorScene(
    endSlide,
    pptx,
    portrait ? 0.7 : pageW * 0.52,
    portrait ? 5.55 : 1.0,
    portrait ? pageW - 1.4 : pageW * 0.42,
    portrait ? 4.6 : 5.6,
    palette,
    theme,
    destination
  );
  endSlide.addText(copy.endMotto, {
    x: marginX,
    y: portrait ? 1.4 : 2.0,
    w: portrait ? contentW : pageW * 0.46,
    h: 0.75,
    fontSize: portrait ? 25 : 30,
    bold: true,
    color: "FFFFFF",
    fontFace: FONT,
    margin: 0,
  });
  endSlide.addText(copy.endThanks, {
    x: marginX,
    y: portrait ? 2.35 : 3.05,
    w: portrait ? contentW : pageW * 0.46,
    h: 0.4,
    fontSize: portrait ? 12 : 14,
    color: "C6E4F0",
    fontFace: FONT,
    margin: 0,
  });
  const endContactLine = [
    orgName?.trim(),
    contactPhone?.trim() ? `应急服务热线：${contactPhone.trim()}` : "",
  ]
    .filter(Boolean)
    .join("  ｜  ");
  if (endContactLine) {
    endSlide.addShape(pptx.ShapeType.roundRect, {
      x: marginX,
      y: portrait ? 3.1 : 3.8,
      w: portrait ? contentW : pageW * 0.42,
      h: 0.72,
      fill: { color: "FFFFFF", transparency: 88 },
      line: { color: "FFFFFF", transparency: 72, width: 0.8 },
      rectRadius: 0.07,
    });
    endSlide.addText(endContactLine, {
      x: marginX + 0.16,
      y: (portrait ? 3.1 : 3.8) + 0.2,
      w: (portrait ? contentW : pageW * 0.42) - 0.32,
      h: 0.32,
      fontSize: portrait ? 9.5 : 10.5,
      color: "FFFFFF",
      fontFace: FONT,
      margin: 0,
      fit: "shrink",
    });
  }
  endSlide.addText(copy.endNote, {
    x: marginX,
    y: pageH - 0.45,
    w: contentW,
    h: 0.2,
    fontSize: 7.5,
    color: "9FC4D7",
    fontFace: FONT,
    margin: 0,
  });

  const out = (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
  return Buffer.from(out);
}
