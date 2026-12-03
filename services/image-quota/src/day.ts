/**
 * Natural-day window helpers for the image quota (contract §2 / §7.3, TBD-1).
 *
 * The window is Asia/Shanghai (UTC+8, no DST). LiteLLM's `budget_duration` is a
 * rolling window, so the quota service owns the calendar day itself: the Redis
 * counter key carries the Shanghai date and expires shortly after midnight.
 */

const SHANGHAI_OFFSET_MS = 8 * 3600_000;

/** `YYYY-MM-DD` for the Asia/Shanghai calendar day that contains `now`. */
export function shanghaiDayKey(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** The instant of the next Asia/Shanghai midnight strictly after `now`. */
export function shanghaiNextMidnight(now: Date = new Date()): Date {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const nextMidnightUtc = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate() + 1,
  );
  return new Date(nextMidnightUtc - SHANGHAI_OFFSET_MS);
}

/** Seconds until the next Asia/Shanghai midnight (always >= 1). */
export function secondsUntilShanghaiMidnight(now: Date = new Date()): number {
  const next = shanghaiNextMidnight(now).getTime();
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

/** ISO timestamp of the next Asia/Shanghai midnight, for `details.reset_at`. */
export function shanghaiResetAt(now: Date = new Date()): string {
  return shanghaiNextMidnight(now).toISOString();
}

/**
 * Redis TTL for day-scoped keys: the whole remaining day plus one hour of
 * slack, so a request started just before midnight can still settle/release
 * after the boundary without recreating keys.
 */
export function quotaTtlSeconds(now: Date = new Date()): number {
  return secondsUntilShanghaiMidnight(now) + 3600;
}
