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

export interface PlatformCatalog {
  revision: number;
  updatedAt: string;
  models: CatalogModel[];
  /** image-gen 插件的默认编辑模型（沿用既有 profile 约定）。 */
  imageEditModel: string;
  plugins: CatalogPlugin[];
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

export interface PlatformPluginRow {
  id: string;
  package_name: string;
  version: string;
  tarball_file: string;
  enabled: boolean;
  created_by: string | null;
  created_at: Date;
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
}
