import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32,deflateSync } from 'node:zlib';
import { createGatewayFront } from '../src/app.ts';
import { RedisClient } from '../../image-quota/src/index.ts';

const redisUrl=process.env.YX_TEST_REDIS_URL;
const sha=x=>createHash('sha256').update(x).digest('hex');
const listen=s=>new Promise(resolve=>s.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+s.address().port)));
function png(){
  const ih=Buffer.alloc(13);ih.writeUInt32BE(640);ih.writeUInt32BE(360,4);ih[8]=8;ih[9]=2;
  const chunk=(name,value)=>{
    const label=Buffer.from(name),sum=Buffer.alloc(4),size=Buffer.alloc(4);
    size.writeUInt32BE(value.length);sum.writeUInt32BE(crc32(Buffer.concat([label,value])));
    return Buffer.concat([size,label,value,sum]);
  };
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ih),
    chunk('IDAT',deflateSync(Buffer.alloc((640*3+1)*360))),chunk('IEND',Buffer.alloc(0))]);
}

test('paid PPT recovers the same metered PNG after a dropped response and restart, even after key rotation', {skip:!redisUrl,timeout:12000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'paid-ppt-test-'));
  const suffix=randomUUID().replaceAll('-','');
  const pilot='u_'+suffix, original='sk-original-'+suffix, rotated='sk-rotated-'+suffix, rotatedAgain='sk-rotated-again-'+suffix, other='sk-other-'+suffix;
  const stream='yx:test:paid-ppt:'+suffix;
  const redis=new RedisClient({url:redisUrl});await redis.ping();
  let release;
  const hold=new Promise(r=>{release=r});
  let reached;
  const seen=new Promise(r=>{reached=r});
  let dispatched=0,bad=false,originalActive=true;
  const model='gpt-image-2.6-sunburst';
  const image=png().toString('base64');
  const upstream=createServer(async(req,res)=>{
    const q=new URL(req.url,'http://fixture.test');
    if(q.pathname==='/key/info'){
      assert.equal(req.headers.authorization,'Bearer test-master');
      const k=q.searchParams.get('key');
      const who=k===sha(rotated)||k===sha(rotatedAgain)||(k===sha(original)&&originalActive)?pilot:k===sha(other)?'u_other':null;
      if(!who){res.writeHead(404);res.end();return;}
      res.writeHead(200,{'content-type':'application/json'});
      res.end(JSON.stringify({info:{user_id:who,metadata:{yanxue_user_id:who}}}));return;
    }
    dispatched++;assert.equal(req.headers['x-yx-ppt-receipt'],undefined);
    for await(const _ of req){}
    reached();await hold;
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({data:[{b64_json:bad?'':image}]}));
  });
  const upstreamBase=await listen(upstream);
  const cfg={port:0,upstreamBase,masterKey:'test-master',textModels:[],imageModels:[model],
    pptMeterOnly:true,pptRecovery:{pilotUserId:pilot,root},usdPerCny:.139,perUserConcurrency:2,
    globalConcurrency:4,queueMaxWaitMs:500,queueCapacity:10,maxBodyBytes:1024*1024,
    quota:{dailyLimit:0,maxPerRequest:1,maxSettleBytes:1024*1024,redisUrl},
    creditEvents:{redisUrl,streamKey:stream}};
  let front=createGatewayFront(cfg,{logger:()=>{}}), base=await listen(front.server);
  t.after(async()=>{
    release();await front.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));
    const keys=await redis.command(['KEYS','yx:*']);
    const attempts=[sha(suffix),sha(suffix+'x')];
    const receiptKeys=attempts.map(a=>'yx:ppt-paid:receipt:'+sha(JSON.stringify(['yx-paid-ppt-v1',sha(pilot),a])));
    const mine=(keys??[]).filter(k=>k===stream||String(k).includes(sha(original))||String(k).includes(sha(rotated))||String(k).includes(sha(rotatedAgain))||
      k==='yx:ppt-paid:window:'+sha(pilot)||receiptKeys.includes(k));
    if(mine.length)await redis.command(['DEL',...mine]);
    await redis.close();await rm(root,{recursive:true,force:true});
  });
  const auth=k=>({authorization:'Bearer '+k});
  const status=k=>fetch(base+'/v1/showcase/paid-status',{headers:{...auth(k),'x-yx-ppt-receipt':'v1'}}).then(r=>r.json());
  const attempt=sha(suffix);
  const get=(k,a=attempt)=>fetch(base+'/v1/showcase/paid-result?key='+a,{headers:auth(k)});
  const send=(k,a=attempt,signal)=>{
    const form=new FormData();form.set('model',model);form.set('image',new Blob([png()],{type:'image/png'}),'slide.png');
    return fetch(base+'/v1/images/edits',{method:'POST',headers:{...auth(k),'x-yx-ppt-page':'v1','x-yx-ppt-receipt':'v1',
      'idempotency-key':a},body:form,signal});
  };
  assert.equal((await status(original)).paidResult,true);
  assert.deepEqual(await fetch(base+'/v1/showcase/paid-status',{headers:auth(original)}).then(r=>r.json()),{mode:'ppt-existing-credits-v1'});
  assert.equal((await status(other)).paidResult,undefined);
  assert.equal((await get(other)).status,404);
  assert.equal((await send(other)).status,403);
  assert.equal((await get(original)).status,202);
  const controller=new AbortController();
  const response=send(original,attempt,controller.signal).then(()=>null,e=>e);
  await seen;controller.abort();assert.equal((await response).name,'AbortError');
  assert.equal((await get(original)).status,202);
  release();
  let loaded;
  for(let i=0;i<75;i++){
    const q=await get(original);
    if(q.status===200){loaded=q;break;}
    await q.body?.cancel();await new Promise(r=>setTimeout(r,50));
  }
  assert.ok(loaded);
  assert.equal(loaded.headers.get('x-yx-ppt-metered'),'1');
  assert.equal((await loaded.json()).data[0].b64_json,image);
  assert.equal(await redis.command(['XLEN',stream]),1);

  await front.close();
  originalActive=false;
  front=createGatewayFront(cfg,{logger:()=>{}});base=await listen(front.server);
  assert.equal((await get(original)).status,404);
  const after=await get(rotated);
  assert.equal(after.status,200);
  assert.equal((await after.json()).data[0].b64_json,image);
  const duplicate=await send(rotated);
  assert.equal(duplicate.status,202);await duplicate.body?.cancel();
  assert.equal(dispatched,1);
  assert.equal(await redis.command(['XLEN',stream]),1);
  // Simulate a Redis crash having lost confirmation metadata while the disk marker survives.
  const receiptKey='yx:ppt-paid:receipt:'+sha(JSON.stringify(['yx-paid-ppt-v1',sha(pilot),attempt]));
  await redis.command(['DEL',receiptKey]);
  assert.equal((await get(rotatedAgain)).status,202);
  const diskFenced=await send(rotatedAgain);
  assert.equal(diskFenced.status,202);await diskFenced.body?.cancel();
  assert.equal(dispatched,1);
  assert.equal(await redis.command(['XLEN',stream]),1);
  bad=true;
  const badReply=await send(rotated,sha(suffix+'x'));
  assert.equal(badReply.status,502);await badReply.body?.cancel();
  assert.equal((await get(rotated,sha(suffix+'x'))).status,202);
  assert.equal(await redis.command(['XLEN',stream]),1);
});
