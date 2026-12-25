import {permitsLettering,pictureKeys,pictureLabels,wordsFrom,validWords,type PictureText} from './pictureText.ts';
import {textRisks} from './privacy.ts';
import {approveItem,consumeItem,type Batch,type ApprovalInput} from './desk-approval.ts';
import {createHash, createHmac, randomUUID, timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import sharp from 'sharp';
import type {FastifyInstance, FastifyRequest} from 'fastify';
import {HttpError} from '../../errors.ts';
import {MATERIAL_BY_ID} from '../materials.ts';
import {assertAssets,assertEditable,current,getItem,sourceCurrent,items,visible} from './items.ts';
import {visuals} from './visual.ts';
import {changesFor} from './factReview.ts';
import {conflict,type openDesk} from './store.ts';
import type {DeskContext} from './types.ts';

type Store=ReturnType<typeof openDesk>;
type Mode='text'|'base'|'edit';
type Status='closed'|'quoted'|'queued'|'sent'|'checking'|'ready'|'invalid'|'rejected'|'unknown'|'cancelled';
const models={text:'MiniMax-M3.1-Flash',base:'gpt-image-2.6-flare',edit:'gpt-image-2.6-sunburst'};
const rates={text:[12,48],base:[10],edit:[10]} as const;
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
type Task=ApprovalInput & {pictureText?:PictureText;project:string; mode:Mode; status:Status; sent?:number;
  batch?:Batch;approvedBy?:string; invalidOutput?:boolean;lateAt?:number;
  waiting?:'result'|'receipt'; evidence?:Reply;
  receipt?:string; actual?:number; reason?:string; result?:string};
type Snapshot={ctx:DeskContext; file:(id:string,version:string)=>string;revision:number};
type Price={available:number;rates:Record<string,number[]>};
type Reply={charge?:number;receipt?:string;input?:number;output?:number;uncovered?:number};

// Ledger amounts use millionths of a credit. A ceiling alone cannot confirm a token price.
function expectedCharge(t:Task,{input,output}:Reply){
  if(t.mode!=='text')return t.cap;
  if(typeof input!=='number'||!Number.isSafeInteger(input)||input<=0||
    typeof output!=='number'||!Number.isSafeInteger(output)||output<=0)return null;
  return (input*rates.text[0]+output*rates.text[1])/1_000_000;
}

function matchesQuote(t:Task,cost:Reply) {
  const {charge,output}=cost;
  if(typeof charge!=='number'||!Number.isFinite(charge)||charge<=0||charge>t.cap||
    (cost.uncovered!==undefined && cost.uncovered!==0))return false;
  return (t.mode!=='text'||(output??0)<=768)&&charge===expectedCharge(t,cost);
}

function privateTopic(topic:string) {
  const {personal,internal,uncertain}=textRisks(topic);
  const normalized=topic.normalize('NFKC').replace(/[\s\p{Cf}().·—–-]/gu,'');
  return personal||internal||uncertain||/[\x00-\x1f]/.test(topic)||/@|\d{7}|https?:|身份证|姓名|名单|手机号|家庭住址|联系电话|学生证/.test(normalized);
}

const deny=(message:string):never=>{throw new HttpError(409,'desk_paid_unavailable',message)};
const pending=['queued','sent','checking','unknown'];
const ttl=10*60_000;
function calculate(s:Pick<Snapshot,'ctx'>,id:string,version:number,mode:Mode,topic:string,request?:unknown) {
  const {ctx}=s;
  const item=getItem(ctx,id,version);
  assertEditable(item);
  if (!sourceCurrent(ctx,item)||!version||changesFor(ctx,item).length) deny('请先保存稿件并核对项目变化');
  const design=current(item).design;
  assertAssets(ctx,design);
  const size=MATERIAL_BY_ID.get(item.materialId)?.sizes[item.sizeIndex];
  if(!size || !Object.hasOwn(models,mode) || typeof topic!=='string' || !topic.trim() || topic.length>100 ||
      privateTopic(topic)) {
    throw new HttpError(400,'desk_topic','请填写不含个人资料或内部信息的简短设计要求，最多 100 字');
  }
  const ref=mode==='edit'?design.background:null;
  if(mode==='edit'&&!ref)deny('改图需要此版本的已授权底图');
  const landscape=size.w>size.h;
  const spec=mode==='text'?'一条文字建议':landscape?'1536x1024':'1024x1536';
  let pictureText:PictureText|undefined;
  if(request!==undefined){
    if(mode==='text'||!permitsLettering(item.materialId)||!validWords(request))
      throw new HttpError(400,'desk_lettering','请选择海报或手册封面，填写画面主标题');
    // 只取界面逐项列出的入画原文，不把项目其他字段带入提示词。
    const {kind,words}=request;
    pictureText=wordsFrom({background:null,title:words.title!,...words},kind);
    if(pictureKeys.some(k=>words[k]!==pictureText!.words[k]))
      throw new HttpError(409,'desk_words_changed','入画文字与本版不一致，请刷新后核对');
    const lines=pictureKeys.flatMap(k=>words[k]?[words[k]!]:[]);
    const confidential=pictureKeys.some(k=>{
      const text=words[k];
      // 只豁免日期栏内独立的年月日，其他数字组合仍按原有隐私检查执行。
      if(k==='date'&&text&&/^\d{4}[-./年]\d{1,2}[-./月]\d{1,2}日?$/.test(text))return false;
      return text && privateTopic(text);
    });
    const combined=pictureKeys.filter(k=>k!=='date').map(k=>words[k]??'').join('');
    const joined=pictureKeys.map(k=>words[k]??'').join('')+topic;
    const risks=textRisks(joined);
    if(confidential||risks.personal||risks.internal||risks.uncertain||privateTopic(combined+topic)||lines.join('').length>150)
      throw new HttpError(400,'desk_words','请将入画文字精简到 150 字以内，去掉个人资料、内部信息和换行，或改用无字底图');
  }
  const copy=pictureText&&pictureKeys.flatMap(k=>pictureText.words[k]?[pictureLabels[k]+'「'+pictureText.words[k]+'」']:[]).join('，');
  const prompt=pictureText?
    (ref?'编辑这张原图，保留城市或场景主体和画面风格，完整替换旧字，不残留重影。':'创作一张竖版研学'+(item.materialId==='handbook'?'手册封面':'活动海报')+'，满版印刷画面。')+
    '画面要求：'+topic.trim().replace(/[。！!]+$/,'')+'。画面文案只允许以下简体中文及数字，逐字准确，每句只出现一次，不印标签和引号。'+copy+'。'+
    '主标题最大，采用有设计感且清晰易读的中文美术字，副标题次之，插图与字自然融合。四边各留出 10% 的文字安全距离，背景延伸到底。'+
    (pictureText.kind==='heading'?'底部四分之一保持深色、平静、无字，留给后期添加信息。':'所有指定文字直接在画面中排好。')+
    '不要额外文字、字母、水印、二维码、商标、真实人物或成品样机。':
    (mode==='text'?'为研学活动写一条简短的中文宣传文案。只输出标题和一句副标题，不虚构学校、日期、价格或人数。':
    (ref?(design.pictureText?'去掉原图中的全部文字，修复背景，保留插画构图。':'在提供的底图基础上调整，保留主体与构图。'):'绘制研学活动印刷品的无字插画底图。')+
    (item.materialId==='banner'?'只画适合放在长条幅两端的装饰小景，留白，非整幅成品。':'主体避开标题区，保留排版留白。')+
    '不画文字、二维码、商标或真实人物。')+'设计要求：'+topic.trim();
  if(prompt.length>600)throw new HttpError(400,'desk_prompt','文字过长，请精简后重新询价');
  const fingerprint=digest(JSON.stringify([ctx.project.projectId,ctx.access.actorId,id,version,design,item.rowId,item.quantity,item.sizeIndex,item.rowId?ctx.sheetRows.find(r=>r.id===item.rowId):null,visuals(ctx.state).at(-1),ctx.brief.fields,mode,spec,prompt,models[mode],rates[mode]]));
  return {id,version,mode,...(pictureText?{pictureText}:{}),model:models[mode],size:spec,prompt,fingerprint,cap:mode==='text'?1:10,source:ref?.id};
}

export function paidPilot(app:FastifyInstance,store:Store,allowed:(r:FastifyRequest)=>boolean,
  load:(project:string)=>Promise<Snapshot>,pilot:boolean) {
  const env=process.env,worker=env.YX_DESK_WORKER_TOKEN??'',token=env.YX_DESK_BILLING_TOKEN??'';
  const base=env.YX_DESK_BILLING_URL??'',limit=Number(env.YX_DESK_SPEND_LIMIT);
  const accepting=env.YX_DESK_PAID==='on';
  if(!pilot||!/^https?:\/\/[\w.-]+(:\d+)?$/.test(base)||
    ![worker,token].every(k=>/^[a-f0-9]{64}$/.test(k))||worker===token||
    !Number.isSafeInteger(limit)||limit<=0||limit>500)return;
  const db=store.paidDb();
  db.exec(`CREATE TABLE IF NOT EXISTS desk_paid (
    id TEXT PRIMARY KEY,project TEXT NOT NULL,task TEXT NOT NULL,topic TEXT NOT NULL,
    receipt TEXT UNIQUE,ref TEXT,output BLOB) STRICT`);
  const list=(project?:string)=> (project?db.prepare('SELECT task FROM desk_paid WHERE project=? ORDER BY rowid DESC').all(project):
    db.prepare('SELECT task FROM desk_paid ORDER BY rowid DESC').all()).map(r=>JSON.parse(String(r.task)) as Task);
  // Turning off new paid work must not strand already dispatched results.
  if(!accepting)store.transaction(()=>{
    for(const t of list())if(t.status==='queued'||t.status==='quoted'){
      t.status='cancelled';t.reason='已暂停生成，未派单';save(t);
    }
  });
  function get(id:string) {
    const r=db.prepare('SELECT task,topic FROM desk_paid WHERE id=?').get(id);
    if(!r)throw new HttpError(404,'unknown_job','未找到这项任务');
    return {task:JSON.parse(String(r.task)) as Task,topic:String(r.topic)};
  }
  function save(t:Task) {
    db.prepare('UPDATE desk_paid SET task=?,receipt=? WHERE id=?').run(JSON.stringify(t),t.receipt??null,t.id);
  }
  function available() {
    return Math.max(0,limit-list().reduce((s,t)=>s+(pending.includes(t.status)?Math.max(t.cap,t.actual??0):t.actual??0),0));
  }
  async function billing<T>(request:object):Promise<T> {
    const r=await fetch(base+'/internal/desk-paid',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify(request),signal:AbortSignal.timeout(4500),redirect:'error'});
    if(!r.ok)throw Error('billing');
    return await r.json() as T;
  }
  async function price(mode:Mode,dispatch?:string) {
    const v=await billing<Price>(dispatch&&mode==='text'&&env.YX_DESK_ROTATING==='on'?{prepare:dispatch}:{}).catch(()=>null);
    if(!v||!Number.isFinite(v.available)||JSON.stringify(v.rates?.[models[mode]])!==JSON.stringify(rates[mode])) {
      return deny('暂时不能核实单价或模型已调价，未提交生成');
    }
    if(v.available<(mode==='text'?1:10))deny('可用积分不足，未提交生成');
  }
  function active(t:Task,s:Pick<Snapshot,'ctx'>) {
    try{return t.project===s.ctx.project.projectId && Date.now()-t.created<ttl &&
      calculate(s,t.item,t.version,t.mode,get(t.id).topic,t.pictureText).fingerprint===t.fingerprint}catch{return false}
  }
  let heartbeat=0;
  function view(s:Pick<Snapshot,'ctx'>) {
    const history=list(s.ctx.project.projectId).map(t=>{
      const item=items(s.ctx.state).find(i=>i.id===t.item);
      const v=item?.versions.find(v=>v.version===t.version);
      if(!v||v.blocked||!visible(s.ctx.assets,v.design))return null;
      const {batch,fingerprint,receipt,project,source,evidence,approvedBy,waiting,invalidOutput,...row}=t;
      const quote=t.status==='quoted'?{topic:get(t.id).topic,unitRates:rates[t.mode],expiresAt:t.created+ttl}:{};
      return {...row,...quote,label:'#'+String(item!.number).padStart(3,'0')+' '+item!.name,stale:item?.removedAt!=null||current(item!).version!==t.version||item?.status!=='editing'
        ||!sourceCurrent(s.ctx,item!)||changesFor(s.ctx,item!).length>0,
        expired:t.status==='quoted'&&!active(t,s)};
    }).filter(Boolean);
    return {models,lettering:true,accepting,online:accepting&&Date.now()-heartbeat<30000,remaining:available(),history};
  }
  async function action(s:Snapshot,cmd:string,payload:Record<string,unknown>) {
    const project=s.ctx.project.projectId;
    if(s.ctx.access.role!=='owner')deny('仅限本项目负责人');
    if(!accepting&&cmd!=='paidCancel')deny('已暂停新生成，原任务仍会核账');
    if(cmd==='paidQuote') {
      const q=calculate(s,String(payload.item),Number(payload.version),String(payload.mode) as Mode,payload.topic as string,payload.pictureText);
      if(payload.model!==undefined&&payload.model!==q.model)deny('当前用途不支持所选模型，请重新选择');
      await price(q.mode);
      store.transaction(()=>{
        if(s.revision!==store.load(project).revision)conflict();
        if(list().some(t=>pending.includes(t.status)))deny('请先核实上一笔任务');
        if(available()<q.cap)deny('本次试用剩余额度不足');
        for(const t of list(project))if(t.status==='quoted'){
          if(active(t,s))deny('已有待确认报价，请刷新后先确认或取消原报价');
          t.status='cancelled';t.reason='原报价已失效';save(t);
        }
        const t:Task={...q,id:randomUUID(),project,item:q.id,status:'quoted',created:Date.now()};
        db.prepare('INSERT INTO desk_paid(id,project,task,topic) VALUES(?,?,?,?)').run(t.id,project,JSON.stringify(t),String(payload.topic));
      });
      return;
    }
    const id=String(payload.id),{task,topic}=get(id);
    if(task.project!==project)deny('此报价不属于当前项目');
    if(cmd==='paidCancel'){
      if(!['quoted','queued'].includes(task.status))deny('已派单，不能取消，请核对结果');
      task.status='cancelled';save(task);return;
    }
    if(JSON.stringify(task.pictureText)!==JSON.stringify(payload.pictureText))deny('请重新核对本次入画文字');
    if(payload.topic!==undefined&&payload.topic!==topic)deny('设计要求已变化，请取消原报价后重新核价');
    if(cmd!=='paidConfirm'||payload.cap!==task.cap||payload.model!==task.model||payload.version!==task.version||
       payload.item!==task.item||payload.consent!==true||payload.privacyChecked!==true)deny('请逐项确认版本、发送内容与费用上限');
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
      t.approvedBy=s.ctx.access.actorId;t.approvedAt=Date.now();
      if(t.mode!=='text')t.batch=approveItem(s.ctx,t);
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
    if(!accepting)return {};
    const t=list().find(t=>t.status==='queued');
    if(!t)return {};
    let s:Snapshot,reference:string|undefined;
    try {
      await price(t.mode,t.id);
      s=await load(t.project);
      if(!t.approvedAt||t.approvedBy!==s.ctx.access.actorId||!active(t,s))throw Error('expired');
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
      const at=Date.now();
      if(t.mode!=='text'){
        try{t.batch=consumeItem(s.ctx,t,t.batch,at)}
        catch{t.status='cancelled';t.reason='单件批准已失效，未派单';save(t);return {}}
      }
      t.status='sent';t.sent=at;save(t);
      return {id:t.id,mode:t.mode,model:t.model,prompt:t.prompt,size:t.size,reference};
    });
  });
  // A timeout is not a receipt. Keep accepting the first late result, never a replacement.
  function awaitingResult(t:Task) {
    return t.status==='sent'||(['unknown','closed'].includes(t.status)&&t.waiting==='result');
  }
  app.post(route+'/result',{bodyLimit:24*1024*1024},async(req)=>{
    auth(req);
    const input=req.body as {id:string;data?:string;rejection?:string};
    const {task:t}=get(input.id);
    if(!awaitingResult(t))return {accepted:false};
    let data:Buffer|undefined;
    const rejected=!input.data&&['budget_exhausted','credits_insufficient','global_budget_exhausted',
      'image_quota_exhausted','model_not_allowed'].includes(input.rejection??'');
    if(input.data)try {
      if(t.mode==='text'){
        if(typeof input.data!=='string'||!input.data.trim()||input.data.length>4096)throw Error('text');
        data=Buffer.from(input.data);
      }else{
        const image=sharp(Buffer.from(input.data,'base64'),{limitInputPixels:33554432});
        const meta=await image.metadata();
        if(!['png','jpeg','webp'].includes(meta.format)||(meta.pages??1)!==1)throw Error('format');
        const {data:bytes,info}=await image.rotate().png().toBuffer({resolveWithObject:true});
        if(info.width+'x'+info.height===t.size)data=bytes;
      }
    }catch{data=undefined}
    return store.transaction(()=>{
      // An admin may have closed this task while the decoder was running.
      const latest=get(t.id).task;
      if(!awaitingResult(latest))return {accepted:false};
      if(latest.status==='closed'){
        if(!data)return {accepted:false};
        db.prepare('UPDATE desk_paid SET output=? WHERE id=?').run(data,t.id);
        latest.lateAt=Date.now();delete latest.waiting;
        latest.reason='结案后收到迟到结果，已单独保留。请联系管理员重新核对。';
        save(latest);
        return {accepted:true};
      }
      delete t.waiting;delete t.reason;
      if(rejected){
        t.status='rejected';t.reason='网关拒绝受理，请检查额度或模型权限。重新生成需再次确认。';
      }else if(!data&&!input.data){
        t.status='unknown';t.waiting='result';t.reason='没有取得可验证的结果，请先核账，禁止重发';
      }else{
        t.status='checking';t.invalidOutput=!data;
        db.prepare('UPDATE desk_paid SET output=?,ref=? WHERE id=?').run(data??null,null,t.id);
      }
      save(t);
      return {accepted:true};
    });
  });
  function settle(t:Task,cost:Reply & {receipt:string}) {
    const duplicate=db.prepare('SELECT 1 FROM desk_paid WHERE receipt=? AND id<>?').get(cost.receipt,t.id);
    // Keep anomalous evidence on its own task, never claim a second task's receipt.
    t.evidence=cost;
    if(!duplicate)t.receipt=cost.receipt;
    if(typeof cost.charge==='number'&&Number.isFinite(cost.charge))t.actual=cost.charge;
    delete t.waiting;
    if(duplicate||!matchesQuote(t,cost)){
      t.status='unknown';t.reason='费用、用量或回执不符，请人工核账，不会重新生成';
    }else if(t.invalidOutput){
      t.status='invalid';t.reason='账单已核实，结果未达到报价要求。请保留任务号联系核对，不会自动重做。';
    }else{
      t.status='ready';delete t.reason;t.result=randomUUID();
    }
    save(t);
  }
  async function lookup(t:Task){
    return billing<Reply>({id:t.id,model:t.model,sent:t.sent}).catch(()=>null);
  }
  const reviewKey=env.YX_DESK_REVIEW_TOKEN??'';
  db.exec(`CREATE TABLE IF NOT EXISTS desk_reviews (
    seq INTEGER PRIMARY KEY, task TEXT NOT NULL,actor TEXT NOT NULL,at INTEGER NOT NULL,
    action TEXT NOT NULL,ticket TEXT NOT NULL,reason TEXT NOT NULL,record TEXT NOT NULL) STRICT;
    CREATE TRIGGER IF NOT EXISTS desk_reviews_immutable BEFORE UPDATE ON desk_reviews BEGIN SELECT RAISE(ABORT,'immutable'); END;
    CREATE TRIGGER IF NOT EXISTS desk_reviews_retain BEFORE DELETE ON desk_reviews BEGIN SELECT RAISE(ABORT,'immutable'); END;`);
  app.post(route+'/review',{bodyLimit:4096},async(req,reply)=>{
    const supplied=Buffer.from(String(req.headers['x-desk-review']??''));
    if(!allowed(req)||!/^[a-f0-9]{64}$/.test(reviewKey)||[worker,token].includes(reviewKey)||
       supplied.length!==64||!timingSafeEqual(supplied,Buffer.from(reviewKey)))throw new HttpError(404,'not_found','未开放');
    reply.header('Cache-Control','private, no-store');
    const {id,actor,action,ticket,reason,stamp}=(req.body??{}) as Record<string,string>;
    if(!id||!actor||!/^[-\w]{3,96}$/.test(actor))return deny('请核对账号及任务号');
    const {task:t}=get(id);
    if((t.status!=='unknown'&&!(t.status==='closed'&&t.lateAt))||!t.sent||t.approvedBy!==req.tenant?.sub)return deny('此任务不在待核实名单中');
    const cost=await lookup(t);
    const amount=cost?.charge;
    const receipt=cost?.receipt;
    return store.transaction(()=>{
      if(JSON.stringify(get(id).task)!==JSON.stringify(t))return deny('任务有变，请重新查看');
      const unique=!!receipt&&(!t.receipt||receipt===t.receipt)&&
        !db.prepare('SELECT 1 FROM desk_paid WHERE receipt=? AND id<>?').get(receipt,id);
      const expectedAmount=cost?expectedCharge(t,cost):null;
      const evidenced=unique&&expectedAmount!==null&&typeof amount==='number'&&Number.isFinite(amount)&&amount>0&&
        (cost?.uncovered??0)===0;
      const output=!!db.prepare('SELECT 1 FROM desk_paid WHERE id=? AND output IS NOT NULL').get(id);
      const canRecheck=!!(evidenced&&cost&&matchesQuote(t,cost)&&output);
      const canClose=t.status==='unknown'&&evidenced&&!canRecheck;
      const now=Date.now();
      const issued=action==='inspect'?now:Number(typeof stamp==='string'?stamp.split('.')[0]:NaN);
      const signature=createHmac('sha256',reviewKey)
        .update(JSON.stringify(['desk-review',issued,actor,t,cost,canClose,canRecheck])).digest('hex');
      const expected=issued+'.'+signature;
      if(action==='inspect')return {id,stamp:expected,model:t.model,cap:t.cap,charge:amount??null,
        recorded:t.actual??null,reason:t.reason,output,canClose,canRecheck,lateAt:t.lateAt,
        input:cost?.input,outputTokens:cost?.output,expectedCharge:expectedAmount,
        uncovered:receipt?(cost?.uncovered??0):null};
      if(!action||!Number.isSafeInteger(issued)||issued>now||now-issued>=ttl||typeof stamp!=='string'||
        Buffer.byteLength(stamp)!==expected.length||!timingSafeEqual(Buffer.from(stamp),Buffer.from(expected))||
        typeof ticket!=='string'||!/^[-A-Za-z0-9_]{4,60}$/.test(ticket)||
        typeof reason!=='string'||reason.trim().length<6||reason.length>180||privateTopic(reason)||
        !(action==='close'?canClose:action==='recheck'&&canRecheck)||!receipt||!cost)return deny('凭据不全或已变化，请重新查账');
      if(t.lateAt&&db.prepare(`SELECT 1 FROM desk_reviews WHERE task=? AND action='close'
        AND (lower(ticket)=lower(?) OR reason=?)`).get(id,ticket,reason.trim()))return deny('请使用新工单并说明迟到结果的核对依据');
      const before={status:t.status,reason:t.reason,evidence:t.evidence};
      if(action==='recheck')settle(t,{...cost,receipt});
      else{
        t.status='closed';t.evidence=cost;t.receipt=receipt;t.actual=amount;
        if(t.waiting!=='result')delete t.waiting;
        t.reason='管理员已登记账差并结案，按原账单保留费用，未退款或重新生成';save(t);
      }
      db.prepare('INSERT INTO desk_reviews(task,actor,at,action,ticket,reason,record) VALUES(?,?,?,?,?,?,?)')
        .run(id,actor,Date.now(),action,ticket,reason.trim(),JSON.stringify({before,cost,status:t.status}));
      return {id,status:t.status,charge:t.actual};
    });
  });
  async function check(){
    const t=list().find(t=>['checking','sent','queued'].includes(t.status)||t.waiting==='receipt');
    if(!t)return;
    if(t.status==='queued'){
      if(Date.now()-t.created>ttl){t.status='cancelled';t.reason='报价过期，未派单';save(t)}
      return;
    }
    if(t.status==='checking'||t.waiting==='receipt'){
      const cost=await lookup(t);
      const latest=get(t.id).task;
      if(latest.status!==t.status||latest.waiting!==t.waiting)return;
      if(typeof cost?.receipt==='string'&&cost.receipt){
        settle(t,{...cost,receipt:cost.receipt});return;
      }
    }
    if(t.status!=='unknown'&&Date.now()-(t.sent??t.created)>ttl){
      t.waiting=t.status==='sent'?'result':'receipt';
      t.status='unknown';t.reason='回执超时，等待核实。不会重新生成';save(t);
    }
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
