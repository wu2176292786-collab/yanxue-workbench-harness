/** Wire shapes for LiteLLM key management, narrowed to what the spawner uses. */

export interface IssuedKey {
  /** Plaintext virtual key. Returned once; the caller injects it into the
   *  instance environment and must persist only `keyId` (contract §2). */
  key: string;
  /** Opaque key id (LiteLLM's hashed token) — safe to store. */
  keyId: string;
  alias: string;
  userId: string;
  usdPerCny: number;
  rpmLimit: number;
  tpmLimit: number;
  maxConcurrent: number;
  models: string[];
}

export interface KeyInfo {
  keyId: string | null;
  alias: string | null;
  userId: string | null;
  spendUsd: number | null;
  maxBudgetUsd: number | null;
  rpmLimit: number | null;
  tpmLimit: number | null;
  models: string[];
  blocked: boolean;
  modelScope: "pilot-text" | "ordinary" | "unknown";
}

export interface GatewayErrorDetails {
  scope?: string;
  limit?: number;
  used?: number;
  remaining?: number;
  reset_at?: string;
  retry_after_seconds?: number;
  queue_position?: number;
}

/** Structured error, contract §6.1. `code` is the §6.2 enum when known. */
export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly details: GatewayErrorDetails;
  readonly retryAfterSeconds: number | null;

  constructor(input: {
    message: string;
    status: number;
    code: string;
    requestId?: string | null;
    details?: GatewayErrorDetails;
    retryAfterSeconds?: number | null;
  }) {
    super(input.message);
    this.name = "GatewayError";
    this.status = input.status;
    this.code = input.code;
    this.requestId = input.requestId ?? null;
    this.details = input.details ?? {};
    this.retryAfterSeconds = input.retryAfterSeconds ?? null;
  }
}

export class GatewayConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayConfigError";
  }
}
