/**
 * 平台级模型 / 插件分发的数据形状（2026-12-04）。
 *
 * 单一事实源是 Spawner 的 PostgreSQL（platform_models / platform_plugins）；
 * 对外分发的是 /etc/yx/agent-config/catalog.json —— 里面**没有密钥**，
 * 只有模型元数据与插件包地址。密钥只存在于同目录 keys/ 下的 0400 文件，
 * 以及 LiteLLM 自己加密后的模型表里，任何一处分发通道都拿不到明文。
 */

export type PlatformModelKind = "text" | "image";

export interface BuiltinModelMeta {
  contextWindow: number;
  maxTokens: number;
  input: Array<"text" | "image">;
}

export interface CatalogModel {
  id: string;
  name: string;
  kind: PlatformModelKind;
  contextWindow: number;
  maxTokens: number;
  input: Array<"text" | "image">;
  /** true = 来自 deploy/gateway/litellm-config.yaml；false = 管理台添加。 */
  builtin: boolean;
}

export interface CatalogPlugin {
  name: string;
  version: string;
  /** 实例可下载的绝对地址（内网 Spawner）。 */
  url: string;
}

export interface CatalogBuiltinPlugin {
  name: string;
  version: string;
  enabled: boolean;
  status: "active" | "disabled" | "replaced";
  replacedBy?: string;
}

export interface PlatformCatalog {
  revision: number;
  updatedAt: string;
  models: CatalogModel[];
  /** image-gen 插件的默认编辑模型（沿用既有 profile 约定）。 */
  imageEditModel: string;
  plugins: CatalogPlugin[];
  /** 镜像内置插件的平台级状态；只发元数据，不发源码。 */
  builtinPlugins: CatalogBuiltinPlugin[];
  /** 实例启动时必须从 profile 摘除的内置 bundle 名。 */
  disabledPlugins: string[];
}

export interface PlatformModelRow {
  id: string;
  model_name: string;
  kind: PlatformModelKind;
  upstream_model: string;
  api_base: string;
  api_key_file: string;
  input_cost_per_token: number;
  output_cost_per_token: number;
  display_price_cny: number;
  display_price_unit: string;
  context_window: number;
  max_tokens: number;
  supports_image: boolean;
  litellm_model_id: string | null;
  enabled: boolean;
  created_by: string | null;
  created_at: Date;
}

export type PlatformModelHealthStatus = "ok" | "bad";

export interface PlatformModelHealthRow {
  model_name: string;
  status: PlatformModelHealthStatus;
  latency_ms: number | null;
  message: string | null;
  checked_at: Date;
  consecutive_failures: number;
}

export interface RouteMemberRow {
  group_id: string;
  model_name: string;
  /** 非空 = 管理台添加的模型；空 = 内置模型（名字固定）。 */
  platform_model_id: string | null;
  priority: number;
}

export interface RouteGroupRow {
  id: string;
  name: string;
  kind: "text";
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
  members: RouteMemberRow[];
}

export interface RouteGroupMemberInput {
  modelName: string;
  priority: number;
}

export interface RouteGroupInput {
  name: string;
  members: RouteGroupMemberInput[];
}

export interface PlatformPluginRow {
  id: string;
  package_name: string;
  version: string;
  tarball_file: string;
  enabled: boolean;
  /** 非空表示这个上传包用于替换同名/指定的镜像内置插件。 */
  replaces_builtin: string | null;
  created_by: string | null;
  created_at: Date;
}

export interface PlatformBuiltinPluginOverrideRow {
  package_name: string;
  enabled: boolean;
  updated_by: string | null;
  updated_at: Date;
}

export interface AddModelInput {
  modelName: string;
  kind: PlatformModelKind;
  upstreamModel: string;
  apiBase: string;
  apiKey: string;
  /** 文本：元/百万 token；生图：元/张。 */
  displayPriceCny: number;
  inputPriceCny?: number;
  outputPriceCny?: number;
  contextWindow?: number;
  maxTokens?: number;
  supportsImage?: boolean;
}

export interface AddPluginInput {
  packageName: string;
  version: string;
  tarball: Buffer;
  originalFilename: string;
  /** 指定后，这个上传包作为某个镜像内置插件的替代版本发布。 */
  replacesBuiltin?: string | null;
}
