import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash, randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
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

test('paid A5 keeps precise refusal receipts without duplicate dispatch, charging invalid results or leaking payloads', {skip:!redisUrl,timeout:12000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'paid-a5-test-'));
  const seed=randomUUID().replaceAll('-','');
  const pilot='u_'+seed, original='sk-original-'+seed, rotated='sk-rotated-'+seed, other='sk-other-'+seed;
  const stream='yx:test:paid-a5:'+seed;
  const redis=new RedisClient({url:redisUrl});await redis.ping();
  const portrait=png(768,1152).toString('base64');
  let release, reached, calls=0, originalActive=true;
  let output={data:[{b64_json:portrait}]},status=200;
  const events=[];let lostClaim=null;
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
    if(lostClaim)await redis.command(['SET',lostClaim,'unexpected','XX','KEEPTTL']);
    res.writeHead(status,{'content-type':'application/json','x-yx-a5-metered':'0','x-yx-a5-rejected':'staging'});
    res.end(JSON.stringify(output));
  });
  const upstreamBase=await listen(upstream);
  const cfg={port:0,upstreamBase,masterKey:'test-master',textModels:[],imageModels:[A5_PRICE_MODEL],pptMeterOnly:true,
    studentA5Recovery:{pilotUserId:pilot,root,secret},usdPerCny:.139,perUserConcurrency:2,globalConcurrency:4,
    queueMaxWaitMs:500,queueCapacity:10,maxBodyBytes:1024*1024,
    quota:{dailyLimit:0,maxPerRequest:1,maxSettleBytes:1024*1024,redisUrl},creditEvents:{redisUrl,streamKey:stream}};
  let front=createGatewayFront(cfg,{logger:line=>events.push(line)}), base=await listen(front.server);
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
  front=createGatewayFront(cfg,{logger:line=>events.push(line)});base=await listen(front.server);
  assert.equal((await get(original)).status,404);
  assert.equal((await get(rotated)).status,200);
  assert.equal((await send(rotated)).status,202);
  assert.equal(calls,1);
  const identify=a=>sha(JSON.stringify(['yx-paid-student-a5-v1',sha(pilot),a]));
  const landscape=png(1152,768).toString('base64');
  const corrupt=Buffer.from(portrait,'base64');corrupt[32]^=1;
  const invalid=[
    ['envelope',{url:'https://fixture.invalid/private-url'}],
    ['format',{b64_json:'data:image/png;base64,'+portrait}],
    ['format',{b64_json:corrupt.toString('base64')}],
    ['dimensions',{b64_json:png(740,740).toString('base64')}],
    ['dimensions',{b64_json:landscape}],
    ['staging',{b64_json:portrait}],
  ];
  for(const [reason,entry] of invalid){
    const previous=calls, a=sha(seed+reason+calls);
    if(reason==='staging')await writeFile(join(root,identify(a)+'.png'),'collision',{flag:'wx'});
    output={data:[entry],note:'private-upstream-field'};
    const post=await send(rotated,a);
    for(const response of [post,await get(rotated,a),await get(rotated,a)]) {
      assert.equal(response.status,502);
      assert.equal(response.headers.get('x-yx-a5-rejected'),reason);
      assert.equal(response.headers.get('x-yx-a5-metered'),'0');
      assert.doesNotMatch(await response.text(),/private-url|private-upstream|iVBOR|无字湿地/);
    }
    assert.equal(await redis.command(['GET','yx:student-a5-paid:receipt:'+identify(a)]),'rejected:'+reason);
    assert.ok(await redis.command(['TTL','yx:student-a5-paid:receipt:'+identify(a)])>0);
    assert.equal((await get(other,a)).status,404);
    assert.equal((await send(rotated,a)).status,429);
    assert.equal(calls,previous+1);
    assert.equal(await redis.command(['XLEN',stream]),1);
  }
  // A provider-side 502, even if it includes misleading headers, remains
  // indeterminate. So does a settle failure after the image was staged.
  status=502;
  const uncertain=sha(seed+'unknown');
  const error=await send(rotated,uncertain);
  assert.equal(error.status,502);
  assert.equal(error.headers.get('x-yx-a5-rejected'),null);
  assert.equal(error.headers.get('x-yx-a5-metered'),null);
  assert.equal((await get(rotated,uncertain)).status,202);
  status=200;
  output={data:[{b64_json:landscape}]};
  const lostAttempt=sha(seed+'lost');
  lostClaim='yx:student-a5-paid:receipt:'+identify(lostAttempt);
  const failed=await send(rotated,lostAttempt,imageBody({size:'1536x1024'}));
  lostClaim=null;
  assert.equal(failed.status,502);
  assert.equal(failed.headers.get('x-yx-a5-rejected'),null);
  assert.equal(failed.headers.get('x-yx-a5-metered'),null);
  assert.equal((await get(rotated,lostAttempt)).status,202);
  assert.equal(await redis.command(['XLEN',stream]),1);
  const goodAttempt=sha(seed+'landscape');
  const good=await send(rotated,goodAttempt,imageBody({size:'1536x1024'}));
  assert.equal(good.status,200);
  assert.equal(good.headers.get('x-yx-a5-metered'),'1');
  assert.equal(good.headers.get('x-yx-a5-rejected'),null);
  assert.equal((await (await get(rotated,goodAttempt)).json()).data[0].b64_json,landscape);
  assert.equal(await redis.command(['XLEN',stream]),2);
  assert.doesNotMatch(events.join(' '),/private-url|private-upstream|iVBOR|无字湿地/);
  for(const [reason] of invalid)assert.match(events.join(' '),new RegExp('a5_invalid_'+reason));
  const {createPaidPptRecovery}=await import('../src/paid-ppt-recovery.ts');
  const recovery=createPaidPptRecovery({pilotUserId:pilot,root,namespace:'student-a5'},redis);
  assert.equal(await recovery.rejectA5(goodAttempt,'staging'),false);
  assert.equal(await recovery.rejectA5(sha('missing'),'format'),false);
  assert.equal(await recovery.rejectA5(uncertain,'non-standard'),false);
  assert.equal((await get(rotated,goodAttempt)).status,200);
});
