/**
 * 手册隔离渲染签名服务配置（2026-12-18，计划 docs/plans/2026-12-18-handbook-verification-service.md）。
 *
 * 本服务是手册核验链里唯一的持钥者：自己拉取后端已核对章节、自己渲染
 * DOCX/PDF、自己用 (租户,实例) 专属 Ed25519 私钥签名并上传。实例容器里
 * 的 Agent 够不着这里的私钥卷。
 *
 * 环境变量（契约 §5.2）：
 *   YX_TENANT_TOKEN_SECRET        JWT 验签共享密钥（与 spawner/后端同一把）
 *   YX_TENANT_TOKEN_ISSUER        JWT iss（默认 yanxue-spawner）
 *   YX_TENANT_TOKEN_AUDIENCE      JWT aud（默认 yanxue-study-backend）
 *   YX_STUDY_API_BASE             研学后端内网地址（默认 http://study-backend:8896）
 *   YX_HANDBOOK_KEYS_DIR          私钥卷目录（默认 /data/keys，0700）
 *   YX_HANDBOOK_REGISTRY_FILE     公钥注册表 JSON 写出路径（默认 /data/registry/handbook-public-keys.json）
 *   YX_HANDBOOK_ADMIN_TOKEN       /admin/revoke 共享头令牌（x-yx-admin）
 *   YX_HANDBOOK_RENDER_CONCURRENCY 渲染并发上限（默认 2）
 *   DSH_OFFICE_PYTHON             镜像内装有 python-docx 的解释器（venv）
 *   YX_HANDBOOK_RENDER_PORT       监听端口（默认 8081）
 *   YX_HANDBOOK_SOFFICE_BIN       LibreOffice 可执行文件（默认 soffice）
 */

export interface HandbookRenderConfig {
  port: number;
  tenantTokenSecret: string;
  tenantTokenIssuer: string;
  tenantTokenAudience: string;
  studyApiBase: string;
  keysDir: string;
  registryFile: string;
  adminToken: string;
  concurrency: number;
  pythonPath: string;
  sofficeBin: string;
  /** 单次渲染请求体上限（字节）。 */
  maxBodyBytes: number;
}

export class ConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`handbook-render 配置错误：${problems.join("；")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

function trim(value: string | undefined): string {
  return (value ?? "").trim();
}

function positiveInt(
  raw: string | undefined,
  name: string,
  fallback: number,
  problems: string[],
  min: number,
  max: number,
): number {
  const text = trim(raw);
  if (!text) return fallback;
  const parsed = Number.parseInt(text, 10);
  if (!Number.isFinite(parsed) || String(parsed) !== text || parsed < min || parsed > max) {
    problems.push(`${name} 必须是 ${min}-${max} 的整数`);
    return fallback;
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): HandbookRenderConfig {
  const problems: string[] = [];

  const tenantTokenSecret = trim(env.YX_TENANT_TOKEN_SECRET);
  if (!tenantTokenSecret) problems.push("缺少 YX_TENANT_TOKEN_SECRET（与 spawner/后端共享的 JWT 验签密钥）");
  else if (tenantTokenSecret.length < 32) problems.push("YX_TENANT_TOKEN_SECRET 太短，至少 32 个字符");

  const adminToken = trim(env.YX_HANDBOOK_ADMIN_TOKEN);
  if (!adminToken) problems.push("缺少 YX_HANDBOOK_ADMIN_TOKEN（/admin/revoke 共享头令牌）");

  const keysDir = trim(env.YX_HANDBOOK_KEYS_DIR) || "/data/keys";
  const registryFile = trim(env.YX_HANDBOOK_REGISTRY_FILE) || "/data/registry/handbook-public-keys.json";
  if (!keysDir.startsWith("/")) problems.push("YX_HANDBOOK_KEYS_DIR 必须是绝对路径");
  if (!registryFile.startsWith("/")) problems.push("YX_HANDBOOK_REGISTRY_FILE 必须是绝对路径");

  const studyApiBase = (trim(env.YX_STUDY_API_BASE) || "http://study-backend:8896").replace(/\/+$/, "");
  if (!/^https?:\/\//.test(studyApiBase)) problems.push("YX_STUDY_API_BASE 必须是 http(s):// 开头的地址");

  const pythonPath = trim(env.DSH_OFFICE_PYTHON);
  if (!pythonPath) problems.push("缺少 DSH_OFFICE_PYTHON（镜像内装有 python-docx 的解释器绝对路径）");
  else if (!pythonPath.startsWith("/")) problems.push("DSH_OFFICE_PYTHON 必须是绝对路径");

  const port = positiveInt(env.YX_HANDBOOK_RENDER_PORT, "YX_HANDBOOK_RENDER_PORT", 8081, problems, 1, 65_535);
  const concurrency = positiveInt(env.YX_HANDBOOK_RENDER_CONCURRENCY, "YX_HANDBOOK_RENDER_CONCURRENCY", 2, problems, 1, 16);
  const maxBodyBytes = positiveInt(env.YX_HANDBOOK_MAX_BODY_BYTES, "YX_HANDBOOK_MAX_BODY_BYTES", 64 * 1024, problems, 1_024, 1024 * 1024);

  if (problems.length) throw new ConfigError(problems);

  return {
    port,
    tenantTokenSecret,
    tenantTokenIssuer: trim(env.YX_TENANT_TOKEN_ISSUER) || "yanxue-spawner",
    tenantTokenAudience: trim(env.YX_TENANT_TOKEN_AUDIENCE) || "yanxue-study-backend",
    studyApiBase,
    keysDir,
    registryFile,
    adminToken,
    concurrency,
    pythonPath,
    sofficeBin: trim(env.YX_HANDBOOK_SOFFICE_BIN) || "soffice",
    maxBodyBytes,
  };
}
