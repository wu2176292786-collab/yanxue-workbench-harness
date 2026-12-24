import {createHmac,timingSafeEqual} from 'node:crypto';

/**
 * Verify the upstream browser/session proof. Pure server-side; never put the signing key in an instance or client.
 *
 * digest 必须是请求体原始字节的 sha256（解析时由 rememberBody 按原始字节记下）。
 * Spawner 签发证明时就是对原始字节做的 digest；这里绝不能用 JSON.stringify 重新
 * 序列化已解析的 body——语义相同但格式不同的 JSON（紧凑 vs 带缩进）字节不同，
 * 重新序列化会让合法请求验证失败，也让「绑定原始请求体」的契约名不副实。
 */
export function verifyStudentA5BrowserProof(args:{
  secret:string; token:unknown; tenant:string; instance:string; project:string; digest:string|undefined; now:number;
}) {
  const {secret,token,tenant,instance,project,digest,now}=args;
  if(!/^[a-f0-9]{64,128}$/.test(secret) || typeof token!=='string' ||
    !/^\d{10}\.[A-Za-z0-9_-]{2,128}\.[a-f0-9]{64}$/.test(token) ||
    typeof digest!=='string' || !/^[a-f0-9]{64}$/.test(digest))return false;
  const [stamp, boundInstance, proof]=token.split('.');
  if(!stamp || !proof || boundInstance!==instance || Math.abs(Math.floor(now/1000)-Number(stamp))>75)return false;
  const expected=createHmac('sha256',secret).update(JSON.stringify(['a5-browser-v1',tenant,instance,project,stamp,digest])).digest('hex');
  return proof.length===expected.length && timingSafeEqual(Buffer.from(proof,'hex'),Buffer.from(expected,'hex'));
}
