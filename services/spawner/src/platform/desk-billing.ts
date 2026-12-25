// 账本只读。仅在文案派单时暂存 120 秒的实例凭据指纹，供网关核对。
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { SpawnerConfig } from "../config.ts";
import { RedisClient } from "../../../image-quota/src/redis.ts";
import { bound, type DeskPilot } from "./desk-pilot.ts";

const textModel = "MiniMax-M3.1-Flash";
const ids = [textModel, "gpt-image-2.6-flare", "gpt-image-2.6-sunburst"];
export async function readBilling(config: SpawnerConfig, pool: Pool, p: DeskPilot, input: Record<string, unknown>) {
  if (!config.credits.enabled || !(await bound(pool, p, typeof input.id === "string"))) throw Error("inactive");
  if (!p.paid) throw Error("inactive");
  const rotating = p.paid.gatewayHash === null;
  let hash = p.paid.gatewayHash ?? "";
  const binds = async (value: string) =>
    /^[a-f0-9]{64}$/.test(value) &&
    !!(await pool.query("SELECT 1 FROM user_key_hashes WHERE user_id=$1 AND key_hash=$2", [p.user, value])).rowCount;
  if (!rotating && !(await binds(hash))) throw Error("account binding");
  const prepare = input.prepare;
  if (
    !Object.keys(input).length ||
    (rotating && Object.keys(input).length === 1 && typeof prepare === "string" && /^[a-f0-9-]{36}$/.test(prepare))
  ) {
    if (rotating) {
      const boundKey = await pool.query(
        `SELECT h.key_hash FROM instances i JOIN user_key_hashes h
        ON h.user_id=i.user_id AND h.key_id=i.gateway_key_id
        WHERE i.id=$1 AND i.user_id=$2 AND i.tenant_id=$3 AND i.status='ready' LIMIT 2`,
        [p.instance, p.user, p.tenant],
      );
      if (boundKey.rowCount !== 1 || !/^[a-f0-9]{64}$/.test(boundKey.rows[0].key_hash)) throw Error("account binding");
      hash = boundKey.rows[0].key_hash;
    }
    const prices = await pool.query(
      "SELECT model,kind,image_credits,input_credits_per_mtok,output_credits_per_mtok FROM credit_pricing WHERE model=ANY($1::text[])",
      [ids],
    );
    const wallet = await pool.query(
      `SELECT balance_credits-reserved_credits+
      CASE WHEN free_day=to_char(now() AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') THEN free_remaining ELSE 0 END AS available
      FROM credit_wallets WHERE user_id=$1 AND tenant_id=$2`,
      [p.user, p.tenant],
    );
    const rates: Record<string, number[]> = {};
    for (const r of prices.rows) {
      if (r.kind === "image") rates[r.model] = [Number(r.image_credits)];
      if (r.kind === "text") rates[r.model] = [Number(r.input_credits_per_mtok), Number(r.output_credits_per_mtok)];
    }
    if (typeof prepare === "string") {
      const redis = new RedisClient({ url: config.usage.redisUrl });
      try {
        const permit = "yx:desk:permit:" + p.instance + ":" + prepare;
        const set = await redis.command(["SET", permit, hash, "NX", "EX", 120]);
        if (set !== "OK" && (await redis.command(["GET", permit])) !== hash) throw Error("binding changed");
      } finally {
        await redis.close();
      }
    }
    return { rates, available: Number(wallet.rows[0]?.available ?? 0) };
  }
  const { id, model, sent } = input;
  if (
    typeof id !== "string" ||
    !/^[a-f0-9-]{36}$/.test(id) ||
    typeof model !== "string" ||
    !ids.includes(model) ||
    typeof sent !== "number" ||
    !Number.isSafeInteger(sent) ||
    sent > Date.now() + 5000 ||
    sent <= 0
  )
    return {};
  const isText = model === textModel;
  const args = [p.user, p.tenant, model, sent];
  // Check chronology only after counting all exact matches. An older row can still make the request ambiguous.
  const base = `SELECT id,price_credits,input_tokens,output_tokens,uncovered_credits,image_count,
      created_at>=to_timestamp($4::float8/1000)-interval '5 seconds' AS valid_time,
      idempotency_key,ref_id,detail->>'streamId' AS stream FROM credit_ledger
    WHERE user_id=$1 AND tenant_id=$2 AND kind='consume' AND model=$3`;
  let refs: string[] = [];
  if (isText) {
    const redis = new RedisClient({ url: config.usage.redisUrl });
    try {
      const saved = await redis.command(["GET", "yx:desk:v1:" + id]);
      if (typeof saved !== "string" || saved === "pending") return {};
      const binding = JSON.parse(saved);
      if (
        (rotating ? !(await binds(binding.hash)) : binding.hash !== hash) ||
        binding.model !== model ||
        !Array.isArray(binding.refs) ||
        binding.refs.length > 2 ||
        !binding.refs.every((v: unknown) => typeof v === "string" && /^[\w.:/-]{1,200}$/.test(v))
      )
        return {};
      refs = binding.refs;
    } finally {
      await redis.close();
    }
  }
  // Refuse ambiguous references, including cases where both upstream ids billed separately.
  const r = isText
    ? await pool.query(
        base +
          ` AND source='text_token' AND ref_id=ANY($5::text[])
    LIMIT 2`,
        [...args, refs],
      )
    : await pool.query(
        base +
          ` AND source='image_count' AND detail->>'deskEvent'=$5
      LIMIT 2`,
        [...args, createHash("sha256").update(id).digest("hex").slice(0, 32)],
      );
  if (r.rowCount !== 1 || !r.rows[0].valid_time) return {};
  const row = r.rows[0];
  if (
    isText
      ? row.idempotency_key !== "litellm:" + row.ref_id
      : !row.stream || row.idempotency_key !== "image:" + row.stream || row.image_count !== 1
  )
    return {};
  return {
    receipt: String(row.id),
    charge: Number(row.price_credits),
    uncovered: Number(row.uncovered_credits),
    ...(isText ? { input: Number(row.input_tokens), output: Number(row.output_tokens) } : {}),
  };
}
