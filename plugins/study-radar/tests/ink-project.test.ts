import {test} from 'node:test'
import assert from 'node:assert/strict'
import type {Opportunity} from '../src/client/api.ts'
import {fromNotice,initialFields} from '../src/client/project.ts'

const notice={noticeId:'n1',provider:'local',version:3,title:'古桥研学',buyer:'采购中心',deadlineDate:'2027-02-01',budgetCny:320000} as Opportunity
const values=initialFields(notice)

test('采购单位、截止日、采购总金额不当作学生学校、出发日或人均预算',()=>{
  assert.equal(values.school,'')
  assert.match(values.notes,/采购总预算 320000 元/)
  assert.match(values.notes,/投标截止 2027-02-01/)
  assert.deepEqual(Object.keys(values).sort(),['name','notes','school','theme'])
})

test('拒绝隐藏、演示和过期公告',async()=>{
  for(const key of ['hidden','demo','detailStale']){
    await assert.rejects(fromNotice({...notice,[key]:true},values),/请核对/)
  }
})

test('按来源和公告编号跨页找已有项目，不能覆盖用户已保存的字段',async t=>{
  const row={name:'已有项目',projectId:'p_1',extra:{radarNotice:{id:'n1',provider:'local',version:2}}}
  const calls:string[]=[]
  t.mock.method(globalThis,'fetch',async (url:string,options:RequestInit)=>{
    assert.equal(options.method,'GET')
    calls.push(url)
    if(url.endsWith('/planning'))return Response.json({revision:2,requirements:{}})
    return Response.json({total:2,projects:[url.endsWith('offset=0')?{...row,workspaceId:'team'}:row]})
  })
  assert.equal((await fromNotice(notice,values)).projectId,'p_1')
  assert.equal(calls.length,3)
})

test('初次写入失败后只续填未写入的第零版，保留已有字段并使用待确认状态',async t=>{
  const row={name:'已有项目',projectId:'p_1',extra:{radarNotice:{id:'n1',provider:'local',version:3}}}
  let patches=0
  t.mock.method(globalThis,'fetch',async (url:string,options:RequestInit)=>{
    if(options.method==='PATCH'){
      patches++
      assert.deepEqual(JSON.parse(String(options.body)),{expectedRevision:0,requirements:{notes:{value:values.notes,status:'pending'}}})
      return Response.json({}, {status:409})
    }
    return Response.json(url.endsWith('/planning')?{revision:0,requirements:{theme:{value:'保留主题'}}}:{total:1,projects:[row]})
  })
  await assert.rejects(fromNotice(notice,{...values,theme:'新主题'}),/新版本/)
  assert.equal(patches,1)
})
