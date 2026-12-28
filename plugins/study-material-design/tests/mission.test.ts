import {test} from 'node:test'
import assert from 'node:assert/strict'
import {team,type Entry,type Room} from '../src/team.ts'
import {missions,currentRun,latest,requestFor,relaySummary,incomplete,rows} from '../src/client/mission.ts'
import {formFor} from '../src/client/plan-transfer.ts'

const make=(n:number):Entry=>({id:'x'+n,at:n,chain:true,stamp:'v1',state:'done',run:'a',role:team[n].role,question:'单独沟通',
  result:{reply:'解释文字',draft:{},pass:{},tool:'plan',revision:1}})
test('七岗各有任务选项和可编辑要求，未点选项不会带入',()=>{
  assert.equal(missions.length,team.length)
  assert.equal(new Set(missions.map(x=>x.title)).size,7)
  missions.forEach(({choices,focus},i)=>{
    const text=requestFor(i,[choices[0],focus[1]],'补充','确认后传入')
    for(const v of [team[i].job,choices[0],focus[1],'补充','确认后传入'])assert.ok(text.includes(v))
    assert.equal(text.includes('undefined'),false)
  })
})
test('换轮、换版本和未完成记录不会沿用旧成果',()=>{
  const history=[make(0),make(1),{...make(0),run:'b'}]
  const room:Room={version:8,note:'',next:1,stamp:'v1',stale:false,goal:'测试',brief:{},history}
  assert.equal(currentRun(room).length,1)
  assert.equal(latest(room,team[1].role),undefined)
  room.history.push({...make(1),run:'b',state:'uncertain',result:undefined})
  assert.equal(currentRun(room).length,1)
  assert.equal(latest(room,team[1].role)?.state,'uncertain')
  room.stamp='v2';room.stale=true
  assert.equal(currentRun(room).length,0)
  assert.equal(latest(room,team[0].role),undefined)
})
test('仅预填可审阅的教学摘要和已有结构化建议，不转交报价、原始对话和工具参数',()=>{
  const cost=make(3)
  cost.result!.pass={unpriced:true}
  cost.result!.draft={note:'报价',extra:'不在字段表中'}
  assert.equal(relaySummary(cost),'费用待核 是')
  assert.equal(rows(cost).length,1)
  const course=make(1)
  course.result!.draft={title:'古桥',activity:'记录桥拱',note:'内部'}
  assert.equal(relaySummary(course),'课程名称：古桥；教学活动：记录桥拱')
})
test('手册缺正文时明确提示，不把解释文字写进学生页',()=>{
  const entry=make(4)
  entry.result!.draft={intro:'导读'}
  assert.deepEqual(incomplete(4,entry),['学生任务'])
  const data={plan:{},book:{chapters:{}}} as any
  assert.equal(formFor(data,8,entry).fields[0].value,'')
  assert.equal(formFor(data,9,entry).fields[0].value,'导读')
})
