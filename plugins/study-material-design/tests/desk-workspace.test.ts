import {test} from 'node:test'
import assert from 'node:assert/strict'
import {arrange,bounds,displaySize,fitView,position,presets,ratioText,sameSize,sizeError,switchUnit,toCanvas,zoomAt,type Size} from '../src/client/desk/board/geometry.ts'
import {addCards,available,boardError,checkFile,frameLayers,makeCard,material,moveCards,reconcile,removeCards} from '../src/client/desk/board/model.ts'
import {scopeKey} from '../src/client/desk/board/storage.ts'
import type {DeskDoc} from '../src/client/desk/api.ts'
import type {DeskItem} from '../src/client/desk/items.ts'

const sample=():DeskDoc=>({
  access:{actorId:'m1',role:'owner',canWrite:true},projectId:'p1',assets:[],
  state:{items:[{id:'a',materialId:'poster',sizeIndex:0,versions:[{version:1,design:{title:'旧标题'}},{version:2,design:{title:'最新内容'}}]}]}
} as unknown as DeskDoc)
const long:Size={w:12,h:1,unit:'m'}

test('米、厘米、毫米数值准确，像素不能冒充物理规格，加长条幅需已有支持',()=>{
  assert.deepEqual(switchUnit(long,'cm'),{w:1200,h:100,unit:'cm'})
  assert.deepEqual(switchUnit(long,'mm'),{w:12000,h:1000,unit:'mm'})
  assert.ok(sameSize({w:14.8,h:21,unit:'cm'},{w:148,h:210,unit:'mm'}))
  assert.ok(!sameSize({...long,unit:'px'},long))
  assert.ok(!presets(false).some(o=>sameSize(o.size,long)))
  assert.ok(presets(true).some(o=>sameSize(o.size,long)))
  assert.equal(ratioText(long),'12 : 1')
  assert.equal(ratioText({w:7.5,h:10,unit:'cm'}),'3 : 4')
})
test('拒绝无效尺寸、过大或过细画幅和小数像素',()=>{
  for(const w of [0,-1,60.001,101,Infinity,NaN])assert.ok(sizeError({...long,w}))
  assert.ok(sizeError({w:7.5,h:10,unit:'px'}))
  assert.ok(sizeError({w:.5,h:5,unit:'mm'}))
  assert.equal(sizeError({w:35434,h:2953,unit:'px'}),'')
  assert.equal(sizeError(long),'')
})
test('多稿整理保留尺寸，适合画布不裁边，缩放以鼠标位置为中心',()=>{
  const cards=arrange([2/3,.7,148/210,12].map(r=>({x:0,y:0,...displaySize(r)})))
  const b=bounds(cards)
  assert.equal(cards[3].w/cards[3].h,12)
  assert.ok(cards[3].y>cards[1].h)
  for(const [w,h] of [[320,418],[1280,700]]){
    const view=fitView(cards,w,h)
    assert.ok(b.x*view.scale+view.x>0&&b.y*view.scale+view.y>0)
    assert.ok((b.x+b.w)*view.scale+view.x<w&&(b.y+b.h)*view.scale+view.y<h)
    const mouse={x:105,y:234}
    const p=toCanvas(view,mouse),q=toCanvas(zoomAt(view,mouse,view.scale*1.35),mouse)
    assert.ok(Math.hypot(p.x-q.x,p.y-q.y)<.0001)
  }
})
test('试排按同一倍率缩放两轴，留白或填满时均可调整取景',()=>{
  const source={x:40,y:-30,w:120,h:60}
  const s={w:300,h:300}
  const fit=position(source,s,'contain',{x:.5,y:.5})
  assert.deepEqual([fit.scale,fit.dx,fit.dy,fit.x,fit.y],[2.5,0,150,-100,150])
  const crop=position(source,s,'cover',{x:1,y:.5})
  assert.equal(crop.scale,5)
  assert.equal(crop.x+(source.x+source.w)*crop.scale,300)
  assert.equal(crop.y+source.y*crop.scale,0)
})
test('自由移动、移出、恢复和新增不改项目。工作区与项目、账号及授权范围绑定',()=>{
  const doc=sample(),snapshot=structuredClone(doc)
  const board=reconcile(doc)
  const first=board.cards[0]
  const moved=moveCards(board.cards,new Set([first.id]),{x:12,y:-24})
  assert.equal(moved[0].x,first.x+12)
  const hidden=removeCards(board,new Set([first.id]))
  assert.equal(reconcile(doc,hidden).cards.length,0)
  const note=makeCard({kind:'text',color:'#123456',value:'对照'},1)
  assert.equal(addCards(board,[note]).cards.length,2)
  assert.deepEqual(doc,snapshot)
  assert.notEqual(scopeKey(doc),scopeKey({...doc,projectId:'p2'}))
  assert.notEqual(scopeKey(doc),scopeKey({...doc,access:{...doc.access,actorId:'b'}}))
  assert.notEqual(scopeKey(doc),scopeKey({...doc,access:{...doc.access,canWrite:false}}))
})
test('组合锁定已保存的版本，只存引用。原稿失效或被移除时停止显示引用',()=>{
  const doc=sample(),board=reconcile(doc)
  const layers=frameLayers(doc,board.cards,{})
  assert.deepEqual(layers[0].source,{kind:'item',id:'a',version:2})
  assert.ok(!JSON.stringify(layers).includes('最新内容'))
  const item=(doc.state.items as DeskItem[])[0]
  item.versions.push({...item.versions[1],version:3,design:{title:'修改',background:null}})
  const source=layers[0].source
  if(source.kind!=='item')throw Error()
  assert.equal(material(doc,source)?.version,2)
  item.versions[1].blocked=true
  assert.ok(!available(doc,source))
  item.removedAt=Date.now()
  assert.equal(reconcile(doc,board).cards.length,0)
  assert.ok(!available(doc,board.cards[0].source))
})
test('本机素材只接收允许的图片类型，拒绝损坏、重复或过深的工作区记录',()=>{
  assert.ok(checkFile(new File(['x'],'a.svg',{type:'image/svg+xml'})))
  assert.ok(checkFile(new File([],'a.png',{type:'image/png'})))
  const board=reconcile(sample())
  assert.equal(boardError(board),'')
  assert.ok(boardError({...board,cards:[...board.cards,...board.cards]}))
  const item=board.cards[0]
  item.w=NaN
  assert.ok(boardError(board))
  let nested=reconcile(sample()).cards[0]
  for(let i=0;i<9;i++)nested=makeCard({kind:'frame',layers:[nested],name:'画板',paper:'#ffffff',offset:{x:.5,y:.5},fit:'cover',size:long},12)
  assert.ok(boardError({cards:[nested],hidden:[]}))
})
