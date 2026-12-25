// 只读。按既有网关的请求标识匹配唯一账单，绝不用最近一条或金额猜测。
import {createHash} from 'node:crypto';
import type {Pool} from 'pg';
import type {SpawnerConfig} from '../config.ts';
import {RedisClient} from '../../../image-quota/src/redis.ts';
import {bound,scopedToken,type DeskPilot} from './desk-pilot.ts';

const ids=['MiniMax-M3.1-Flash','gpt-image-2.6-flare','gpt-image-2.6-sunburst'];
export function billingAuth(header:string|undefined,p:DeskPilot,common:string){
  const token=process.env.YX_DESK_BILLING_TOKEN??'';
  return /^[0-9a-f]{64}$/.test(token)&&token!==common&&token!==process.env.YX_DESK_WORKER_TOKEN&&token!==p.token&&scopedToken(header,{...p,token});
}

export async function readBilling(config:SpawnerConfig,pool:Pool,p:DeskPilot,input:Record<string,unknown>) {
  if(!config.credits.enabled||!await bound(pool,p))throw Error('inactive');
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
  const {id,model,sent,ref}=input;
  if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)||typeof model!=='string'||!ids.includes(model)||
    typeof sent!=='number'||!Number.isSafeInteger(sent)||sent>Date.now()+5000||sent<=0)return {};
  let key:string;
  if(model===ids[0]){
    if(typeof ref!=='string'||!/^[-\w.]{8,150}$/.test(ref))return {};
    key='litellm:'+ref;
  }else{
    const redis=new RedisClient({url:config.usage.redisUrl});
    const idem=createHash('sha256').update(id).digest('hex').slice(0,32);
    const matches:string[]=[];
    try{
      const events=await redis.command(['XRANGE',config.credits.imageStreamKey,String(sent-5000),'+','COUNT',1000]);
      if(!Array.isArray(events)||events.length===1000)return {};
      for(const row of events){
        if(!Array.isArray(row)||typeof row[0]!=='string'||!Array.isArray(row[1]))continue;
        const fields=new Map();
        for(let i=0;i<row[1].length;i+=2)fields.set(row[1][i],row[1][i+1]);
        if(fields.get('idem')===idem&&fields.get('model')===model&&Number(fields.get('count'))===1)matches.push(row[0]);
      }
    }finally{await redis.close()}
    if(matches.length!==1)return {};
    key='image:'+matches[0];
  }
  const r=await pool.query(`SELECT id,price_credits,input_tokens,output_tokens,uncovered_credits FROM credit_ledger
    WHERE user_id=$1 AND tenant_id=$2 AND kind='consume' AND source=$3 AND model=$4 AND idempotency_key=$5
      AND created_at>=to_timestamp($6::float8/1000)-interval '5 seconds'
      AND (source='text_token' OR image_count=1)`,[p.user,p.tenant,model===ids[0]?'text_token':'image_count',model,key,sent]);
  if(r.rowCount!==1)return {};
  const row=r.rows[0];
  return {receipt:String(row.id),charge:Number(row.price_credits),uncovered:Number(row.uncovered_credits),
    ...(model===ids[0]?{input:Number(row.input_tokens),output:Number(row.output_tokens)}:{})};
}
