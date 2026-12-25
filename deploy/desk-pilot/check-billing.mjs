// Loaded only by the disposable integration harness. No production configuration is read.
import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
import {RedisClient} from '../../image-quota/src/redis.ts'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {createGatewayFront} from '../../gateway-front/src/app.ts'
import {CreditIngest} from '../src/credits/ingest.ts'
import {CreditsService} from '../src/credits/service.ts'
export async function checkBilling({origin,pool,config,target,other,fresh,calls,privateToken,common,privileged,ordinary}){
  assert.match(config.usage.redisUrl=process.env.DESK_TEST_REDIS,/^redis:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(calls(target).at(-1).spec.env.YX_DESK_WORKER_TOKEN,process.env.YX_DESK_WORKER_TOKEN)
  for(const u of [other,fresh])assert(!calls(u).at(-1).spec.env.YX_DESK_WORKER_TOKEN)
  const {readPilot}=await import('../src/platform/desk-pilot.ts')
  const pilot=config.instances.deskPilot
  const env={YX_DESK_PILOT_TENANT:pilot.tenant,YX_DESK_PILOT_INSTANCE:pilot.instance,
    YX_DESK_PILOT_TOKEN:privateToken,YX_DESK_PILOT_SHA256:pilot.sha}
  for(const name of ['YX_DESK_WORKER_TOKEN','YX_DESK_BILLING_TOKEN'])
    assert.ok(!readPilot({...env,[name]:common},{userId:target.userId},common),'reject shared '+name)
  config.credits.enabled=true
  const post=(q,k=process.env.YX_DESK_BILLING_TOKEN)=>fetch(origin+'/internal/desk-paid',{method:'POST',
    headers:{authorization:'Bearer '+k,'content-type':'application/json'},body:JSON.stringify(q)})
  for(const key of [common,privateToken,'wrong'])assert.equal((await post({},key)).status,404)
  const read=async q=>{const r=await post(q);assert.equal(r.status,200);return r.json()}
  const {userId,tenantId}=target
  const key='sk-'+randomUUID().replaceAll('-','')
  const hash=createHash('sha256').update(key).digest('hex')
  process.env.YX_DESK_ROTATING='on'
  process.env.YX_INSTANCE_CANARY_USER_ID=userId
  process.env.YX_DESK_PILOT_INSTANCE=pilot.instance
  const previous=(await pool.query('SELECT gateway_key_id FROM instances WHERE id=$1',[pilot.instance])).rows[0].gateway_key_id
  const text='MiniMax-M3.1-Flash',base='gpt-image-2.6-flare',edit='gpt-image-2.6-sunburst'
  const redisUrl=config.usage.redisUrl,streamKey=config.credits.imageStreamKey
  const redis=new RedisClient({url:redisUrl})
  const listen=async server=>{
    server.listen(0,'127.0.0.1');await once(server,'listening')
    return 'http://127.0.0.1:'+server.address().port
  }
  const callId=randomUUID(),answerId='chatcmpl-'+randomUUID()
  let requests=0
  const upstream=createServer((req,res)=>{
    req.resume()
    requests++
    assert.equal(req.headers['x-yx-desk'],undefined)
    res.writeHead(200,{'content-type':'application/json','x-litellm-call-id':callId})
    res.end(JSON.stringify(req.url==='/v1/chat/completions'?{id:answerId,choices:[{message:{content:'test'}}]}:
      {created:1,data:[{b64_json:'aGVsbG8='}]}))
  })
  const front=createGatewayFront({port:0,masterKey:null,upstreamBase:await listen(upstream),textModels:[text],
    imageModels:[base,edit],usdPerCny:0.139,perUserConcurrency:1,globalConcurrency:8,
    queueMaxWaitMs:2000,queueCapacity:10,maxBodyBytes:1024*1024,creditEvents:{redisUrl,streamKey},
    quota:{dailyLimit:10,maxPerRequest:1,maxSettleBytes:1024*1024,redisUrl}})
  const gateway=await listen(front.server)
  const reviewTarget=createServer(async(req,res)=>{
    assert.ok(req.headers['x-desk-review']===process.env.YX_DESK_REVIEW_TOKEN)
    assert.ok(req.headers.authorization?.startsWith('Bearer '))
    let bytes=''
    for await(const chunk of req)bytes+=chunk
    const msg=JSON.parse(bytes)
    assert.notEqual(msg.actor,'forged')
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({id:msg.id,canClose:false}))
  })
  process.env.YX_DESK_REVIEW_URL=await listen(reviewTarget)
  try{
    const path=origin+'/admin/plugins/desk-review'
    const id=randomUUID()
    const review=(cookie,source)=>fetch(path,{method:'POST',redirect:'manual',headers:{cookie,origin:source,'content-type':'application/json'},
      body:JSON.stringify({action:'inspect',id,actor:'forged'})})
    assert(!(await review(ordinary,origin)).ok)
    assert(!(await review(privileged,'https://other.invalid')).ok)
    assert.equal((await review(privileged,origin)).status,200)
    assert.match(await (await fetch(path,{headers:{cookie:privileged}})).text(),/异常账单核对/)
    await pool.query('INSERT INTO user_key_hashes(key_hash,user_id,key_id) VALUES($1,$2,$1) ON CONFLICT DO NOTHING',[hash,userId])
    await pool.query("INSERT INTO credit_wallets(user_id,tenant_id,balance_credits,reserved_credits) VALUES($1,$2,100,3)",[userId,tenantId])
    for(const model of [base,edit])await pool.query("INSERT INTO credit_pricing(model,kind,image_credits) VALUES($1,'image',10) ON CONFLICT(model) DO UPDATE SET image_credits=10",[model])
    await pool.query("INSERT INTO credit_pricing(model,kind,input_credits_per_mtok,output_credits_per_mtok) VALUES($1,'text',12,48) ON CONFLICT(model) DO UPDATE SET input_credits_per_mtok=12,output_credits_per_mtok=48",[text])
    await pool.query('UPDATE instances SET gateway_key_id=$1 WHERE id=$2',[hash,pilot.instance])
    const prices=await read({})
    assert.equal(prices.available,97);assert.deepEqual(prices.rates[base],[10])
    const credits=new CreditsService({pool,config:config.credits,logger:()=>{}})
    // Only the external provider is synthetic. Actual gateway, ingestion and wallet code write the ledger.
    const db=await pool.connect()
    try{
      await db.query('CREATE TEMP TABLE "LiteLLM_SpendLogs"(request_id text, api_key text, model text, spend float, prompt_tokens int, completion_tokens int, total_tokens int, "startTime" timestamp, cache_hit text)')
      const ingest=new CreditIngest({pool,credits,redis,litellmPool:db,config:{...config.credits,enabled:true,imageModels:[base,edit]}})
      const textTask={model:text,id,sent:Date.now()}
      const send=async task=>{
        const headers={authorization:'Bearer '+key,'idempotency-key':task.id}
        let body
        if(task.model===edit){
          body=new FormData();body.set('image',new Blob(['test'],{type:'image/png'}),'ref.png')
          body.set('model',edit);body.set('prompt','test')
        }else{
          headers['content-type']='application/json'
          if(task.model===text||task.marker)headers['x-yx-desk']='v1'
          body=JSON.stringify({model:task.model,stream:false,prompt:'test'})
        }
        const url=task.model===text?'chat/completions':task.model===edit?'images/edits':'images/generations'
        return fetch(gateway+'/v1/'+url,{method:'POST',headers,body})
      }
      assert.equal((await send(textTask)).status,403)
      assert.equal(requests,0)
      await read({prepare:id})
      assert.equal((await (await send(textTask)).json()).id,answerId)
      assert.equal((await send(textTask)).status,409)
      assert.equal((await send({...textTask,id:'bad-task'})).status,400)
      assert.equal((await send({model:base,id:randomUUID(),marker:true})).status,400)
      assert.equal(requests,1)
      assert.deepEqual(await read(textTask),{})
      await db.query('INSERT INTO "LiteLLM_SpendLogs" VALUES($1,$2,$3,0.001,1000,50,1050,now(),$4)',[callId,hash,text,'false'])
      assert.equal((await ingest.ingestText()).processed,1)
      const bill=await read(textTask)
      assert.deepEqual([bill.charge,bill.input,bill.output,bill.uncovered],[0.0144,1000,50,0])
      assert.deepEqual(await read({...textTask,id:randomUUID(),ref:callId}),{})
      const images=[]
      for(const model of [base,edit]){
        const task={id:randomUUID(),sent:Date.now(),model};images.push(task)
        const r=await send(task);assert.equal(r.status,200,await r.text())
        assert.deepEqual(await read(task),{})
      }
      assert.equal((await ingest.ingestImages()).events,2)
      assert.equal((await ingest.ingestImages()).events,0)
      await redis.command(['DEL',streamKey])
      for(const task of images){
        assert.equal((await read(task)).charge,10)
        assert.deepEqual(await read({...task,id:randomUUID()}),{})
        assert.deepEqual(await read({...task,model:task.model===base?edit:base}),{})
      }
      assert.equal(requests,3)
      const total=await pool.query("SELECT count(*) n,sum(price_credits) actual FROM credit_ledger WHERE user_id=$1 AND kind='consume'",[userId])
      assert.deepEqual([Number(total.rows[0].n),Number(total.rows[0].actual)],[3,20.0144])
      // Inject an inconsistent second row only after validating the ingestion totals.
      const conflict=await pool.query(`INSERT INTO credit_ledger
        (user_id,tenant_id,kind,source,price_credits,model,image_count,day,idempotency_key,detail)
        SELECT user_id,tenant_id,kind,source,20,model,2,day,'image:second-test',
          detail||jsonb_build_object('streamId','second-test')
        FROM credit_ledger WHERE user_id=$1 AND model=$2 AND kind='consume'`,[userId,base])
      assert.equal(conflict.rowCount,1)
      assert.deepEqual(await read(images[0]),{})
      assert.equal((await read(images[1])).charge,10)
      console.log('DESK conflicting single and multi-image charges refused')
      // The reply and call IDs can both appear in the ledger. A clock offset cannot resolve that ambiguity.
      const duplicate=await pool.query(`INSERT INTO credit_ledger
        (user_id,tenant_id,kind,source,price_credits,model,input_tokens,output_tokens,day,ref_id,idempotency_key,created_at)
        SELECT user_id,tenant_id,kind,source,price_credits,model,input_tokens,output_tokens,day,$3,'litellm:'||$3,
          created_at - interval '1 hour'
        FROM credit_ledger WHERE user_id=$1 AND ref_id=$2 AND kind='consume'`,[userId,callId,answerId])
      assert.equal(duplicate.rowCount,1)
      assert.deepEqual(await read(textTask),{},'two matching IDs must remain disputed regardless of timestamps')
      console.log('DESK conflicting text charges with different timestamps refused')
      console.log('DESK 3 requests, 3 ledger rows, 20.0144 synthetic credits; response ID differs; image events removed; review auth ok')
    }finally{db.release()}
  }finally{
    await front.close();await redis.close()
    for(const s of [upstream,reviewTarget]){s.closeAllConnections();s.close()}
    await pool.query('UPDATE instances SET gateway_key_id=$1 WHERE id=$2',[previous,pilot.instance])
    delete process.env.YX_DESK_REVIEW_URL;delete process.env.YX_DESK_ROTATING
    delete process.env.YX_INSTANCE_CANARY_USER_ID;delete process.env.YX_DESK_PILOT_INSTANCE
  }
}
