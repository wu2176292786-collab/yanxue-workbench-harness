/**
 * 标书文件 — 上传校验（大小 / 角色 / 扩展名 + 魔数 / UTF-8）、存储键约定、文件视图。
 * 存储 MIME 以服务端判定为准，不信任客户端 content-type。
 */
import { extname } from 'node:path';
import { listZipEntries } from '../extract/zip.ts';
import { BidHttpError } from './errors.ts';
import { BID_FILE_ROLES, type BidFile, type BidFileRole, type BidFileView } from './types.ts';

export type ParseKind = 'pdf' | 'docx' | 'xlsx' | 'text' | 'csv';

const EXT_KIND: Record<string, ParseKind> = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.xlsx': 'xlsx',
  '.txt': 'text',
  '.md': 'text',
  '.markdown': 'text',
  '.csv': 'csv',
};

const EXT_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
};

export const SUPPORTED_EXTENSIONS = Object.keys(EXT_KIND);

export function sanitizeFilename(raw: unknown): string {
  let name = typeof raw === 'string' ? raw : '';
  // 去路径：只保留最后一段（同时处理 / 与 \），去控制字符
  name = name.split(/[/\\]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!name) name = 'unnamed';
  if (name.length > 200) {
    const ext = extname(name);
    const keep = Math.max(1, 200 - ext.length);
    name = name.slice(0, keep) + ext;
  }
  return name;
}

export function parseRole(raw: unknown): BidFileRole {
  if (raw === undefined || raw === null || raw === '') return 'tender';
  if (typeof raw !== 'string' || !(BID_FILE_ROLES as readonly string[]).includes(raw)) {
    throw new BidHttpError(400, 'invalid_field', `role 必须是 ${BID_FILE_ROLES.join(' / ')} 之一`);
  }
  return raw as BidFileRole;
}

export interface DetectedUpload {
  filename: string;
  ext: string;
  kind: ParseKind;
  mimeType: string;
}

/** 扩展名 + 魔数（内容）双校验；不符一律 415 bid_file_invalid。 */
export function detectUpload(rawFilename: unknown, data: Buffer): DetectedUpload {
  const filename = sanitizeFilename(rawFilename);
  const ext = extname(filename).toLowerCase();
  const kind = EXT_KIND[ext];
  const mimeType = EXT_MIME[ext];
  if (!kind || !mimeType) {
    throw new BidHttpError(415, 'bid_file_invalid', `不支持的文件类型（${ext || '无扩展名'}）；支持：${SUPPORTED_EXTENSIONS.join(' ')}`);
  }
  if (data.length === 0) throw new BidHttpError(415, 'bid_file_invalid', '文件为空');
  if (kind === 'pdf') {
    if (data.length < 5 || data.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new BidHttpError(415, 'bid_file_invalid', '文件内容与扩展名不符：.pdf 应以 %PDF- 开头');
    }
  } else if (kind === 'docx' || kind === 'xlsx') {
    const isZip = data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && (data[2] === 0x03 || data[2] === 0x05 || data[2] === 0x07) && (data[3] === 0x04 || data[3] === 0x06 || data[3] === 0x08);
    if (!isZip) throw new BidHttpError(415, 'bid_file_invalid', `文件内容与扩展名不符：.${kind} 必须是 zip 容器（PK 开头）`);
    let names: string[];
    try {
      names = listZipEntries(data).map((e) => e.name);
    } catch {
      throw new BidHttpError(415, 'bid_file_invalid', `.${kind} 文件已损坏：不是有效的 zip 容器`);
    }
    const required = kind === 'docx' ? 'word/document.xml' : 'xl/workbook.xml';
    if (!names.includes(required)) {
      throw new BidHttpError(415, 'bid_file_invalid', `文件内容与扩展名不符：缺少 ${required}`);
    }
  } else {
    if (data.includes(0)) throw new BidHttpError(415, 'bid_file_invalid', '文本文件包含二进制内容（NUL 字节），不是纯文本');
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      throw new BidHttpError(415, 'bid_file_invalid', '文本文件必须是 UTF-8 编码');
    }
  }
  return { filename, ext, kind, mimeType };
}

export function bidSourceKey(projectId: string, fileId: string, ext: string): string {
  return `bid/${projectId}/${fileId}/source${ext}`;
}

export function bidMarkdownKey(projectId: string, fileId: string): string {
  return `bid/${projectId}/${fileId}/parsed.md`;
}

export function toFileView(f: BidFile): BidFileView {
  return {
    fileId: f.id,
    projectId: f.projectId,
    role: f.role,
    filename: f.filename,
    mimeType: f.mimeType,
    byteSize: f.byteSize,
    sha256: f.sha256,
    parseStatus: f.parseStatus,
    parser: f.parser,
    lineCount: f.lineCount,
    parseError: f.parseError,
    parseTaskId: f.parseTaskId,
    createdAt: f.createdAt,
    updatedAt: f.updatedAt,
  };
}
