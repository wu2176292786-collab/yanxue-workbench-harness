#!/usr/bin/env node
/**
 * 实验 B：生图模型构图服从度
 *
 * 复用项目现有生图 provider（主体 server/config.local.json 的 openaiCompat：
 * baseUrl + apiKey + gpt-image-2.6-flare），走 OpenAI 兼容的 /images/edits（图生图）。
 * 密钥只在运行时读取，绝不打印、绝不写入产物。
 *
 * 方案 A：无文字草稿 + 统一风格提示词（不带 mask）
 * 方案 B：无文字草稿 + 安全区蒙版（mask 仅放开右侧艺术区，文字安全区不透明=保护）
 *
 * 用法：
 *   node generate-image.mjs probe                 # 单次探测，验证接口/尺寸/计费字段
 *   node generate-image.mjs run --scheme A --n 5
 *   node generate-image.mjs run --scheme B --n 5
 *
 * 费用与重试护栏：
 *   - 全局硬上限 MAX_TOTAL_CALLS（默认 10，对齐生产网关 10 张/自然日）
 *   - 每次调用最多 1 次重试（仅网络/5xx），鉴权/额度类致命错误立即停止
 *   - 每次调用记录 model / 参数 / 耗时 / usage / 输出尺寸，写入 output/image-runs.json
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "output");
const RUNS_JSON = path.join(OUT, "image-runs.json");
const CONFIG_PATH =
  process.env.SPIKE_IMAGE_CONFIG ||
  "/Users/wuliang/orca/workspaces/yanxue-workbench/主体/server/config.local.json";

const MAX_TOTAL_CALLS = Number(process.env.SPIKE_MAX_CALLS || 10);
const MAX_ATTEMPTS = 2;
const TIMEOUT_MS = 240_000;

const PROMPT = [
  "保持参考图的整体构图与版式完全不变：左侧是浅色留白区，右侧是竖向的喀斯特峰丛、跌水瀑布与水潭插画。",
  "保持主要视觉主体（山峰、瀑布、水潭、太阳）的位置、比例与层次不变。",
  "把插画重绘为高质量手绘水彩与扁平矢量结合的自然教育插画，主题为贵州喀斯特森林与跌水瀑布，色调为青绿与墨绿。",
  "左侧留白区必须保持干净、低视觉干扰：只保留极淡的纸张质感与细微纹理，不添加任何图形、图标或装饰。",
  "禁止生成任何文字、数字、字母、标识、水印、伪文字或 UI 元素。",
  "禁止生成任何需要由 PPT 原生元素表达的数据内容（表格、图表、标签）。",
].join("");

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

async function loadProvider() {
  const raw = JSON.parse(await fs.readFile(CONFIG_PATH, "utf8"));
  const cfg = raw.openaiCompat;
  if (!cfg?.apiKey || !cfg?.baseUrl) throw new Error("生图 provider 未配置");
  return {
    baseUrl: cfg.baseUrl.replace(/\/$/, ""),
    apiKey: cfg.apiKey,
    model: process.env.SPIKE_IMAGE_MODEL || cfg.model || "gpt-image-2.6-flare",
  };
}

async function loadRuns() {
  try {
    return JSON.parse(await fs.readFile(RUNS_JSON, "utf8"));
  } catch {
    return { calls: [] };
  }
}

async function saveRuns(runs) {
  await fs.writeFile(RUNS_JSON, JSON.stringify(runs, null, 2));
}

/** 把 1920×1080 草稿缩到长边 ≤1536（provider 不接受 16:9 尺寸参数时的折中） */
async function prepareInput(guidePath) {
  const buf = await fs.readFile(guidePath);
  const resized = await sharp(buf)
    .resize({ width: 1536, height: 1536, fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer();
  const meta = await sharp(resized).metadata();
  return { buffer: resized, width: meta.width, height: meta.height };
}

/**
 * 方案 B 蒙版：OpenAI 语义下「透明 = 允许重绘」。
 * 只放开右侧艺术区（画布 x≥1120），文字安全区全部不透明 → 模型不得改动。
 */
async function buildArtMask(inputW, inputH) {
  const scaleX = inputW / 1920;
  const scaleY = inputH / 1080;
  const artX = Math.round(1120 * scaleX);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${inputW}" height="${inputH}">
    <rect width="${inputW}" height="${inputH}" fill="#000000"/>
    <rect x="${artX}" y="0" width="${inputW - artX}" height="${inputH}" fill="#000000" fill-opacity="0"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function callEdits({ provider, imageBuffer, maskBuffer, size, prompt }) {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const form = new FormData();
      form.append("model", provider.model);
      form.append("prompt", prompt);
      form.append("size", size);
      form.append("n", "1");
      form.append("image", new Blob([imageBuffer], { type: "image/png" }), "visual-guide.png");
      if (maskBuffer) {
        form.append("mask", new Blob([maskBuffer], { type: "image/png" }), "mask.png");
      }
      const res = await fetch(`${provider.baseUrl}/images/edits`, {
        method: "POST",
        headers: { Authorization: `Bearer ${provider.apiKey}` },
        body: form,
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const fatal = [400, 401, 403, 404, 422].includes(res.status);
        const err = new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
        err.fatal = fatal || /quota|insufficient|balance|unauthorized/i.test(text);
        throw err;
      }
      const json = JSON.parse(text);
      const item = json.data?.[0];
      if (!item) throw new Error("返回空 data");
      let buffer;
      if (item.b64_json) buffer = Buffer.from(item.b64_json, "base64");
      else if (item.url) {
        const imgRes = await fetch(item.url);
        if (!imgRes.ok) throw new Error(`下载失败 HTTP ${imgRes.status}`);
        buffer = Buffer.from(await imgRes.arrayBuffer());
      } else throw new Error("返回既无 b64_json 也无 url");
      return {
        buffer,
        elapsedMs: Date.now() - started,
        usage: json.usage || null,
        revisedPrompt: json.data?.[0]?.revised_prompt || null,
      };
    } catch (err) {
      lastErr = err;
      clearTimeout(timer);
      if (err.fatal || attempt === MAX_ATTEMPTS) break;
      await new Promise((r) => setTimeout(r, 3000));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

async function main() {
  const cmd = process.argv[2] || "probe";
  const provider = await loadProvider();
  const runs = await loadRuns();
  if (runs.calls.length >= MAX_TOTAL_CALLS) {
    throw new Error(`已达调用上限 ${MAX_TOTAL_CALLS}，停止（护栏）`);
  }

  const guidePath = path.join(OUT, "visual-guide.png");
  const input = await prepareInput(guidePath);
  const scheme = cmd === "probe" ? "probe" : arg("--scheme", "A");
  const n = cmd === "probe" ? 1 : Number(arg("--n", "1"));
  const size = arg("--size", "1536x1024");
  const useMask = scheme === "B";
  const maskBuffer = useMask ? await buildArtMask(input.width, input.height) : null;

  for (let i = 1; i <= n; i++) {
    if (runs.calls.length >= MAX_TOTAL_CALLS) {
      console.error(`达到上限 ${MAX_TOTAL_CALLS}，提前停止`);
      break;
    }
    const label = `${scheme}-${String(runs.calls.filter((c) => c.scheme === scheme).length + 1).padStart(2, "0")}`;
    const record = {
      label,
      scheme,
      model: provider.model,
      endpoint: "/images/edits",
      size,
      inputSize: `${input.width}x${input.height}`,
      mask: useMask ? "art-region-only" : null,
      prompt: PROMPT,
      startedAt: new Date().toISOString(),
    };
    try {
      const result = await callEdits({
        provider,
        imageBuffer: input.buffer,
        maskBuffer,
        size,
        prompt: PROMPT,
      });
      const file = path.join(OUT, `ai-${label}.png`);
      await fs.writeFile(file, result.buffer);
      const meta = await sharp(result.buffer).metadata();
      Object.assign(record, {
        ok: true,
        file: path.basename(file),
        outputSize: `${meta.width}x${meta.height}`,
        elapsedMs: result.elapsedMs,
        usage: result.usage,
        revisedPrompt: result.revisedPrompt,
      });
      console.log(`[${label}] ok ${meta.width}x${meta.height} ${result.elapsedMs}ms usage=${JSON.stringify(result.usage)}`);
    } catch (err) {
      Object.assign(record, { ok: false, error: String(err.message || err).slice(0, 500) });
      console.error(`[${label}] FAIL ${record.error}`);
      runs.calls.push(record);
      await saveRuns(runs);
      if (err.fatal) throw err;
      continue;
    }
    runs.calls.push(record);
    await saveRuns(runs);
  }
}

main().catch((err) => {
  console.error("ERROR:", err.message || err);
  process.exit(1);
});
