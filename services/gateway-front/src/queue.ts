/**
 * Per-user concurrency gate + fair queue (TASK-2.3).
 *
 * - At most `perUser` in-flight requests per virtual key.
 * - At most `global` in-flight requests total.
 * - Waiting requests are admitted round-robin across users, so a busy tenant
 *   cannot starve the others.
 * - Queue position is the caller's position within its own user queue (1 = next).
 * - Waiting longer than `maxWaitMs` yields queue_timeout with the last position.
 */

export interface Admission {
  release(): void;
  waitMs: number;
  queued: boolean;
}

export class QueueFullError extends Error {
  readonly position: number;
  constructor(position: number) {
    super("queue_full");
    this.name = "QueueFullError";
    this.position = position;
  }
}

export class QueueTimeoutError extends Error {
  readonly position: number;
  constructor(position: number) {
    super("queue_timeout");
    this.name = "QueueTimeoutError";
    this.position = position;
  }
}

interface Waiter {
  user: string;
  enqueuedAt: number;
  resolve: (admission: Admission) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface QueueOptions {
  perUser: number;
  global: number;
  maxWaitMs: number;
  capacity: number;
}

export class AdmissionQueue {
  readonly #opts: QueueOptions;
  readonly #activeByUser = new Map<string, number>();
  readonly #waiters: Waiter[] = [];
  #globalActive = 0;
  #cursor = 0;

  constructor(options: QueueOptions) {
    this.#opts = options;
  }

  get metrics(): { active: number; waiting: number } {
    return { active: this.#globalActive, waiting: this.#waiters.length };
  }

  #userActive(user: string): number {
    return this.#activeByUser.get(user) ?? 0;
  }

  #positionFor(user: string, exclude?: Waiter): number {
    let ahead = 0;
    for (const waiter of this.#waiters) {
      if (waiter !== exclude && waiter.user === user) ahead += 1;
    }
    return ahead + 1;
  }

  async acquire(user: string, signal?: AbortSignal): Promise<Admission> {
    if (signal?.aborted) throw new Error("aborted");

    if (
      this.#globalActive < this.#opts.global &&
      this.#userActive(user) < this.#opts.perUser
    ) {
      this.#take(user);
      return this.#admission(user, 0, false);
    }

    const position = this.#positionFor(user);
    if (this.#waiters.length >= this.#opts.capacity) {
      throw new QueueFullError(position);
    }

    return new Promise<Admission>((resolve, reject) => {
      const waiter: Waiter = {
        user,
        enqueuedAt: Date.now(),
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = this.#waiters.indexOf(waiter);
          const lastPosition = this.#positionFor(user, waiter);
          if (index >= 0) this.#waiters.splice(index, 1);
          signal?.removeEventListener("abort", onAbort);
          reject(new QueueTimeoutError(lastPosition));
        }, this.#opts.maxWaitMs),
      };
      const onAbort = () => {
        const index = this.#waiters.indexOf(waiter);
        if (index >= 0) this.#waiters.splice(index, 1);
        clearTimeout(waiter.timer);
        reject(new Error("aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#waiters.push(waiter);
    });
  }

  #take(user: string): void {
    this.#globalActive += 1;
    this.#activeByUser.set(user, this.#userActive(user) + 1);
  }

  #admission(user: string, waitMs: number, queued: boolean): Admission {
    let released = false;
    return {
      waitMs,
      queued,
      release: () => {
        if (released) return;
        released = true;
        this.#globalActive = Math.max(0, this.#globalActive - 1);
        const next = Math.max(0, this.#userActive(user) - 1);
        if (next === 0) this.#activeByUser.delete(user);
        else this.#activeByUser.set(user, next);
        this.#pump();
      },
    };
  }

  #pump(): void {
    while (this.#globalActive < this.#opts.global && this.#waiters.length > 0) {
      if (this.#cursor >= this.#waiters.length) this.#cursor = 0;
      let picked = -1;
      for (let offset = 0; offset < this.#waiters.length; offset += 1) {
        const index = (this.#cursor + offset) % this.#waiters.length;
        const waiter = this.#waiters[index]!;
        if (this.#userActive(waiter.user) < this.#opts.perUser) {
          picked = index;
          break;
        }
      }
      if (picked < 0) return;

      const [waiter] = this.#waiters.splice(picked, 1);
      if (!waiter) return;
      clearTimeout(waiter.timer);
      this.#cursor = picked % Math.max(1, this.#waiters.length);
      this.#take(waiter.user);
      waiter.resolve(this.#admission(waiter.user, Date.now() - waiter.enqueuedAt, true));
    }
  }
}
