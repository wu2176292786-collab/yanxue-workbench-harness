/**
 * 签名 + 上传 + 回读比对（契约 §5.4 / 计划 D3）。
 *
 * 签名载荷（既有契约，不改）：
 *   message = "yx-book-v1:" + sha256hex(Authorization 头原文) + ":" + fileName
 *   signature = Ed25519_sign(privateKey, message) → base64url → x-yx-handbook-signature
 *   fileName = projectId + "-" + audience + "-" + edition + "-" + digest
 *   edition  = "v" + handbookVersion + "-r" + inputRevision + "-" + 32位hex
 *   digest   = sha256hex(fileBytes) + "." + format
 *
 * 必须用「同一次请求的令牌」完成上传——载荷里的 hash(authorization) 绑定
 * 的是上传那一刻的 Authorization 头，不能混用缓存令牌（D3）。
 */
import { createHash, randomBytes, sign } from "node:crypto";

export const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

export interface UploadInput {
  projectId: string;
  audience: "student" | "teacher";
  format: "docx" | "pdf";
  bytes: Buffer;
  handbookVersion: number;
  inputRevision: number;
}

export interface UploadResult {
  fileName: string;
  edition: string;
  digest: string;
  url: string;
}

export class UploadError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "UploadError";
    this.status = status;
    this.code = code;
  }
}

export function buildNames(input: UploadInput): { edition: string; digest: string; fileName: string } {
  const edition = `v${input.handbookVersion}-r${input.inputRevision}-${randomBytes(16).toString("hex")}`;
  const digest = `${hash(input.bytes)}.${input.format}`;
  const fileName = `${input.projectId}-${input.audience}-${edition}-${digest}`;
  return { edition, digest, fileName };
}

export function signUpload(privateKeyPem: string, authorization: string, fileName: string): string {
  const message = `yx-book-v1:${hash(authorization)}:${fileName}`;
  return sign(null, Buffer.from(message), privateKeyPem).toString("base64url");
}

export interface UploadDeps {
  base: string;
  fetchImpl?: typeof fetch;
  /** 回读/上传超时（毫秒）。 */
  timeoutMs?: number;
}

/**
 * 上传已渲染字节并用同一请求的 JWT 回读比对 sha256。
 * 任何失败都抛 UploadError（不产生半成品登记）。
 */
export async function uploadHandbook(
  input: UploadInput,
  privateKeyPem: string,
  authorization: string,
  deps: UploadDeps,
): Promise<UploadResult> {
  const { edition, digest, fileName } = buildNames(input);
  const route = `/api/projects/${input.projectId}/planning/handbooks/${input.audience}/files/${edition}/${digest}`;
  const send = deps.fetchImpl ?? fetch;
  const timeout = deps.timeoutMs ?? 60_000;

  let signature: string;
  try {
    signature = signUpload(privateKeyPem, authorization, fileName);
  } catch {
    throw new UploadError(500, "sign_failed", "手册文件签名失败，请稍后重试");
  }

  let stored: Response;
  try {
    stored = await send(deps.base + route, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
      headers: {
        authorization,
        "x-yx-actor": "agent",
        "content-type": "application/json",
        "x-yx-handbook-signature": signature,
      },
      body: JSON.stringify({ content: input.bytes.toString("base64") }),
    });
  } catch {
    throw new UploadError(500, "render_failed", "手册文件上传失败，请稍后重试");
  }
  if (!stored.ok) {
    let code = "";
    let message = "";
    try {
      const body = (await stored.json()) as { error?: unknown; message?: unknown };
      if (typeof body.error === "string") code = body.error;
      if (typeof body.message === "string") message = body.message;
    } catch { /* 非 JSON */ }
    if (stored.status === 409) throw new UploadError(409, code || "handbook_version", message || "手册内容已更新，请重新制作");
    if (stored.status === 403) throw new UploadError(403, code || "handbook_untrusted", message || "文件来源未经核验，请从工作台重新制作");
    if (stored.status === 400) throw new UploadError(400, code || "handbook_bytes", message || "文件内容与制作记录不一致，请重新制作");
    throw new UploadError(500, "render_failed", message || "手册文件保存失败，请稍后重试");
  }

  let check: Response;
  try {
    check = await send(deps.base + route, {
      headers: { authorization, "x-yx-actor": "agent" },
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new UploadError(500, "verify_mismatch", "手册文件回读失败，请稍后重试");
  }
  if (!check.ok) throw new UploadError(500, "verify_mismatch", "手册文件回读失败，请稍后重试");
  let downloaded: Buffer;
  try {
    downloaded = Buffer.from(await check.arrayBuffer());
  } catch {
    throw new UploadError(500, "verify_mismatch", "手册文件回读失败，请稍后重试");
  }
  if (hash(downloaded) !== hash(input.bytes)) {
    throw new UploadError(500, "verify_mismatch", "下载核对失败，暂不能登记");
  }
  return { fileName, edition, digest, url: "/study" + route };
}
