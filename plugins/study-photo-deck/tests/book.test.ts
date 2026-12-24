import {test} from 'node:test'
import assert from 'node:assert/strict'
import {bookPage,bookCatalog,bookDefault} from '../src/handbook.ts'
import {blankBook,resizeBook,parseBook} from '../server/handbook-content.ts'
import {pageSize,isPaper,documentKind,papers,type Paper} from '../src/documents.ts'
import {buildDisplayLists} from '../src/deck-builder.ts'
import {classic,editions} from '../src/magazine.ts'
import {forest} from '../src/palette.ts'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {createServer} from 'node:net'
import {fileURLToPath} from 'node:url'
import {setTimeout as pause} from 'node:timers/promises'

test('稿件类型和手册尺寸严格区分，未指定类型的旧链接仍然读取方案',()=>{
  assert.equal(documentKind(undefined),'proposal')
  assert.throws(()=>documentKind('other'))
  for(const v of ['a5','letter','__proto__',null,0,{}])assert.equal(isPaper(v),false)
  for(const key of Object.keys(papers) as Paper[]) {
    const box=pageSize(key)
    assert.deepEqual([box.w,box.h].map(v=>Math.round(v*914400)),papers[key].map(v=>v*36000))
  }
})
test('研学手册 6–40 页始终包含日程、约定、探究和书写，保留学生的回顾页',()=>{
  const rule={title:'安全',body:'跟随老师'}
  for(let n=6;n<=40;n++){
    const tasks=Array.from({length:Math.ceil((n-(n>=7?5:4))/2)},(_,i)=>({heading:'观察任务'+i,body:'看叶子',bullets:['记录颜色'],question:'有什么新发现？'}))
    const data={cover:{title:'观察花园'},schedule:[{title:'观察'}],preparation:[rule,rule],rules:[rule,rule],tasks,closing:[{label:'问题',value:'描述你的发现'},{label:'总结',value:'分享故事'}]}
    const pages=parseBook(JSON.stringify(data),n)
    assert.equal(pages.length,n)
    for(const kind of ['timeline','cover','rules','closing','collage'])assert.ok(pages.some(p=>p.kind===kind))
    assert.ok(pages.some(p=>p.kind==='collage'&&p.kicker?.includes('观察记录')))
    assert.equal(pages.at(-1)!.kind,'closing')
    assert.equal(resizeBook(pages,Math.min(40,n+1)).at(-1),pages.at(-1))
    assert.throws(()=>parseBook(JSON.stringify({...data,tasks:[]}),n))
  }
})
test('竖版所有版式、字体与三种纸张的可编辑元素都留在页面内',()=>{
  const raw=blankBook()
  for(const key of Object.keys(papers) as Paper[]){
    const box=pageSize(key)
    for(const [i,s] of raw.entries()){
      const styles=[classic,...Object.keys(editions).map(k=>({...bookDefault,style:k as keyof typeof editions}))]
      for(const style of styles){
        for(const layout of Object.keys(bookCatalog.layoutsByKind[s.kind])){
          const spec=bookPage(s,key,i,raw.length,{...style,layouts:{[i]:layout}},{text:'E7C5D6'},[])
          const [list]=buildDisplayLists([spec],forest)
          const ids = new Set()
          for (const el of list!.items) {
            const label=key+' '+s.kind+' '+layout+' '+el.type
            assert.ok(el.x>=-.003 && el.y>=-.003 && el.w>=0 && el.h>=0 && el.x+el.w<=box.w+.003 && el.y+el.h<=box.h+.003,label)
            if (el.type==='text'){
              assert.ok(el.role && el.itemId && !ids.has(el.itemId),label)
              if(el.role==='text')assert.equal(el.color,'E7C5D6')
              ids.add(el.itemId)
            }
          }
        }
      }
    }
  }
})

test('同一项目两个稿件及不同项目分别存取，导出文件按稿件隔离',{timeout:40000},async t=>{
  const home = await mkdtemp(join(tmpdir(), 'deck-theme-'))
  const reserve = createServer()
  reserve.listen(0, '127.0.0.1')
  await once(reserve, 'listening')
  const address = reserve.address()
  assert(address && typeof address !== 'string')
  const port = address.port
  reserve.close()
  await once(reserve, 'close')
  const root = fileURLToPath(new URL('../', import.meta.url))
  const server = spawn(process.execPath, [...process.execArgv.filter(a => a !== '--test'), 'server/workspace.ts'], {
    cwd: root,
    env: {PATH: process.env.PATH, HOME: home, TMPDIR:home, YX_DECK_BIND:'127.0.0.1', YX_DECK_DATA_DIR:home, YX_DECK_WORKSPACE_PORT:String(port)},
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  t.after(async () => {
    if (server.exitCode == null && server.signalCode == null) {
      const stopped = once(server, 'exit')
      if (server.kill()) await stopped
    }
    await rm(home, {recursive:true, force:true})
  })
  const base = 'http://127.0.0.1:' + port
  for (let i = 0; i < 100; i++) {
    if (server.exitCode != null) assert.fail('workspace exited before test')
    if (await fetch(base + '/api/state?project=p_palette_test').then(async r => { await r.arrayBuffer(); return r.ok }, () => false)) break
    await pause(100)
  }
  const call=async(path:string,kind='',body?:object,id='p_Book',expected=200)=>{
    const r=await fetch(base+'/api/'+path+'?project='+id+(kind?'&document='+kind:''),body?{method:'POST',body:JSON.stringify(body)}:{})
    const data=await r.json() as any
    assert.equal(r.status,expected,path+' '+JSON.stringify(data.error))
    return data
  }
  await call('page/0','',{title:'项目方案'})
  const original=await call('state')
  const kind='handbook'
  const init=await call('state',kind)
  assert.equal(init.paper,'A5')
  assert.equal(original.document,'proposal')
  assert.notEqual(init.revision,original.revision)
  await call('config','handbook&document=proposal',{paper:'A4'},'p_Book',400)
  await call('config',kind,{paper:'A3'},'p_Book',400)
  await call('config','proposal',{paper:'A4'},'p_Book',400)
  await call('page/0',kind,{title:'学生记录本'})
  await call('config',kind,{paper:'B5',expectedRevision:init.revision},'p_Book',409)
  await call('config',kind,{roleColor:{role:'text',hex:'E7C5D6'}})
  await call('page/1/card-color',kind,{kind:'split',index:0,count:3,hex:'A1BCDE'})
  await call('page/1/item',kind,{itemId:'m1t1',dx:.2,dy:.4})
  for(const paper of ['B5','A4','A5']){
    await call('config',kind,{paper})
    const d=await call('state',kind)
    assert.equal(d.paper,paper)
    assert.equal(d.pages[1].cardColors['0'],'A1BCDE')
    assert.equal(d.paletteOverrides.text,'E7C5D6')
    assert.equal(d.pages[0].title,'学生记录本')
    assert.ok(Math.abs(d.itemOverrides[1].m1t1.dx-.2*papers[paper as Paper][0]/148)<.0001)
  }
  const exported=await call('export',kind,{})
  assert.ok(exported.file.endsWith('研学手册-A5.pptx'))
  const link=base+'/img?project=p_Book&p='+encodeURIComponent(exported.file)
  assert.equal((await fetch(link)).status,403)
  const bookFile=await fetch(link+'&document=handbook')
  assert.equal(bookFile.status,200)
  assert.ok((await bookFile.arrayBuffer()).byteLength>5000)
  assert.equal((await call('state','proposal')).revision,original.revision)
  assert.notEqual((await call('state',kind,undefined,'p_Book2')).pages[0].title,'学生记录本')
})

