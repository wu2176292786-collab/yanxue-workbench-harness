/**
 * Feature Flag 基线（M0）：新模块默认关闭，支持按租户灰度与回滚。
 *
 * 配置来源：环境变量 `YX_FEATURE_FLAGS`（JSON 字符串）。缺省或解析失败时全部关闭，
 * 不抛错启动；灰度/回滚只改配置，不改代码。
 *
 * 结构：
 * ```json
 * {
 *   "default": { "exportAudit": true, "asyncExport": false },
 *   "tenants": { "tenant-a": { "asyncExport": true } }
 * }
 * ```
 * 判定顺序：租户显式配置 → 全局默认 → false（未登记的 flag 一律关闭）。
 */

/** 已登记的新模块开关。新增模块先在这里登记 label 与所属迭代。 */
export const FEATURE_FLAGS = {
  /** 外发文件生成的审计日志（生成人、数据版本、模板版本、时间、是否导出）。 */
  exportAudit: { label: '导出审计日志', stage: 'M0' },
  /** 长耗时导出异步任务 + 失败重试 + 下载中心（骨架，默认关闭）。 */
  asyncExport: { label: '异步导出与下载中心', stage: 'M0' },
  /** 交付文件包：家长/教师/校方高频模板单份导出与整包 ZIP（M1，默认关闭，按租户灰度）。 */
  deliveryPack: { label: '交付文件包', stage: 'M1' },
} as const;

export type FeatureFlagKey = keyof typeof FEATURE_FLAGS;

export interface FeatureFlagsConfig {
  default: Partial<Record<FeatureFlagKey, boolean>>;
  tenants: Record<string, Partial<Record<FeatureFlagKey, boolean>>>;
}

const EMPTY: FeatureFlagsConfig = { default: {}, tenants: {} };

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

/** 解析环境变量里的 JSON 配置；容错：任何非法输入都回退到全关。 */
export function parseFeatureFlags(raw: string | undefined): FeatureFlagsConfig {
  if (!raw || !raw.trim()) return EMPTY;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return EMPTY;
  }
  if (typeof parsed !== 'object' || parsed === null) return EMPTY;
  const record = parsed as Record<string, unknown>;
  const pick = (source: unknown): Partial<Record<FeatureFlagKey, boolean>> => {
    if (typeof source !== 'object' || source === null) return {};
    const out: Partial<Record<FeatureFlagKey, boolean>> = {};
    for (const key of Object.keys(FEATURE_FLAGS) as FeatureFlagKey[]) {
      const on = asBoolean((source as Record<string, unknown>)[key]);
      if (on !== undefined) out[key] = on;
    }
    return out;
  };
  const tenantsRaw = record.tenants;
  const tenants: FeatureFlagsConfig['tenants'] = {};
  if (typeof tenantsRaw === 'object' && tenantsRaw !== null) {
    for (const [tenantId, value] of Object.entries(tenantsRaw as Record<string, unknown>)) {
      if (!tenantId.trim()) continue;
      tenants[tenantId] = pick(value);
    }
  }
  return { default: pick(record.default), tenants };
}

/** 判定某个开关对指定租户是否开启；租户为空时走全局默认。 */
export function isFeatureEnabled(
  config: FeatureFlagsConfig,
  key: FeatureFlagKey,
  tenantId: string | null | undefined,
): boolean {
  if (!Object.hasOwn(FEATURE_FLAGS, key)) return false;
  if (tenantId) {
    const explicit = config.tenants[tenantId]?.[key];
    if (explicit !== undefined) return explicit;
  }
  return config.default[key] ?? false;
}

/** 从进程环境读取开关配置（测试可直接传入 parseFeatureFlags 的结果）。 */
export function featureFlagsFromEnv(env: NodeJS.ProcessEnv = process.env): FeatureFlagsConfig {
  return parseFeatureFlags(env.YX_FEATURE_FLAGS);
}
