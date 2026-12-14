import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {registerTsx} from './load-tsx.ts'
import {a5Base,authorForm,checkForm,decodeFiles,decodeSaved,decodeView,fromCourse,makeWrite,proofAllowed,type A5View} from '../src/client/student-a5-draft.ts'
import type {ItineraryItem} from '../src/client/api.ts'

const hooks=registerTsx()
const {StationPreview}=await import('../src/client/StudentA5.tsx')
hooks.deregister()

const course={itemId:'A',title:'森林侦探',kind:'course',objective:'内部费用',risk:'教师名单',assessment:'非公开'} as ItineraryItem
const view:A5View={
  planningRevision:4,draftRevision:0,stale:false,draft:null,assessment:null,canRender:true,courses:[{id:'A',time:'09:30'}],
  source:{projectId:'p_demo',sourceRevision:4,title:'森林一日',grade:'四年级',date:null,venue:'自然公园',meetingPoint:null,
    schedule:[{time:'09:30',activity:'校门集合'}],pending:['活动日期待确认'],safety:[],checklist:[]},
}
test('按项目和版本核对草稿；未声明排版能力则隐藏，不接受混入的旧稿',()=>{
  assert.equal(decodeView({...view,canRender:'true'},'p_demo').canRender,false)
  assert.throws(()=>decodeView(view,'p_elsewhere'))
  assert.throws(()=>decodeView({...view,planningRevision:5},'p_demo'))
  assert.throws(()=>decodeView({...view,stale:true,draft:{}},'p_demo'))
})
test('学生版只提交手册核对项和所选课程，不带身份、内部备注、项目事实或插画结果',()=>{
  const form=authorForm(view)
  assert.ok(checkForm(view,form))
  form.stations=[{...fromCourse(course),steps:['  看图 ','','比较 '],illustrationBrief:'   '}]
  form.meetingPoint='校门'
  assert.equal(checkForm(view,form),'')
  const body=makeWrite(view,form)
  assert.deepEqual(body,{expectedPlanningRevision:4,expectedDraftRevision:0,
    review:{meetingPoint:'校门',checklist:[],safety:[],scheduleLabels:{'09:30':'校门集合'},stationIds:['A']},
    selection:{stations:[{id:'A',title:'森林侦探',goal:'',question:'',steps:['看图','比较'],evidencePrompt:'',recordPrompts:[]}],reflectionPrompts:[]}})
  form.stations[0].question='问'.repeat(43)
  assert.match(checkForm(view,form),/42/)
  form.stations[0].id='another'
  assert.match(checkForm(view,form),/核对/)
})
test('保存结果绑定到新版本，拒绝落后版本或资料越界',()=>{
  const draft={...view.source,sourceRevision:5,draftRevision:1,stations:[fromCourse(course)],reflectionPrompts:[]}
  const result={planningRevision:5,draft,pages:[6,7],assessment:{ready:false,issues:[]}}
  assert.equal(decodeSaved(result,'p_demo',view).planningRevision,5)
  assert.throws(()=>decodeSaved({...result,pages:[21]},'p_demo',view))
  assert.throws(()=>decodeSaved(result,'p_demo',{planningRevision:6,draftRevision:2}))
})
test('校样只放行可标注的未定事项，不能漏掉安全和题目缺项',()=>{
  for(const code of ['pending','date_missing','venue_missing','meeting_missing','safety_missing','steps_missing','layout_station_count']){
    assert.equal(proofAllowed({ready:false,issues:[{code,path:'',message:'待核对'}]}),['pending','date_missing','venue_missing','meeting_missing'].includes(code))
  }
  assert.equal(proofAllowed(null),false)
  assert.equal(proofAllowed({ready:false,issues:[]}),false)
})
test('只接受同一项目、同一套文件、同一种校样状态的下载地址',()=>{
  const dir=a5Base('p_demo')+'/files/'+'a'.repeat(64)+'/'
  const files={mode:'proof',pdfUrl:dir+'b'.repeat(64)+'.pdf',docxUrl:dir+'c'.repeat(64)+'.docx'}
  assert.equal(decodeFiles(files,'p_demo',true).mode,'proof')
  assert.throws(()=>decodeFiles(files,'p_demo',false))
  assert.throws(()=>decodeFiles(files,'p_x',true))
  assert.throws(()=>decodeFiles({...files,docxUrl:files.docxUrl.replace('a'.repeat(64),'d'.repeat(64))},'p_demo',true))
  assert.throws(()=>decodeFiles({...files,pdfUrl:'https://example.invalid'+files.pdfUrl},'p_demo',true))
})
test('站点预览同时保留题目、操作、证据和安全提醒，插画说明不印进页面',()=>{
  const html=renderToStaticMarkup(createElement(StationPreview,{index:0,station:{...fromCourse(course),question:'叶形有什么差别？',
    steps:['观察','比较'],safety:'不采摘',evidencePrompt:'画出叶片',recordPrompts:['<叶片>'],illustrationBrief:'画面的制作要求'}}))
  for(const label of ['叶形有什么差别','观察','比较','不采摘','画出叶片','&lt;叶片&gt;'])assert.ok(html.includes(label))
  assert.doesNotMatch(html,/画面的制作要求|内部费用|教师名单/)
})

test('五站建议使用不同练习，记录题重复时提示运营核对，不改手写正文',async()=>{
  const {askForQuestions,repeatedRecords}=await import('../src/client/student-a5-draft.ts')
  const stations=Array.from({length:5},(_,i)=>({...fromCourse(course),recordPrompts:[i===2?' 我看见什么?':'我看见什么？']}))
  const before=structuredClone(stations)
  assert.deepEqual(repeatedRecords(stations),[1,2,3,4,5])
  const hints=stations.map((s,i)=>askForQuestions('p_demo',view,s,i))
  assert.equal(new Set(hints).size,5)
  for(const hint of hints) {
    assert.match(hint,/本站特有的对象/)
    assert.doesNotMatch(hint,/内部费用表|教师名单|非公开/)
  }
  assert.deepEqual(stations,before)
  assert.deepEqual(repeatedRecords(stations.map((s,i)=>({...s,recordPrompts:['本站第'+i+'个问题']}))),[])
})
