/**
 * Image quota service (TASK-2.5 / DECISIONS D7).
 *
 * D7 chose a quota layer that only fronts the image routes: text keeps using
 * LiteLLM's native budget/RPM, while image requests get an atomic count of
 * successful images per virtual key per Asia/Shanghai natural day.
 *
 * It is embedded in `services/gateway-front` (the tenant's only entry point)
 * instead of being a second HTTP hop, because the body of an image edit can be
 * up to 32 MB and re-uploading it to a sibling service buys nothing but
 * latency and failure modes. The module boundary is the same either way.
 */

export {
  quotaTtlSeconds,
  secondsUntilShanghaiMidnight,
  shanghaiDayKey,
  shanghaiNextMidnight,
  shanghaiResetAt,
} from "./day.ts";
export {
  ImageQuota,
  RedisQuotaStore,
  quotaKeys,
  type ImageQuotaOptions,
  type QuotaReservation,
  type QuotaStore,
  type ReleaseOutcome,
  type ReserveOutcome,
  type SettleOutcome,
} from "./quota.ts";
export { RedisClient, RedisReplyError, type RedisClientOptions } from "./redis.ts";
