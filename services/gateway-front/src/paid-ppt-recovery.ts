import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir, stat, statfs, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { RedisClient } from '../../image-quota/src/index.ts';
import { isA5Rejection, type A5Rejection } from './student-a5-paid.ts';
import { verifyShowcasePng } from './showcase-receipts.ts';

const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const days = 7;
const maxPng = 8 * 1024 * 1024;
export const paidPptKey = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const CLAIM = `
if redis.call('EXISTS',KEYS[1])==1 then return 0 end
local used=tonumber(redis.call('GET',KEYS[2]) or '0')
if not used or used>=tonumber(ARGV[2]) then return -1 end
if used==0 then redis.call('SET',KEYS[2],1,'EX',ARGV[1])
else redis.call('INCR',KEYS[2]) end
redis.call('SET',KEYS[1],'pending','EX',ARGV[1])
return 1`;
type Config = { upstreamBase: string; masterKey: string; pilotUserId: string; root: string; minFreeBytes?: number; namespace?: "ppt" | "student-a5" };

export function createPaidPptRecovery(config: Config, redis: RedisClient, fetcher = fetch) {
  const namespace = config.namespace ?? "ppt";
  const maxClaims = namespace === "student-a5" ? 18 : 48;
  const scope = hash(config.pilotUserId);
  const receiptId = (attempt: string) => hash(JSON.stringify(['yx-paid-'+namespace+'-v1', scope, attempt]));
  const redisKey = (attempt: string) => 'yx:'+namespace+'-paid:receipt:' + receiptId(attempt);
  const path = (attempt: string) => join(config.root, receiptId(attempt)+'.png');
  async function syncDirectory() {
    const dir=await open(config.root,constants.O_RDONLY|constants.O_DIRECTORY);
    try { await dir.sync(); } finally { await dir.close(); }
  }
  // The backing data is scoped by a trusted Spawner user ID, not a browser-supplied
  // identity or the rotating virtual key hash. Fail closed on deleted/missing keys.
  async function authorize(key: string | null): Promise<boolean> {
    if (!key || key === config.masterKey || !/^sk-[A-Za-z0-9_-]{16,512}$/.test(key)) return false;
    try {
      const r = await fetcher(config.upstreamBase+'/key/info?key='+hash(key), {
        headers:{ authorization:'Bearer '+config.masterKey }, redirect:'error', signal:AbortSignal.timeout(1500),
      });
      if (!r.ok) return false;
      const info = ((await r.json()) as {info?:{user_id?:unknown;metadata?:{yanxue_user_id?:unknown}}}|null)?.info;
      return info?.user_id === config.pilotUserId && info?.metadata?.yanxue_user_id === config.pilotUserId;
    } catch { return false; }
  }
  let lastCleanup = 0;
  async function claim(attempt: string) {
    if (config.minFreeBytes) {
      const disk=await statfs(config.root,{bigint:true});
      // Protect the shared instance root even if all pages hit the size ceiling.
      if (disk.bavail*disk.bsize<BigInt(config.minFreeBytes)) return false;
    }
    // Closing or rolling the gateway doesn't reopen a previously dispatched attempt.
    // 48 new attempts per rolling 7-day window caps the single-account pilot.
    if (Date.now()-lastCleanup>3_600_000) {
      lastCleanup=Date.now();
      for (const entry of await readdir(config.root,{withFileTypes:true})) {
        if (!entry.isFile() || !/^[a-f0-9]{64}\.(?:png|claim)$/.test(entry.name)) continue;
        const file=join(config.root,entry.name);
        try {if ((await stat(file)).mtimeMs<Date.now()-(days+1)*86_400_000) await unlink(file);}
        catch(e) {if ((e as NodeJS.ErrnoException).code!=='ENOENT') throw e;}
      }
    }
    if (await redis.command(['EVAL',CLAIM,2,redisKey(attempt),'yx:'+namespace+'-paid:window:'+scope,days*86_400,maxClaims])!==1) return false;
    // Redis may lose un-snapshotted state after a crash. The exclusive, synced
    // disk marker separately preserves the no-dispatch-twice decision.
    try {
      const marker=await open(join(config.root,receiptId(attempt)+'.claim'),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL,0o600);
      try { await marker.sync(); } finally { await marker.close(); }
      await syncDirectory();
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code==='EEXIST') return false;
      throw e;
    }
  }
  async function stage(attempt: string, input: Uint8Array) {
    const bytes=verifyShowcasePng(input,namespace);
    const target=await open(path(attempt),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL,0o600);
    try { await target.writeFile(bytes); await target.sync(); } finally { await target.close(); }
    await syncDirectory();
    return { key:redisKey(attempt), digest:hash(bytes) };
  }
  async function get(attempt: string): Promise<Buffer|null> {
    const sha=await redis.command(['GET',redisKey(attempt)]);
    if (!paidPptKey(sha)) return null;
    const file=await open(path(attempt),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const size=await file.stat();
      if (!size.isFile() || size.size>maxPng) throw Error('PPT result not usable');
      const bytes=verifyShowcasePng(await file.readFile(),namespace);
      if (hash(bytes)!==sha) throw Error('PPT result changed');
      return bytes;
    } finally { await file.close(); }
  }
  // Only the A5 gateway can close a *pending* claim as rejected, before
  // attempting settlement. Settlement also requires 'pending', so neither
  // path can overwrite the other. Keep both the TTL and the disk tombstone.
  async function rejectA5(attempt:string, reason:A5Rejection) {
    if (namespace!=='student-a5' || !isA5Rejection(reason)) return false;
    const reject = `
      if redis.call('GET',KEYS[1])~='pending' then return 0 end
      redis.call('SET',KEYS[1],ARGV[1],'KEEPTTL')
      return 1`;
    return await redis.command(['EVAL',reject,1,redisKey(attempt),'rejected:'+reason])===1;
  }
  async function a5Rejection(attempt:string) {
    if (namespace!=='student-a5') return null;
    const marker=await redis.command(['GET',redisKey(attempt)]);
    if (typeof marker!=='string' || !marker.startsWith('rejected:')) return null;
    const reason=marker.slice('rejected:'.length);
    return isA5Rejection(reason) ? reason : null;
  }
  return {authorize,claim,stage,get,rejectA5,a5Rejection};
}
