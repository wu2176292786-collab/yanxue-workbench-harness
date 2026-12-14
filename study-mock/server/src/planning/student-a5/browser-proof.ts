import {createHash,createHmac,timingSafeEqual} from 'node:crypto';

/** Verify the upstream browser/session proof. Pure server-side; never put the signing key in an instance or client. */
export function verifyStudentA5BrowserProof(args:{
  secret:string; token:unknown; tenant:string; instance:string; project:string; body:unknown; now:number;
}) {
  const {secret,token,tenant,instance,project,body,now}=args;
  if(!/^[a-f0-9]{64,128}$/.test(secret) || typeof token!=='string' ||
    !/^\d{10}\.[A-Za-z0-9_-]{2,128}\.[a-f0-9]{64}$/.test(token) || !body || typeof body!=='object')return false;
  const [stamp, boundInstance, proof]=token.split('.');
  if(!stamp || !proof || boundInstance!==instance || Math.abs(Math.floor(now/1000)-Number(stamp))>75)return false;
  const bytes=Buffer.from(JSON.stringify(body));
  if(bytes.length>8192)return false;
  const digest=createHash('sha256').update(bytes).digest('hex');
  const expected=createHmac('sha256',secret).update(JSON.stringify(['a5-browser-v1',tenant,instance,project,stamp,digest])).digest('hex');
  return timingSafeEqual(Buffer.from(proof,'hex'),Buffer.from(expected,'hex'));
}
