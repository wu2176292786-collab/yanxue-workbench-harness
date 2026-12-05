/**
 * Chromium 会话执行器。
 *
 * 每个请求启动一个独立的 headless Chromium 实例，提取正文后立即关闭。
 * 这样没有跨请求的浏览器状态泄漏；并发上限与排队超时由本类控制，
 * 进程级 OOM 由 Docker mem_limit 兜底（容器重启后自动恢复）。
 *
 * 出网：Chromium 只配置了 web-proxy 的 CONNECT 代理；本容器没有默认路由，
 * 因此页面与子资源都无法绕过代理直连公网或内网。
 */
import { readFile, readdir, rm } from "node:fs/promises";
import puppeteer, { type Browser, type Page } from "puppeteer-core";

import type { BrowserConfig } from "./config.ts";

export interface BrowseOptions {
  timeoutMs?: number;
  waitMs?: number;
  maxChars?: number;
}

export interface BrowseResult {
  title: string;
  finalUrl: string;
  content: string;
  engine: "chromium";
  ms: number;
}

export class BrowserError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "BrowserError";
    this.status = status;
    this.code = code;
  }
}

export interface BrowserRunnerDeps {
  /** 测试注入：替换 puppeteer.launch。 */
  launch?: typeof puppeteer.launch;
  now?: () => number;
}

const MAX_TITLE_CHARS = 300;

/**
 * Chromium 的 renderer/zygote/crashpad 子进程不保证随 browser.close() 退出。
 * 每个会话有唯一的 --user-data-dir，按这个标记清理残留进程，避免多次请求后
 * 把容器 pids_limit 占满。只在 Linux（容器内）执行。
 */
async function killProcessesByMarker(marker: string): Promise<void> {
  if (!marker) return;
  let entries: string[];
  try {
    entries = await readdir("/proc");
  } catch {
    return;
  }
  const self = process.pid;
  await Promise.all(entries.map(async (entry) => {
    if (!/^\d+$/.test(entry)) return;
    const pid = Number(entry);
    if (pid === self) return;
    try {
      const cmdline = await readFile(`/proc/${pid}/cmdline`, "utf8");
      if (cmdline.includes(marker)) process.kill(pid, "SIGKILL");
    } catch {
      // 进程已退出或无权读取；忽略。
    }
  }));
}

function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class BrowserRunner {
  readonly #config: BrowserConfig;
  readonly #launch: typeof puppeteer.launch;
  readonly #now: () => number;
  #active = 0;
  readonly #waiters: Array<() => void> = [];

  constructor(config: BrowserConfig, deps: BrowserRunnerDeps = {}) {
    this.#config = config;
    this.#launch = deps.launch ?? puppeteer.launch;
    this.#now = deps.now ?? Date.now;
  }

  get active(): number {
    return this.#active;
  }

  get concurrency(): number {
    return this.#config.concurrency;
  }

  async #acquire(): Promise<void> {
    if (this.#active < this.#config.concurrency) {
      this.#active += 1;
      return;
    }
    if (this.#waiters.length >= this.#config.maxQueue) {
      throw new BrowserError(429, "browser_busy", "浏览器并发已满，请稍后再试");
    }
    await new Promise<void>((resolve, reject) => {
      const entry = (): void => {
        clearTimeout(timer);
        this.#active += 1;
        resolve();
      };
      const timer = setTimeout(() => {
        const index = this.#waiters.indexOf(entry);
        if (index >= 0) this.#waiters.splice(index, 1);
        reject(new BrowserError(429, "browser_busy", "浏览器排队超时，请稍后再试"));
      }, this.#config.queueWaitMs);
      timer.unref?.();
      this.#waiters.push(entry);
    });
  }

  #release(): void {
    if (this.#active > 0) this.#active -= 1;
    const next = this.#waiters.shift();
    if (next) next();
  }

  #launchArgs(): string[] {
    const args = [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-domain-reliability",
      "--disable-breakpad",
      "--disable-crash-reporter",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-sync",
      "--disable-features=OptimizationHints,OptimizationGuideModelDownloading,MediaRouter,Translate",
      "--metrics-recording-only",
      "--no-pings",
      "--mute-audio",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1280,800",
    ];
    if (this.#config.proxyUrl) {
      // 这里连的是容器内 127.0.0.1 的本地转发器（见 local-proxy.ts）：
      // headless Chromium 既不支持 CDP 代理认证，也不接受带凭据的
      // --proxy-server，所以由转发器补 Proxy-Authorization。
      args.push(`--proxy-server=${this.#config.proxyUrl}`);
      // 连 loopback 也走代理；本容器本来也没有直连路由，双保险。
      args.push("--proxy-bypass-list=<-loopback>");
    }
    return args;
  }

  async browse(url: string, options: BrowseOptions = {}): Promise<BrowseResult> {
    const startedAt = this.#now();
    const timeoutMs = options.timeoutMs ?? this.#config.timeoutMs;
    const waitMs = options.waitMs ?? this.#config.waitMs;
    const maxChars = options.maxChars ?? this.#config.maxTextChars;
    await this.#acquire();

    let browser: Browser | undefined;
    let page: Page | undefined;
    let userDataDir: string | undefined;
    // 兜底：即使 puppeteer 的协议调用卡死，也在超时后杀掉浏览器进程。
    const killer = setTimeout(() => {
      try {
        browser?.process()?.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, timeoutMs + 5_000);
    killer.unref?.();

    try {
      browser = await this.#launch({
        executablePath: this.#config.chromiumPath,
        headless: true,
        args: this.#launchArgs(),
        defaultViewport: { width: 1280, height: 800 },
        timeout: Math.min(timeoutMs, 15_000),
        protocolTimeout: timeoutMs + 5_000,
      });
      userDataDir = browser.process()?.spawnargs
        .find((arg) => arg.startsWith("--user-data-dir="))
        ?.slice("--user-data-dir=".length);
      page = await browser.newPage();
      page.setDefaultNavigationTimeout(timeoutMs);
      page.setDefaultTimeout(timeoutMs);

      await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      // networkidle2 很多站点永远不满足；best-effort 等 8 秒，然后取当前 DOM。
      await page
        .waitForNetworkIdle({ idleTime: 700, timeout: Math.min(8_000, timeoutMs) })
        .catch(() => undefined);
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 10_000)));
      }

      const data = await page.evaluate(() => {
        const body = document.body;
        const inner = body ? body.innerText : "";
        const fallback = body ? body.textContent : "";
        return {
          title: document.title || "",
          finalUrl: location.href,
          text: inner && inner.trim() ? inner : fallback || "",
        };
      });

      const content = normalizeText(data.text).slice(0, maxChars);
      if (!content) {
        throw new BrowserError(502, "empty_page", "页面没有可读正文");
      }
      return {
        title: data.title.slice(0, MAX_TITLE_CHARS),
        finalUrl: data.finalUrl,
        content,
        engine: "chromium",
        ms: Math.max(0, this.#now() - startedAt),
      };
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      const message = errorMessage(error);
      console.error(`[browser] 打开失败：${message}`);
      if (/timeout|timed out|navigation timeout/i.test(message)) {
        throw new BrowserError(504, "browser_timeout", "页面加载超时");
      }
      throw new BrowserError(502, "browser_error", "浏览器无法打开该页面");
    } finally {
      clearTimeout(killer);
      try {
        await page?.close();
      } catch {
        // ignore
      }
      try {
        await browser?.close();
      } catch {
        // ignore
      }
      try {
        browser?.process()?.kill("SIGKILL");
      } catch {
        // ignore
      }
      if (userDataDir) {
        await killProcessesByMarker(userDataDir);
        await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
      }
      this.#release();
    }
  }
}
