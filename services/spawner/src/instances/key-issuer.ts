/**
 * 每用户虚拟密钥签发（TASK-3.3 调用 M2 TASK-2.2 客户端）。
 *
 * 明文虚拟密钥只在 Spawner 内存与实例环境变量中出现：
 * - 数据库只存 `keyId`；
 * - 日志、审计、错误信息都不打印；
 * - 进程重启后内存丢失，用 keyId/alias 轮换出新密钥，旧钥立即吊销。
 */

import { createHash, randomBytes } from "node:crypto";
import type { GatewayAdminClient } from "../gateway/client.ts";

/**
 * 生图张数配额的计数键指纹（image-quota D7）：网关按密钥明文的 SHA-256
 * 记账。后台用量面板按这个指纹聚合 Redis 计数；指纹不可逆推明文。
 */
export function keyPlaintextHash(plaintextKey: string): string {
  return createHash("sha256").update(plaintextKey).digest("hex");
}

export interface IssuedVirtualKey {
  /** 明文密钥，只进实例环境变量。 */
  key: string;
  /** LiteLLM 的可展示 key hash。 */
  keyId: string;
}

export interface VirtualKeyIssuer {
  issue(userId: string): Promise<IssuedVirtualKey>;
  /** 旧 keyId 已知但明文不可用时，签发新钥并吊销旧钥。 */
  rotate(userId: string, oldKeyId: string | null): Promise<IssuedVirtualKey>;
  revoke(userId: string, keyId: string | null): Promise<void>;
}

/**
 * 本机开发 / 集成测试用：不访问网关、不产生费用。
 * 明文格式与真实虚拟密钥不同，避免被误当成真钥。
 */
export class MockVirtualKeyIssuer implements VirtualKeyIssuer {
  private readonly issued = new Map<string, { key: string; userId: string; revoked: boolean }>();
  private seq = 0;

  async issue(userId: string): Promise<IssuedVirtualKey> {
    this.seq += 1;
    const keyId = `key_mock_${randomBytes(6).toString("hex")}`;
    const key = `sk-yx-mock-${randomBytes(12).toString("hex")}`;
    this.issued.set(keyId, { key, userId, revoked: false });
    return { key, keyId };
  }

  async rotate(userId: string, oldKeyId: string | null): Promise<IssuedVirtualKey> {
    if (oldKeyId) await this.revoke(userId, oldKeyId);
    return this.issue(userId);
  }

  async revoke(userId: string, keyId: string | null): Promise<void> {
    if (keyId) {
      const entry = this.issued.get(keyId);
      if (entry && entry.userId === userId) entry.revoked = true;
      return;
    }
    // 与真实网关按 alias 吊销对齐：keyId 丢失时吊销该用户全部 mock 密钥。
    for (const entry of this.issued.values()) {
      if (entry.userId === userId) entry.revoked = true;
    }
  }

  /** 测试断言用。 */
  isRevoked(keyId: string): boolean {
    return this.issued.get(keyId)?.revoked ?? false;
  }

  count(): number {
    return this.issued.size;
  }
}

/**
 * 真实网关适配器。M2 的 revoke 只接受明文或 alias（不接受 keyId），
 * 因此按契约用固定 alias `yx-user-<userId>` 操作。
 */
export class GatewayVirtualKeyIssuer implements VirtualKeyIssuer {
  private readonly client: GatewayAdminClient;
  private readonly modelsProvider: (() => string[] | null) | null;

  /**
   * modelsProvider 返回平台目录里的当前模型；返回 null 时用网关启动配置。
   * 实例重启会轮换密钥，这一步保证轮换出的新钥也包含管理台新增的模型。
   */
  constructor(client: GatewayAdminClient, modelsProvider?: () => string[] | null) {
    this.client = client;
    this.modelsProvider = modelsProvider ?? null;
  }

  private models(): string[] | undefined {
    const models = this.modelsProvider?.() ?? null;
    return models && models.length > 0 ? models : undefined;
  }

  private alias(userId: string): string {
    return `${this.client.config.aliasPrefix}${userId}`;
  }

  async issue(userId: string): Promise<IssuedVirtualKey> {
    const issued = await this.client.createUserKey({ userId, models: this.models() });
    return { key: issued.key, keyId: issued.keyId };
  }

  async rotate(userId: string, oldKeyId: string | null): Promise<IssuedVirtualKey> {
    const alias = this.alias(userId);
    const result = await this.client.rotateUserKey(
      { userId, models: this.models() },
      oldKeyId ? { keyId: oldKeyId, alias } : { alias },
    );
    if (!result.revokedOldKey) {
      // 新钥已签发但旧钥未删；宁可失败让上层重试，也不能假装轮换成功。
      throw new Error(`网关旧密钥吊销失败：${result.revokeError ?? "unknown"}`);
    }
    return { key: result.issued.key, keyId: result.issued.keyId };
  }

  async revoke(userId: string, keyId: string | null): Promise<void> {
    // alias 是稳定标识；keyId 仅用于日志关联，不传给网关。
    void keyId;
    await this.client.revokeUserKey({ alias: this.alias(userId) });
  }
}
