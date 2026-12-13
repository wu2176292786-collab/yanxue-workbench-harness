import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash, randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {crc32, deflateSync} from 'node:zlib';
import {createGatewayFront} from '../src/app.ts';
import {loadFrontConfig} from '../src/config.ts';
import {A5_GENERATE,A5_RESULT,A5_STATUS,A5_PRICE_MODEL,a5DispatchMac,verifyA5Dispatch,parseA5ImageBody} from '../src/student-a5-paid.ts';
import {RedisClient} from '../../image-quota/src/index.ts';

const secret = '1'.repeat(64);
const imageBody = o=>Buffer.from(JSON.stringify({model:A5_PRICE_MODEL,n:1,size:'1024x1536',
  prompt:'无字湿地自然插画',response_format:'b64_json',...o}));
const sha = s=>createHash('sha256').update(s).digest('hex');
const redisUrl=process.env.YX_TEST_REDIS_URL;
const listen=s=>new Promise(resolve=>s.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+s.address().port)));
const close=s=>new Promise(resolve=>{s.closeAllConnections();s.close(resolve)});
function png(w,h){
  const ih=Buffer.alloc(13);ih.writeUInt32BE(w);ih.writeUInt32BE(h,4);ih[8]=8;ih[9]=2;
  const chunk=(name,value)=>{
    const label=Buffer.from(name),sum=Buffer.alloc(4),size=Buffer.alloc(4);
    size.writeUInt32BE(value.length);sum.writeUInt32BE(crc32(Buffer.concat([label,value])));
    return Buffer.concat([size,label,value,sum]);
  };
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ih),
    chunk('IDAT',deflateSync(Buffer.alloc((w*3+1)*h))),chunk('IEND',Buffer.alloc(0))]);
}
test('student A5 dispatch is exact-body, account, attempt and time bound; no all-site default',()=>{
  const body=imageBody(), now=Date.now(), stamp=String(Math.floor(now/1000)), key='sk-fixture-long-identifier', attempt=sha('one');
  const p={secret,stamp,attempt,key,body,now,signature:a5DispatchMac(secret,key,attempt,stamp,body)};
  assert.equal(verifyA5Dispatch(p),true);
  assert.equal(verifyA5Dispatch({...p,key:'sk-fixture-different-key'}),false);
  assert.equal(verifyA5Dispatch({...p,attempt:sha('two')}),false);
  assert.equal(verifyA5Dispatch({...p,body:imageBody({size:'1536x1024'})}),false);
  assert.equal(verifyA5Dispatch({...p,now:now+121_000}),false);
  for(const tweak of [{n:2},{size:'1536x864'},{response_format:'url'},{model:'gpt-image-2.6-sunburst'},{image:'unexpected'},{prompt:'abc\nfoo'}])
    assert.equal(parseA5ImageBody(imageBody(tweak)),null);
  assert.equal(loadFrontConfig({}).studentA5Recovery,undefined);
  assert.throws(()=>loadFrontConfig({YX_STUDENT_A5_PILOT_USER_ID:'pilot'}),/Paid student A5/);
});

test('one paid portrait survives dropped response and key rotation; an invalid landscape never emits an event', {skip:!redisUrl,timeout:12000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'paid-a5-test-'));
  const seed=randomUUID().replaceAll('-','');
  const pilot='u_'+seed, original='sk-original-'+seed, rotated='sk-rotated-'+seed, other='sk-other-'+seed;
  const stream='yx:test:paid-a5:'+seed;
  const redis=new RedisClient({url:redisUrl});await redis.ping();
  const portrait=png(768,1152).toString('base64');
  let release, reached, calls=0, originalActive=true;
  const hold=new Promise(r=>release=r), seen=new Promise(r=>reached=r);
  const upstream=createServer(async(req,res)=>{
    const u=new URL(req.url,'http://fixture.test');
    if(u.pathname==='/key/info'){
      const key=u.searchParams.get('key');
      const owner=key===sha(rotated)||(key===sha(original)&&originalActive)?pilot:key===sha(other)?'another_user':null;
      res.writeHead(owner?200:404,{'content-type':'application/json'});
      res.end(JSON.stringify({info:{user_id:owner,metadata:{yanxue_user_id:owner}}}));return;
    }
    assert.equal(u.pathname,'/v1/images/generations');
    assert.equal(req.headers['x-yx-a5-dispatch'],undefined);
    assert.equal(req.headers['x-yx-a5-time'],undefined);
    for await (const _ of req) {}
    calls++;reached();await hold;
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:[{b64_json:portrait}]}));
  });
  const upstreamBase=await listen(upstream);
  const cfg={port:0,upstreamBase,masterKey:'test-master',textModels:[],imageModels:[A5_PRICE_MODEL],pptMeterOnly:true,
    studentA5Recovery:{pilotUserId:pilot,root,secret},usdPerCny:.139,perUserConcurrency:2,globalConcurrency:4,
    queueMaxWaitMs:500,queueCapacity:10,maxBodyBytes:1024*1024,
    quota:{dailyLimit:0,maxPerRequest:1,maxSettleBytes:1024*1024,redisUrl},creditEvents:{redisUrl,streamKey:stream}};
  let front=createGatewayFront(cfg,{logger:()=>{}}), base=await listen(front.server);
  t.after(async()=>{release();await front.close();await close(upstream);await redis.close();await rm(root,{recursive:true,force:true})});
  const attempt=sha(seed);
  const auth=k=>({authorization:'Bearer '+k});
  const get=(k,a=attempt)=>fetch(base+A5_RESULT+'?key='+a,{headers:auth(k)});
  const send=(key,a=attempt,body=imageBody(),signal,sign=true)=>{
    const stamp=String(Math.floor(Date.now()/1000));
    return fetch(base+A5_GENERATE,{method:'POST',body,signal,headers:{...auth(key),'content-type':'application/json',
      'idempotency-key':a,'x-yx-a5-time':stamp,...(sign?{'x-yx-a5-dispatch':a5DispatchMac(secret,key,a,stamp,body)}:{})}});
  };
  assert.equal((await fetch(base+A5_STATUS,{headers:auth(original)})).status,200);
  assert.equal((await get(other)).status,404);
  assert.equal((await send(other)).status,403);
  assert.equal((await send(original,attempt,imageBody(),undefined,false)).status,403);
  assert.equal(calls,0);
  const abort=new AbortController();
  const request=send(original,attempt,imageBody(),abort.signal).catch(e=>e);
  await seen;abort.abort();assert.equal((await request).name,'AbortError');
  assert.equal((await get(original)).status,202);
  release();
  let result;
  for(let i=0;i<80;i++){
    const p=await get(original);
    if(p.status===200){result=p;break}
    await p.body?.cancel();await new Promise(r=>setTimeout(r,40));
  }
  assert.ok(result);
  assert.equal(result.headers.get('x-yx-a5-metered'),'1');
  assert.equal((await result.json()).data[0].b64_json,portrait);
  assert.equal(await redis.command(['XLEN',stream]),1);
  await front.close();originalActive=false;
  front=createGatewayFront(cfg,{logger:()=>{}});base=await listen(front.server);
  assert.equal((await get(original)).status,404);
  assert.equal((await get(rotated)).status,200);
  assert.equal((await send(rotated)).status,202);
  assert.equal(calls,1);
  const badAttempt=sha(seed+'-bad');
  assert.equal((await send(rotated,badAttempt,imageBody({size:'1536x1024'}))).status,502);
  assert.equal((await get(rotated,badAttempt)).status,202);
  assert.equal(await redis.command(['XLEN',stream]),1);
});
