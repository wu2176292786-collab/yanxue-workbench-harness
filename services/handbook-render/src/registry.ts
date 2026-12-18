/**
 * (租户, 实例) 专属 Ed25519 密钥对与公钥注册表（契约 §5.3 / 计划 D4、D5）。
 *
 * 私钥：`<keysDir>/<tenantId>__<instanceId>.pem`（0600），永不离开本服务容器。
 * 公钥注册表：`<registryFile>` 固定格式 `{ "<tenantId>": { "<instanceId>": "<SPKI PEM>" } }`，
 * 由本服务原子写（tmp → fsync → rename）；研学后端只读挂载同一文件、每次请求现读。
 *
 * 实例重建不换钥（inst_xxx 跨重建稳定）；实例销毁时由 spawner 调 /admin/revoke
 * 把 (tenant, instance) 从注册表移除并删除私钥——已入库文件不受影响（验签只在入库时）。
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  fsyncSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { dirname, join } from "node:path";

export type Registry = Record<string, Record<string, string>>;

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function assertSafeId(value: string, what: string): string {
  if (typeof value !== "string" || !SAFE_ID.test(value)) {
    throw new Error(`${what} 格式不正确`);
  }
  return value;
}

export function keyFileName(tenantId: string, instanceId: string): string {
  return `${assertSafeId(tenantId, "tenantId")}__${assertSafeId(instanceId, "instanceId")}.pem`;
}

export class KeyRegistry {
  private readonly keysDir: string;
  private readonly registryFile: string;
  /** 串行化「读-改-写」注册表，避免并发写丢更新。 */
  private lock: Promise<void> = Promise.resolve();

  constructor(keysDir: string, registryFile: string) {
    this.keysDir = keysDir;
    this.registryFile = registryFile;
  }

  private privateKeyPath(tenantId: string, instanceId: string): string {
    return join(this.keysDir, keyFileName(tenantId, instanceId));
  }

  private readRegistry(): Registry {
    if (!existsSync(this.registryFile)) return {};
    try {
      const parsed = JSON.parse(readFileSync(this.registryFile, "utf8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Registry;
    } catch {
      // 损坏的注册表按空处理：注册表只是公钥分发，丢条目只会让对应实例重签一次。
    }
    return {};
  }

  /** 原子写：tmp → fsync → rename，并保证父目录存在。 */
  private writeRegistry(registry: Registry): void {
    const dir = dirname(this.registryFile);
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    const tmp = `${this.registryFile}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
    const body = JSON.stringify(registry, null, 2) + "\n";
    const fd = openSync(tmp, "w", 0o644);
    try {
      writeFileSync(fd, body);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.registryFile);
  }

  private withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * 取 (tenant, instance) 的私钥；不存在时生成并写入注册表。
   * 返回的私钥用于 Ed25519 签名（见 upload.ts）。
   */
  async privateKeyFor(tenantId: string, instanceId: string): Promise<{ privateKeyPem: string; created: boolean }> {
    assertSafeId(tenantId, "tenantId");
    assertSafeId(instanceId, "instanceId");
    return this.withLock(() => {
      mkdirSync(this.keysDir, { recursive: true, mode: 0o700 });
      const path = this.privateKeyPath(tenantId, instanceId);
      const registry = this.readRegistry();
      const existing = existsSync(path);
      if (existing) {
        const privateKeyPem = readFileSync(path, "utf8");
        // 注册表可能丢条目（例如卷重建只恢复了 keys 卷）：按私钥补回公钥。
        const publicKey = createPublicKey(createPrivateKey(privateKeyPem)).export({ format: "pem", type: "spki" }).toString();
        if (registry[tenantId]?.[instanceId] !== publicKey) {
          registry[tenantId] ??= {};
          registry[tenantId]![instanceId] = publicKey;
          this.writeRegistry(registry);
        }
        return { privateKeyPem, created: false };
      }
      const pair = generateKeyPairSync("ed25519");
      const privateKeyPem = pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
      const publicKeyPem = pair.publicKey.export({ format: "pem", type: "spki" }).toString();
      writeFileSync(path, privateKeyPem, { mode: 0o600 });
      try { chmodSync(path, 0o600); } catch { /* 卷可能已正确设权 */ }
      registry[tenantId] ??= {};
      registry[tenantId]![instanceId] = publicKeyPem;
      this.writeRegistry(registry);
      return { privateKeyPem, created: true };
    });
  }

  /** 吊销：从注册表移除该实例公钥并删除私钥。返回是否确实存在。 */
  async revoke(tenantId: string, instanceId: string): Promise<boolean> {
    assertSafeId(tenantId, "tenantId");
    assertSafeId(instanceId, "instanceId");
    return this.withLock(() => {
      const registry = this.readRegistry();
      const hadRegistryEntry = Boolean(registry[tenantId]?.[instanceId]);
      if (hadRegistryEntry) {
        delete registry[tenantId]![instanceId];
        if (Object.keys(registry[tenantId]!).length === 0) delete registry[tenantId];
        this.writeRegistry(registry);
      }
      const path = this.privateKeyPath(tenantId, instanceId);
      const hadKeyFile = existsSync(path);
      if (hadKeyFile) {
        try { rmSync(path, { force: true }); } catch { /* 下次 revoke 仍会尝试 */ }
      }
      return hadRegistryEntry || hadKeyFile;
    });
  }

  /** 测试/运维：当前注册表快照。 */
  snapshot(): Registry {
    return this.readRegistry();
  }
}
