// Loaded only by the disposable integration harness. No production configuration is read.
import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
import {RedisClient} from '../../image-quota/src/redis.ts'
export async function checkBilling({origin,pool,config,target,other,fresh,calls,privateToken,common}){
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
  const model='gpt-image-2.6-flare', text='MiniMax-M3.1-Flash'
  await pool.query("INSERT INTO credit_wallets(user_id,tenant_id,balance_credits,reserved_credits) VALUES($1,$2,100,3)",[userId,tenantId])
  await pool.query("INSERT INTO credit_pricing(model,kind,image_credits) VALUES($1,'image',10) ON CONFLICT(model) DO UPDATE SET image_credits=10",[model])
  const prices=await read({})
  assert.equal(prices.available,97);assert.deepEqual(prices.rates[model],[10])
  const id=randomUUID(),sent=Date.now(),task={id,sent,model}
  const redis=new RedisClient({url:config.usage.redisUrl})
  try{
    const stream=await redis.command(['XADD',config.credits.imageStreamKey,'*','hash','test','count','1','model',model,'idem',createHash('sha256').update(id).digest('hex').slice(0,32)])
    assert.deepEqual(await read(task),{})
    const ref='test-'+randomUUID()
    for(const [source,name,key,amount] of [['image_count',model,'image:'+stream,10],['text_token',text,'litellm:'+ref,0.0144]]){
      await pool.query("INSERT INTO credit_ledger(user_id,tenant_id,kind,source,day,price_credits,model,image_count,idempotency_key,input_tokens,output_tokens) VALUES($1,$2,'consume',$3,'2026-12-25',$4,$5,1,$6,1000,50)",[userId,tenantId,source,amount,name,key])
    }
    assert.deepEqual(await read({...task,id:randomUUID()}),{})
    assert.equal((await read(task)).charge,10)
    assert.deepEqual(await read({...task,model:text,ref:'wrong-reference'}),{})
    const bill=await read({...task,model:text,ref})
    assert.deepEqual([bill.charge,bill.input,bill.output,bill.uncovered],[0.0144,1000,50,0])
    assert.equal((await read({...task,sent:sent-3700000,model:text,ref})).receipt,bill.receipt)
    assert.equal((await read({})).available,97)
    console.log('只读报价、真实数据库与事件流关联、实例隔离通过')
  }finally{await redis.close()}
}
