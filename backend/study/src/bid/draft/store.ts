/**
 * 方案初稿持久化：每个项目只保留最新一版，存于 StorageDriver 的确定性键
 * `bid/drafts/<projectId>/latest.json`（写入走 put(bytes, 'application/json')）。
 *
 * StorageDriver 没有读取接口，读取走 localPath（COS 驱动同样保留本地副本）。
 * 缺失或损坏（非 JSON / 结构不合法 / 与项目不匹配）一律按「尚无初稿」处理：
 * GET / 下载返回 404 bid_draft_not_found，下一次 POST 从修订 1 重新开始，服务不因坏文件崩溃。
 */
import { existsSync, readFileSync } from 'node:fs';
import type { StorageDriver } from '../../storage/index.ts';
import type { BidDraftSection, BidDraftView } from '../types.ts';

export function draftStorageKey(projectId: string): string {
  // Keep draft artifacts under the `bid/` prefix: /api/files/* refuses that
  // whole subtree so generated text is readable only through the bid auth routes.
  return `bid/drafts/${projectId}/latest.json`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((s) => typeof s === 'string');
}

function isDraftSection(v: unknown): v is BidDraftSection {
  return isPlainObject(v)
    && typeof v.id === 'string'
    && typeof v.title === 'string'
    && typeof v.markdown === 'string'
    && isStringArray(v.sourceItems);
}

/** 解析并校验存储记录；只挑出视图字段，绝不透传存储里可能的额外内部键。 */
export function parseDraftRecord(raw: string, projectId: string): BidDraftView | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  if (parsed.projectId !== projectId) return null;
  if (typeof parsed.fileId !== 'string' || parsed.fileId === '') return null;
  if (typeof parsed.revision !== 'number' || !Number.isInteger(parsed.revision) || parsed.revision < 1) return null;
  if (typeof parsed.generatedAt !== 'number' || !Number.isFinite(parsed.generatedAt)) return null;
  if (typeof parsed.title !== 'string' || typeof parsed.markdown !== 'string') return null;
  if (!Array.isArray(parsed.sections) || !parsed.sections.every(isDraftSection)) return null;
  if (!isStringArray(parsed.warnings)) return null;
  if (typeof parsed.inputSignature !== 'string' || parsed.inputSignature === '') return null;
  return {
    projectId: parsed.projectId,
    fileId: parsed.fileId,
    revision: parsed.revision,
    generatedAt: parsed.generatedAt,
    title: parsed.title,
    markdown: parsed.markdown,
    sections: parsed.sections.map((s) => ({ id: s.id, title: s.title, markdown: s.markdown, sourceItems: [...s.sourceItems] })),
    warnings: [...parsed.warnings],
    inputSignature: parsed.inputSignature,
  };
}

/** 读取项目最新初稿；不存在或损坏返回 null。 */
export async function readLatestDraft(storage: StorageDriver, projectId: string): Promise<BidDraftView | null> {
  const key = draftStorageKey(projectId);
  let path: string | null;
  try {
    path = storage.localPath(key);
  } catch (err) {
    console.warn('[bid] draft path lookup failed:', (err as Error).name);
    return null;
  }
  if (!path || !existsSync(path)) return null;
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    console.warn('[bid] draft read failed:', (err as Error).name);
    return null;
  }
  const record = parseDraftRecord(raw, projectId);
  if (!record) console.warn('[bid] stored draft is unreadable; treating as absent');
  return record;
}

/** 覆盖写入最新初稿；存储异常由调用方转成 503。 */
export async function writeLatestDraft(storage: StorageDriver, draft: BidDraftView): Promise<void> {
  await storage.put(draftStorageKey(draft.projectId), Buffer.from(JSON.stringify(draft), 'utf8'), 'application/json');
}
