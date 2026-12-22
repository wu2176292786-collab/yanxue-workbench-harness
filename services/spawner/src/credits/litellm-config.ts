/**
 * 定价双写：积分库 → LiteLLM 成本配置（YAML）。
 *
 * LiteLLM 的模型成本只能在 config.yaml 的 litellm_params 里覆盖；配置来自
 * 文件时，其管理 API 明确拒绝更新（实测 `/model/{id}/update` 返回
 * "Model updates only supported for DB-stored models"）。所以双写的第二步是：
 * 用行级补丁改写云上 `litellm-config.yaml` 的 input/output_cost_per_token，
 * 保留注释与其它配置不动；写入成功只代表「磁盘已同步」，要真正生效还需
 * 重建/重启 LiteLLM 容器——那一步由管理员在页面上再次点击确认（会短暂中断）。
 *
 * 双写天然不是原子的：积分库先提交，文件后写。任何一步失败都会在
 * credit_settings.litellm_sync_status 里留下状态，管理台显著提示，
 * 不允许静默地把两边的价格当成一致。
 */

import { copyFile, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { request as httpRequest } from "node:http";
import { cnyPerMtokToUsdPerToken } from "./pricing.ts";
import type { CreditPricingView, CreditSettingsView, PricingSync, PricingSyncResult } from "./service.ts";

export interface CostOverride {
  inputCostPerToken: number;
  outputCostPerToken: number;
}

/** 从定价行生成 LiteLLM 成本覆盖；仅文本模型有 token 成本。 */
export function buildCostOverrides(
  rows: CreditPricingView[],
  settings: Pick<CreditSettingsView, "usdPerCny">,
): Map<string, CostOverride> {
  const overrides = new Map<string, CostOverride>();
  for (const row of rows) {
    if (row.kind !== "text") continue;
    const input = row.costInputCnyPerMtok ?? 0;
    const output = row.costOutputCnyPerMtok ?? 0;
    if (input <= 0 && output <= 0) continue;
    overrides.set(row.model, {
      inputCostPerToken: cnyPerMtokToUsdPerToken(input, settings.usdPerCny),
      outputCostPerToken: cnyPerMtokToUsdPerToken(output, settings.usdPerCny),
    });
  }
  return overrides;
}

function formatCost(value: number): string {
  // YAML 数字允许科学计数法；与现有配置（1.39e-7）保持同一种写法便于 diff。
  return String(value);
}

/**
 * 行级补丁：只在当前 model_name 的 litellm_params 段里替换成本行。
 * 找不到对应模型或成本行时不新增（避免把配置写乱），返回未变更。
 */
export function patchLitellmCostConfig(
  yaml: string,
  overrides: Map<string, CostOverride>,
): { text: string; changedModels: string[] } {
  const lines = yaml.split("\n");
  let currentModel: string | null = null;
  let inParams = false;
  let currentChanged = false;
  const changed: string[] = [];

  const flush = (): void => {
    if (currentModel && currentChanged && !changed.includes(currentModel)) {
      changed.push(currentModel);
    }
    currentChanged = false;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const modelMatch = /^\s*-\s*model_name:\s*(\S+)\s*$/.exec(line);
    if (modelMatch) {
      flush();
      currentModel = modelMatch[1]!;
      inParams = false;
      continue;
    }
    if (/^\s*litellm_params:\s*$/.test(line)) {
      inParams = true;
      continue;
    }
    if (/^\s*model_info:\s*$/.test(line)) {
      inParams = false;
      continue;
    }
    // 顶层键（顶格、非列表项）意味着上一个 model 块结束。
    if (!/^\s/.test(line) && line.trim() !== "") {
      inParams = false;
      continue;
    }
    if (!currentModel || !inParams) continue;
    const override = overrides.get(currentModel);
    if (!override) continue;

    const inputMatch = /^(\s*input_cost_per_token:\s*).*$/.exec(line);
    if (inputMatch) {
      lines[index] = `${inputMatch[1]}${formatCost(override.inputCostPerToken)}`;
      currentChanged = true;
      continue;
    }
    const outputMatch = /^(\s*output_cost_per_token:\s*).*$/.exec(line);
    if (outputMatch) {
      lines[index] = `${outputMatch[1]}${formatCost(override.outputCostPerToken)}`;
      currentChanged = true;
    }
  }
  flush();
  return { text: lines.join("\n"), changedModels: changed };
}

export interface LitellmPricingSyncOptions {
  /** 云上 LiteLLM 配置绝对路径；空串 = 未配置。 */
  configPath: string;
  /** 允许重启的容器名；空串 = 不提供自动应用。 */
  containerName: string;
  /** 健康检查基址（重启后轮询 /health/liveliness）。 */
  adminUrl: string;
  dockerSocketPath?: string;
  /**
   * docker-api-proxy 基址（http://host:port，工作包 2-2）。非空时重启经
   * 代理的 TCP 通道而不是 unix socket——spawner 生产形态不再挂 docker.sock。
   */
  dockerProxyUrl?: string;
  logger?: (line: string) => void;
  /** 测试用：替换文件写入/容器重启。 */
  writeFileImpl?: (path: string, text: string) => Promise<void>;
  restartImpl?: () => Promise<{ ok: boolean; detail: string }>;
}

export class LitellmConfigPricingSync implements PricingSync {
  readonly #options: LitellmPricingSyncOptions;
  readonly #logger: (line: string) => void;

  constructor(options: LitellmPricingSyncOptions) {
    this.#options = options;
    this.#logger = options.logger ?? ((line) => console.log(line));
  }

  configured(): boolean {
    return Boolean(this.#options.configPath && this.#options.containerName);
  }

  async sync(input: {
    settings: CreditSettingsView;
    rows: CreditPricingView[];
  }): Promise<PricingSyncResult> {
    const path = this.#options.configPath;
    if (!path) {
      return { status: "not_configured", detail: "未配置 YX_LITELLM_CONFIG_PATH，仅更新积分库。", changedModels: [] };
    }
    const overrides = buildCostOverrides(input.rows, input.settings);
    if (overrides.size === 0) {
      return { status: "written", detail: "没有文本成本需要同步。", changedModels: [] };
    }
    try {
      const yaml = await readFile(path, "utf8");
      const patched = patchLitellmCostConfig(yaml, overrides);
      if (patched.changedModels.length === 0) {
        return {
          status: "failed",
          detail: `配置里找不到可替换的模型成本行（${[...overrides.keys()].join(", ")}）。`,
          changedModels: [],
        };
      }
      if (this.#options.writeFileImpl) {
        await this.#options.writeFileImpl(path, patched.text);
      } else {
        // 备份 + 临时文件 rename，避免写一半留下坏配置。
        const backup = join(dirname(path), `${new Date().toISOString().replace(/[:.]/g, "-")}.litellm-config.bak.yaml`);
        await copyFile(path, backup);
        const temp = `${path}.tmp-${process.pid}`;
        await writeFile(temp, patched.text, { encoding: "utf8", mode: 0o644 });
        await rename(temp, path);
      }
      return {
        status: "written",
        detail: `已写入 ${path}；需重启 LiteLLM 容器后生效。变更模型：${patched.changedModels.join(", ")}`,
        changedModels: patched.changedModels,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#logger(`[credits] litellm config sync failed kind=${error instanceof Error ? error.name : "unknown"}`);
      return { status: "failed", detail: `写入 LiteLLM 配置失败：${message.slice(0, 200)}`, changedModels: [] };
    }
  }

  async restart(): Promise<{ ok: boolean; detail: string }> {
    if (!this.#options.containerName) {
      return { ok: false, detail: "未配置 YX_LITELLM_CONTAINER。" };
    }
    if (this.#options.restartImpl) return this.#options.restartImpl();
    try {
      if (this.#options.dockerProxyUrl) {
        await dockerRestartViaProxy(this.#options.containerName, this.#options.dockerProxyUrl);
      } else {
        await dockerRestart(this.#options.containerName, this.#options.dockerSocketPath ?? "/var/run/docker.sock");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, detail: `重启容器失败：${message.slice(0, 200)}` };
    }
    const healthy = await waitForHealth(`${this.#options.adminUrl}/health/liveliness`, 45_000);
    return healthy
      ? { ok: true, detail: "网关已重启并通过健康检查。" }
      : { ok: false, detail: "容器已发出重启，但 45 秒内未通过健康检查，请人工确认。" };
  }
}

function dockerRestart(container: string, socketPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath,
        path: `/containers/${encodeURIComponent(container)}/restart?t=10`,
        method: "POST",
        timeout: 30_000,
      },
      (res) => {
        res.resume();
        res.on("end", () => {
          if (res.statusCode === 204 || res.statusCode === 200) resolve();
          else reject(new Error(`docker API HTTP ${res.statusCode ?? 0}`));
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("docker API timeout")));
    req.on("error", reject);
    req.end();
  });
}

/**
 * 经 docker-api-proxy 的重启通道（工作包 2-2）：与 dockerRestart 同一语义，
 * 只是走内网 TCP 代理。代理侧只放行服务端固定配置的 LiteLLM 容器名。
 */
export function dockerRestartViaProxy(container: string, proxyBase: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const url = new URL(`${proxyBase}/containers/${encodeURIComponent(container)}/restart?t=10`);
    const req = httpRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: "POST",
        timeout: 30_000,
      },
      (res) => {
        res.resume();
        res.on("end", () => {
          if (res.statusCode === 204 || res.statusCode === 200) resolve();
          else reject(new Error(`docker proxy API HTTP ${res.statusCode ?? 0}`));
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("docker proxy API timeout")));
    req.on("error", reject);
    req.end();
  });
}

async function waitForHealth(url: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return true;
    } catch {
      // 容器重启期间连接拒绝是预期现象。
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return false;
}
