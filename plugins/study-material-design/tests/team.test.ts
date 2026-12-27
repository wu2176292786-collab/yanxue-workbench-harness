import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {team} from '../src/team.ts'
import {DeskJournal} from '../src/desk-journal.ts'
import {admit,access,task,stamp,answer} from '../src/team-tools.ts'
import {TeamStore} from '../src/team-store.ts'
import {defaultModel} from '../src/desk-roles.ts'
import {permissionPool} from '../src/desk-consult.ts'

const p='p_demo',doc={projectId:p,access:{actorId:'A',canWrite:true},revision:1}
const s=access(doc,p,'session',p)
const plan={projectId:p,revision:1,requirements:{school:{value:'样例中学'},contact:{value:'联系人甲'},theme:{value:'古桥'},students:{value:48}},
  resources:[{contact:'联系人乙',name:'场馆'}],itinerary:[],stages:[],budgetItems:[{name:'巴士',unitPriceMinor:200001,itemId:'aa'}],
  budget:{subtotals:{aa:200001},complete:true},proposal:[],quality:{issues:[]}}
const job=(i:number)=>task(s,team[i].role,p,plan,{project:{projectId:p},materials:[]} as any)
const input={action:'begin',version:0,goal:'古桥考察',stamp:'one',consent:'bill-text'}
const fake:typeof answer=async t=>({reply:'第一站',pass:t.index===1?{stations:3}:t.pass,revision:1,tool:t.tool})
const setup=(t:any)=>{
  const dir=mkdtempSync(join(tmpdir(),'team-test-'))
  const j=new DeskJournal(dir)
  t.after(()=>{j.db.close();rmSync(dir,{recursive:true,force:true})})
  return {store:new TeamStore(j.db),db:j.db}
}
test('真实七岗清单均允许指定读取，预算、校名、联系人和物料互相隔离',()=>{
  for(const [i,r] of team.entries()){
    const root=new URL('../../study-experts/packs',import.meta.url).pathname
    const t=job(i)
    assert.throws(()=>admit(root,r.role,'session',()=>false))
    const packData=admit(root,r.role,'session',id=>id.startsWith('study-expert/v1/session/'+r.role+'/'))
    assert.ok(packData.guide.includes('工作方法'))
    const pack=JSON.parse(readFileSync(new URL('../../study-experts/packs/'+r.role+'/.study-plugin/plugin.json',import.meta.url),'utf8'))
    assert.ok(pack.tools.read.includes(t.tool))
    assert.equal(t.facts.includes('200001'),i===3)
    assert.equal(t.facts.includes('样例中学'),[0,2,4].includes(i))
    assert.equal(t.facts.includes('联系人'),false)
    assert.equal(t.facts.includes('materials'),i===5)
  }
})
test('绑定、写权限、一次票据、项目与角色检查',()=>{
  assert.throws(()=>access(doc,p,'other','p_other'))
  assert.throws(()=>access({...doc,access:{actorId:'A',canWrite:false}},p,'s',p))
  assert.notEqual(s.key,access({...doc,access:{actorId:'B',canWrite:true}},p,'s',p).key)
  assert.throws(()=>task(s,'admin',p,plan))
  assert.throws(()=>task(s,team[0].role,'p_other',plan))
  const pool=permissionPool<typeof s>(),ticket=pool.issue(p,s)
  assert.equal(pool.take(p,ticket),s)
  assert.ok(!pool.take(p,ticket))
  assert.ok(!pool.take('p_other',pool.issue(p,s)))
})
test('未保存项目的合成时间戳不造成假冲突，真正改版中止',()=>{
  assert.equal(stamp(s,{...plan,updatedAt:2}),stamp(s,{...plan,updatedAt:3}))
  assert.notEqual(stamp(s,plan),stamp(s,{...plan,revision:2}))
})
test('持久化七岗接力，仅共享建议，单岗连续追问不污染下一岗',async t=>{
  const {store,db}=setup(t)
  let r=await store.submit(s.key,'one',{...input,action:'remember',note:'用铅笔'})
  r=await store.submit(s.key,'one',{...input,version:r.version},job(0),fake)
  for(let i=0;i<2;i++)r=await store.submit(s.key,'one',{...input,action:'ask',question:'私人追问',version:r.version},job(0),async(j,c)=>{
    assert.equal(c.history.length,i+1)
    return fake(j,c)
  })
  assert.equal(r.next,1)
  for(let i=1;i<7;i++){
    r=await new TeamStore(db).submit(s.key,'one',{...input,action:'next',version:r.version},job(i),async(j,c)=>{
      assert.equal(c.note,'用铅笔')
      assert.equal(c.history.length,0)
      assert.ok(!JSON.stringify(c).includes('私人追问'))
      if(i>1)assert.equal(c.brief.stations,3)
      return fake(j,c)
    })
  }
  assert.equal(r.next,7)
  assert.equal(store.read('other','one').history.length,0)
  assert.equal(store.read(s.key,'two').stale,true)
})
test('并发、过期版本、跳岗和重复回放均不触发第二笔调用',async t=>{
  const {store}=setup(t)
  let calls=0
  const first=store.submit(s.key,'one',input,job(0),async(j,c)=>{calls++;await new Promise(r=>setTimeout(r,30));return fake(j,c)})
  await assert.rejects(store.submit(s.key,'one',input,job(0),fake))
  const r=await first
  await assert.rejects(store.submit(s.key,'one',input,job(0),fake))
  const next={...input,action:'next',version:r.version}
  await assert.rejects(store.submit(s.key,'one',next,job(2),fake))
  await assert.rejects(store.submit(s.key,'two',{...next,stamp:'two'},job(1),fake))
  assert.equal(calls,1)
  assert.equal(store.read(s.key,'one').history.length,1)
})
test('失败后保留前一岗、明确核账后只续未完成岗',async t=>{
  const {store}=setup(t)
  const first=await store.submit(s.key,'one',input,job(0),fake)
  const next={...input,action:'next',version:first.version}
  await assert.rejects(store.submit(s.key,'one',next,job(1),async()=>{throw Error()}))
  const r=store.read(s.key,'one')
  assert.equal(r.next,1)
  assert.equal(r.history[1].state,'uncertain')
  await assert.rejects(store.submit(s.key,'one',{...next,version:r.version},job(1),fake))
  const done=await store.submit(s.key,'one',{...next,version:r.version,checked:r.history[1].id},job(1),fake)
  assert.equal(done.next,2)
  assert.equal(done.history.filter(e=>e.role===team[0].role).length,1)
})
test('模型输出不能注入工具、联系人或其他岗位交接字段',async()=>{
  const invoke=(row:object)=>answer(job(1),{goal:'',question:'',note:'',brief:{},history:[]},'test',async()=>Response.json({model:defaultModel,
    choices:[{message:{content:JSON.stringify(row)}}]}),{YX_GATEWAY_BASE_URL:'https://gateway.invalid',YX_GATEWAY_VIRTUAL_KEY:'test'})
  const a=await invoke({reply:'讨论',stations:3,groups:12,tool:'study_planning_update',private:'secret'})
  assert.deepEqual(a.pass,{stations:3})
  assert.equal(a.tool,'study_planning_get')
  await assert.rejects(invoke({reply:'13812345678'}))
})
test('网关达到长度上限时不接收部分结果，不自行重发',async()=>{
  let calls=0
  await assert.rejects(answer(job(1),{goal:'',question:'',note:'',brief:{},history:[]},'test',async(_,init)=>{
    calls++
    assert.equal(JSON.parse(String(init?.body)).max_tokens,12288)
    return Response.json({model:defaultModel,choices:[{finish_reason:'length',message:{content:'{"reply":"部分内容"}'}}]})
  },{YX_GATEWAY_BASE_URL:'https://gateway.invalid',YX_GATEWAY_VIRTUAL_KEY:'test'}),/达到上限/)
  assert.equal(calls,1)
})
