/**
 * 薄积分层 v1 纯逻辑测试：定价公式、LiteLLM 成本配置补丁、生图事件解析、
 * 兑换码规范化。不连数据库、不发网络请求。
 *
 * 公式口径以老板拍板的两条规则为准：1 积分=¥0.1 + 文本成本×1.2。
 * （PRICING.md 里 0.12 积分/M 的示例与该口径差 100 倍，见 PRICING.md 备注。）
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

const {
  deriveCreditsPerMtok,
  cnyPerMtokToUsdPerToken,
  textPriceCredits,
  costBasedCredits,
  normalizeModelName,
  isImageModel,
  round6,
  numeric6,
} = await import("../src/credits/pricing.ts");
const { buildCostOverrides, patchLitellmCostConfig } = await import(
  "../src/credits/litellm-config.ts"
);
const { parseStream } = await import("../src/credits/ingest.ts");
const { normalizeRedemptionCode, sha256Hex } = await import("../src/credits/service.ts");

/** 浮点除法会有 1e-9 级噪声；金额比较用相对误差。 */
function closeTo(actual, expected, epsilon = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= Math.abs(expected) * epsilon,
    `expected ${actual} ≈ ${expected}`,
  );
}

describe("credit pricing formulas", () => {
  test("1 credit = ¥0.1 and text markup 1.2 give 12 credits per ¥1/M tokens", () => {
    assert.equal(deriveCreditsPerMtok(1.0, 1.2, 0.1), 12);
    assert.equal(deriveCreditsPerMtok(4.0, 1.2, 0.1), 48);
    assert.equal(deriveCreditsPerMtok(2.1, 1.2, 0.1), 25.2);
    assert.equal(deriveCreditsPerMtok(8.4, 1.2, 0.1), 100.8);
    assert.equal(deriveCreditsPerMtok(4.2, 1.2, 0.1), 50.4);
    assert.equal(deriveCreditsPerMtok(16.8, 1.2, 0.1), 201.6);
  });

  test("invalid inputs never produce negative prices", () => {
    assert.equal(deriveCreditsPerMtok(0, 1.2, 0.1), 0);
    assert.equal(deriveCreditsPerMtok(-1, 1.2, 0.1), 0);
    assert.equal(deriveCreditsPerMtok(1, 0, 0.1), 0);
    assert.equal(deriveCreditsPerMtok(1, 1.2, 0), 0);
    assert.equal(costBasedCredits(-5, 1.2, 0.1), 0);
  });

  test("CNY per Mtok converts to USD per token at the fixed 0.139 rate", () => {
    // 现有 LiteLLM 配置里 M3.1-Flash 输入写 1.39e-7，与此公式一致。
    closeTo(cnyPerMtokToUsdPerToken(1.0, 0.139), 1.39e-7);
    closeTo(cnyPerMtokToUsdPerToken(4.0, 0.139), 5.56e-7);
    assert.equal(cnyPerMtokToUsdPerToken(0, 0.139), 0);
  });

  test("text price separates prompt and completion tokens", () => {
    const row = {
      model: "MiniMax-M3.1-Flash",
      kind: "text",
      costInputCnyPerMtok: 1,
      costOutputCnyPerMtok: 4,
      inputCreditsPerMtok: 12,
      outputCreditsPerMtok: 48,
      costImageCny: null,
      imageCredits: null,
      creditsOverridden: false,
    };
    assert.equal(textPriceCredits(row, { prompt: 1_000_000, completion: 0 }), 12);
    assert.equal(textPriceCredits(row, { prompt: 0, completion: 1_000_000 }), 48);
    assert.equal(textPriceCredits(row, { prompt: 1_000, completion: 500 }), 0.036);
    // 两段 token 都为 0 时按 total 走输入价兜底。
    assert.equal(textPriceCredits(row, { prompt: 0, completion: 0, total: 1_000_000 }), 12);
  });

  test("unknown or non-text models return null so ingest can fall back to cost", () => {
    assert.equal(textPriceCredits(null, { prompt: 10, completion: 10 }), null);
    assert.equal(
      textPriceCredits({ model: "gpt-image", kind: "image" }, { prompt: 10, completion: 10 }),
      null,
    );
  });

  test("model names normalize provider prefixes and image models match suffixes", () => {
    assert.equal(normalizeModelName("openai/MiniMax-M3.1-Flash"), "MiniMax-M3.1-Flash");
    assert.equal(normalizeModelName("MiniMax-M3.1-Flash"), "MiniMax-M3.1-Flash");
    assert.equal(normalizeModelName("  "), "");
    const images = ["gpt-image-2.6-sunburst"];
    assert.equal(isImageModel("gpt-image-2.6-sunburst", images), true);
    assert.equal(isImageModel("openai/gpt-image-2.6-sunburst", images), true);
    assert.equal(isImageModel("gpt-image-2.6-sunburst-backup", images), false);
  });

  test("money rounding is stable at numeric(18,6)", () => {
    assert.equal(round6(0.036000000000000004), 0.036);
    assert.equal(numeric6(0.036), "0.036000");
    assert.equal(numeric6(-0.0000004), "0.000000");
  });
});

describe("LiteLLM cost config dual-write patcher", () => {
  const YAML = `model_list:
  # 用户请求的 model_name
  - model_name: MiniMax-M3.1-Flash
    litellm_params:
      model: openai/MiniMax-M3.1-Flash
      api_base: http://upstream/v1
      input_cost_per_token: 0.000000139
      output_cost_per_token: 0.000000556
  - model_name: MiniMax-M3
    litellm_params:
      model: openai/MiniMax-M3
      input_cost_per_token: 0.0000002919
      output_cost_per_token: 0.0000011676
  - model_name: gpt-image-2.6-sunburst
    litellm_params:
      input_cost_per_token: 0.000005
      output_cost_per_token: 0.00003
    model_info:
      mode: image_generation
litellm_settings:
  drop_params: true
`;

  test("replaces only the target model's cost lines and keeps everything else", () => {
    const patched = patchLitellmCostConfig(
      YAML,
      new Map([["MiniMax-M3.1-Flash", { inputCostPerToken: 1.39e-7, outputCostPerToken: 8.34e-7 }]]),
    );
    assert.deepEqual(patched.changedModels, ["MiniMax-M3.1-Flash"]);
    assert.match(patched.text, /input_cost_per_token: 1\.39e-7/);
    assert.match(patched.text, /output_cost_per_token: 8\.34e-7/);
    // 未指定的模型与注释、model_info、顶层配置保持原样。
    assert.match(patched.text, /model_name: MiniMax-M3\n    litellm_params:\n      model: openai\/MiniMax-M3\n      input_cost_per_token: 0\.0000002919/);
    assert.match(patched.text, /# 用户请求的 model_name/);
    assert.match(patched.text, /model_info:\n      mode: image_generation/);
    assert.match(patched.text, /litellm_settings:\n  drop_params: true/);
    // 生图模型不应被文本覆盖误伤。
    assert.match(patched.text, /- model_name: gpt-image-2\.6-sunburst\n    litellm_params:\n      input_cost_per_token: 0\.000005/);
  });

  test("an unknown model changes nothing instead of appending a block", () => {
    const patched = patchLitellmCostConfig(
      YAML,
      new Map([["Not-In-Config", { inputCostPerToken: 1, outputCostPerToken: 1 }]]),
    );
    assert.deepEqual(patched.changedModels, []);
    assert.equal(patched.text, YAML);
  });

  test("cost overrides derive USD/token from CNY/Mtok and skip image rows", () => {
    const overrides = buildCostOverrides(
      [
        {
          model: "MiniMax-M3",
          kind: "text",
          costInputCnyPerMtok: 2.1,
          costOutputCnyPerMtok: 8.4,
          costImageCny: null,
          inputCreditsPerMtok: 25.2,
          outputCreditsPerMtok: 100.8,
          imageCredits: null,
          creditsOverridden: false,
          updatedAt: null,
          updatedBy: null,
        },
        {
          model: "gpt-image-2.6-sunburst",
          kind: "image",
          costInputCnyPerMtok: null,
          costOutputCnyPerMtok: null,
          costImageCny: 0.0589,
          inputCreditsPerMtok: null,
          outputCreditsPerMtok: null,
          imageCredits: 10,
          creditsOverridden: false,
          updatedAt: null,
          updatedBy: null,
        },
      ],
      { usdPerCny: 0.139 },
    );
    assert.equal(overrides.size, 1);
    const row = overrides.get("MiniMax-M3");
    assert.ok(row);
    closeTo(row.inputCostPerToken, 2.919e-7);
    closeTo(row.outputCostPerToken, 1.1676e-6);
  });
});

describe("image credit event stream parsing", () => {
  test("parses XRANGE entries and drops malformed counts", () => {
    const events = parseStream([
      ["1700000000000-0", ["hash", "abc123", "count", "2", "day", "2026-12-04", "model", "gpt-image-2.6-sunburst"]],
      ["1700000000001-0", ["hash", "def456", "count", "0", "day", "2026-12-04"]],
      ["1700000000002-0", ["hash", "ghi789", "count", "oops", "day", "2026-12-04"]],
      ["1700000000003-0", ["hash", "jkl012", "count", "1"]],
      "not-an-entry",
    ]);
    assert.equal(events.length, 2);
    assert.deepEqual(events[0], {
      streamId: "1700000000000-0",
      keyHash: "abc123",
      count: 2,
      day: "2026-12-04",
      model: "gpt-image-2.6-sunburst",
      idem: null,
    });
    assert.equal(events[1].keyHash, "jkl012");
    assert.equal(events[1].count, 1);
    assert.equal(events[1].day, "");
    assert.equal(events[1].model, null);
  });

  test("non-array replies are ignored", () => {
    assert.deepEqual(parseStream(null), []);
    assert.deepEqual(parseStream("ERR"), []);
    assert.deepEqual(parseStream([]), []);
  });
});

describe("image stream cursor", () => {
  test("first read uses -, later reads use an exclusive (cursor id", async () => {
    const { CreditIngest } = await import("../src/credits/ingest.ts");
    const commands = [];
    let cursor = null;
    const pool = {
      async query(sql) {
        if (/from credit_ingest_state/i.test(sql)) {
          return { rows: cursor ? [{ cursor }] : [] };
        }
        return { rows: [] };
      },
    };
    const redis = {
      async command(args) {
        commands.push(args);
        return [];
      },
    };
    const credits = {
      async pricingMap() { return new Map(); },
      async charge() { throw new Error("no attribution, must not charge"); },
    };
    const ingest = new CreditIngest({
      pool,
      litellmPool: { async query() { return { rows: [] }; } },
      redis,
      credits,
      config: { enabled: true, imageStreamKey: "yx:credits:image", imageModels: [] },
      logger: () => undefined,
    });

    await ingest.ingestImages();
    assert.equal(commands[0][2], "-", "首轮必须是合法的最小 id");

    cursor = "1700000000000-0";
    await ingest.ingestImages();
    // Redis 的开区间语法是 "(id"，没有右括号；写成 "(id)" 会被判非法。
    assert.equal(commands[1][2], "(1700000000000-0", "有游标时用开区间避免重复消费");
  });
});

describe("text spend ingest cursor", () => {
  test("queries strictly after the cursor (no frozen 1-hour rescan) and counts duplicates as skipped", async () => {
    const { CreditIngest } = await import("../src/credits/ingest.ts");
    let spendSql = "";
    const pool = {
      async query(sql) {
        if (/from instances/i.test(sql)) {
          return { rows: [{ user_id: "u1", gateway_key_id: "tok_1" }] };
        }
        if (/from user_key_hashes/i.test(sql)) return { rows: [] };
        if (/from credit_ingest_state/i.test(sql)) return { rows: [] };
        return { rows: [] };
      },
    };
    const litellmPool = {
      async query(sql) {
        spendSql = sql;
        return {
          rows: [{
            request_id: "req_dup",
            api_key: "tok_1",
            model: "openai/MiniMax-M3.1-Flash",
            spend: 0.001,
            prompt_tokens: 10,
            completion_tokens: 5,
            total_tokens: 15,
            startTime: "2026-12-04 10:00:00",
            cache_hit: null,
          }],
        };
      },
    };
    const credits = {
      async pricingMap() { return new Map(); },
      async settings() { return { textMarkup: 1.2, cnyPerCredit: 0.1 }; },
      async charge() {
        return { applied: false, duplicate: true, priceCredits: 0.01, freeUsed: 0, paidUsed: 0, uncovered: 0 };
      },
    };
    const ingest = new CreditIngest({
      pool,
      litellmPool,
      redis: null,
      credits,
      config: { enabled: true, imageStreamKey: "k", imageModels: [], usdPerCny: 0.139 },
      logger: () => undefined,
    });

    const result = await ingest.ingestText();
    assert.equal(result.processed, 0);
    assert.equal(result.skipped, 1);
    assert.doesNotMatch(spendSql, /interval '1 hour'/, "不能再把窗口锚在 cursor 前一小时");
    assert.match(spendSql, /"startTime" > \$2::timestamp/);
  });
});

describe("redemption codes", () => {
  test("normalization is case- and separator-insensitive", () => {
    assert.equal(
      normalizeRedemptionCode("  yxp-abcd_efgh ijkl-mnop "),
      "YXP-ABCD-EFGH-IJKL-MNOP",
    );
    assert.equal(normalizeRedemptionCode("YXP--ABCD"), "YXP-ABCD");
  });

  test("only the hash is stored; same code always hashes the same", () => {
    const a = sha256Hex(normalizeRedemptionCode("yxp-abcd-efgh-ijkl-mnop"));
    const b = sha256Hex(normalizeRedemptionCode(" YXP-ABCD-EFGH-IJKL-MNOP "));
    assert.equal(a, b);
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.notEqual(a, sha256Hex("YXP-ABCD-EFGH-IJKL-MNOQ"));
  });
});

test("image cursor retries a failed charge, keeps numeric stream order and requested model", async () => {
  const { CreditIngest } = await import("../src/credits/ingest.ts");
  let cursor, fail = true;
  const charges = [];
  const ingest = new CreditIngest({
    config: { enabled: true, imageStreamKey: "test", imageModels: [] },
    logger() {},
    pool: { async query(sql, params) {
      if (/from instances/i.test(sql)) return { rows: [{ user_id: "user", gateway_key_id: "hash" }] };
      if (/from credit_ingest_state/i.test(sql)) return { rows: [{ cursor }] };
      if (/insert into credit_ingest_state/i.test(sql)) cursor = params[1];
      return { rows: [] };
    } },
    redis: { async command(args) {
      assert.equal(args[2], cursor ? "(123-9" : "-");
      return (cursor ? [10,11] : [9,10,11]).map(n =>
        ["123-" + n, ["hash","hash","count","2","model","new-model"]]);
    } },
    credits: {
      async pricingMap() { return new Map([["default", { kind:"image", model:"default", imageCredits:10 }]]); },
      async charge(input) {
        if (fail && input.idempotencyKey === "image:123-10") { fail = false; throw new Error("retry"); }
        charges.push(input);
        return { applied: true };
      },
    },
  });
  assert.equal((await ingest.ingestImages()).images, 2);
  assert.equal(cursor, "123-9");
  assert.equal((await ingest.ingestImages()).images, 4);
  assert.equal(cursor, "123-11");
  assert.deepEqual(charges.map(c => c.idempotencyKey), ["image:123-9","image:123-10","image:123-11"]);
  assert.equal(charges[0].model, "new-model");
  assert.equal(charges[0].detail.pricingModel, "default");
});
