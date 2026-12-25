import { signTenantToken } from "../tenant-token.ts";
import type { SpawnerConfig } from "../config.ts";
import { AppError } from "../errors.ts";
import type { DeskPilot } from "./desk-pilot.ts";

export async function deskReview(config: SpawnerConfig, pilot: DeskPilot, actor: string, input: Record<string, unknown>) {
  const { action, id, ticket, reason, stamp } = input;
  if (!pilot.paid) throw new AppError("forbidden");
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) ||
      typeof action !== "string" || !["inspect", "recheck", "close"].includes(action)) {
    throw new AppError("invalid_request");
  }
  const { token } = signTenantToken({ tenantId: pilot.tenant, instanceId: pilot.instance, config: config.instances });
  const response = await fetch(pilot.paid.reviewUrl + "/api/studio/desk-worker/review", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { authorization: "Bearer " + token, "content-type": "application/json", "x-desk-review": pilot.paid.review },
    body: JSON.stringify({ id, action, ticket, reason, stamp, actor }),
  }).catch(() => { throw new AppError("service_unavailable"); });
  if (!response.ok) throw new AppError(response.status === 409 ? "invalid_request" : "service_unavailable");
  const result = await response.json() as Record<string, unknown>;
  if (!result || result.id !== id) throw new AppError("service_unavailable");
  const fields = action === "inspect"
    ? ["id", "stamp", "model", "cap", "charge", "recorded", "reason", "output", "canClose", "canRecheck", "lateAt",
       "input", "outputTokens", "expectedCharge", "uncovered"]
    : ["id", "status", "charge"];
  return Object.fromEntries(fields.map(field => [field, result[field]]));
}

export const reviewPage=`<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>物料设计台 · 异常账单</title>
<style>body{max-width:660px;margin:6vh auto;padding:20px;font:16px/1.65 system-ui;color:#1e3347;background:#f4f7fb}
main{background:white;padding:26px;border-radius:16px}label,input,textarea{display:block;width:100%;box-sizing:border-box}
input,textarea,button{font:inherit;border-radius:8px;padding:9px;border:1px solid #becadb;margin:6px 0 18px}
button{background:#1554b8;color:white;cursor:pointer;padding-inline:18px}button:disabled{opacity:.6}
output{display:block;white-space:pre-wrap;color:#8c4002}small{color:#56677a}</style>
<main><small>管理台　/　物料设计台</small><h2>异常账单核对</h2>
<p>粘贴设计台显示的任务号。这里只核账，不会生成、扣款或退款。</p>
<label>任务号<input id="job" maxlength="36" autocomplete="off"></label>
<button id="inspect">查看最新账单</button><output role="status"></output>
<section hidden><label>财务工单号<input id="ticket" maxlength="60" placeholder="例如 FIN-128"></label>
<label>核对依据<textarea id="reason" maxlength="180" placeholder="请说明核对结果，至少 6 个字，不写个人资料"></textarea></label>
<button id="confirm"></button></section></main>
<script>
const el=id=>document.getElementById(id), out=document.querySelector('output'), box=document.querySelector('section')
let current
function clear(){box.hidden=true;current=null;el('ticket').value='';el('reason').value=''}
el('job').oninput=()=>{clear();out.textContent=''}
async function run(action){
 const id=el('job').value.trim()
 const body=JSON.stringify({action,id,stamp:current?.stamp,ticket:el('ticket').value,reason:el('reason').value})
 if(action!=='inspect'&&!window.confirm(el('confirm').textContent+'？此操作会记录你的账号和处理依据。'))return
 clear();el('inspect').disabled=true;el('job').disabled=true;out.textContent='正在核对…'
 try{
  const r=await fetch(location.pathname,{method:'POST',headers:{'content-type':'application/json'},body})
  if(!r.ok)throw Error()
  const v=await r.json()
  if(action!=='inspect'){out.textContent=v.status==='ready'?'原结果已核实，可回到设计台下载。':'账差已登记，保留原费用，没有退款或重新生成。';return}
  current=v
  out.textContent=[v.model+'　报价上限 '+v.cap+' 积分','原记录 '+(v.recorded??'未知')+'　最新账单 '+(v.charge??'无法唯一核实'),v.reason,
   v.lateAt?'已保留结案后迟到的结果。恢复需新工单号及新的核对依据。':v.output?'已收到原结果':'未收到有效结果',
   v.input!=null?'文案用量　输入 '+v.input+' / 输出 '+(v.outputTokens??'缺失'):'',
   '按报价复算 '+(v.expectedCharge??'未知')+'　欠费 '+(v.uncovered??'未知'),
   v.expectedCharge!=null&&v.charge!=null?'实扣与复算相差 '+Number((v.charge-v.expectedCharge).toFixed(6))+' 积分':'',
   v.canClose?'结案会保留实扣，不会交付未核实的结果。':v.canRecheck?'原结果与账单相符，可重新核实。':v.lateAt?'暂无法恢复，保留原结案记录。':'证据不足或仍有欠款，保持冻结。'].filter(Boolean).join('\\n')
  box.hidden=!(v.canClose||v.canRecheck)
  el('confirm').textContent=v.canRecheck?'核实并恢复原结果':'保留实扣并登记结案'
 }catch{out.textContent='未能确认处理结果。请核对任务号、权限和工单信息，重新查询后再决定。'}
 finally{el('job').disabled=false;el('inspect').disabled=false}
}
el('inspect').onclick=()=>run('inspect')
el('confirm').onclick=()=>run(current.canRecheck?'recheck':'close')
</script></html>`;
