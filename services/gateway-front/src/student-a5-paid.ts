import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const A5_PRICE_MODEL = 'gpt-image-2.6-flare';
export const A5_GENERATE = '/v1/handbook-a5/paid-generate';
export const A5_RESULT = '/v1/handbook-a5/paid-result';
export const A5_STATUS = '/v1/handbook-a5/paid-status';
export const A5_SIZES = ['1024x1536','1536x1024'] as const;
const rejectionReasons = ['envelope','format','dimensions','staging'] as const;
export type A5Rejection = typeof rejectionReasons[number];
export const isA5Rejection = (r:unknown):r is A5Rejection => rejectionReasons.some(value=>value===r);

const hash = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex');
const hexadecimal = /^[0-9a-f]{64}$/;

export function parseA5ImageBody(body: Buffer) {
  if (!body.length || body.length > 8192) return null;
  try {
    const item = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        Object.keys(item).sort().join(',') !== 'model,n,prompt,response_format,size' ||
        item.model !== A5_PRICE_MODEL || item.n !== 1 || item.response_format !== 'b64_json' ||
        !A5_SIZES.some(x => x === item.size) || typeof item.prompt !== 'string' ||
        !item.prompt.trim() || item.prompt.length > 1600 || /[\u0000-\u001f\u007f]/u.test(item.prompt))
      return null;
    return {size:item.size as (typeof A5_SIZES)[number]};
  } catch { return null; }
}

export function a5DispatchMac(secret: string, key: string, attempt: string, stamp: string, body: Buffer) {
  return createHmac('sha256',secret).update(JSON.stringify(['student-a5-dispatch-v1',A5_GENERATE,
    hash(key),attempt,stamp,hash(body)])).digest('hex');
}

export function verifyA5Dispatch(input: {
  secret: string; stamp: string | null; signature: string | null; attempt: string; key: string;
  body: Buffer; now: number;
}) {
  if (!/^[a-f0-9]{64,128}$/.test(input.secret) || !hexadecimal.test(input.attempt) ||
      !input.stamp || !/^\d{10}$/.test(input.stamp) ||
      Math.abs(Math.floor(input.now/1000)-Number(input.stamp))>120 ||
      !input.signature || !hexadecimal.test(input.signature)) return false;
  const expected = a5DispatchMac(input.secret,input.key,input.attempt,input.stamp,input.body);
  return timingSafeEqual(Buffer.from(input.signature,'hex'),Buffer.from(expected,'hex'));
}
