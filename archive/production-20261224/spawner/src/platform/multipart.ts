/**
 * 极简 multipart/form-data 解析（插件包上传用）。
 *
 * 只支持管理台需要的形态：若干文本字段 + 至多一个文件。不引入第三方依赖，
 * 也不信任客户端声明的文件名——存储层统一改用生成的 id。
 */

import { AppError } from "../errors.ts";

export interface MultipartPart {
  name: string;
  filename: string | null;
  contentType: string | null;
  data: Buffer;
}

export interface MultipartForm {
  fields: Map<string, string>;
  files: MultipartPart[];
}

export function boundaryFrom(contentType: string | undefined): string | null {
  if (!contentType) return null;
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const value = match?.[1] ?? match?.[2];
  return value ? value.trim() : null;
}

function parseDisposition(value: string): { name: string | null; filename: string | null } {
  const name = /(?:^|;)\s*name="([^"]*)"/i.exec(value)?.[1] ?? null;
  const filename = /(?:^|;)\s*filename="([^"]*)"/i.exec(value)?.[1] ?? null;
  return { name, filename };
}

export function parseMultipart(body: Buffer, boundary: string): MultipartForm {
  const delimiter = Buffer.from(`--${boundary}`);
  const parts: MultipartPart[] = [];
  let cursor = body.indexOf(delimiter);
  if (cursor < 0) throw new AppError("invalid_request", { message: "上传内容格式不正确。" });

  while (cursor >= 0) {
    let start = cursor + delimiter.length;
    // 结束标记 `--` 后不再有 part。
    if (body[start] === 0x2d && body[start + 1] === 0x2d) break;
    if (body[start] === 0x0d && body[start + 1] === 0x0a) start += 2;

    const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), start);
    if (headerEnd < 0) throw new AppError("invalid_request", { message: "上传内容格式不正确。" });
    const headerText = body.subarray(start, headerEnd).toString("utf8");
    const headers = new Map<string, string>();
    for (const line of headerText.split("\r\n")) {
      const index = line.indexOf(":");
      if (index > 0) headers.set(line.slice(0, index).trim().toLowerCase(), line.slice(index + 1).trim());
    }
    const disposition = headers.get("content-disposition") ?? "";
    const { name, filename } = parseDisposition(disposition);
    if (name) {
      const next = body.indexOf(delimiter, headerEnd + 4);
      if (next < 0) throw new AppError("invalid_request", { message: "上传内容不完整。" });
      let dataEnd = next;
      if (body[dataEnd - 2] === 0x0d && body[dataEnd - 1] === 0x0a) dataEnd -= 2;
      parts.push({
        name,
        filename,
        contentType: headers.get("content-type") ?? null,
        data: body.subarray(headerEnd + 4, dataEnd),
      });
      cursor = next;
    } else {
      cursor = body.indexOf(delimiter, headerEnd + 4);
    }
  }

  const fields = new Map<string, string>();
  const files: MultipartPart[] = [];
  for (const part of parts) {
    if (part.filename !== null) files.push(part);
    else fields.set(part.name, part.data.toString("utf8"));
  }
  return { fields, files };
}
