/**
 * 浏览器服务审计：谁（来源 IP）在什么时候打开了哪个地址、耗时、正文大小。
 *
 * 不记录页面正文、请求头或令牌；URL 截断到 2048 字符，标题截断到 200 字符。
 * 同时写 stdout 与 JSONL 文件（可配置关闭文件）。
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface BrowserAuditRecord {
  ts: string;
  client: string;
  op: "browse";
  url?: string;
  status: number;
  ms: number;
  bytes?: number;
  title?: string;
  finalUrl?: string;
  errorCode?: string;
}

export class BrowserAuditLog {
  readonly #path: string | null;

  constructor(path: string | null) {
    this.#path = path;
    if (path) {
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      } catch {
        // 目录已存在或不可创建；写文件时再兜底。
      }
    }
  }

  write(record: BrowserAuditRecord): void {
    const safe: BrowserAuditRecord = {
      ...record,
      url: record.url === undefined ? undefined : record.url.slice(0, 2_048),
      title: record.title === undefined ? undefined : record.title.slice(0, 200),
      finalUrl: record.finalUrl === undefined ? undefined : record.finalUrl.slice(0, 2_048),
    };
    const line = JSON.stringify(safe);
    console.log(`[audit] ${line}`);
    if (!this.#path) return;
    try {
      appendFileSync(this.#path, `${line}\n`, { mode: 0o600 });
    } catch (error) {
      console.error(`[audit] 写文件失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
