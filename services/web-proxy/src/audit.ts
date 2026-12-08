/**
 * 审计日志：谁（来源 IP）在什么时候搜了什么词 / 抓了什么地址 / 用哪个引擎。
 *
 * 不记录响应正文、请求头或令牌；搜索词与抓取 URL 是审计对象本身，
 * 分别截断到 512 / 2048 字符。同时写 stdout 与 JSONL 文件（可配置关闭文件）。
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface AuditRecord {
  ts: string;
  client: string;
  op: "search" | "fetch" | "messages" | "browse" | "browser-proxy" | "map" | "rag";
  query?: string;
  url?: string;
  count?: number;
  status: number;
  ms: number;
  upstreamStatus?: number;
  errorCode?: string;
  /** 实际使用的抓取引擎：deepseek（轻量）/ browser（Chromium）。 */
  engine?: "deepseek" | "browser";
  /** 自动降级时标记：轻量抓取内容不足，改走浏览器。 */
  fallback?: boolean;
  bytes?: number;
  title?: string;
  finalUrl?: string;
}

export class AuditLog {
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

  write(record: AuditRecord): void {
    const safe: AuditRecord = {
      ...record,
      query: record.query === undefined ? undefined : record.query.slice(0, 512),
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
      // 审计写失败不影响业务，但必须留痕到 stderr。
      console.error(`[audit] 写文件失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
