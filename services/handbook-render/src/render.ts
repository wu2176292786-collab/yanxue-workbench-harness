/**
 * 手册渲染（契约 §5.4 / 计划 D1：服务自己拉数据、自己渲染、只签自己产出的字节）。
 *
 * 移植自 plugins/study-manual/src/stored-office.ts + office-runtime.ts 的
 * 已核对逻辑（允许复制后改造，不从实例镜像反向依赖）：
 *   1. 用调用方转发来的同一个 JWT 拉后端 `/render` 视图（已核对章节 + 版本）；
 *   2. 组装六章版 SimpleDoc spec（学生/教师章节顺序与封面标题沿用既有约定）；
 *   3. python-docx 生成 DOCX（vendor/python/runner.py + dsh_office）；
 *   4. PDF：soffice --headless --convert-to pdf + 中文字体核验（inspect_pdf_fonts）。
 *
 * 任何一步失败抛 RenderError，调用方按 status/code 映射 HTTP 响应。
 */
import { execFile as nodeExecFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSimpleOfficeSpec } from "./office/simple-doc-render.ts";

const here = dirname(fileURLToPath(import.meta.url));
/** src/render.ts → services/handbook-render */
const serviceRoot = resolve(here, "..");
const runnerPath = join(serviceRoot, "vendor", "python", "runner.py");

export const captions = {
  student: {
    intro: "课程简介", packing: "行前准备", schedule: "行程安排",
    tasks: "学习任务", safety: "安全须知", evaluation: "评价与反思",
  },
  teacher: {
    staffing: "带队分工", rollcall: "点名与集合", schedule: "行程安排",
    guidance: "教学指导", emergency: "应急处置", evaluation: "评价与复盘",
  },
} as const;

export type Audience = keyof typeof captions;
export type Format = "docx" | "pdf";

/** 六章版章节顺序（与 plugins/study-manual/src/stored-office.ts 保持一致）。 */
export const chapterOrder = {
  student: ["intro", "destinations", "schedule", "daily", "tasks", "safety", "packing", "evaluation", "appendix"],
  teacher: ["staffing", "destinations", "schedule", "daily", "guidance", "emergency", "rollcall", "evaluation", "appendix"],
} as const;

export interface RenderInput {
  projectId: string;
  audience: Audience;
  expectedRevision: number;
  handbookVersion: number;
  format: Format;
}

export interface RenderOutput {
  bytes: Buffer;
  format: Format;
  title: string;
  inputRevision: number;
  handbookVersion: number;
}

export class RenderError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "RenderError";
    this.status = status;
    this.code = code;
  }
}

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

function badInput(message: string): never {
  throw new RenderError(422, "render_input", message);
}

/** 契约 §5.1 的请求体校验（参数校验失败 422 render_input）。 */
export function parseRenderInput(body: unknown): RenderInput {
  if (!record(body)) badInput("请求体必须是 JSON 对象");
  const { projectId, audience, expectedRevision, handbookVersion, format } = body;
  if (typeof projectId !== "string" || !/^p_[A-Za-z0-9]{1,40}$/.test(projectId)) badInput("projectId 格式不正确");
  if (audience !== "student" && audience !== "teacher") badInput("audience 只能是 student 或 teacher");
  if (typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    badInput("expectedRevision 必须是正整数");
  }
  if (typeof handbookVersion !== "number" || !Number.isSafeInteger(handbookVersion) || handbookVersion < 1) {
    badInput("handbookVersion 必须是正整数");
  }
  if (format !== "docx" && format !== "pdf") badInput("format 只能是 docx 或 pdf");
  return { projectId, audience, expectedRevision, handbookVersion, format };
}

interface RenderedView {
  revision: number;
  version: number;
  chapters: Record<string, { content: string; stale?: boolean }>;
  facts?: Record<string, unknown>;
  keys: string[];
}

/**
 * 拉取后端 `/render` 视图并校验（与 stored-source.ts 的 allowlist 校验一致）。
 * 后端返回 409/403/404 时按原状态码/错误码透传（契约 §5.1）。
 */
export async function fetchRenderView(
  base: string,
  input: Pick<RenderInput, "projectId" | "audience" | "handbookVersion" | "expectedRevision">,
  authorization: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = 30_000,
): Promise<RenderedView> {
  const path = `/api/projects/${input.projectId}/planning/handbooks/${input.audience}/render`;
  let response: Response;
  try {
    response = await fetchImpl(base + path, {
      headers: { authorization, "x-yx-actor": "agent" },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new RenderError(500, "render_failed", "无法读取手册内容，请稍后重试");
  }
  if (!response.ok) {
    let error = "";
    let message = "";
    try {
      const body = (await response.json()) as { error?: unknown; message?: unknown };
      if (typeof body.error === "string") error = body.error;
      if (typeof body.message === "string") message = body.message;
    } catch { /* 非 JSON 响应按状态码处理 */ }
    if (response.status === 409) {
      throw new RenderError(409, error || "handbook_version", message || "手册内容已更新，请重新制作");
    }
    if (response.status === 403) {
      throw new RenderError(403, error || "forbidden", message || "无权制作该手册文件");
    }
    if (response.status === 404) {
      throw new RenderError(404, error || "not_found", message || "找不到项目或手册");
    }
    if (response.status === 400 || response.status === 422) {
      throw new RenderError(422, "render_input", message || "手册内容无法用于渲染");
    }
    throw new RenderError(500, "render_failed", message || "手册内容读取失败，请稍后重试");
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new RenderError(500, "render_failed", "手册内容读取失败，请稍后重试");
  }
  if (
    !record(data) || data.projectId !== input.projectId || data.audience !== input.audience ||
    data.version !== input.handbookVersion || data.ready !== true ||
    !record(data.chapters) || !Array.isArray(data.keys)
  ) {
    throw new RenderError(409, "handbook_version", "手册内容已更新，请重新制作");
  }
  const keys = data.keys as unknown[];
  if (typeof data.revision !== "number" || !Number.isSafeInteger(data.revision) || data.revision < 1) {
    throw new RenderError(500, "render_failed", "手册版本信息不完整，请稍后重试");
  }
  if (data.revision !== input.expectedRevision) {
    throw new RenderError(409, "handbook_version", "手册内容已更新，请重新制作");
  }
  return {
    revision: data.revision,
    version: data.version as number,
    chapters: data.chapters as RenderedView["chapters"],
    facts: record(data.facts) ? data.facts : undefined,
    keys: keys.filter((k): k is string => typeof k === "string"),
  };
}

/** 校验并组装渲染输入（章节缺失/过期 → 409，与 stored-source 的 reject 语义一致）。 */
export function buildSections(input: RenderInput, view: RenderedView) {
  const entries = Object.entries(captions[input.audience]);
  const items = view.chapters;
  if (view.keys.length !== entries.length || Object.keys(items).length !== entries.length) {
    throw new RenderError(409, "handbook_version", "手册内容已更新，请重新制作");
  }
  const sections = entries.map(([key, heading]) => {
    const item = items[key];
    if (!view.keys.includes(key) || !record(item) || item.stale !== false || typeof item.content !== "string" || !item.content.trim()) {
      throw new RenderError(409, "handbook_version", "手册内容已更新，请重新制作");
    }
    return {
      key,
      heading,
      paragraphs: item.content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
    };
  });
  const label = input.audience === "student" ? "学生研学手册" : "教师带队手册";
  const theme = record(view.facts) && typeof view.facts.theme === "string" ? view.facts.theme.trim() : "";
  const title = theme ? `${theme} · ${label}` : label;
  const pending = "六章版 · 待补：研学地点介绍、每日详案、附录";
  return { label, theme, title, pending, sections };
}

function execFile(
  command: string,
  args: string[],
  options: { cwd?: string; timeout?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    nodeExecFile(
      command, args,
      { encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 180_000, windowsHide: true, ...options },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr ?? "").trim() || String(stdout ?? "").trim();
          reject(new Error(detail ? `Office 操作失败：${detail.slice(0, 3000)}` : `Office 操作失败（exit ${error.code ?? "unknown"}）`));
          return;
        }
        resolvePromise({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });
}

function parseReport(stdout: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(stdout.trim()) as unknown;
    if (record(parsed)) return parsed;
  } catch { /* fallthrough */ }
  throw new Error("Office 运行时返回了无效 JSON");
}

export interface RenderDeps {
  pythonPath: string;
  sofficeBin: string;
  fetchImpl?: typeof fetch;
  /** 测试可注入：替换 LibreOffice 转换（返回 PDF 绝对路径）。 */
  runSoffice?: (projectRoot: string, docxName: string) => Promise<string>;
  /** 测试可注入：替换 PDF 字体核验。 */
  inspectPdfFonts?: (pdfPath: string, projectRoot: string) => Promise<{
    ok?: boolean; usable?: boolean; hasCjkText?: boolean; hasCjkFont?: boolean;
  }>;
}

/**
 * 渲染 DOCX 或 PDF（不签名、不上传——那是 upload.ts 的事）。
 * 返回文件字节与封面元数据。
 */
export async function renderHandbook(input: RenderInput, view: RenderedView, deps: RenderDeps): Promise<RenderOutput> {
  const { title, pending, sections } = buildSections(input, view);
  const ordered = chapterOrder[input.audience].flatMap((key) => sections.filter((s) => s.key === key));
  const spec = buildSimpleOfficeSpec({ meta: { title, subtitle: `第 ${input.handbookVersion} 版 · ${pending}` }, sections: ordered }, {});
  const projectRoot = await mkdtemp(join(tmpdir(), "handbook-render-"));
  try {
    await mkdir(projectRoot, { recursive: true });
    const specPath = join(projectRoot, "manual.office-spec.json");
    await writeFile(specPath, JSON.stringify(spec, null, 2));
    const docxPath = join(projectRoot, "handbook.docx");
    const create = await execFile(deps.pythonPath, [
      "-I", "-B", "-X", "utf8", runnerPath, "documents.create_document",
      "--project-root", projectRoot, "--output", docxPath,
      "--spec-file", specPath, "--overwrite",
    ], { cwd: projectRoot });
    parseReport(create.stdout);
    const validation = await execFile(deps.pythonPath, [
      "-I", "-B", "-X", "utf8", runnerPath, "documents.validate_document",
      "--project-root", projectRoot, "--input", docxPath,
    ], { cwd: projectRoot });
    const validated = parseReport(validation.stdout);
    if (validated.valid !== true) throw new RenderError(500, "render_failed", "生成的 Word 文件未通过结构校验，请稍后重试");

    if (input.format === "docx") {
      const bytes = await readFile(docxPath);
      return { bytes, format: "docx", title, inputRevision: view.revision, handbookVersion: input.handbookVersion };
    }

    // PDF：优先注入的转换器（测试），否则用 LibreOffice headless。
    let pdfPath: string;
    if (deps.runSoffice) {
      pdfPath = await deps.runSoffice(projectRoot, "handbook.docx");
    } else {
      pdfPath = await convertWithSoffice(deps.sofficeBin, projectRoot, "handbook.docx");
    }
    let report: { ok?: boolean; usable?: boolean; hasCjkText?: boolean; hasCjkFont?: boolean };
    if (deps.inspectPdfFonts) {
      report = await deps.inspectPdfFonts(pdfPath, projectRoot);
    } else {
      const fonts = await execFile(deps.pythonPath, [
        "-I", "-B", "-X", "utf8", runnerPath, "documents.inspect_pdf_fonts",
        "--input", pdfPath,
      ], { cwd: projectRoot, timeout: 30_000 });
      report = parseReport(fonts.stdout) as typeof report;
    }
    if (!report.ok || !report.usable || !report.hasCjkText || !report.hasCjkFont) {
      throw new RenderError(500, "render_failed", "中文显示核验未通过，不能交付此 PDF，请先制作 Word");
    }
    const bytes = await readFile(pdfPath);
    return { bytes, format: "pdf", title, inputRevision: view.revision, handbookVersion: input.handbookVersion };
  } catch (error) {
    if (error instanceof RenderError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new RenderError(500, "render_failed", message.slice(0, 500));
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
}

/** DOCX → PDF：soffice --headless --convert-to pdf --outdir <projectRoot> <docx>。 */
export async function convertWithSoffice(sofficeBin: string, projectRoot: string, docxName: string): Promise<string> {
  const profile = join(projectRoot, "lo-profile");
  await mkdir(profile, { recursive: true });
  await execFile(sofficeBin, [
    "--headless", "--norestore", "--invisible",
    `-env:UserInstallation=file://${profile}`,
    "--convert-to", "pdf", "--outdir", projectRoot,
    join(projectRoot, docxName),
  ], { cwd: projectRoot, timeout: 180_000 });
  const pdfPath = join(projectRoot, docxName.replace(/\.docx$/i, ".pdf"));
  const bytes = await readFile(pdfPath);
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new RenderError(500, "render_failed", "PDF 转换未成功，请稍后重试或单独制作 Word");
  }
  return pdfPath;
}
