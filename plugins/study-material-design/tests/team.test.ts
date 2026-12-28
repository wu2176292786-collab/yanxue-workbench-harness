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

import {batches,digest,orderText,recommend} from '../src/dispatch.ts'
const dispatch=(ids:number[])=>({...input,action:'dispatch',count:ids.length,items:ids.map(i=>({role:team[i].role,question:'古桥考察'}))})
test('按专项、否定、已完成阶段和可用接口筛选分组',()=>{
  assert.deepEqual(recommend('只做一张研学海报'),[5])
  assert.deepEqual(recommend('帮我做一份研学手册，不用报价'),[4])
  assert.deepEqual(recommend('排车并设计课程'),[1,2])
  assert.deepEqual(recommend('你好'),[])
  const ids=recommend('策划整套古桥研学',['requirements','curriculum'])
  assert.deepEqual(ids,[2,3,4,5,6])
  assert.deepEqual(batches(ids,true),[[2],[3],[4,5],[6]])
  assert.deepEqual(batches(ids,false),[[2],[3],[4],[5],[6]])
  assert.deepEqual(batches(recommend('策划一场60人的研学，每人200元'),true),[[0],[1,2],[3],[4,5],[6]])
})
test('同组两个独立任务同时进入调用，全组结束才交付结果，不重复扣费',async t=>{
  const {store}=setup(t)
  const pending=Promise.withResolvers<void>()
  const seen:string[]=[]
  const run=store.dispatch(s.key,'one',dispatch([1,2]),[job(1),job(2)],async(j,ctx,id)=>{
    seen.push(id!)
    assert.equal(ctx.history.length,0)
    if(j.index===1)await pending.promise
    return fake(j,ctx)
  })
  assert.equal(new Set(seen).size,2)
  assert.equal(store.read(s.key,'one').history.filter(r=>r.state==='running').length,2)
  await assert.rejects(store.dispatch(s.key,'one',dispatch([1,2]),[job(1),job(2)],fake))
  await assert.rejects(store.submit(s.key,'one',{...input,version:1},job(0),fake))
  pending.resolve()
  const room=await run
  assert.equal(room.version,2)
  assert.equal(room.next,0)
  assert.deepEqual(room.history.map(e=>e.role),team.slice(1,3).map(x=>x.role))
  assert.deepEqual(store.read(s.key,'one').history.map(e=>e.state),['done','done'])
  assert.equal(store.read('another','one').history.length,0)
  const question=orderText('请协作',room.history,4)
  assert.match(question,/建议站数 3/)
  assert.doesNotMatch(question,/第一站/)
})
test('越级并发、岗位重复、未授权计费和过期版本都在调用前拒绝',async t=>{
  const {store}=setup(t)
  for(const ids of [[0,6],[1,1],[4,3],[1,2,4]])await assert.rejects(store.dispatch(s.key,'one',dispatch(ids),ids.map(job),fake))
  for(const change of [{consent:''},{count:1},{stamp:'bad'},{version:2}])
    await assert.rejects(store.dispatch(s.key,'one',{...dispatch([4,5]),...change},[job(4),job(5)],fake))
  assert.equal(store.read(s.key,'one').version,0)
})
test('部分失败保留成功岗位，停止下游并等待核对',async t=>{
  const {store}=setup(t)
  const result=await store.dispatch(s.key,'one',dispatch([4,5]),[job(4),job(5)],async(j,ctx)=>{
    if(j.index===4)throw Error('gateway')
    return fake(j,ctx)
  })
  assert.deepEqual(result.history.map(e=>e.state),['done','uncertain'])
  assert.equal(digest(result.history)[1].flag,'结果待核')
  await assert.rejects(store.dispatch(s.key,'one',{...dispatch([6]),version:2},[job(6)],fake))
})

import {dispatchApi} from '../src/client/dispatch-api.ts'
test('调度客户端串起授权、五组七岗与版本回查，切换项目后拒绝继续',async t=>{
  const {store}=setup(t)
  const original=globalThis.fetch
  const win=globalThis as any
  const prior=win.window
  t.after(()=>{globalThis.fetch=original;win.window=prior})
  let loading=true,switched=false,requests=0,active=0,max=0
  win.window={__studyExpertProject:async (id:string,live:()=>boolean,attach:boolean,expected:string)=>{
    assert.equal(id,'session')
    assert.equal(attach,loading);loading=false
    if(switched||!live()||expected&&expected!==p)throw Error('已切换')
    return {projectId:p,name:'古桥'}
  }}
  const pool=permissionPool()
  globalThis.fetch=async (url,init)=>{
    const headers=new Headers(init?.headers)
    const base='/study/api/projects/'+p+'/studio/desk'
    if(init?.method==='GET'){
      assert.equal(headers.get('x-team-session'),'session')
      assert.equal(url,base)
      return Response.json({ticket:pool.issue(p),dispatch:1,done:[],room:store.read(s.key,'one')})
    }
    assert.equal(url,base+'/team')
    assert(pool.take(p,headers.get('x-team-ticket')!))
    requests++
    const data=JSON.parse(String(init?.body))
    const tasks=data.items.map((item:any)=>job(team.findIndex(j=>item.role===j.role)))
    const room=await store.dispatch(s.key,'one',data,tasks,async(j,c)=>{
      active++
      max=Math.max(max,active)
      await Promise.resolve()
      active--
      return fake(j,c)
    })
    return Response.json(room)
  }
  const api=dispatchApi('session',()=>true)
  const {snapshot,project}=await api.load()
  const entries=[]
  let current=snapshot
  for(const group of batches(recommend('策划整套研学'),true)){
    const result=await api.run(project,current,group,'古桥活动',entries)
    entries.push(...result.rows)
    current=result.snapshot
  }
  assert.equal(requests,5)
  assert.equal(max,2)
  assert.equal(digest(entries).length,7)
  assert.equal(current.room.version,10)
  await assert.rejects(api.run(project,snapshot,[0],'古桥',[]),/变化/)
  switched=true
  await assert.rejects(api.run(project,current,[0],'古桥',[]),/切换/)
  assert.equal(requests,5)
})

test('共创校订按权限范围和版本保存，不修改原答复或其他项目',async t=>{
  const {store}=setup(t)
  const round={...dispatch([1,2]),thread:'abcd1234-1200-4102-8123-123456789abc'}
  const {history,version}=await store.dispatch(s.key,'one',round,[job(1),job(2)],fake)
  const input={stamp:'one',entry:history[0].id,text:'只保留两站',version}
  assert.throws(()=>store.revise('other','one',input))
  assert.throws(()=>store.revise(s.key,'two',input))
  assert.throws(()=>store.revise(s.key,'one',{...input,text:' '}))
  const updated=store.revise(s.key,'one',input)
  assert.equal(updated.version,version+1)
  assert.equal(updated.history[0].thread,round.thread)
  assert.equal(updated.history[0].result?.reply,'第一站')
  assert.equal(updated.history[0].correction,input.text)
  assert.equal(updated.history[1].correction,undefined)
  assert.throws(()=>store.revise(s.key,'one',input))
  assert.equal(store.read(s.key,'one').history[0].correction,input.text)
  assert.deepEqual(recommend('改成半天，60 名学生，5 名老师'),[1,2])
})

import {scenario,scenarioReview} from '../src/dispatch.ts'
test('追问以同一会话最新人数、预算与天气为准，旧草稿需复核，不转发历史原文',()=>{
  const row=(i:number,q:string)=>({role:team[i].role,state:'done',question:q+'\n'+team[i].job,result:{pass:{groups:6}}} as any)
  const entries=[row(0,'原文：120名学生、8位教师，每人280元，雨天预案'),row(2,'学生人数改成150人'),row(3,'人均预算降至230元'),row(6,'当天下雨，改为室内课程')]
  assert.equal(scenario(entries.slice(0,1)).includes('雨天'),false)
  const question=orderText('只做学生手册',entries,4)
  for(const value of ['学生150人','教师8人','人均230元','天气雨天','仅限室内','所有任务均在室内完成'])assert.ok(question.includes(value))
  assert.doesNotMatch(question,/原文|120|280/)
  assert.match(scenarioReview(entries,entries),/复核/)
  assert.deepEqual(recommend('核查数据是否一致'),[6])
  assert.equal(scenario([]),'')
  assert.match(scenario(entries,'恢复户外活动'),/场地户外/)
  assert.equal(scenario([], '室内还是户外？'), '')
})
