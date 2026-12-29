/**
 * 数据源配置与运行时切换。
 *
 * 剑鱼密钥由管理员在 /admin/radar 填写，落盘到平台目录下的 radar-provider.json（0600，
 * 与模型密钥同一目录、同一权限纪律）；页面只显示「已配置 · 尾号」，从不回显原文。
 * 保存密钥不等于开始收费：「启用监测」是单独的一步，启用前只允许免费的余额查询。
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createProvider, ProviderError, UnconfiguredProvider, type ProviderPage, type ProviderQuery, type TenderProvider } from "./provider.ts";
import { JianyuProvider } from "./jianyu-provider.ts";
import { jianyuBalance } from "./jianyu.ts";
import { providerMessage } from "./engine.ts";

export interface StoredProvider {
  kind: "jianyu";
  apiKey: string;
  enabled: boolean;
  updatedAt: string;
  updatedBy: string;
  lastTest: { at: string; ok: boolean; message: string } | null;
}

export interface ProviderStatus {
  kind: "jianyu" | "fixture" | "none";
  hasKey: boolean;
  keyHint: string | null;
  enabled: boolean;
  /** 适配器是否已按真实返回联调完成；未完成时不允许启用付费检索。 */
  adapterReady: boolean;
  updatedAt: string | null;
  lastTest: StoredProvider["lastTest"];
}

/** 对引擎暴露的稳定对象；内部数据源可以在运行中替换（保存密钥 / 启停）。 */
export class RadarProviderHolder implements TenderProvider {
  #inner: TenderProvider;
  readonly #file: string | null;
  readonly #fixture: boolean;
  #stored: StoredProvider | null = null;

  constructor(options: { dir: string | null; fixture?: boolean }) {
    this.#file = options.dir ? join(options.dir, "radar-provider.json") : null;
    this.#fixture = options.fixture === true;
    this.#inner = this.#fixture ? createProvider({ kind: "fixture" }) : new UnconfiguredProvider();
    if (!this.#fixture) this.#load();
  }

  get id(): string { return this.#inner.id; }
  get label(): string { return this.#inner.label; }
  get configured(): boolean { return this.#inner.configured; }
  get demo(): boolean { return this.#inner.demo; }
  search(query: ProviderQuery, signal?: AbortSignal): Promise<ProviderPage> { return this.#inner.search(query, signal); }
  /**
   * 付费详情也要转给当前的数据源。之前这里只转发了 search，
   * 「采用」时看到的永远是「数据源不支持查看完整内容」。
   * 用 getter：当前数据源没有详情能力（未配置 / 未启用）时仍然是 undefined。
   */
  get detail(): TenderProvider["detail"] {
    const inner = this.#inner;
    return inner.detail ? (id, signal) => inner.detail!(id, signal) : undefined;
  }

  status(): ProviderStatus {
    const s = this.#stored;
    return {
      kind: this.#fixture ? "fixture" : s ? "jianyu" : "none",
      hasKey: Boolean(s?.apiKey),
      keyHint: s?.apiKey ? `…${s.apiKey.slice(-4)}` : null,
      enabled: Boolean(s?.enabled),
      adapterReady: JianyuProvider.ready,
      updatedAt: s?.updatedAt ?? null,
      lastTest: s?.lastTest ?? null,
    };
  }

  saveKey(apiKey: string, actor: string): void {
    const key = apiKey.trim();
    if (!/^[\x21-\x7e]{8,512}$/.test(key)) throw new ProviderError("format", "密钥格式不正确（8–512 个可见 ASCII 字符）");
    // 换密钥后回到「未启用」，必须重新测试连接再启用，避免错密钥空跑。
    this.#write({ kind: "jianyu", apiKey: key, enabled: false, updatedAt: new Date().toISOString(), updatedBy: actor, lastTest: null });
  }

  setEnabled(enabled: boolean, actor: string): void {
    const s = this.#stored;
    if (!s?.apiKey) throw new ProviderError("not_configured", "请先填写剑鱼密钥");
    if (enabled && !JianyuProvider.ready) throw new ProviderError("format", "剑鱼检索适配器尚未完成联调，暂不能启用付费检索");
    if (enabled && !s.lastTest?.ok) throw new ProviderError("auth", "请先「测试连接」并确认成功后再启用");
    this.#write({ ...s, enabled, updatedAt: new Date().toISOString(), updatedBy: actor });
  }

  /** 免费：调用 usage_balance 验证密钥与网络。 */
  async test(): Promise<{ ok: boolean; message: string }> {
    const s = this.#stored;
    if (!s?.apiKey) return { ok: false, message: "还没有填写剑鱼密钥。" };
    let outcome: { ok: boolean; message: string };
    try {
      outcome = { ok: true, message: await jianyuBalance(s.apiKey) };
    } catch (error) {
      outcome = { ok: false, message: error instanceof ProviderError ? providerMessage(error.kind) : "测试失败。" };
    }
    this.#write({ ...s, lastTest: { at: new Date().toISOString(), ...outcome } });
    return outcome;
  }

  /** 只读：联调脚本用，按需取密钥（不出本进程）。 */
  apiKeyForInternalUse(): string | null {
    return this.#stored?.apiKey ?? null;
  }

  #load(): void {
    if (!this.#file || !existsSync(this.#file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.#file, "utf8")) as StoredProvider;
      if (parsed?.kind === "jianyu" && typeof parsed.apiKey === "string") this.#apply(parsed);
    } catch {
      // 文件损坏时按未配置处理；管理员重新保存即可覆盖。
    }
  }

  #write(next: StoredProvider): void {
    if (!this.#file) throw new ProviderError("not_configured", "当前部署没有平台配置目录，无法保存密钥");
    mkdirSync(dirname(this.#file), { recursive: true });
    const tmp = `${this.#file}.tmp.${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(next)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.#file);
    this.#apply(next);
  }

  #apply(stored: StoredProvider): void {
    this.#stored = stored;
    this.#inner = stored.enabled && JianyuProvider.ready ? new JianyuProvider(stored.apiKey) : new UnconfiguredProvider();
  }
}
