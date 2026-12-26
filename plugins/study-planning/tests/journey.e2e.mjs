import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('EXP12 一日往返、已确认选项、保存被拒时的反馈和章节建议入口', async t => {
  const bundle = await build({bundle:true, write:false, jsx:'automatic', platform:'browser',
    stdin:{resolveDir:process.cwd(), loader:'tsx', contents:`
      import {createRoot} from 'react-dom/client'
      import {RequirementsStage} from './src/client/stages/Requirements.tsx'
      import {Suggestions} from './src/client/stages/Suggestions.tsx'
      const root = createRoot(document.getElementById('app'))
      const fields = {
        startDate:{type:'date',label:'开始日期'},endDate:{type:'date',label:'结束日期',core:true},
        schoolStage:{type:'enum',label:'学校学段',options:[{value:'junior', label:'初中'}]},
        budgetBasis:{type:'enum',label:'收费口径',options:[{value:'students', label:'学生'}]}
      }
      const snap={fields,requirements:{startDate:{value:'2027-04-16',source:'user',status:'confirmed'}},suggestions:[
        {kind:'proposal',key:'m05',label:'课程目标',suggestionId:'sg_test',after:'古桥观察'}],revision:1}
      window.render=()=>root.render(<><RequirementsStage ctx={ctx}/><Suggestions ctx={ctx} kind="proposal"/></>)
      const ctx={snap,post:(path,body)=>window.choice={path,body},patch:async body=>{
        if(window.refuse) return false
        for(const [k,v] of Object.entries(body.requirements)) snap.requirements[k]={...v,status:'confirmed',source:'user'}
        snap.revision++; window.render();return true
      }}
      window.snapshot=snap;window.render()
    `}})
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  page.setDefaultTimeout(2500)
  await page.setContent('<div id="app"></div>')
  await page.addScriptTag({content:bundle.outputFiles[0].text})
  const end=page.locator('#sp-req-endDate')
  await end.fill('2027-04-16')
  await end.blur()
  assert.equal(await page.evaluate(()=>window.snapshot.requirements.endDate?.value),'2027-04-16')
  await end.fill('2027-04-17')
  await end.blur()
  await page.getByRole('button',{name:'当天往返'}).click()
  assert.equal(await page.evaluate(()=>window.snapshot.requirements.endDate?.value),'2027-04-16')
  for (const [key,value] of [['schoolStage','junior'],['budgetBasis','students']]){
    const input=page.locator('#sp-req-'+key)
    await input.selectOption(value)
    assert.equal(await input.inputValue(),value)
    assert.equal(await page.evaluate(k=>window.snapshot.requirements[k]?.value,key),value)
  }
  await page.getByRole('button',{name:'采用',exact:true}).click()
  assert.equal(await page.evaluate(()=>window.choice.path),'suggestions/sg_test/decision')
  await page.evaluate(()=>window.refuse=true)
  await end.fill('2027-04-17')
  await end.blur()
  await page.getByRole('alert').filter({hasText:'未保存'}).waitFor()
})
