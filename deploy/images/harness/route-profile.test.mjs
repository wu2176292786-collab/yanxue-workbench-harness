import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { routeProfile, normalizeRoutedBase, extractUserLayer, composeProfilePatch } from './user-layer.mjs'
const base = readFileSync(new URL('../../profiles/study-lite/cordis.patch.yml', import.meta.url),'utf8')
const flash = 'MiniMax-M3.1-Flash'
const models = [flash,'qwen-4','yx-agent','yx-reasoning'].map(id=>({id,kind:'text'}))
const routed = saved => routeProfile(base,saved,{models})
test('首次启用和旧镜像默认值都选择 yx-agent，重复启动不堆积',()=>{
  const fresh=routed('')
  assert.match(fresh,/model: "yx-agent"/)
  assert.equal(routed(base),fresh)
  assert.equal(routed(fresh),fresh)
  assert.equal(normalizeRoutedBase(fresh,base),base)
})
test('保留旧版原地选择、手动切换分析组以及切回单模型',()=>{
  const prior=base.replace(flash,'qwen-4')
  const personal=routed(prior)
  assert.match(personal,/model: "qwen-4"/)
  assert.equal(routed(personal),personal)
  for(const model of [flash,'yx-reasoning']){
    const changed=personal.replace('"qwen-4"',model)
    assert.ok(routed(changed).includes('model: "'+model+'"'))
  }
})
test('显式用户层不丢失，拒绝注入或失效模型',()=>{
  const saved=composeProfilePatch(routed(''),'- id: locale\n  config:\n    preference: en')
  assert.match(extractUserLayer(normalizeRoutedBase(saved,base),base).userLayer,/preference: en/)
  assert.equal(routed(base.replace(flash,'gone')),routed(''))
  assert.equal(routed(base.replace(flash,'qwen-4 # gone')),routed(''))
})
test('无目录、组被撤销或只剩同名图像模型时回到原默认',()=>{
  for(const cat of [null, {models:[]}, {models:[{id:'yx-agent',kind:'image'}]}])
    assert.equal(routeProfile(base,routed(''),cat),base)
})
test('旧版界面保存过 Flash，不能因它与旧默认同名而丢弃手选值', () => {
  const edited = base.replace('    preference: zh', '    preference: "zh"')
  assert.notEqual(edited, base)
  assert.ok(routed(edited).includes('model: "' + flash + '"'))
  assert.equal(routed(composeProfilePatch(base, '- id: custom')), routed(''))
})
