/**
 * 积分记账调度器（内嵌在 Spawner 进程里，不依赖宿主机 cron）。
 *
 * 每 60 秒（可配）做一轮：
 *   1. 为所有活跃用户补发当日免费额度（补满式，00:00 Asia/Shanghai 重置）；
 *   2. 增量拉取 LiteLLM SpendLogs 记账（文本按 token）；
 *   3. 消费 image-quota Redis Stream 记账（生图按张）；
 *   4. 每个自然日第一次运行时调用 LiteLLM /global/spend/reset（预算清零）；
 *   5. 每天对账一次（余额 == Σ流水；当日免费额度等式）。
 *
 * 任何一步失败都只记日志、不把进程带崩；下一轮重试。数据库迁移尚未执行时
 * 安静跳过（deploy.sh 会在容器起来后立即跑迁移）。
 */

import type { CreditsConfig } from "../config.ts";
import type { CreditsService } from "./service.ts";
import type { CreditIngest } from "./ingest.ts";
import { shanghaiDayKey } from "../../../image-quota/src/day.ts";

export interface CreditsSchedulerOptions {
  credits: CreditsService;
  ingest: CreditIngest;
  config: CreditsConfig;
  logger?: (line: string) => void;
  now?: () => Date;
}

export class CreditsScheduler {
  readonly #options: CreditsSchedulerOptions;
  readonly #logger: (line: string) => void;
  readonly #now: () => Date;
  #timer: NodeJS.Timeout | null = null;
  #running = false;
  #schemaReady = false;
  #schemaWarned = false;
  #lastReconcileDay: string | null = null;

  constructor(options: CreditsSchedulerOptions) {
    this.#options = options;
    this.#logger = options.logger ?? ((line) => console.log(line));
    this.#now = options.now ?? (() => new Date());
  }

  start(): void {
    if (!this.#options.config.enabled || this.#timer) return;
    const run = () => {
      void this.tick();
    };
    // 启动后稍等 2 秒，给迁移/连接一点余量，然后立即跑一轮。
    setTimeout(run, 2000).unref?.();
    this.#timer = setInterval(run, this.#options.config.syncIntervalMs);
    this.#timer.unref?.();
    this.#logger(`[credits] scheduler started interval=${this.#options.config.syncIntervalMs}ms`);
  }

  stop(): void {
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  async tick(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      if (!this.#schemaReady) {
        this.#schemaReady = await this.#checkSchema();
        if (!this.#schemaReady) return;
      }
      const granted = await this.#options.credits.grantDailyAll();
      if (granted > 0) this.#logger(`[credits] daily grants issued=${granted}`);

      const text = await this.#options.ingest.ingestText();
      if (text.processed > 0 || text.skipped > 0) {
        this.#logger(`[credits] text ingest processed=${text.processed} skipped=${text.skipped}`);
      }
      const images = await this.#options.ingest.ingestImages();
      if (images.events > 0 || images.skipped > 0) {
        this.#logger(`[credits] image ingest events=${images.events} images=${images.images} skipped=${images.skipped}`);
      }
      await this.#options.ingest.maybeResetDailyBudget();

      const day = shanghaiDayKey(this.#now());
      if (this.#lastReconcileDay !== day) {
        const mismatches = await this.#options.credits.reconcile();
        if (mismatches.length > 0) {
          this.#logger(`[credits] reconcile day=${day} mismatches=${mismatches.length}`);
        }
        this.#lastReconcileDay = day;
      }
    } catch (error) {
      const kind = error instanceof Error ? error.name : "unknown";
      const code = (error as { code?: string } | null)?.code;
      if (code === "42P01") {
        if (!this.#schemaWarned) {
          this.#logger("[credits] schema not ready (credits migration pending); will retry");
          this.#schemaWarned = true;
        }
        this.#schemaReady = false;
      } else {
        this.#logger(`[credits] tick failed kind=${kind}`);
      }
    } finally {
      this.#running = false;
    }
  }

  async #checkSchema(): Promise<boolean> {
    try {
      await this.#options.credits.settings();
      return true;
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === "42P01") {
        if (!this.#schemaWarned) {
          this.#logger("[credits] schema not ready (credits migration pending); will retry");
          this.#schemaWarned = true;
        }
        return false;
      }
      throw error;
    }
  }
}
