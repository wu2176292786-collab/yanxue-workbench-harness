/**
 * 薄积分层 v1：定价公式与金额口径（纯函数，无 IO）。
 *
 * 老板拍板的规则（2026-12-04）：
 * - 1 积分 = ¥0.1；
 * - 文本用户价 = 上游成本价 ×1.2，再按 1 积分=¥0.1 折成积分
 *   → credits_per_1M = cost_cny_per_1M × markup ÷ cny_per_credit；
 * - 生图统一 10 积分/张（¥1.0/张）。
 *
 * 注意 PRICING.md 里的示例（「M3.1-Flash 输入 0.12 积分/M token」）与
 * 「1 积分=¥0.1」自相矛盾，差 100 倍；本实现以**两条明确规则**为准：
 * 1 积分=¥0.1 + 成本×1.2，因此 M3.1-Flash 输入应为 12 积分/M token。
 * 该差异已在完工报告与 PRICING.md 备注中如实标注。
 */

export const CREDIT_SCALE = 6; // numeric(18,6)

/** 金额/积分统一保留 6 位小数，避免浮点数在账本里留下噪声。 */
export function round6(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10 ** CREDIT_SCALE) / 10 ** CREDIT_SCALE;
}

export function asNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/** numeric 列写入用：固定 6 位小数字符串，避免 1e-7 这类科学计数法。 */
export function numeric6(value: number): string {
  return round6(value).toFixed(CREDIT_SCALE);
}

/** 用户价（积分/M token）= 成本（¥/M token）× 加价倍率 ÷ 每积分人民币价。 */
export function deriveCreditsPerMtok(
  costCnyPerMtok: number,
  markup: number,
  cnyPerCredit: number,
): number {
  if (costCnyPerMtok <= 0 || markup <= 0 || cnyPerCredit <= 0) return 0;
  return round6((costCnyPerMtok * markup) / cnyPerCredit);
}

/** LiteLLM 成本配置用：人民币/百万 token → 美元/token。 */
export function cnyPerMtokToUsdPerToken(costCnyPerMtok: number, usdPerCny: number): number {
  if (costCnyPerMtok <= 0 || usdPerCny <= 0) return 0;
  return (costCnyPerMtok * usdPerCny) / 1_000_000;
}

export interface PricingRow {
  model: string;
  kind: "text" | "image";
  costInputCnyPerMtok: number | null;
  costOutputCnyPerMtok: number | null;
  costImageCny: number | null;
  inputCreditsPerMtok: number | null;
  outputCreditsPerMtok: number | null;
  imageCredits: number | null;
  creditsOverridden: boolean;
}

/**
 * 文本请求的用户价（积分）。
 * prompt/completion 分开计价；两者都为 0 但有 total 时按输入价兜底。
 * 模型不在定价表时返回 null，由调用方按「成本×倍率」兜底。
 */
export function textPriceCredits(
  row: PricingRow | null,
  tokens: { prompt: number; completion: number; total?: number },
): number | null {
  if (!row || row.kind !== "text") return null;
  const inputRate = row.inputCreditsPerMtok ?? 0;
  const outputRate = row.outputCreditsPerMtok ?? 0;
  const prompt = Math.max(0, Math.trunc(tokens.prompt));
  const completion = Math.max(0, Math.trunc(tokens.completion));
  if (prompt === 0 && completion === 0) {
    const total = Math.max(0, Math.trunc(tokens.total ?? 0));
    return round6((total / 1_000_000) * inputRate);
  }
  return round6((prompt / 1_000_000) * inputRate + (completion / 1_000_000) * outputRate);
}

/** 找不到模型定价时的兜底：成本价 × 加价倍率 ÷ 每积分人民币价。 */
export function costBasedCredits(
  costCny: number,
  markup: number,
  cnyPerCredit: number,
): number {
  if (costCny <= 0 || markup <= 0 || cnyPerCredit <= 0) return 0;
  return round6((costCny * markup) / cnyPerCredit);
}

/** LiteLLM 账本里的 model 常带 provider 前缀（openai/...），按后缀回退查找。 */
export function normalizeModelName(model: string): string {
  const trimmed = model.trim();
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 && slash < trimmed.length - 1 ? trimmed.slice(slash + 1) : trimmed;
}

/**
 * 生图模型判定：精确相等或以「/模型名」结尾（LiteLLM 账本 model 带前缀），
 * 与运营控制台 v1 的统计口径保持一致。
 */
export function isImageModel(model: string, imageModels: readonly string[]): boolean {
  return imageModels.some((image) => model === image || model.endsWith(`/${image}`));
}

/** 人民币 → 用户可见积分（仅用于展示，不参与记账）。 */
export function cnyToCredits(cny: number, cnyPerCredit: number): number {
  if (cnyPerCredit <= 0) return 0;
  return round6(cny / cnyPerCredit);
}
