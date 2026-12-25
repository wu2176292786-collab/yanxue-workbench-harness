import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

test('校稿行框与编辑、出图共用同一份布局算法',()=>{
  const read = (path:string)=>readFileSync(new URL(path,import.meta.url),'utf8')
  assert.equal(read('../src/client/desk/layout.ts'),read('../../../study-mock/server/src/studio/desk/layout.ts'))
})

test('审稿图和插件共用矢量图层及文件名规则',()=>{
  const read = (path:string)=>readFileSync(new URL(path,import.meta.url),'utf8')
  for (const file of ['artwork.ts','pictureText.ts','coast.ts','framing.ts','sampleName.ts','palette.ts','transfer.ts']) {
    assert.equal(read('../src/client/desk/'+file),read('../../../study-mock/server/src/studio/desk/'+file))
  }
})
