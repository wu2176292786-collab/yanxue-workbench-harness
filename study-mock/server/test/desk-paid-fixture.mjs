import {localImageHost} from './desk-image-fixture.mjs';
import sharp from 'sharp';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {join} from 'node:path';
import {pilot} from './desk-pilot-fixture.mjs';
import {paidStep} from '../../../plugins/study-material-design/src/desk-worker.ts';

const text='MiniMax-M3.1-Flash',base='gpt-image-2.6-flare',edit='gpt-image-2.6-sunburst';
export const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const secret=()=>randomBytes(32).toString('hex');
export async function setup(t) {
  const records=[],billing=secret(),token=secret(),key=secret();
  const fixture={usage:{input:1000,output:50},image:(await sharp({create:{width:1024,height:1536,channels:3,background:'white'}}).png().toBuffer()).toString('base64'),price:10,balance:60,records,hold:false,fail:false,amount:null};
  const http=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=Buffer.concat(chunks).toString();
    function reply(data,status=200){res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data))}
    if(req.url==='/internal/desk-paid'){
      assert.equal(req.headers.authorization,'Bearer '+billing);
      const q=JSON.parse(body);
      if(!q.id)return reply({available:fixture.balance,rates:{[text]:[12,48],[base]:[fixture.price],[edit]:[10]}});
      fixture.checks=(fixture.checks??0)+1;
      if(fixture.hold)return reply({});
      return reply({...(q.model===text?fixture.usage:{}),receipt:'fixture-'+q.id,charge:fixture.amount??(q.model===text?0.0144:10)});
    }
    assert.equal(req.headers.authorization,'Bearer '+key);
    assert(!body.includes('阳光小学')&&!body.includes('学生名单'));
    assert(req.headers['idempotency-key']);
    records.push({url:req.url,id:req.headers['idempotency-key'],multipart:body.includes('name="image"; filename=')&&body.includes('image/png')});
    // 让浏览器用例能在已接单、尚未返回结果时关闭页面。
    if(fixture.responseGate)await fixture.responseGate;
    if(fixture.reject)return reply({error:{code:'budget_exhausted'}},422);
    if(fixture.fail)return reply({},502);
    if(req.url==='/v1/chat/completions')return reply({id:'test-'+randomUUID(),choices:[{message:{content:'城市里的课堂'}}]});
    reply({data:[{b64_json:fixture.image}]});
  });
  http.listen(0,'127.0.0.1');await once(http,'listening');t.after(()=>{http.closeAllConnections();http.close()});
  const gateway='http://127.0.0.1:'+http.address().port;
  Object.assign(process.env,{YX_DESK_DB:join(process.env.YX_DATA_DIR,randomUUID()+'.sqlite'),YX_DESK_PAID:'on',YX_DESK_SPEND_LIMIT:'21',
    YX_DESK_WORKER_TOKEN:token,YX_DESK_BILLING_TOKEN:billing,YX_DESK_BILLING_URL:gateway});
  const f=await pilot(t);
  const api=await f.app.listen({host:'127.0.0.1',port:0});
  const env={host:await localImageHost(gateway+'/v1',key),api,token,key,gateway,imageGateway:gateway+'/v1',tenant:()=>f.A.authorization.slice(7)};
  const step=()=>paidStep(env,new AbortController().signal);
  const read=async()=> (await f.get()).json();
  const work=async(command,payload,code=200)=>{
    const r=await f.post((await read()).revision,command,payload);
    assert.equal(r.statusCode,code,r.body.slice(0,220));return r.json();
  };
  const item=(await work('createItem',{materialId:'poster'})).state.items[0].id;
  await work('saveDraft',{itemId:item,version:0,design:{title:'海河',background:null}});
  const quote=async(mode,version=1)=> (await work('paidQuote',{item,version,mode,topic:'天津海河风景，暖色水彩'})).paid.history[0];
  const approve=q=>({id:q.id,version:q.version,cap:q.cap,item,model:q.model,consent:true,privacyChecked:true});
  const top=async()=> (await read()).paid.history[0];
  await step();
  return Object.assign(fixture,f,{env,step,read,work,quote,item,approve,top});
}
