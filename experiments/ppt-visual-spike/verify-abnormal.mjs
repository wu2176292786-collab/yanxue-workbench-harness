#!/usr/bin/env node
/**
 * 实验 D 的异常样本自检：故意制造「文字溢出」和「元素重叠」，
 * 检查「LibreOffice 渲染 + PDF 词盒」这条验证链能不能把问题照出来。
 *
 * 如果这条链对明显错误都无动于衷，那它就不能作为自动化视觉审查的依据。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import PptxGenJS from "pptxgenjs";
import JSZip from "jszip";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "output");
const TAG = "abnormal";
const PPTX = path.join(OUT, "abnormal.pptx");
const PX_PER_IN = 144;
const inch = (px) => px / PX_PER_IN;

async function buildAbnormal() {
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: "SPIKE_16_9", width: inch(1920), height: inch(1080) });
  pptx.layout = "SPIKE_16_9";
  const slide = pptx.addSlide();
  slide.background = { color: "FFFFFF" };

  // 正常对照：一个刚好放得下的文本框（字号按 pt = px × 0.5 换算）
  slide.addText("正常文本框：内容刚好放得下。", {
    x: inch(96), y: inch(96), w: inch(600), h: inch(60),
    fontSize: 12, fontFace: "Microsoft YaHei", margin: 0, objectName: "ok-box",
  });

  // 异常 1：文字溢出（框很小，字很多）
  slide.addText(
    "这是一段故意写得很长的文字，用来验证渲染链能不能发现文字溢出文本框的问题。".repeat(4),
    {
      x: inch(96), y: inch(220), w: inch(420), h: inch(60),
      fontSize: 12, fontFace: "Microsoft YaHei", margin: 0, valign: "top", objectName: "overflow-box",
    }
  );

  // 异常 2：元素重叠（两个文本框压在一起）
  slide.addText("重叠元素 A", {
    x: inch(900), y: inch(220), w: inch(400), h: inch(80),
    fontSize: 16, fontFace: "Microsoft YaHei", margin: 0, objectName: "overlap-a",
  });
  slide.addText("重叠元素 B", {
    x: inch(1000), y: inch(260), w: inch(400), h: inch(80),
    fontSize: 16, fontFace: "Microsoft YaHei", margin: 0, objectName: "overlap-b",
  });

  await pptx.writeFile({ fileName: PPTX });
}

function docker(args, entrypoint) {
  return execFileSync("docker", [
    "run", "--rm", "-e", "HOME=/tmp", "-v", `${OUT}:/work`,
    "--entrypoint", entrypoint, "ppt-spike-render", ...args,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

async function shapeBoxes() {
  const zip = await JSZip.loadAsync(await fs.readFile(PPTX));
  const xml = await zip.file("ppt/slides/slide1.xml").async("string");
  const boxes = [];
  for (const m of xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)) {
    const raw = m[0];
    const name = raw.match(/<p:cNvPr[^>]*name="([^"]*)"/)?.[1] ?? "";
    const off = raw.match(/<a:off\s+x="(-?\d+)"\s+y="(-?\d+)"/);
    const ext = raw.match(/<a:ext\s+cx="(\d+)"\s+cy="(\d+)"/);
    if (!off || !ext) continue;
    boxes.push({
      name,
      x: (Number(off[1]) / 914400) * PX_PER_IN,
      y: (Number(off[2]) / 914400) * PX_PER_IN,
      w: (Number(ext[1]) / 914400) * PX_PER_IN,
      h: (Number(ext[2]) / 914400) * PX_PER_IN,
    });
  }
  return boxes;
}

async function renderedLines() {
  const dir = `/work/render-${TAG}`;
  docker(["--headless", "--convert-to", "pdf", "--outdir", dir, `/work/${path.basename(PPTX)}`], "soffice");
  docker(["-bbox-layout", `${dir}/abnormal.pdf`, `${dir}/abnormal.bbox.xml`], "pdftotext");
  const xml = await fs.readFile(path.join(OUT, `render-${TAG}`, "abnormal.bbox.xml"), "utf8");
  const page = xml.match(/<page width="([\d.]+)" height="([\d.]+)"/);
  const sx = 1920 / Number(page[1]);
  const sy = 1080 / Number(page[2]);
  const words = [...xml.matchAll(/<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([\s\S]*?)<\/word>/g)].map((m) => ({
    x: Number(m[1]) * sx, y: Number(m[2]) * sy, x2: Number(m[3]) * sx, y2: Number(m[4]) * sy, text: m[5],
  }));
  words.sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  let cur = null;
  for (const w of words) {
    const overlap = cur ? Math.min(cur.y2, w.y2) - Math.max(cur.y, w.y) : 0;
    const minH = cur ? Math.min(cur.y2 - cur.y, w.y2 - w.y) || 1 : 1;
    if (cur && overlap / minH >= 0.4 && w.x - cur.x2 <= 28) {
      cur.text += w.text; cur.x2 = Math.max(cur.x2, w.x2); cur.y = Math.min(cur.y, w.y); cur.y2 = Math.max(cur.y2, w.y2);
    } else {
      cur = { text: w.text, x: w.x, y: w.y, x2: w.x2, y2: w.y2 };
      lines.push(cur);
    }
  }
  return lines.map((l) => ({ text: l.text, x: l.x, y: l.y, w: l.x2 - l.x, h: l.y2 - l.y }));
}

async function main() {
  await buildAbnormal();
  const boxes = await shapeBoxes();
  const lines = await renderedLines();

  const overflow = [];
  for (const b of boxes) {
    // 按「行起点落在哪个框里」归属，而不是按中心点——
    // 溢出的行本来就落在框外，用中心点过滤会把它漏掉（第一版就漏了）
    const mine = lines.filter((l) => {
      const candidates = boxes.filter(
        (bb) => l.x >= bb.x - 4 && l.x <= bb.x + bb.w + 4 && l.y >= bb.y - 4
      );
      if (!candidates.length) return false;
      const owner = candidates.sort((p, q) => q.y - p.y)[0];
      return owner.name === b.name;
    });
    const inside = mine;
    const spilled = inside.filter((l) => l.y + l.h > b.y + b.h + 3 || l.x + l.w > b.x + b.w + 3);
    if (spilled.length) {
      overflow.push({
        box: b.name,
        boxBottom: Math.round(b.y + b.h),
        lowestTextBottom: Math.round(Math.max(...spilled.map((l) => l.y + l.h))),
        overflowPx: Math.round(Math.max(...spilled.map((l) => l.y + l.h)) - (b.y + b.h)),
        lines: inside.length,
      });
    }
  }

  const overlaps = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox > 2 && oy > 2) overlaps.push({ a: a.name, b: b.name, ox: Math.round(ox), oy: Math.round(oy) });
    }
  }

  const summary = {
    sample: "abnormal.pptx",
    boxes: boxes.map((b) => b.name),
    detectedOverflow: overflow,
    detectedOverlap: overlaps,
    verdict: {
      overflowDetected: overflow.some((o) => o.box === "overflow-box"),
      overlapDetected: overlaps.some((o) => [o.a, o.b].includes("overlap-a") && [o.a, o.b].includes("overlap-b")),
      falsePositiveOnOkBox: overflow.some((o) => o.box === "ok-box") || overlaps.some((o) => [o.a, o.b].includes("ok-box")),
    },
  };
  await fs.writeFile(path.join(OUT, "verify-abnormal.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
