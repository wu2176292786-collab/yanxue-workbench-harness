/**
 * 管理页「当日用量」（TASK-3.5）。
 *
 * 真实模式读 M2 网关的 key spend（LiteLLM 的 spend 由每日 00:00 重置脚本归零）；
 * 本机开发默认 mock 模式，不访问网关、不产生费用。mock 数字是确定性的示例值，
 * 页面必须明确标注，不能让人误以为是真实账单。
 */

import { createHash } from "node:crypto";
import type { GatewayAdminClient } from "../gateway/client.ts";

export interface UsageSnapshot {
  /** 人民币金额；null 表示读取失败。 */
  spendCny: number | null;
  source: "gateway" | "mock";
  error?: string;
}

export interface UsageReader {
  snapshot(userId: string, keyId: string | null): Promise<UsageSnapshot>;
}

/** 开发/测试：按 userId 派生稳定的示例值，0–29.99 元。 */
export class MockUsageReader implements UsageReader {
  async snapshot(userId: string): Promise<UsageSnapshot> {
    const digest = createHash("sha256").update(userId).digest();
    const value = ((digest[0]! << 8) | digest[1]!) / 65535;
    return { spendCny: Number((value * 29.99).toFixed(2)), source: "mock" };
  }
}

/** 生产：按数据库里保存的 keyId 查网关；查不到 key 时显示 0。 */
export class GatewayUsageReader implements UsageReader {
  private readonly client: GatewayAdminClient;
  private readonly usdPerCny: number;

  constructor(client: GatewayAdminClient, usdPerCny: number) {
    this.client = client;
    this.usdPerCny = usdPerCny;
  }

  async snapshot(_userId: string, keyId: string | null): Promise<UsageSnapshot> {
    if (!keyId) return { spendCny: 0, source: "gateway" };
    try {
      const info = await this.client.getKeyInfo({ keyId });
      const spendUsd = info.spendUsd ?? 0;
      return { spendCny: Number((spendUsd / this.usdPerCny).toFixed(2)), source: "gateway" };
    } catch {
      // 不把网关错误细节带到页面；管理员只需知道这一行没读到。
      return { spendCny: null, source: "gateway", error: "gateway_unavailable" };
    }
  }
}
