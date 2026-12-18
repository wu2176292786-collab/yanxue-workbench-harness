/**
 * 渲染并发闸（契约 D6）：单容器串行队列 + 并发上限（默认 2）。
 *
 * LibreOffice 内存吃紧（photo-deck 并发导出排队实测教训），手册渲染本身
 * 是低频操作（每项目每版本几次），所以用最简单的计数信号量：超过上限的
 * 请求排队等待，不直接拒绝。等待超时返回 503（调用方提示稍后重试）。
 */

export class QueueTimeoutError extends Error {
  constructor() {
    super("渲染排队超时，请稍后重试");
    this.name = "QueueTimeoutError";
  }
}

interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class RenderQueue {
  private readonly limit: number;
  private active = 0;
  private readonly waiters: Waiter[] = [];
  private readonly waitTimeoutMs: number;

  constructor(limit: number, waitTimeoutMs: number = 110_000) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error("并发上限必须是正整数");
    this.limit = limit;
    this.waitTimeoutMs = waitTimeoutMs;
  }

  get activeCount(): number {
    return this.active;
  }

  get waitingCount(): number {
    return this.waiters.length;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve: () => {
          clearTimeout(waiter.timer);
          resolve();
        },
        reject,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(new QueueTimeoutError());
        }, this.waitTimeoutMs),
      };
      waiter.timer.unref?.();
      this.waiters.push(waiter);
    });
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) {
      // 名额直接转交给下一个等待者，active 不变。
      next.resolve();
      return;
    }
    this.active -= 1;
  }
}
