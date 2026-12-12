#!/usr/bin/env node
/**
 * 第三阶段：手术式编辑能力验证
 *
 * 用现有（同事仓库的）确定性手术内核，直接操作本 spike 用 pptxgenjs 生成的 PPTX：
 *   1. 改标题里的一个词        updateTexts
 *   2. 改正文里的一个标点      updateTexts
 *   3. 改一个数字              updateTexts
 *   4. 移动一个文本框          moveResize
 *   5. 替换背景图片            zip 媒体层替换（现有引擎无图片操作，见 pptxImageEditor 二期）
 *   6. 改一个独立结构元素      updateFills（stat 装饰条）
 *   7. 撤销                    restoreSlideFromBackup
 *
 * 每步都核对：是否需要重新生图、是否需要重生成整份文件、是否破坏其他元素、
 * 元素 ID（cNvPr name）是否保持、渲染后是否真的改对了。
 */
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import {
  parseSpTreeDirectElements,
  applySurgicalPatchToSlideXml,
  backupSlideSnapshot,
  restoreSlideFromBackup,
  getOrderedSlideParts,
  __setTargetPptx,
} from "./output/surgical-bundle.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "output");
const SURG = path.join(OUT, "surgical");
const SRC_PPTX = path.join(OUT, "final.pptx");
const WORK_PPTX = path.join(SURG, "work.pptx");
const SLIDE_W_IN = 1920 / 144;
const SLIDE_H_IN = 1080 / 144;

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);

async function openPptx(file) {
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  const parts = await getOrderedSlideParts(zip);
  const part = parts[0];
  const slideXml = await zip.file(part.slidePath).async("string");
  const relsXml = await zip.file(part.relsPath).async("string");
  return { zip, parts, part, slideXml, relsXml };
}

async function savePptx(zip, file) {
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
  await fs.writeFile(file, buf);
}

function inspect(slideXml) {
  const { elements } = parseSpTreeDirectElements(slideXml);
  return elements.map((el) => ({
    idx: el.idx,
    tag: el.tag,
    name: el.rawXml.match(/<p:cNvPr[^>]*name="([^"]*)"/)?.[1] ?? "",
    id: el.rawXml.match(/<p:cNvPr[^>]*\bid="(\d+)"/)?.[1] ?? "",
    x: el.xIn,
    y: el.yIn,
    w: el.wIn,
    h: el.hIn,
    fill: el.fillHex,
    text: el.text,
    runs: (el.rawXml.match(/<a:t>/g) || []).length,
    nonEmptyRuns: (el.rawXml.match(/<a:t>[^<]+<\/a:t>/g) || []).length,
  }));
}

function diffElements(before, after) {
  const changed = [];
  const max = Math.max(before.length, after.length);
  for (let i = 0; i < max; i++) {
    const a = before[i];
    const b = after[i];
    if (!a || !b) {
      changed.push({ idx: i, kind: !a ? "added" : "removed" });
      continue;
    }
    const fields = ["tag", "name", "id", "x", "y", "w", "h", "fill", "text", "nonEmptyRuns"].filter(
      (f) => JSON.stringify(a[f]) !== JSON.stringify(b[f])
    );
    if (fields.length) changed.push({ idx: i, name: a.name, fields, before: pick(a, fields), after: pick(b, fields) });
  }
  return changed;
}

function pick(obj, fields) {
  return Object.fromEntries(fields.map((f) => [f, obj[f]]));
}

async function partHashes(zip) {
  const out = {};
  for (const [name, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    out[name] = sha(await file.async("nodebuffer"));
  }
  return out;
}

function diffParts(before, after) {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed = [];
  for (const n of names) {
    if (before[n] !== after[n]) changed.push(n);
  }
  return changed.sort();
}

function renderToPng(pptx, tag) {
  const dir = path.join(OUT, `render-${tag}`);
  execFileSync("docker", [
    "run", "--rm", "-e", "HOME=/tmp", "-v", `${OUT}:/work`,
    "--entrypoint", "soffice", "ppt-spike-render",
    "--headless", "--convert-to", "pdf", "--outdir", `/work/render-${tag}`, `/work/${path.relative(OUT, pptx)}`,
  ], { stdio: "pipe" });
  execFileSync("docker", [
    "run", "--rm", "-e", "HOME=/tmp", "-v", `${OUT}:/work`,
    "--entrypoint", "pdftoppm", "ppt-spike-render",
    "-r", "144", "-png", "-f", "1", "-l", "1",
    `/work/render-${tag}/${path.basename(pptx).replace(/\.pptx$/, ".pdf")}`,
    `/work/render-${tag}/${tag}`,
  ], { stdio: "pipe" });
  return path.join(dir, `${tag}-1.png`);
}

async function main() {
  await fs.rm(SURG, { recursive: true, force: true });
  await fs.mkdir(SURG, { recursive: true });
  await fs.copyFile(SRC_PPTX, WORK_PPTX);
  __setTargetPptx(WORK_PPTX);

  const report = { source: path.basename(SRC_PPTX), operations: [] };

  const ctx = await openPptx(WORK_PPTX);
  const before = inspect(ctx.slideXml);
  report.inspect = before;

  // 注意：现有 inspect 的 text 字段被截断到 140 字符（见 parseSpTreeDirectElements），
  // 直接拿它拼补丁会丢内容。这里改用 layout.json 里的完整文本，只让引擎自身的
  // 「多 run 压平」行为暴露出来。
  const layout = JSON.parse(await fs.readFile(path.join(OUT, "layout.json"), "utf8"));
  const fullText = new Map(layout.elements.map((e) => [e.elementId, e.text]));
  report.inspectTextTruncation = before
    .filter((e) => e.text.length >= 140)
    .map((e) => ({ name: e.name, inspectChars: e.text.length, fullChars: (fullText.get(e.name) || "").length }));

  const byName = (n) => before.find((e) => e.name === n);

  async function applyOp(op) {
    const state = await openPptx(WORK_PPTX);
    const elementsBefore = inspect(state.slideXml);
    const partsBefore = await partHashes(state.zip);

    await backupSlideSnapshot({
      fileName: path.basename(WORK_PPTX),
      slideIndex: 1,
      slideXml: state.slideXml,
      relsXml: state.relsXml,
    });

    const result = applySurgicalPatchToSlideXml({
      origSlideXml: state.slideXml,
      patch: op.patch,
      normalizedInstruction: op.instruction,
      elements: parseSpTreeDirectElements(state.slideXml).elements,
      slideWidthIn: SLIDE_W_IN,
      slideHeightIn: SLIDE_H_IN,
    });

    state.zip.file(state.part.slidePath, result.updatedXml);
    await savePptx(state.zip, WORK_PPTX);

    const after = await openPptx(WORK_PPTX);
    const elementsAfter = inspect(after.slideXml);
    const partsAfter = await partHashes(after.zip);
    const png = renderToPng(WORK_PPTX, `surgical-${op.id}`);

    report.operations.push({
      id: op.id,
      description: op.description,
      instruction: op.instruction,
      patch: op.patch,
      engineResult: {
        xmlChanged: result.xmlChanged,
        textUpdatedCount: result.textUpdatedCount,
        movedCount: result.movedCount,
        fillUpdatedCount: result.fillUpdatedCount,
        deletedCount: result.deletedCount,
      },
      changedElements: diffElements(elementsBefore, elementsAfter),
      changedZipParts: diffParts(partsBefore, partsAfter),
      elementCountBefore: elementsBefore.length,
      elementCountAfter: elementsAfter.length,
      namesPreserved: elementsBefore.every((e, i) => elementsAfter[i]?.name === e.name),
      idsPreserved: elementsBefore.every((e, i) => elementsAfter[i]?.id === e.id),
      render: path.relative(OUT, png),
      needsImageModel: false,
      needsFullRegenerate: false,
    });
  }

  const title = byName("title");
  const body = byName("body");
  const stat1 = byName("stat1");
  const pageno = byName("pageno");
  const rule = byName("stat1-rule");

  await applyOp({
    id: "1-title-word",
    description: "改标题里的一个词：第一天 → 第二天",
    instruction: "把标题里的第一天改成第二天",
    patch: {
      changeSummary: "标题改词",
      updateTexts: [{ idx: title.idx, newText: title.text.replace("第一天", "第二天") }],
    },
  });

  await applyOp({
    id: "2-body-punctuation",
    description: "改正文里的一个标点：句末「。」→「！」",
    instruction: "把正文最后一句的句号改成感叹号",
    patch: {
      changeSummary: "正文改标点",
      updateTexts: [{ idx: body.idx, newText: fullText.get("body").replace(/。$/, "！") }],
    },
  });

  await applyOp({
    id: "3-number",
    description: "改一个数字：120 人 → 132 人",
    instruction: "把人数 120 改成 132",
    patch: {
      changeSummary: "改数字",
      updateTexts: [{ idx: stat1.idx, newText: fullText.get("stat1").replace("120", "132") }],
    },
  });

  await applyOp({
    id: "4-move",
    description: "移动一个文本框：页码 P.08 向上移 0.2in",
    instruction: "把页码往上挪一点",
    patch: {
      changeSummary: "移动页码",
      moveResize: [{ idx: pageno.idx, deltaY: -0.2 }],
    },
  });

  // 5. 背景替换：现有确定性内核没有图片操作（pptxImageEditor 属二期），
  //    这里按「独立背景图片对象」的架构直接替换媒体层文件，验证不需要重生成整份文件。
  {
    const state = await openPptx(WORK_PPTX);
    const partsBefore = await partHashes(state.zip);
    const slideXmlBefore = state.slideXml;
    const mediaName = Object.keys(state.zip.files).find(
      (f) => f.startsWith("ppt/media/") && !state.zip.files[f].dir
    );
    const replacement = await fs.readFile(path.join(OUT, "ai-background-candidate.png"));
    state.zip.file(mediaName, replacement);
    await savePptx(state.zip, WORK_PPTX);
    const after = await openPptx(WORK_PPTX);
    const partsAfter = await partHashes(after.zip);
    const png = renderToPng(WORK_PPTX, "surgical-5-background");
    report.operations.push({
      id: "5-background",
      description: "替换背景图片：只换 ppt/media 里的那张图，slide XML 一字不动",
      instruction: "把背景换成另一张图",
      engineResult: { note: "现有确定性内核无图片操作；本次为 zip 媒体层直接替换" },
      changedZipParts: diffParts(partsBefore, partsAfter),
      slideXmlUnchanged: after.slideXml === slideXmlBefore,
      elementCountBefore: inspect(slideXmlBefore).length,
      elementCountAfter: inspect(after.slideXml).length,
      render: path.relative(OUT, png),
      needsImageModel: false,
      needsFullRegenerate: false,
    });
  }

  await applyOp({
    id: "6-structure",
    description: "改一个独立结构元素：stat1 左侧装饰条改成橙色",
    instruction: "把第一个数字块的左侧色条改成橙色",
    patch: {
      changeSummary: "改装饰条颜色",
      updateFills: [{ idx: rule.idx, solidHex: "FF8A1F" }],
    },
  });

  // 7. 撤销：恢复最近一次快照
  {
    const beforeUndo = await openPptx(WORK_PPTX);
    const elementsBefore = inspect(beforeUndo.slideXml);
    await restoreSlideFromBackup({ project: {}, slideNumber: 1 });
    const afterUndo = await openPptx(WORK_PPTX);
    const elementsAfter = inspect(afterUndo.slideXml);
    const png = renderToPng(WORK_PPTX, "surgical-7-undo");
    report.operations.push({
      id: "7-undo",
      description: "撤销：恢复第 1 页最近一次快照（应回退第 6 步的装饰条改色）",
      instruction: "撤销",
      changedElements: diffElements(elementsBefore, elementsAfter),
      render: path.relative(OUT, png),
      needsImageModel: false,
      needsFullRegenerate: false,
    });
  }

  await fs.writeFile(path.join(OUT, "surgical-report.json"), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      report.operations.map((o) => ({
        id: o.id,
        changedElements: o.changedElements?.length ?? 0,
        changedZipParts: o.changedZipParts ?? null,
        namesPreserved: o.namesPreserved,
        idsPreserved: o.idsPreserved,
        xmlChanged: o.engineResult?.xmlChanged,
      })),
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
