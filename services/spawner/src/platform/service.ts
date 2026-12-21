/**
 * 平台级模型 / 插件分发服务（2026-12-04）。
 *
 * 职责：
 *   1. 保存管理台添加的模型与插件（PostgreSQL）；
 *   2. 模型写 LiteLLM /model/new（不重启网关）、密钥只落 /etc/yx 0400 文件；
 *   3. 物化 catalog.json + 插件包目录，供实例启动时拉取（内网通道）；
 *   4. 把新模型同步进所有已有虚拟密钥的 models 白名单，并通知实例重载。
 *
 * 设计取舍：
 *   - 分发内容不含任何密钥：catalog.json 只有模型元数据与插件包地址；
 *   - 模型热加走 LiteLLM 动态 API；实例侧是「启动时拉取」，发布后由
 *     InstanceManager 滚动重建在线实例（存量与新实例都覆盖）；
 *   - 所有文件写入先写临时文件再 rename，避免实例读到半截 catalog。
 */

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Pool } from "pg";
import type { GatewayAdminClient } from "../gateway/client.ts";
import { AppError } from "../errors.ts";
import type {
  AddModelInput,
  AddPluginInput,
  BuiltinModelMeta,
  CatalogBuiltinPlugin,
  CatalogModel,
  CatalogPlugin,
  PlatformBuiltinPluginOverrideRow,
  PlatformCatalog,
  PlatformModelKind,
  PlatformModelRow,
  PlatformPluginRow,
} from "./types.ts";
import { builtinPluginFile as inventoryFile, loadBuiltinPluginInventory, type BuiltinPluginFile, type BuiltinPluginInventoryEntry } from "./builtin-inventory.ts";
import { computeBuiltinPluginStates, type BuiltinPluginState } from "./builtin-state.ts";

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const PACKAGE_NAME = /^[A-Za-z0-9@][A-Za-z0-9._:@/-]{0,127}$/;

/** 生图账本按 token 记；上游实测约 272 个输出 token/张（2026-12-04 标定）。 */
const IMAGE_TOKENS_PER_OUTPUT = 272;

const BUILTIN_META: Record<string, BuiltinModelMeta> = {
  "MiniMax-M3.1-Flash": { contextWindow: 1_000_000, maxTokens: 524_288, input: ["text", "image"] },
  "MiniMax-M3": { contextWindow: 1_000_000, maxTokens: 524_288, input: ["text", "image"] },
  "MiniMax-M2.7": { contextWindow: 204_800, maxTokens: 131_072, input: ["text"] },
  "MiniMax-M2.7-highspeed": { contextWindow: 204_800, maxTokens: 131_072, input: ["text"] },
};

const DEFAULT_META: BuiltinModelMeta = { contextWindow: 128_000, maxTokens: 8_192, input: ["text"] };

export interface PlatformServiceDeps {
  pool: Pool;
  gateway: GatewayAdminClient;
  /** /etc/yx/agent-config（宿主机 bind mount）。 */
  dir: string;
  /** 实例可访问的 Spawner 内网基址，例如 http://172.32.40.2:8080。 */
  internalBaseUrl: string;
  /** 与 gateway 配置一致的白名单与汇率。 */
  builtinTextModels: string[];
  builtinImageModels: string[];
  imageEditModel: string;
  usdPerCny: number;
  logger?: (line: string) => void;
  /** 发布后刷新在线实例；由 index.ts 注入 InstanceManager。 */
  refreshInstances?: () => Promise<{ total: number; refreshed: number; failed: number; deferred: number }>;
  /** 测试可注入裁剪后的清单；生产缺省读取随镜像打包的 JSON。 */
  builtinInventory?: BuiltinPluginInventoryEntry[];
}

function slugify(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
}

function writeFileAtomic(path: string, data: string | Buffer, mode: number): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o750 });
  const temp = `${path}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(temp, data, { mode });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export interface PluginCenterView {
  builtin: BuiltinPluginState[];
  uploaded: PlatformPluginRow[];
}

export class PlatformService {
  private readonly deps: PlatformServiceDeps;
  private readonly pool: Pool;
  /** 单 Spawner 部署下的发布串行队列：滚动重建在线实例很慢，不能两轮发布互相穿插。 */
  private publishQueue: Promise<void> = Promise.resolve();
  private readonly gateway: GatewayAdminClient;

  constructor(deps: PlatformServiceDeps) {
    this.deps = deps;
    this.pool = deps.pool;
    this.gateway = deps.gateway;
  }

  // ── 初始化与物化 ────────────────────────────────────────────────

  /** 启动时确保目录存在并把当前数据库状态物化到磁盘。 */
  async init(): Promise<void> {
    // catalog.json 由非 root 的 gateway-front / litellm 只读消费，父目录必须
    // 可进入（0755）；keys/ 与 plugins/ 里有密钥/包，保持 0700 仅 root 可读。
    mkdirSync(this.deps.dir, { recursive: true, mode: 0o755 });
    try { chmodSync(this.deps.dir, 0o755); } catch { /* 宿主卷可能不允许 */ }
    for (const dir of [this.keysDir(), this.pluginsDir()]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { chmodSync(dir, 0o700); } catch { /* 宿主卷可能不允许 */ }
    }
    await this.materialize();
  }

  private keysDir(): string {
    return join(this.deps.dir, "keys");
  }

  private pluginsDir(): string {
    return join(this.deps.dir, "plugins");
  }

  catalogPath(): string {
    return join(this.deps.dir, "catalog.json");
  }

  async currentRevision(): Promise<number> {
    const { rows } = await this.pool.query<{ value: string }>(
      `SELECT value FROM platform_meta WHERE key = 'config_revision'`,
    );
    return Number(rows[0]?.value ?? 0);
  }

  /** 把 DB 状态写成实例可拉取的 catalog.json（不含密钥）。 */
  async materialize(): Promise<PlatformCatalog> {
    const [models, plugins, overrides, revision] = await Promise.all([
      this.listModels(true),
      this.listPlugins(true),
      this.listBuiltinOverrides(),
      this.currentRevision(),
    ]);
    const catalogModels: CatalogModel[] = [];
    for (const id of this.deps.builtinTextModels) {
      const meta = BUILTIN_META[id] ?? DEFAULT_META;
      catalogModels.push({
        id,
        name: id,
        kind: "text",
        contextWindow: meta.contextWindow,
        maxTokens: meta.maxTokens,
        input: meta.input,
        builtin: true,
      });
    }
    for (const id of this.deps.builtinImageModels) {
      catalogModels.push({
        id,
        name: id,
        kind: "image",
        contextWindow: 8_192,
        maxTokens: 4_096,
        input: ["text", "image"],
        builtin: true,
      });
    }
    for (const row of models) {
      if (!row.enabled) continue;
      catalogModels.push({
        id: row.model_name,
        name: row.model_name,
        kind: row.kind,
        contextWindow: row.context_window,
        maxTokens: row.max_tokens,
        input: row.supports_image ? ["text", "image"] : ["text"],
        builtin: false,
      });
    }

    const catalogPlugins: CatalogPlugin[] = plugins
      .filter((plugin) => plugin.enabled)
      .map((plugin) => ({
        name: plugin.package_name,
        version: plugin.version,
        url: `${this.deps.internalBaseUrl.replace(/\/+$/, "")}/internal/plugins/${encodeURIComponent(plugin.id)}.tgz`,
      }));

    const builtinStates = computeBuiltinPluginStates({
      inventory: this.builtinInventory(),
      uploaded: plugins,
      overrides,
    });
    const builtinPlugins: CatalogBuiltinPlugin[] = builtinStates.map((state) => ({
      name: state.packageName,
      version: state.version,
      enabled: !state.disabledInInstances,
      status: state.status,
      ...(state.replacedBy ? { replacedBy: state.replacedBy } : {}),
    }));
    const disabledPlugins = builtinStates
      .filter((state) => state.disabledInInstances)
      .map((state) => state.packageName);

    const catalog: PlatformCatalog = {
      revision,
      updatedAt: new Date().toISOString(),
      models: catalogModels,
      imageEditModel: this.deps.imageEditModel,
      plugins: catalogPlugins,
      builtinPlugins,
      disabledPlugins,
    };
    writeFileAtomic(this.catalogPath(), `${JSON.stringify(catalog, null, 2)}\n`, 0o644);
    this.deps.logger?.(
      `[platform] catalog r${revision}: ${catalogModels.length} 模型 / ${catalogPlugins.length} 分发插件 / ${disabledPlugins.length} 内置停用`,
    );
    return catalog;
  }

  /** 供实例入口直接读取（与磁盘一致）。 */
  readCatalog(): PlatformCatalog | null {
    try {
      return JSON.parse(readFileSync(this.catalogPath(), "utf8")) as PlatformCatalog;
    } catch {
      return null;
    }
  }

  private async bumpRevision(): Promise<number> {
    const { rows } = await this.pool.query<{ value: string }>(
      `UPDATE platform_meta SET value = ((value::bigint + 1)::text)
        WHERE key = 'config_revision' RETURNING value`,
    );
    return Number(rows[0]?.value ?? 0);
  }

  // ── 模型 ────────────────────────────────────────────────────────

  builtinText(): string[] {
    return [...this.deps.builtinTextModels];
  }

  builtinImage(): string[] {
    return [...this.deps.builtinImageModels];
  }

  async listModels(includeDisabled = false): Promise<PlatformModelRow[]> {
    const { rows } = await this.pool.query<PlatformModelRow>(
      `SELECT * FROM platform_models ${includeDisabled ? "" : "WHERE enabled"} ORDER BY created_at ASC`,
    );
    return rows;
  }

  async addModel(input: AddModelInput, actorId: string): Promise<PlatformModelRow> {
    const modelName = input.modelName.trim();
    if (!MODEL_NAME.test(modelName)) {
      throw new AppError("invalid_request", {
        message: "模型名只能用字母、数字、点、下划线、冒号和连字符，且不超过 64 个字符。",
      });
    }
    const upstream = (input.upstreamModel || modelName).trim();
    if (!MODEL_NAME.test(upstream)) {
      throw new AppError("invalid_request", { message: "上游模型名格式不正确。" });
    }
    if (!/^https?:\/\//i.test(input.apiBase)) {
      throw new AppError("invalid_request", { message: "渠道地址必须以 http:// 或 https:// 开头。" });
    }
    const apiKey = input.apiKey.trim();
    if (!apiKey) throw new AppError("invalid_request", { message: "请填写渠道密钥。" });
    if (!Number.isFinite(input.displayPriceCny) || input.displayPriceCny < 0) {
      throw new AppError("invalid_request", { message: "单价必须是非负数。" });
    }

    const duplicate = await this.pool.query(
      `SELECT 1 FROM platform_models WHERE model_name = $1`,
      [modelName],
    );
    const builtin = [...this.deps.builtinTextModels, ...this.deps.builtinImageModels].includes(modelName);
    if (duplicate.rowCount || builtin) {
      throw new AppError("invalid_request", { message: "这个模型名已经存在，请换一个。" });
    }

    const { inputCost, outputCost } =
      input.kind === "image"
        ? (() => {
            const perImageUsd = input.displayPriceCny * this.deps.usdPerCny;
            const output = Number((perImageUsd / IMAGE_TOKENS_PER_OUTPUT).toFixed(12));
            return { inputCost: Number((output / 6).toFixed(12)), outputCost: output };
          })()
        : (() => {
            const inCny = input.inputPriceCny ?? input.displayPriceCny;
            const outCny = input.outputPriceCny ?? input.displayPriceCny;
            return {
              inputCost: Number(((inCny / 1_000_000) * this.deps.usdPerCny).toFixed(12)),
              outputCost: Number(((outCny / 1_000_000) * this.deps.usdPerCny).toFixed(12)),
            };
          })();

    const keyFile = `${slugify(modelName)}.key`;
    writeFileAtomic(join(this.keysDir(), keyFile), `${apiKey}\n`, 0o400);

    // 先写 LiteLLM：成功后才落库，避免库里有一条线上调不通的模型。
    let litellmModelId: string | null = null;
    try {
      const created = await this.gateway.addModel({
        modelName,
        upstreamModel: upstream,
        apiBase: input.apiBase.trim().replace(/\/+$/, ""),
        apiKey,
        inputCostPerToken: inputCost,
        outputCostPerToken: outputCost,
        kind: input.kind,
      });
      litellmModelId = created.modelId;
    } catch {
      rmSync(join(this.keysDir(), keyFile), { force: true });
      throw new AppError("invalid_request", {
        message: "写入模型网关没有成功，请检查渠道地址与密钥后重试。",
      });
    }

    const { rows } = await this.pool.query<PlatformModelRow>(
      `INSERT INTO platform_models
         (id, model_name, kind, upstream_model, api_base, api_key_file,
          input_cost_per_token, output_cost_per_token,
          display_price_cny, display_price_unit,
          context_window, max_tokens, supports_image, litellm_model_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        `pm_${randomBytes(8).toString("hex")}`,
        modelName,
        input.kind,
        upstream,
        input.apiBase.trim().replace(/\/+$/, ""),
        keyFile,
        inputCost,
        outputCost,
        input.displayPriceCny,
        input.kind === "image" ? "per_image" : "per_million_tokens",
        input.contextWindow ?? (input.kind === "image" ? 8_192 : 128_000),
        input.maxTokens ?? (input.kind === "image" ? 4_096 : 8_192),
        input.supportsImage ?? input.kind !== "text",
        litellmModelId,
        actorId,
      ],
    );
    await this.publish();
    return rows[0]!;
  }

  async deleteModel(id: string): Promise<void> {
    const { rows } = await this.pool.query<PlatformModelRow>(
      `SELECT * FROM platform_models WHERE id = $1`,
      [id],
    );
    const row = rows[0];
    if (!row) throw new AppError("not_found", { message: "没有找到这个模型。" });
    if (row.litellm_model_id) {
      await this.gateway.deleteModel(row.litellm_model_id).catch((error) => {
        this.deps.logger?.(`[platform] 删除 LiteLLM 模型失败（继续清理本地）：${String(error)}`);
      });
    }
    await this.pool.query(`DELETE FROM platform_models WHERE id = $1`, [id]);
    rmSync(join(this.keysDir(), row.api_key_file), { force: true });
    await this.publish();
  }

  // ── 插件 ────────────────────────────────────────────────────────

  private builtinInventory(): BuiltinPluginInventoryEntry[] {
    return this.deps.builtinInventory ?? loadBuiltinPluginInventory().plugins;
  }

  async listBuiltinOverrides(): Promise<PlatformBuiltinPluginOverrideRow[]> {
    const { rows } = await this.pool.query<PlatformBuiltinPluginOverrideRow>(
      `SELECT * FROM platform_builtin_plugin_overrides ORDER BY package_name ASC`,
    );
    return rows;
  }

  /** 管理台「已安装插件」统一视图：镜像内置 + 后台上传。 */
  async listPluginCenter(): Promise<PluginCenterView> {
    const [uploaded, overrides] = await Promise.all([
      this.listPlugins(true),
      this.listBuiltinOverrides(),
    ]);
    return {
      builtin: computeBuiltinPluginStates({ inventory: this.builtinInventory(), uploaded, overrides }),
      uploaded,
    };
  }

  builtinPlugin(packageName: string): BuiltinPluginInventoryEntry | null {
    return this.builtinInventory().find((plugin) => plugin.packageName === packageName) ?? null;
  }

  builtinFile(packageName: string, path: string): BuiltinPluginFile | null {
    const plugin = this.builtinPlugin(packageName);
    return plugin ? inventoryFile(plugin, path) : null;
  }

  private async writeBuiltinOverride(packageName: string, enabled: boolean, actorId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO platform_builtin_plugin_overrides (package_name, enabled, updated_by, updated_at)
       VALUES ($1,$2,$3,now())
       ON CONFLICT (package_name) DO UPDATE
         SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [packageName, enabled, actorId],
    );
  }

  /** 内置插件不做运行时删文件；「删除」的平台语义是下一次发布起从所有实例 profile 摘除。 */
  async setBuiltinPluginEnabled(packageName: string, enabled: boolean, actorId: string): Promise<void> {
    if (!this.builtinPlugin(packageName)) {
      throw new AppError("not_found", { message: "没有找到这个镜像内置插件。" });
    }
    await this.writeBuiltinOverride(packageName, enabled, actorId);
    await this.publish();
  }

  async listPlugins(includeDisabled = true): Promise<PlatformPluginRow[]> {
    const { rows } = await this.pool.query<PlatformPluginRow>(
      `SELECT * FROM platform_plugins ${includeDisabled ? "" : "WHERE enabled"} ORDER BY created_at ASC`,
    );
    return rows;
  }

  async addPlugin(input: AddPluginInput, actorId: string): Promise<PlatformPluginRow> {
    if (!PACKAGE_NAME.test(input.packageName)) {
      throw new AppError("invalid_request", { message: "插件包名格式不正确。" });
    }
    if (input.tarball.length === 0) {
      throw new AppError("invalid_request", { message: "插件包是空的。" });
    }
    if (input.tarball.length > 20 * 1024 * 1024) {
      throw new AppError("payload_too_large", { message: "插件包不能超过 20 MB。" });
    }

    const replacesBuiltin = input.replacesBuiltin?.trim() || null;
    if (replacesBuiltin && !this.builtinPlugin(replacesBuiltin)) {
      throw new AppError("invalid_request", { message: "要替换的镜像内置插件不存在。" });
    }
    if (replacesBuiltin) {
      const conflict = await this.pool.query(
        `SELECT package_name FROM platform_plugins WHERE replaces_builtin = $1 AND package_name <> $2`,
        [replacesBuiltin, input.packageName],
      );
      if (conflict.rowCount) {
        throw new AppError("invalid_request", {
          message: `这个内置插件已经由 ${String(conflict.rows[0]?.package_name ?? "另一个上传包")} 替换；请先删除旧替代包。`,
        });
      }
    }

    const existing = await this.pool.query<PlatformPluginRow>(
      `SELECT * FROM platform_plugins WHERE package_name = $1`,
      [input.packageName],
    );
    const existingRow = existing.rows[0];
    if (existingRow) {
      // 同名再传 = 升级，但「替代内置」的身份必须一致：纯分发包不能顶替替代包，
      // 替代包也不能降成纯分发——真要变换身份先删旧行，让操作员明确意识到后果。
      if ((existingRow.replaces_builtin ?? null) !== (replacesBuiltin ?? null)) {
        throw new AppError("invalid_request", { message: "这个插件已经上传过了，请先删除旧版本。" });
      }
      // 同一个替代包再次上传 = 替换升级。保留原行 id，实例下载 URL 不变；
      // 内容文件先原子覆盖，再更新版本并重新发布。
      writeFileAtomic(join(this.pluginsDir(), existingRow.tarball_file), input.tarball, 0o400);
      const { rows } = await this.pool.query<PlatformPluginRow>(
        `UPDATE platform_plugins
            SET version = $2, enabled = true, replaces_builtin = $3
          WHERE id = $1 RETURNING *`,
        [existingRow.id, input.version, replacesBuiltin],
      );
      if (replacesBuiltin) await this.writeBuiltinOverride(replacesBuiltin, true, actorId);
      await this.publish();
      return rows[0]!;
    }

    const id = `pp_${randomBytes(8).toString("hex")}`;
    const tarballFile = `${id}.tgz`;
    writeFileAtomic(join(this.pluginsDir(), tarballFile), input.tarball, 0o400);
    const { rows } = await this.pool.query<PlatformPluginRow>(
      `INSERT INTO platform_plugins (id, package_name, version, tarball_file, replaces_builtin, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [id, input.packageName, input.version, tarballFile, replacesBuiltin, actorId],
    );
    if (replacesBuiltin) await this.writeBuiltinOverride(replacesBuiltin, true, actorId);
    await this.publish();
    return rows[0]!;
  }

  async findPlugin(id: string): Promise<PlatformPluginRow | null> {
    if (!/^pp_[0-9a-f]{16}$/.test(id)) return null;
    const { rows } = await this.pool.query<PlatformPluginRow>(
      `SELECT * FROM platform_plugins WHERE id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  async setPluginEnabled(id: string, enabled: boolean): Promise<void> {
    const result = await this.pool.query(
      `UPDATE platform_plugins SET enabled = $2 WHERE id = $1`,
      [id, enabled],
    );
    if (!result.rowCount) throw new AppError("not_found", { message: "没有找到这个插件。" });
    await this.publish();
  }

  async deletePlugin(id: string): Promise<void> {
    const { rows } = await this.pool.query<PlatformPluginRow>(
      `SELECT * FROM platform_plugins WHERE id = $1`,
      [id],
    );
    const row = rows[0];
    if (!row) throw new AppError("not_found", { message: "没有找到这个插件。" });
    await this.pool.query(`DELETE FROM platform_plugins WHERE id = $1`, [id]);
    rmSync(join(this.pluginsDir(), row.tarball_file), { force: true });
    await this.publish();
  }

  pluginTarballPath(file: string): string | null {
    if (!/^pp_[0-9a-f]{16}\.tgz$/.test(file)) return null;
    const path = join(this.pluginsDir(), file);
    return existsSync(path) ? path : null;
  }

  // ── 发布 ────────────────────────────────────────────────────────

  /**
   * 一次发布的完整动作：bump revision → 物化 catalog → 同步所有虚拟密钥的
   * 模型白名单 → 滚动重建在线实例。任何一步失败都要让管理员看见，不能假装
   * 发布成功。
   */
  async publish(): Promise<{ revision: number; keysUpdated: number; instances: { total: number; refreshed: number; failed: number; deferred: number } | null }> {
    const previous = this.publishQueue;
    let release!: () => void;
    this.publishQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await this.publishNow();
    } finally {
      release();
    }
  }

  private async publishNow(): Promise<{ revision: number; keysUpdated: number; instances: { total: number; refreshed: number; failed: number; deferred: number } | null }> {
    const revision = await this.bumpRevision();
    const catalog = await this.materialize();
    const models = [...new Set(catalog.models.map((model) => model.id))];
    // 先滚动重建实例（重启会轮换密钥，新钥按 catalog 签发），再统一把
    // 存量密钥的白名单对齐到当前目录，避免顺序反了留下漏网 key。
    let instances: { total: number; refreshed: number; failed: number; deferred: number } | null = null;
    if (this.deps.refreshInstances) {
      instances = await this.deps.refreshInstances().catch((error) => {
        this.deps.logger?.(`[platform] 刷新在线实例失败：${String(error)}`);
        return { total: 0, refreshed: 0, failed: -1, deferred: 0 };
      });
    }
    const keysUpdated = await this.gateway.syncKeyModels(models).catch((error) => {
      this.deps.logger?.(`[platform] 同步虚拟密钥模型白名单失败：${String(error)}`);
      throw error;
    });
    this.deps.logger?.(
      `[platform] 发布 r${revision}：密钥 ${keysUpdated} 把已同步，实例 ${instances ? `${instances.refreshed}/${instances.total}${instances.deferred ? `（${instances.deferred} 台活跃延迟补刷）` : ""}` : "未刷新"}`,
    );
    return { revision, keysUpdated, instances };
  }

  /** 管理台展示用：模型名 + 指纹，便于确认是同一把密钥。 */
  static keyFingerprint(apiKey: string): string {
    return createHash("sha256").update(apiKey).digest("hex").slice(0, 12);
  }

  /** 仅供测试：读取磁盘上的密钥文件（权限已由文件系统保证）。 */
  readKeyFile(file: string): string | null {
    try {
      return readFileSync(join(this.keysDir(), file), "utf8").trim();
    } catch {
      return null;
    }
  }
}

export function platformKindLabel(kind: PlatformModelKind): string {
  return kind === "image" ? "生图" : "文本";
}
