import {createHash, randomUUID, timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import sharp from 'sharp';
import type {FastifyInstance, FastifyRequest} from 'fastify';
import {HttpError} from '../../errors.ts';
import {MATERIAL_BY_ID} from '../materials.ts';
import {assertAssets,assertEditable,current,getItem,sourceCurrent,items,visible} from './items.ts';
import {changesFor} from './factReview.ts';
import {conflict,type openDesk} from './store.ts';
import type {DeskContext} from './types.ts';

type Store=ReturnType<typeof openDesk>;
type Mode='text'|'base'|'edit';
type Status='quoted'|'queued'|'sent'|'checking'|'ready'|'unknown'|'cancelled';
const models={text:'MiniMax-M3.1-Flash',base:'gpt-image-2.6-flare',edit:'gpt-image-2.6-sunburst'};
const rates={text:[12,48],base:[10],edit:[10]};
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
type Task={id:string; project:string; item:string; version:number; mode:Mode; model:string; size:string;
  cap:number; status:Status; prompt:string; fingerprint:string; created:number; sent?:number;
  receipt?:string; actual?:number; reason?:string; result?:string; source?:string};
type Snapshot={ctx:DeskContext; file:(id:string,version:string)=>string;revision:number};
type Price={available:number;rates:Record<string,number[]>};
type Reply={charge?:number;receipt?:string};
const deny=(message:string):never=>{throw new HttpError(409,'desk_paid_unavailable',message)};
const pending=['queued','sent','checking','unknown'];
const ttl=10*60_000;
function calculate(s:Pick<Snapshot,'ctx'>,id:string,version:number,mode:Mode,topic:string) {
  const {ctx}=s;
  const item=getItem(ctx,id,version);
  assertEditable(item);
  if (!sourceCurrent(ctx,item)||!version||changesFor(ctx,item).length) deny('请先保存稿件并核对项目变化');
  const design=current(item).design;
  assertAssets(ctx,design);
  const size=MATERIAL_BY_ID.get(item.materialId)?.sizes[item.sizeIndex];
  if(!size || !Object.hasOwn(models,mode) || typeof topic!=='string' || !topic.trim() || topic.length>100 ||
      /[\x00-\x1f@]|\d{7}|https?:|身份证|姓名|名单|手机号|家庭住址/.test(topic)) {
    throw new HttpError(400,'desk_topic','请填写不含个人资料的简短设计要求，最多 100 字');
  }
  const ref=mode==='edit'?design.background:null;
  if(mode==='edit'&&!ref)deny('改图需要此版本的已授权底图');
  const landscape=size.w>size.h;
  const spec=mode==='text'?'一条文字建议':landscape?'1536x1024':'1024x1536';
  const prompt=(mode==='text'?'为研学活动写一条简短的中文宣传文案。只输出标题和一句副标题，不虚构学校、日期、价格或人数。':
    (ref?'在提供的底图基础上调整，保留主体与构图。':'绘制研学活动印刷品的无字插画底图。')+
    (item.materialId==='banner'?'只画适合放在长条幅两端的装饰小景，留白，非整幅成品。':'主体避开标题区，保留排版留白。')+
    '不画文字、二维码、商标或真实人物。')+'设计要求：'+topic.trim();
  const fingerprint=digest(JSON.stringify([ctx.project.projectId,ctx.access.actorId,id,version,design,ctx.brief.fields,mode,spec,prompt,models[mode],rates[mode]]));
  return {id,version,mode,model:models[mode],size:spec,prompt,fingerprint,cap:mode==='text'?1:10,source:ref?.id};
}

export function paidPilot(app:FastifyInstance,store:Store,allowed:(r:FastifyRequest)=>boolean,
  load:(project:string)=>Promise<Snapshot>,pilot:boolean) {
  const env=process.env,worker=env.YX_DESK_WORKER_TOKEN??'',token=env.YX_DESK_BILLING_TOKEN??'';
  const base=env.YX_DESK_BILLING_URL??'',limit=Number(env.YX_DESK_SPEND_LIMIT);
  if(!pilot||env.YX_DESK_PAID!=='on'||!/^https?:\/\/[\w.-]+(:\d+)?$/.test(base)||
    ![worker,token].every(k=>/^[a-f0-9]{64}$/.test(k))||worker===token||
    !Number.isSafeInteger(limit)||limit<=0||limit>500)return;
  const db=store.paidDb();
  db.exec(`CREATE TABLE IF NOT EXISTS desk_paid (
    id TEXT PRIMARY KEY,project TEXT NOT NULL,task TEXT NOT NULL,topic TEXT NOT NULL,
    receipt TEXT UNIQUE,ref TEXT,output BLOB) STRICT`);
  const list=(project?:string)=> (project?db.prepare('SELECT task FROM desk_paid WHERE project=? ORDER BY rowid DESC').all(project):
    db.prepare('SELECT task FROM desk_paid ORDER BY rowid DESC').all()).map(r=>JSON.parse(String(r.task)) as Task);
  function get(id:string) {
    const r=db.prepare('SELECT task,topic FROM desk_paid WHERE id=?').get(id);
    if(!r)throw new HttpError(404,'unknown_job','未找到这项任务');
    return {task:JSON.parse(String(r.task)) as Task,topic:String(r.topic)};
  }
  function save(t:Task) {
    db.prepare('UPDATE desk_paid SET task=?,receipt=? WHERE id=?').run(JSON.stringify(t),t.receipt??null,t.id);
  }
  function available() {
    return Math.max(0,limit-list().reduce((s,t)=>s+(pending.includes(t.status)?t.cap:t.actual??0),0));
  }
  async function billing<T>(request:object):Promise<T> {
    const r=await fetch(base+'/internal/desk-paid',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify(request),signal:AbortSignal.timeout(4500),redirect:'error'});
    if(!r.ok)throw Error('billing');
    return await r.json() as T;
  }
  async function price(mode:Mode) {
    const v=await billing<Price>({}).catch(()=>null);
    if(!v||!Number.isFinite(v.available)||JSON.stringify(v.rates?.[models[mode]])!==JSON.stringify(rates[mode])) {
      return deny('暂时不能核实单价或模型已调价，未提交生成');
    }
    if(v.available<(mode==='text'?1:10))deny('可用积分不足，未提交生成');
  }
  function active(t:Task,s:Pick<Snapshot,'ctx'>) {
    try{return t.project===s.ctx.project.projectId && Date.now()-t.created<ttl &&
      calculate(s,t.item,t.version,t.mode,get(t.id).topic).fingerprint===t.fingerprint}catch{return false}
  }
  let heartbeat=0;
  function view(s:Pick<Snapshot,'ctx'>) {
    const history=list(s.ctx.project.projectId).map(t=>{
      const item=items(s.ctx.state).find(i=>i.id===t.item);
      const v=item?.versions.find(v=>v.version===t.version);
      if(!v||v.blocked||!visible(s.ctx.assets,v.design))return null;
      const {fingerprint,receipt,project,source,...row}=t;
      return {...row,label:'#'+String(item!.number).padStart(3,'0')+' '+item!.name,stale:item?.removedAt!=null||current(item!).version!==t.version||item?.status!=='editing'
        ||!sourceCurrent(s.ctx,item!)||changesFor(s.ctx,item!).length>0,
        expired:t.status==='quoted'&&!active(t,s)};
    }).filter(Boolean);
    return {online:Date.now()-heartbeat<30000,remaining:available(),history};
  }
  async function action(s:Snapshot,cmd:string,payload:Record<string,unknown>) {
    const project=s.ctx.project.projectId;
    if(s.ctx.access.role!=='owner')deny('仅限本项目负责人');
    if(cmd==='paidQuote') {
      const q=calculate(s,String(payload.item),Number(payload.version),String(payload.mode) as Mode,payload.topic as string);
      await price(q.mode);
      store.transaction(()=>{
        if(s.revision!==store.load(project).revision)conflict();
        if(list().some(t=>pending.includes(t.status)))deny('请先核实上一笔任务');
        if(available()<q.cap)deny('本次试用剩余额度不足');
        for(const t of list(project))if(t.status==='quoted'){t.status='cancelled';save(t)}
        const t:Task={...q,id:randomUUID(),project,item:q.id,status:'quoted',created:Date.now()};
        db.prepare('INSERT INTO desk_paid(id,project,task,topic) VALUES(?,?,?,?)').run(t.id,project,JSON.stringify(t),String(payload.topic));
      });
      return;
    }
    const id=String(payload.id),{task}=get(id);
    if(task.project!==project)deny('此报价不属于当前项目');
    if(cmd==='paidCancel'){
      if(!['quoted','queued'].includes(task.status))deny('已派单，不能取消，请核对结果');
      task.status='cancelled';save(task);return;
    }
    if(cmd!=='paidConfirm'||payload.cap!==task.cap||payload.model!==task.model||payload.version!==task.version||
       payload.item!==task.item||payload.consent!==true)deny('请逐项确认版本、发送内容与费用上限');
    if(task.status==='cancelled')deny('此报价已取消，请重新核价');
    if(task.status!=='quoted')return;
    try{await price(task.mode)}
    catch(err){
      const latest=get(id).task;
      if(latest.status==='quoted'){
        latest.status='cancelled';latest.reason='报价无法核实，须重新报价';save(latest);
      }
      throw err;
    }
    store.transaction(()=>{
      const t=get(id).task;
      if(t.status!=='quoted')return;
      if(s.revision!==store.load(project).revision)conflict();
      if(!active(t,s)||available()<t.cap||Date.now()-heartbeat>=30000||list().some(j=>pending.includes(j.status)))deny('报价、余额或连接已变化，请核实后再提交');
      t.status='queued';save(t);
    });
  }
  function auth(req:FastifyRequest){
    const value=Buffer.from(String(req.headers['x-desk-worker']??''));
    if(!allowed(req)||value.length!==64||!timingSafeEqual(value,Buffer.from(worker)))throw new HttpError(404,'not_found','未开放');
  }
  const route='/api/studio/desk-worker';
  app.post(route+'/claim',async(req,reply)=>{
    auth(req);reply.header('Cache-Control','no-store');heartbeat=Date.now();
    const t=list().find(t=>t.status==='queued');
    if(!t)return {};
    let s:Snapshot,reference:string|undefined;
    try {
      await price(t.mode);
      s=await load(t.project);
      if(!active(t,s))throw Error('expired');
      if(t.source){
        const a=s.ctx.assets.find(a=>a.id===t.source)!;
        const original=await readFile(s.file(a.id,a.version));
        const data=await sharp(original,{limitInputPixels:33554432}).rotate().resize(2048,2048,{fit:'inside',withoutEnlargement:true}).png().toBuffer();
        if(data.length>15*1024*1024)throw Error('size');
        reference=data.toString('base64');
        const latest=await load(t.project);
        if(latest.revision!==s.revision||!active(t,latest))throw Error('changed');
      }
    }catch{
      if(get(t.id).task.status==='queued'){t.status='cancelled';t.reason='价格、授权、稿件或素材已变化，未发出请求';save(t)}
      return {};
    }
    return store.transaction(()=>{
      if(get(t.id).task.status!=='queued')return {};
      if(store.load(t.project).revision!==s.revision||!active(t,s)){t.status='cancelled';save(t);return {}}
      t.status='sent';t.sent=Date.now();save(t);
      return {id:t.id,mode:t.mode,model:t.model,prompt:t.prompt,size:t.size,reference};
    });
  });
  app.post(route+'/result',{bodyLimit:24*1024*1024},async(req)=>{
    auth(req);
    const input=req.body as {id:string; data?:string;ref?:string};
    const {task:t}=get(input.id);
    if(t.status!=='sent')return {accepted:false};
    let data:Buffer|undefined;
    try {
      if(!input.data)throw Error('empty');
      if(t.mode==='text'){
        if(!/^[\w.-]{8,150}$/.test(input.ref??'')||input.data.length>4096)throw Error('text');
        data=Buffer.from(input.data);
      }else{
        data=await sharp(Buffer.from(input.data,'base64'),{limitInputPixels:33554432}).rotate().png().toBuffer();
      }
    }catch{data=undefined}
    return store.transaction(()=>{
      if(get(t.id).task.status!=='sent')return {accepted:false};
      if(!data){
        t.status='unknown';t.reason='没有取得可验证的结果，请先核账，禁止重发';save(t);
      }else{
        t.status='checking';
        db.prepare('UPDATE desk_paid SET output=?,ref=? WHERE id=?').run(data,t.mode==='text'?input.ref!:null,t.id);
        save(t);
      }
      return {accepted:true};
    });
  });
  async function check(){
    const t=list().find(t=>t.status==='checking'||t.status==='sent'||t.status==='queued');
    if(!t)return;
    if(t.status==='queued'){
      if(Date.now()-t.created>ttl){t.status='cancelled';t.reason='报价过期，未派单';save(t)}
      return;
    }
    if(t.status==='checking'){
      const ref=db.prepare('SELECT ref FROM desk_paid WHERE id=?').get(t.id)?.ref;
      const cost=await billing<Reply>({id:t.id,model:t.model,sent:t.sent,ref}).catch(()=>null);
      if(get(t.id).task.status!=='checking')return;
      if(cost?.receipt){
        if(typeof cost.charge!=='number'||!Number.isFinite(cost.charge)||cost.charge<=0||cost.charge>t.cap||
          (t.mode!=='text'&&cost.charge!==t.cap)||db.prepare('SELECT 1 FROM desk_paid WHERE receipt=?').get(cost.receipt)){
          t.status='unknown';t.reason='费用不符或回执重复，请人工核账';save(t);return;
        }
        t.status='ready';t.receipt=cost.receipt;t.actual=cost.charge;t.result=randomUUID();save(t);return;
      }
    }
    if(Date.now()-(t.sent??t.created)>ttl){t.status='unknown';t.reason='回执超时，请人工核账，不会重试';save(t)}
  }
  let running:Promise<void>|undefined;
  const timer=setInterval(()=>{
    if(!running)running=check().catch(()=>{app.log.warn('设计台账单暂未核实')}).finally(()=>{running=undefined});
  },3000);
  timer.unref();
  app.addHook('preClose',async()=>{clearInterval(timer);await running});
  function result(project:string,id:string,s:Snapshot) {
    const t=view(s).history.find(t=>t&&t.result===id&&t.status==='ready');
    if(t&&s.ctx.project.projectId===project){
      const bytes=db.prepare('SELECT output FROM desk_paid WHERE project=? AND id=?').get(project,t.id)?.output;
      if(bytes instanceof Uint8Array)return {type:t.mode==='text'?'text/plain; charset=utf-8':'image/png',bytes:Buffer.from(bytes)};
    }
  }
  return {action,view,result};
}
