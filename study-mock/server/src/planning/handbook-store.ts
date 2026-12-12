import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { HttpError } from '../errors.ts';

export const filePattern = /^(p_[a-zA-Z0-9]{1,40})-(student|teacher)-v([1-9]\d*)-r([1-9]\d*)-([a-f0-9]{32})-([a-f0-9]{64})\.(docx|pptx|pdf)$/;
export const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
export const maxBytes = 12 * 1024 * 1024;
export function missing(): never { throw new HttpError(404, 'handbook_missing', '没有找到可下载的手册文件，请核对项目与版本'); }
export function disabled(): never { throw new HttpError(503, 'handbook_store', '手册文件服务尚未配置，请联系管理员'); }
export function filePath(name: string) {
  const dir = process.env.YX_HANDBOOK_STORE_DIR;
  if (!dir || !isAbsolute(dir)) disabled();
  if (!filePattern.test(name)) missing();
  return join(dir, name);
}

// Files are write-once and outside static roots. Check the same descriptor we return;
// registration, approval and download all validate the digest, not just the suffix.
export function checkedFile(name: string): Buffer {
  const path = filePath(name);
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || !st.size || st.size > maxBytes) missing();
    const data = readFileSync(fd);
    if (hash(data) !== filePattern.exec(name)?.[6]) missing();
    return data;
  } catch { return missing(); }
  finally { if (fd !== undefined) closeSync(fd); }
}
