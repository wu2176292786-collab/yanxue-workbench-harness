import { CREDIT_SCALE, normalizeModelName, round6, type PricingRow } from "./credits/pricing.ts";

type Prices = ReadonlyMap<string, Pick<PricingRow, "model" | "kind" | "imageCredits">>;
const scale = 10 ** CREDIT_SCALE;

// Exactly one output per page attempt. Ingest rounds imageCredits * count with
// round6; never authorize its default-model fallback or a silently rounded price.
// maxCostMinor here is millionths of a credit, NOT CNY fen or provider cost.
export function quoteShowcasePage(pricing: Prices, model: string) {
  if (!model || model.trim() !== model || model.endsWith("/")) throw new Error("invalid image model");
  const key = normalizeModelName(model);
  const row = pricing.get(key);
  if (!key || row?.kind !== "image" || row.model !== key || row.imageCredits == null)
    throw new Error("missing image price");
  const price = row.imageCredits;
  const minor = Math.round(price * scale);
  if (!Number.isSafeInteger(minor) || minor <= 0 || round6(price) !== price
      || (minor - 1) / scale === price || (minor + 1) / scale === price)
    throw new Error("inexact image price");
  return Object.freeze({ model, maxCostMinor: minor });
}

// approved must come from a verified scope, never client-supplied pricing.
// A price change in either direction requires a fresh quote and approval.
export function checkShowcasePagePrice(pricing: Prices, model: string,
  approved: Readonly<{ model: string; maxCostMinor: number }>) {
  const quote = quoteShowcasePage(pricing, model);
  if (approved.model !== model || approved.maxCostMinor !== quote.maxCostMinor)
    throw new Error("image quote changed");
  return quote;
}
