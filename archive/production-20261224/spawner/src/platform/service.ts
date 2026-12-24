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
  PlatformModelHealthRow,
  PlatformModelKind,
  PlatformModelRow,
  PlatformPluginRow,
  RouteGroupInput,
  RouteGroupRow,
} from "./types.ts";
import { buildLitellmRoutingGroups, type RouteGroupSpec } from "./routing.ts";
import { ProbeError, testUpstreamModel, type ProbeKind, type TestResult } from "./probe.ts";
import { builtinPluginFile as inventoryFile, loadBuiltinPluginInventory, type BuiltinPluginFile, type BuiltinPluginInventoryEntry } from "./builtin-inventory.ts";
import { computeBuiltinPluginStates, type BuiltinPluginState } from "./builtin-state.ts";

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
/** 上游模型名放宽：聚合渠道的模型标识常带斜杠（如 deepseek-ai/DeepSeek-V3）或 @。 */
const UPSTREAM_MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;
const PACKAGE_NAME = /^[A-Za-z0-9@][A-Za-z0-9._:@/-]{0,127}$/;

interface NormalizedModelFields {
  modelName: string;
  upstream: string;
  apiBase: string;
}

function normalizeModelFields(input: AddModelInput): NormalizedModelFields {
  const modelName = input.modelName.trim();
  if (!MODEL_NAME.test(modelName)) {
    throw new AppError("invalid_request", {
      message: "模型名只能用字母、数字、点、下划线、冒号和连字符，且不超过 64 个字符。",
    });
  }
  const upstream = (input.upstreamModel || modelName).trim();
  if (!UPSTREAM_MODEL_NAME.test(upstream)) {
    throw new AppError("invalid_request", { message: "上游模型名格式不正确。" });
  }
  const apiBase = input.apiBase.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(apiBase)) {
    throw new AppError("invalid_request", { message: "渠道地址必须以 http:// 或 https:// 开头。" });
  }
  if (!Number.isFinite(input.displayPriceCny) || input.displayPriceCny < 0) {
    throw new AppError("invalid_request", { message: "单价必须是非负数。" });
  }
  return { modelName, upstream, apiBase };
}

/** 人民币展示价 → LiteLLM 记成本用的美元单价（与积分账本口径一致）。 */
function computeModelCosts(
  kind: PlatformModelKind,
  displayPriceCny: number,
  inputPriceCny: number | undefined,
  outputPriceCny: number | undefined,
  usdPerCny: number,
): { inputCost: number; outputCost: number } {
  if (kind === "image") {
    const perImageUsd = displayPriceCny * usdPerCny;
    const output = Number((perImageUsd / IMAGE_TOKENS_PER_OUTPUT).toFixed(12));
    return { inputCost: Number((output / 6).toFixed(12)), outputCost: output };
  }
  const inCny = inputPriceCny ?? displayPriceCny;
  const outCny = outputPriceCny ?? displayPriceCny;
  return {
    inputCost: Number(((inCny / 1_000_000) * usdPerCny).toFixed(12)),
    outputCost: Number(((outCny / 1_000_000) * usdPerCny).toFixed(12)),
  };
}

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
  /** 测试可注入假的连通测试；生产缺省用 SSRF 安全的 testUpstreamModel。 */
  probeModel?: (input: { apiBase: string; apiKey: string; model: string; kind: ProbeKind }) => Promise<TestResult>;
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
    const [models, plugins, overrides, revision, routeGroups] = await Promise.all([
      this.listModels(true),
      this.listPlugins(true),
      this.listBuiltinOverrides(),
      this.currentRevision(),
      this.listRouteGroups(),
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

    // 路由组对外是「一个新的可调用模型名」：目录、虚拟密钥白名单、网关前端
    // 校验都只认目录里的名字，因此把它们当作模型条目物化（元数据取主成员）。
    for (const group of routeGroups) {
      const primary = group.members[0];
      if (!primary) continue;
      const platformRow = primary.platform_model_id
        ? models.find((row) => row.id === primary.platform_model_id)
        : undefined;
      const meta = !platformRow ? (BUILTIN_META[primary.model_name] ?? DEFAULT_META) : null;
      catalogModels.push({
        id: group.name,
        name: group.name,
        kind: "text",
        contextWindow: platformRow?.context_window ?? meta?.contextWindow ?? DEFAULT_META.contextWindow,
        maxTokens: platformRow?.max_tokens ?? meta?.maxTokens ?? DEFAULT_META.maxTokens,
        input: platformRow ? (platformRow.supports_image ? ["text", "image"] : ["text"]) : (meta?.input ?? ["text"]),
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

  /** 配置里的汇率（1 元人民币折多少美元）；管理台调整模型时把已存成本还原成人民币展示价。 */
  usdPerCny(): number {
    return this.deps.usdPerCny;
  }

  async listModels(includeDisabled = false): Promise<PlatformModelRow[]> {
    const { rows } = await this.pool.query<PlatformModelRow>(
      `SELECT * FROM platform_models ${includeDisabled ? "" : "WHERE enabled"} ORDER BY created_at ASC`,
    );
    return rows;
  }

  async findModel(id: string): Promise<PlatformModelRow | null> {
    const { rows } = await this.pool.query<PlatformModelRow>(
      `SELECT * FROM platform_models WHERE id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  /** 读取已保存模型的渠道密钥（只在服务端用：探测/测试连接时管理员没重新输入密钥）。 */
  async readStoredKey(id: string, apiBase: string): Promise<string | null> {
    const row = await this.findModel(id);
    if (!row || row.api_base.replace(/\/+$/, "") !== apiBase.trim().replace(/\/+$/, "")) return null;
    return this.readKeyFile(row.api_key_file);
  }

  async addModel(input: AddModelInput, actorId: string): Promise<PlatformModelRow> {
    const { modelName, upstream, apiBase } = normalizeModelFields(input);
    const apiKey = input.apiKey.trim();
    if (!apiKey) throw new AppError("invalid_request", { message: "请填写渠道密钥。" });

    const duplicate = await this.pool.query(
      `SELECT 1 FROM platform_models WHERE model_name = $1`,
      [modelName],
    );
    const builtin = [...this.deps.builtinTextModels, ...this.deps.builtinImageModels].includes(modelName);
    if (duplicate.rowCount || builtin) {
      throw new AppError("invalid_request", { message: "这个模型名已经存在，请换一个。" });
    }

    const { inputCost, outputCost } = computeModelCosts(
      input.kind,
      input.displayPriceCny,
      input.inputPriceCny,
      input.outputPriceCny,
      this.deps.usdPerCny,
    );

    const keyFile = `${slugify(modelName)}-${randomBytes(12).toString("hex")}.key`;
    writeFileAtomic(join(this.keysDir(), keyFile), `${apiKey}\n`, 0o400);

    // 先写 LiteLLM：成功后才落库，避免库里有一条线上调不通的模型。
    let litellmModelId: string | null = null;
    try {
      const created = await this.gateway.addModel({
        modelName,
        upstreamModel: upstream,
        apiBase,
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
        apiBase,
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

  /**
   * 调整已添加的模型：展示名、用途、连接地址、上游模型名、密钥（留空表示不改）、价格与上限。
   * 网关没有可靠的原地改配置接口，按「删旧配置 → 加新配置」做；新配置写不进去时尽力把旧配置加回去。
   */
  async updateModel(id: string, input: AddModelInput, _actorId: string): Promise<PlatformModelRow> {
    const existing = await this.findModel(id);
    if (!existing) throw new AppError("not_found", { message: "没有找到这个模型。" });
    const { modelName, upstream, apiBase } = normalizeModelFields(input);
    const oldKey = this.readKeyFile(existing.api_key_file);
    if (!input.apiKey.trim() && apiBase !== existing.api_base.replace(/\/+$/, "")) {
      throw new AppError("invalid_request", { message: "更换渠道地址时请重新填写密钥。" });
    }
    const newKey = input.apiKey.trim() || oldKey || "";
    if (!newKey) throw new AppError("invalid_request", { message: "请填写渠道密钥。" });

    const duplicate = await this.pool.query(
      `SELECT 1 FROM platform_models WHERE model_name = $1 AND id <> $2`,
      [modelName, id],
    );
    const builtin = [...this.deps.builtinTextModels, ...this.deps.builtinImageModels].includes(modelName);
    if (duplicate.rowCount || builtin) {
      throw new AppError("invalid_request", { message: "这个模型名已经存在，请换一个。" });
    }
    if (input.kind === "image" && existing.kind !== "image") {
      const usedBy = await this.routeGroupsUsingModel(id);
      if (usedBy.length > 0) {
        throw new AppError("invalid_request", {
          message: `模型「${existing.model_name}」正在被路由组「${usedBy.join("、")}」使用，路由组只支持文字模型，请先把它从路由组里移除再改用途。`,
        });
      }
    }

    const { inputCost, outputCost } = computeModelCosts(
      input.kind,
      input.displayPriceCny,
      input.inputPriceCny,
      input.outputPriceCny,
      this.deps.usdPerCny,
    );

    if (existing.litellm_model_id) {
      try {
        await this.gateway.deleteModel(existing.litellm_model_id);
      } catch {
        throw new AppError("invalid_request", { message: "更新模型网关配置没有成功，请稍后再试。" });
      }
    }
    let litellmModelId: string | null = null;
    try {
      const created = await this.gateway.addModel({
        modelName,
        upstreamModel: upstream,
        apiBase,
        apiKey: newKey,
        inputCostPerToken: inputCost,
        outputCostPerToken: outputCost,
        kind: input.kind,
      });
      litellmModelId = created.modelId;
    } catch {
      if (existing.litellm_model_id && oldKey) {
        try {
          const restored = await this.gateway.addModel({
            modelName: existing.model_name,
            upstreamModel: existing.upstream_model,
            apiBase: existing.api_base,
            apiKey: oldKey,
            inputCostPerToken: Number(existing.input_cost_per_token),
            outputCostPerToken: Number(existing.output_cost_per_token),
            kind: existing.kind,
          });
          await this.pool.query(`UPDATE platform_models SET litellm_model_id = $1 WHERE id = $2`, [restored.modelId, id]);
        } catch (error) {
          this.deps.logger?.(`[platform] 恢复模型 ${existing.model_name} 的旧网关配置失败：${String(error)}`);
        }
      }
      throw new AppError("invalid_request", {
        message: "写入模型网关没有成功，请检查渠道地址与密钥后重试。",
      });
    }

    const keyFile = newKey === oldKey ? existing.api_key_file : `${slugify(modelName)}-${randomBytes(12).toString("hex")}.key`;
    if (keyFile !== existing.api_key_file) {
      writeFileAtomic(join(this.keysDir(), keyFile), `${newKey}\n`, 0o400);
    }

    const { rows } = await this.pool.query<PlatformModelRow>(
      `UPDATE platform_models SET
         model_name = $2, kind = $3, upstream_model = $4, api_base = $5, api_key_file = $6,
         input_cost_per_token = $7, output_cost_per_token = $8,
         display_price_cny = $9, display_price_unit = $10,
         context_window = $11, max_tokens = $12, supports_image = $13, litellm_model_id = $14
       WHERE id = $1
       RETURNING *`,
      [
        id,
        modelName,
        input.kind,
        upstream,
        apiBase,
        keyFile,
        inputCost,
        outputCost,
        input.displayPriceCny,
        input.kind === "image" ? "per_image" : "per_million_tokens",
        input.contextWindow ?? existing.context_window,
        input.maxTokens ?? existing.max_tokens,
        input.supportsImage ?? input.kind !== "text",
        litellmModelId,
      ],
    );
    if (rows[0] && keyFile !== existing.api_key_file) {
      const refs = await this.pool.query("SELECT 1 FROM platform_models WHERE api_key_file=$1", [existing.api_key_file]);
      if (!refs.rowCount) rmSync(join(this.keysDir(), existing.api_key_file), { force: true });
    }
    // 模型改名后，成员记录里的模型名跟着改（路由组引用的是同一个模型，不因改名失效）。
    if (modelName !== existing.model_name) {
      await this.pool.query(
        `UPDATE platform_route_members SET model_name = $2 WHERE platform_model_id = $1`,
        [id, modelName],
      );
      // 体检记录跟着模型改名；新名字若残留过旧记录，先让位（下面清掉旧名）。
      await this.pool.query(
        `UPDATE platform_model_health h SET model_name = $2
          WHERE h.model_name = $1 AND NOT EXISTS (SELECT 1 FROM platform_model_health x WHERE x.model_name = $2)`,
        [existing.model_name, modelName],
      );
      await this.pool.query(`DELETE FROM platform_model_health WHERE model_name = $1`, [existing.model_name]);
    }
    await this.publish();
    return rows[0]!;
  }

  // ── 路由组（主备 / 渠道池）与体检（2026-12-18）──────────────────

  /** 引用某个已添加模型的路由组名（用于阻止删除/改用途时给出明确提示）。 */
  private async routeGroupsUsingModel(modelId: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ name: string }>(
      `SELECT g.name FROM platform_route_members m
         JOIN platform_route_groups g ON g.id = m.group_id
        WHERE m.platform_model_id = $1 ORDER BY g.name`,
      [modelId],
    );
    return rows.map((row) => row.name);
  }

  async listRouteGroups(): Promise<RouteGroupRow[]> {
    const groups = await this.pool.query<Omit<RouteGroupRow, "members">>(
      `SELECT id, name, kind, created_by, created_at, updated_at
         FROM platform_route_groups ORDER BY created_at ASC, name ASC`,
    );
    const members = await this.pool.query<RouteGroupRow["members"][number]>(
      `SELECT group_id, model_name, platform_model_id, priority
         FROM platform_route_members ORDER BY priority ASC, model_name ASC`,
    );
    return groups.rows.map((group) => ({
      ...group,
      members: members.rows.filter((member) => member.group_id === group.id),
    }));
  }

  async findRouteGroup(id: string): Promise<RouteGroupRow | null> {
    const all = await this.listRouteGroups();
    return all.find((group) => group.id === id) ?? null;
  }

  private routeGroupSpecs(groups: RouteGroupRow[]): RouteGroupSpec[] {
    return groups.map((group) => ({
      name: group.name,
      members: group.members.map((member) => ({ modelName: member.model_name, priority: Number(member.priority) })),
    }));
  }

  /** 调网关写 routing_groups；非 LiteLLM 网关/测试替身没有这个方法时跳过。 */
  private async syncRoutingGroups(specs: RouteGroupSpec[]): Promise<void> {
    if (typeof this.gateway.updateRoutingGroups !== "function") return;
    await this.gateway.updateRoutingGroups(specs);
  }

  /**
   * 校验并解析创建/调整路由组的输入。
   * 约束：只收文字模型；至少两个不同成员；优先级 1–999 的整数（相同数字分摊）；
   * 组名不能和内置模型、已添加模型或别的路由组重名（LiteLLM priority 组不允许重名）。
   */
  private async resolveRouteGroupInput(
    input: RouteGroupInput,
    opts: { excludeGroupId?: string } = {},
  ): Promise<{ name: string; members: Array<{ model_name: string; platform_model_id: string | null; priority: number }> }> {
    const name = (input.name ?? "").trim();
    if (!MODEL_NAME.test(name)) {
      throw new AppError("invalid_request", {
        message: "路由组名称只能用字母、数字、点、下划线、冒号和连字符，且不超过 64 个字符。",
      });
    }
    const builtinAll = [...this.deps.builtinTextModels, ...this.deps.builtinImageModels];
    const modelRows = await this.listModels(true);
    const groups = await this.listRouteGroups();
    if (
      builtinAll.includes(name) ||
      modelRows.some((row) => row.model_name === name) ||
      groups.some((group) => group.name === name && group.id !== opts.excludeGroupId)
    ) {
      throw new AppError("invalid_request", { message: "这个名字已经被已有模型或其他路由组使用了，请换一个。" });
    }

    const rawMembers = Array.isArray(input.members) ? input.members : [];
    if (rawMembers.length < 2) {
      throw new AppError("invalid_request", { message: "路由组至少要选两个文字模型：一个当主力，一个当备用。" });
    }
    const seen = new Set<string>();
    const resolved: Array<{ model_name: string; platform_model_id: string | null; priority: number }> = [];
    for (const member of rawMembers) {
      const modelName = String(member.modelName ?? "").trim();
      const priority = Number(member.priority);
      if (!modelName) throw new AppError("invalid_request", { message: "成员模型名不能为空。" });
      if (seen.has(modelName)) throw new AppError("invalid_request", { message: `成员「${modelName}」重复了，每个模型只选一次。` });
      seen.add(modelName);
      if (!Number.isInteger(priority) || priority < 1 || priority > 999) {
        throw new AppError("invalid_request", { message: "优先级要是 1 到 999 的整数；数字越小越先被使用。" });
      }
      if (this.deps.builtinImageModels.includes(modelName)) {
        throw new AppError("invalid_request", { message: "生图模型不能加入路由组：失败自动切换可能重复扣费，目前只支持文字模型。" });
      }
      if (this.deps.builtinTextModels.includes(modelName)) {
        resolved.push({ model_name: modelName, platform_model_id: null, priority });
        continue;
      }
      const row = modelRows.find((item) => item.model_name === modelName);
      if (!row) throw new AppError("invalid_request", { message: `找不到成员模型「${modelName}」，请先在模型管理里添加它。` });
      if (!row.enabled) throw new AppError("invalid_request", { message: `模型「${modelName}」已停用，不能加入路由组。` });
      if (row.kind !== "text") {
        throw new AppError("invalid_request", { message: "生图模型不能加入路由组：失败自动切换可能重复扣费，目前只支持文字模型。" });
      }
      resolved.push({ model_name: modelName, platform_model_id: row.id, priority });
    }
    resolved.sort((a, b) => a.priority - b.priority || a.model_name.localeCompare(b.model_name));
    return { name, members: resolved };
  }

  private async assertGatewayAcceptsRoutingGroups(specs: RouteGroupSpec[]): Promise<void> {
    try {
      await this.syncRoutingGroups(specs);
    } catch (error) {
      this.deps.logger?.(`[platform] 同步路由组到网关失败：${String(error)}`);
      throw new AppError("invalid_request", {
        message: "写入模型网关没有成功：当前网关可能不支持路由组，或组名与网关已有模型冲突。请确认网关已升级，或换一个组名后重试。",
      });
    }
  }

  async createRouteGroup(input: RouteGroupInput, actorId: string): Promise<RouteGroupRow> {
    const resolved = await this.resolveRouteGroupInput(input);
    const existing = await this.listRouteGroups();
    const prospective: RouteGroupSpec[] = [
      ...this.routeGroupSpecs(existing),
      { name: resolved.name, members: resolved.members.map((m) => ({ modelName: m.model_name, priority: m.priority })) },
    ];
    // 先让网关确认能接受（校验重名/不支持的网关），再落库，避免库里留下无效路由组。
    await this.assertGatewayAcceptsRoutingGroups(prospective);

    const id = `rg_${randomBytes(8).toString("hex")}`;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO platform_route_groups (id, name, kind, created_by) VALUES ($1, $2, 'text', $3)`,
        [id, resolved.name, actorId],
      );
      for (const member of resolved.members) {
        await client.query(
          `INSERT INTO platform_route_members (group_id, model_name, platform_model_id, priority) VALUES ($1, $2, $3, $4)`,
          [id, member.model_name, member.platform_model_id, member.priority],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    await this.publish();
    return (await this.findRouteGroup(id))!;
  }

  async updateRouteGroup(id: string, input: RouteGroupInput): Promise<RouteGroupRow> {
    const existing = await this.findRouteGroup(id);
    if (!existing) throw new AppError("not_found", { message: "没有找到这个路由组。" });
    // 组名是租户已经看到的模型名，不随调整成员变化。
    const resolved = await this.resolveRouteGroupInput({ name: existing.name, members: input.members }, { excludeGroupId: id });
    const others = (await this.listRouteGroups()).filter((group) => group.id !== id);
    const prospective: RouteGroupSpec[] = [
      ...this.routeGroupSpecs(others),
      { name: existing.name, members: resolved.members.map((m) => ({ modelName: m.model_name, priority: m.priority })) },
    ];
    await this.assertGatewayAcceptsRoutingGroups(prospective);

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM platform_route_members WHERE group_id = $1`, [id]);
      for (const member of resolved.members) {
        await client.query(
          `INSERT INTO platform_route_members (group_id, model_name, platform_model_id, priority) VALUES ($1, $2, $3, $4)`,
          [id, member.model_name, member.platform_model_id, member.priority],
        );
      }
      await client.query(`UPDATE platform_route_groups SET updated_at = now() WHERE id = $1`, [id]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    await this.publish();
    return (await this.findRouteGroup(id))!;
  }

  async deleteRouteGroup(id: string): Promise<void> {
    const existing = await this.findRouteGroup(id);
    if (!existing) throw new AppError("not_found", { message: "没有找到这个路由组。" });
    const others = (await this.listRouteGroups()).filter((group) => group.id !== id);
    await this.assertGatewayAcceptsRoutingGroups(this.routeGroupSpecs(others));
    await this.pool.query(`DELETE FROM platform_route_groups WHERE id = $1`, [id]);
    await this.publish();
  }

  // ── 成员体检（复用 SSRF 安全的连通测试；生图只核对列表，不出图）──

  async listModelHealth(): Promise<PlatformModelHealthRow[]> {
    const { rows } = await this.pool.query<PlatformModelHealthRow>(
      `SELECT * FROM platform_model_health ORDER BY model_name ASC`,
    );
    return rows;
  }

  async recordModelHealth(
    modelName: string,
    result: { ok: boolean; latencyMs?: number | null; message?: string | null },
  ): Promise<void> {
    const message = result.message ? result.message.slice(0, 500) : null;
    const latencyRaw = Number(result.latencyMs);
    const latency = result.latencyMs !== null && result.latencyMs !== undefined && Number.isFinite(latencyRaw)
      ? Math.max(0, Math.min(3_600_000, Math.round(latencyRaw)))
      : null;
    await this.pool.query(
      `INSERT INTO platform_model_health (model_name, status, latency_ms, message, checked_at, consecutive_failures)
       VALUES ($1, $2, $3, $4, now(), $5)
       ON CONFLICT (model_name) DO UPDATE SET
         status = EXCLUDED.status,
         latency_ms = EXCLUDED.latency_ms,
         message = EXCLUDED.message,
         checked_at = now(),
         consecutive_failures = CASE WHEN EXCLUDED.status = 'ok' THEN 0 ELSE platform_model_health.consecutive_failures + 1 END`,
      [modelName, result.ok ? "ok" : "bad", latency, message, result.ok ? 0 : 1],
    );
  }

  /**
   * 给当前启用的已添加模型逐个做连通测试并记录结果。
   * 文字模型发一次很短的真实请求（有极少量费用）；生图只核对模型列表、不出图。
   * 一次只检查一个，避免同时向多家服务商发请求。
   */
  async checkModelsHealth(): Promise<{ checked: number; ok: number; bad: number }> {
    const models = (await this.listModels(false)).filter((row) => row.enabled);
    const probe = this.deps.probeModel ?? testUpstreamModel;
    let checked = 0;
    let ok = 0;
    let bad = 0;
    for (const row of models) {
      const apiKey = this.readKeyFile(row.api_key_file) ?? "";
      if (!apiKey) {
        await this.recordModelHealth(row.model_name, { ok: false, latencyMs: null, message: "服务器上没有找到这个模型的密钥，无法体检。" });
        checked += 1;
        bad += 1;
        continue;
      }
      try {
        const result = await probe({ apiBase: row.api_base, apiKey, model: row.upstream_model, kind: row.kind });
        await this.recordModelHealth(row.model_name, { ok: result.ok, latencyMs: result.durationMs, message: result.message });
        checked += 1;
        if (result.ok) ok += 1;
        else bad += 1;
      } catch (error) {
        const message = error instanceof ProbeError ? error.message : "体检请求没有发出去（地址不可用或网络错误）。";
        await this.recordModelHealth(row.model_name, { ok: false, latencyMs: null, message });
        checked += 1;
        bad += 1;
      }
    }
    return { checked, ok, bad };
  }

  async deleteModel(id: string): Promise<void> {
    const { rows } = await this.pool.query<PlatformModelRow>(
      `SELECT * FROM platform_models WHERE id = $1`,
      [id],
    );
    const row = rows[0];
    if (!row) throw new AppError("not_found", { message: "没有找到这个模型。" });
    const usedBy = await this.routeGroupsUsingModel(id);
    if (usedBy.length > 0) {
      throw new AppError("invalid_request", {
        message: `模型「${row.model_name}」正在被路由组「${usedBy.join("、")}」使用，请先从路由组里移除它，再删除。`,
      });
    }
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
    // 把路由组同步到网关（priority 组：小的先试、失败自动换下一个）。
    // 删除最后一组时 deleteRouteGroup 已明确同步空列表。普通发布不可清空网关已有配置。
    const routeGroupSpecs = this.routeGroupSpecs(await this.listRouteGroups());
    if (routeGroupSpecs.length > 0) await this.syncRoutingGroups(routeGroupSpecs);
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
      `[platform] 发布 r${revision}：密钥 ${keysUpdated} 把已同步，实例 ${instances ? `${instances.refreshed}/${instances.total} 已重建${instances.deferred > 0 ? `，${instances.deferred} 个在用延后` : ""}` : "未刷新"}`,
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
