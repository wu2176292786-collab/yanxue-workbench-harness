/**
 * Storage drivers. Generated artifacts are keyed `<taskId>/<filename>` under
 * the storage root — the same keys `/api/files/...` serves.
 *
 *  - LocalStorageDriver — writes to FILES_DIR (current behavior, dev + small deploys)
 *  - CosStorageDriver   — Tencent COS XML API, implemented with plain fetch +
 *    hand-rolled HMAC-SHA1 signing (no SDK dependency). Local disk copy is
 *    kept as well: print-render operates on local files, and the copy doubles
 *    as a fallback when COS is momentarily unreachable.
 *
 * In COS mode /api/files/* 302-redirects to a pre-signed URL (private buckets
 * stay private; browsers follow the redirect transparently).
 */
import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, existsSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { config, FILES_DIR, cosConfigured } from '../config.ts';

export interface StorageDriver {
  readonly id: string;
  /** Persist bytes under key; in COS mode also uploads to the bucket. */
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  /** API-relative URL the frontend uses to fetch the object. */
  url(key: string): string;
  /** Local-copy existence check (cheap, synchronous-safe). */
  exists(key: string): boolean;
  /** Absolute local path for key — print-render needs real files. Null when not on disk. */
  localPath(key: string): string | null;
  /** Remove local copy and best-effort remote object. */
  delete?(key: string): Promise<boolean>;
}

// ---------------------------------------------------------------- local

export class LocalStorageDriver implements StorageDriver {
  readonly id = 'local';

  async put(key: string, bytes: Buffer, _contentType: string): Promise<void> {
    const path = join(FILES_DIR, key);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, bytes);
  }

  url(key: string): string {
    return `/api/files/${key}`;
  }

  exists(key: string): boolean {
    return existsSync(join(FILES_DIR, key));
  }

  localPath(key: string): string {
    return join(FILES_DIR, key);
  }

  async delete(key: string): Promise<boolean> {
    const path = join(FILES_DIR, key);
    if (!existsSync(path)) return false;
    unlinkSync(path);
    return true;
  }
}

// ---------------------------------------------------------------- cos

function sha1hex(input: string): string {
  return createHash('sha1').update(input).digest('hex');
}

function hmacSha1Hex(key: string | Buffer, input: string): string {
  return createHmac('sha1', key).update(input).digest('hex');
}

/**
 * Tencent COS XML API authorization, per the documented signing scheme:
 *   HttpString  = method\nuri-pathname\nparams\nheaders\n
 *   StringToSign = sha1\nkeyTime\nsha1(HttpString)\n
 *   SignKey     = HMAC-SHA1(secretKey, keyTime)
 *   Signature   = HMAC-SHA1(SignKey, StringToSign)
 * Query params and header keys must be lowercase, sorted, values url-encoded.
 */
export function cosAuthorization(opts: {
  method: string;
  pathname: string;
  secretId: string;
  secretKey: string;
  params?: Record<string, string>;
  headers?: Record<string, string>;
  keyTime?: [number, number];
}): string {
  const [startTs, endTs] = opts.keyTime ?? [Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000) + 3600];
  const keyTime = `${startTs};${endTs}`;

  const formatPairs = (rec: Record<string, string>): { list: string; str: string } => {
    const keys = Object.keys(rec)
      .map((k) => k.toLowerCase())
      .sort();
    return {
      list: keys.join(';'),
      str: keys.map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(rec[k] ?? '')}`).join('&'),
    };
  };
  const params = formatPairs(opts.params ?? {});
  const headers = formatPairs(opts.headers ?? {});

  const httpString = `${opts.method.toLowerCase()}\n${opts.pathname}\n${params.str}\n${headers.str}\n`;
  const stringToSign = `sha1\n${keyTime}\n${sha1hex(httpString)}\n`;
  const signKey = hmacSha1Hex(opts.secretKey, keyTime);
  const signature = hmacSha1Hex(signKey, stringToSign);

  return (
    `q-sign-algorithm=sha1&q-ak=${encodeURIComponent(opts.secretId)}` +
    `&q-sign-time=${keyTime}&q-key-time=${keyTime}` +
    `&q-header-list=${headers.list}&q-url-param-list=${params.list}&q-signature=${signature}`
  );
}

export class CosStorageDriver implements StorageDriver {
  readonly id = 'cos';
  private readonly host: string;
  private readonly prefix: string;

  constructor() {
    this.host = `${config.cos.bucket}.cos.${config.cos.region}.myqcloud.com`;
    this.prefix = config.cos.prefix ?? '';
  }

  private objectKey(key: string): string {
    return `${this.prefix}${key}`;
  }

  async put(key: string, bytes: Buffer, contentType: string): Promise<void> {
    // Local copy first — print-render input files live on disk either way.
    const path = join(FILES_DIR, key);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, bytes);

    const objectKey = this.objectKey(key);
    const pathname = `/${objectKey.split('/').map(encodeURIComponent).join('/')}`;
    const authorization = cosAuthorization({
      method: 'put',
      pathname,
      secretId: config.cos.secretId!,
      secretKey: config.cos.secretKey!,
      headers: { host: this.host },
    });
    const resp = await fetch(`https://${this.host}${pathname}`, {
      method: 'PUT',
      headers: { authorization, host: this.host, 'content-type': contentType, 'content-length': String(bytes.length) },
      body: new Uint8Array(bytes),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      // Local copy survives — report honestly, do not pretend the upload landed.
      throw new Error(`COS PUT ${objectKey} failed: HTTP ${resp.status} ${text.slice(0, 200)}`);
    }
  }

  url(key: string): string {
    // Same API-relative path as local mode; the /api/files route decides
    // whether to stream locally or redirect to a signed COS URL.
    return `/api/files/${key}`;
  }

  exists(key: string): boolean {
    return existsSync(join(FILES_DIR, key));
  }

  localPath(key: string): string {
    return join(FILES_DIR, key);
  }

  async delete(key: string): Promise<boolean> {
    const path = join(FILES_DIR, key);
    let removedLocal = false;
    if (existsSync(path)) {
      unlinkSync(path);
      removedLocal = true;
    }
    try {
      const objectKey = this.objectKey(key);
      const pathname = `/${objectKey.split('/').map(encodeURIComponent).join('/')}`;
      const authorization = cosAuthorization({
        method: 'delete',
        pathname,
        secretId: config.cos.secretId!,
        secretKey: config.cos.secretKey!,
        headers: { host: this.host },
      });
      const resp = await fetch(`https://${this.host}${pathname}`, {
        method: 'DELETE',
        headers: { authorization, host: this.host },
      });
      if (!resp.ok && resp.status !== 404) {
        console.warn(`[storage] COS DELETE ${objectKey} failed: HTTP ${resp.status} (local copy removed=${removedLocal})`);
      }
    } catch (err) {
      console.warn(`[storage] COS DELETE for ${key} failed: ${(err as Error).message}`);
    }
    return removedLocal;
  }

  /** Pre-signed GET URL (1h) — used by the /api/files redirect in COS mode. */
  signedGetUrl(key: string): string {
    const objectKey = this.objectKey(key);
    const pathname = `/${objectKey.split('/').map(encodeURIComponent).join('/')}`;
    const authorization = cosAuthorization({
      method: 'get',
      pathname,
      secretId: config.cos.secretId!,
      secretKey: config.cos.secretKey!,
      headers: { host: this.host },
    });
    return `https://${this.host}${pathname}?sign=${encodeURIComponent(authorization)}`;
  }

  /** Signed HEAD probe — /api/files uses it to decide redirect vs local fallback. */
  async hasRemote(key: string): Promise<boolean> {
    const objectKey = this.objectKey(key);
    const pathname = `/${objectKey.split('/').map(encodeURIComponent).join('/')}`;
    const authorization = cosAuthorization({
      method: 'head',
      pathname,
      secretId: config.cos.secretId!,
      secretKey: config.cos.secretKey!,
      headers: { host: this.host },
    });
    const resp = await fetch(`https://${this.host}${pathname}`, {
      method: 'HEAD',
      headers: { authorization, host: this.host },
    });
    return resp.ok;
  }
}

/** Driver selection: COS only when fully configured, otherwise local. */
export function selectStorageDriver(): StorageDriver {
  if (cosConfigured()) return new CosStorageDriver();
  return new LocalStorageDriver();
}

export { cosConfigured };
