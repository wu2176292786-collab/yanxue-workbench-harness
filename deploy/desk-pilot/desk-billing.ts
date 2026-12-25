// 只读。按既有网关的请求标识匹配唯一账单，绝不用最近一条或金额猜测。
import {createHash} from 'node:crypto';
import type {Pool} from 'pg';
import type {SpawnerConfig} from '../config.ts';
import {RedisClient} from '../../../image-quota/src/redis.ts';
import {bound,scopedToken,type DeskPilot} from './desk-pilot.ts';

const textModel='MiniMax-M3.1-Flash';
const ids=[textModel,'gpt-image-2.6-flare','gpt-image-2.6-sunburst'];
export function billingAuth(header:string|undefined,p:DeskPilot,common:string){
  const token=process.env.YX_DESK_BILLING_TOKEN??'';
  return /^[0-9a-f]{64}$/.test(token)&&token!==common&&token!==process.env.YX_DESK_WORKER_TOKEN&&token!==p.token&&scopedToken(header,{...p,token});
}

export async function readBilling(config:SpawnerConfig,pool:Pool,p:DeskPilot,input:Record<string,unknown>) {
  if(!config.credits.enabled||!await bound(pool,p,typeof input.id==='string'))throw Error('inactive');
  const hash=process.env.YX_DESK_GATEWAY_KEY_HASH??'';
  if(!/^[a-f0-9]{64}$/.test(hash)||!(await pool.query(
    'SELECT 1 FROM user_key_hashes WHERE user_id=$1 AND key_hash=$2',[p.user,hash])).rowCount)throw Error('account binding');
  if(!Object.keys(input).length) {
    const prices=await pool.query('SELECT model,kind,image_credits,input_credits_per_mtok,output_credits_per_mtok FROM credit_pricing WHERE model=ANY($1::text[])',[ids]);
    const wallet=await pool.query(`SELECT balance_credits-reserved_credits+
      CASE WHEN free_day=to_char(now() AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') THEN free_remaining ELSE 0 END AS available
      FROM credit_wallets WHERE user_id=$1 AND tenant_id=$2`,[p.user,p.tenant]);
    const rates:Record<string,number[]>={};
    for(const r of prices.rows){
      if(r.kind==='image')rates[r.model]=[Number(r.image_credits)];
      if(r.kind==='text')rates[r.model]=[Number(r.input_credits_per_mtok),Number(r.output_credits_per_mtok)];
    }
    return {rates,available:Number(wallet.rows[0]?.available??0)};
  }
  const {id,model,sent}=input;
  if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)||typeof model!=='string'||!ids.includes(model)||
    typeof sent!=='number'||!Number.isSafeInteger(sent)||sent>Date.now()+5000||sent<=0)return {};
  const isText=model===textModel;
  const args=[p.user,p.tenant,model,sent];
  // Check chronology only after counting all exact matches. An older row can still make the request ambiguous.
  const base=`SELECT id,price_credits,input_tokens,output_tokens,uncovered_credits,image_count,
      created_at>=to_timestamp($4::float8/1000)-interval '5 seconds' AS valid_time,
      idempotency_key,ref_id,detail->>'streamId' AS stream FROM credit_ledger
    WHERE user_id=$1 AND tenant_id=$2 AND kind='consume' AND model=$3`;
  let refs:string[]=[];
  if(isText){
    const redis=new RedisClient({url:config.usage.redisUrl});
    try{
      const saved=await redis.command(['GET','yx:desk:v1:'+id]);
      if(typeof saved!=='string'||saved==='pending')return {};
      const binding=JSON.parse(saved);
      if(binding.hash!==hash||binding.model!==model||!Array.isArray(binding.refs)||
         binding.refs.length>2||!binding.refs.every((v:unknown)=>typeof v==='string'&&/^[\w.:/-]{1,200}$/.test(v)))return {};
      refs=binding.refs;
    }finally{await redis.close()}
  }
  // Refuse ambiguous references, including cases where both upstream ids billed separately.
  const r=isText?await pool.query(base+` AND source='text_token' AND ref_id=ANY($5::text[])
    LIMIT 2`,[...args,refs]):
    await pool.query(base+` AND source='image_count' AND detail->>'deskEvent'=$5
      LIMIT 2`,
      [...args,createHash('sha256').update(id).digest('hex').slice(0,32)]);
  if(r.rowCount!==1||!r.rows[0].valid_time)return {};
  const row=r.rows[0];
  if(isText?row.idempotency_key!=='litellm:'+row.ref_id:
    !row.stream||row.idempotency_key!=='image:'+row.stream||row.image_count!==1)return {};
  return {receipt:String(row.id),charge:Number(row.price_credits),uncovered:Number(row.uncovered_credits),
    ...(isText?{input:Number(row.input_tokens),output:Number(row.output_tokens)}:{})};
}
