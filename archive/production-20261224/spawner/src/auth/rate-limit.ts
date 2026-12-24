/**
 * 登录失败限流（TASK-3.2）。
 *
 * 两个维度同时计数：
 * - 账号：5 次失败 / 15 分钟 → 锁到窗口滑出（暴力破解直接撞墙）；
 * - IP：30 次失败 / 15 分钟 → 拦住同一来源的广撒网（多个账号各试几次）。
 *
 * 这是进程内滑动窗口，Spawner 是单进程服务；网关层（Caddy）还会做 IP 限流。
 * 重启会清空计数，这一限制如实写进安全自评，不假装是持久化风控。
 * 内存上设置 key 上限并顺手清理过期桶，避免被大量伪造用户名打爆。
 */

export interface RateLimitDecision {
  allowed: boolean;
  scope?: "ip" | "account";
  retryAfterSeconds?: number;
}

export interface LoginRateLimiterOptions {
  ipMaxFailures: number;
  ipWindowMs: number;
  accountMaxFailures: number;
  accountWindowMs: number;
  /** 测试注入时钟。 */
  now?: () => number;
  /** 防护性上限，默认 10_000 个 key。 */
  maxKeys?: number;
}

interface Bucket {
  timestamps: number[];
}

export class LoginRateLimiter {
  private readonly ipBuckets = new Map<string, Bucket>();
  private readonly accountBuckets = new Map<string, Bucket>();
  private readonly options: Required<LoginRateLimiterOptions>;

  constructor(options: LoginRateLimiterOptions) {
    this.options = {
      now: () => Date.now(),
      maxKeys: 10_000,
      ...options,
    };
  }

  /** 是否允许本次尝试；不修改计数。 */
  check(input: { ip: string; username: string }): RateLimitDecision {
    const now = this.options.now();
    const accountKey = this.accountKey(input.username);
    const ipDecision = this.evaluate(this.ipBuckets, input.ip, this.options.ipMaxFailures, this.options.ipWindowMs, now);
    if (!ipDecision.allowed) return { allowed: false, scope: "ip", retryAfterSeconds: ipDecision.retryAfterSeconds };
    const accountDecision = this.evaluate(
      this.accountBuckets,
      accountKey,
      this.options.accountMaxFailures,
      this.options.accountWindowMs,
      now,
    );
    if (!accountDecision.allowed) {
      return { allowed: false, scope: "account", retryAfterSeconds: accountDecision.retryAfterSeconds };
    }
    return { allowed: true };
  }

  /**
   * 记录一次失败。
   * `countAccount=false` 用于「用户名不存在」：只累加 IP 维度，
   * 避免攻击者用伪造用户名把真实用户锁死（账号锁定的 DoS 面）。
   */
  recordFailure(input: { ip: string; username: string }, options: { countAccount?: boolean } = {}): void {
    const now = this.options.now();
    this.push(this.ipBuckets, input.ip, now, this.options.ipWindowMs);
    if (options.countAccount !== false) {
      this.push(this.accountBuckets, this.accountKey(input.username), now, this.options.accountWindowMs);
    }
  }

  /** 登录成功后清掉该账号的失败计数（IP 计数保留，防止换账号绕过 IP 维度）。 */
  clearAccount(username: string): void {
    this.accountBuckets.delete(this.accountKey(username));
  }

  /** 测试/运维用：当前窗口内该账号的失败次数。 */
  accountFailureCount(username: string): number {
    return this.prune(this.accountBuckets.get(this.accountKey(username)), this.options.now(), this.options.accountWindowMs).length;
  }

  private accountKey(username: string): string {
    return username.trim().toLowerCase();
  }

  private evaluate(
    buckets: Map<string, Bucket>,
    key: string,
    max: number,
    windowMs: number,
    now: number,
  ): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const bucket = buckets.get(key);
    const timestamps = this.prune(bucket, now, windowMs);
    if (timestamps.length < max) return { allowed: true };
    const oldest = timestamps[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  private push(buckets: Map<string, Bucket>, key: string, now: number, windowMs: number): void {
    if (buckets.size >= this.options.maxKeys && !buckets.has(key)) {
      this.evictOne(buckets, now, windowMs);
    }
    const bucket = buckets.get(key) ?? { timestamps: [] };
    bucket.timestamps = this.prune(bucket, now, windowMs);
    bucket.timestamps.push(now);
    buckets.set(key, bucket);
  }

  private evictOne(buckets: Map<string, Bucket>, now: number, windowMs: number): void {
    for (const [key, bucket] of buckets) {
      const live = this.prune(bucket, now, windowMs);
      if (live.length === 0) buckets.delete(key);
      if (buckets.size < this.options.maxKeys) return;
    }
    // 仍然满：删最早插入的一个，保证内存有界。
    const first = buckets.keys().next();
    if (!first.done) buckets.delete(first.value);
  }

  private prune(bucket: Bucket | undefined, now: number, windowMs: number): number[] {
    if (!bucket) return [];
    const cutoff = now - windowMs;
    const live = bucket.timestamps.filter((ts) => ts > cutoff);
    bucket.timestamps = live;
    return live;
  }
}
