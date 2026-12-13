import test from 'node:test'
import assert from 'node:assert/strict'
import { a5PriceMinor, decodeA5Art } from '../src/client/student-a5-art.ts'

test('A5 price uses the correct one-image price and rejects a missing or duplicate catalog row',()=>{
  const row={model:'gpt-image-2.6-flare',creditsPerImage:1.25}
  assert.equal(a5PriceMinor({pricing:{imageModels:[row,{model:'gpt-image-2.6-sunburst',creditsPerImage:10}]}}),1_250_000)
  assert.equal(a5PriceMinor({pricing:{imageModels:[row,row]}}),undefined)
  assert.equal(a5PriceMinor({pricing:{imageModels:[{...row,creditsPerImage:0}]}}),undefined)
})
test('A5 illustration panel data is bound to both document revisions and each approved PNG digest',()=>{
  const slot={slot:'cover',page:1,state:'review',attempt:1,canGenerate:true,digest:'f'.repeat(64)}
  const view={available:true,scope:{planningRevision:6,draftRevision:3},status:[slot]}
  assert.deepEqual(decodeA5Art(view,6,3),{available:true,status:[slot]})
  assert.equal(decodeA5Art(view,6,4),null)
  assert.equal(decodeA5Art({...view,status:[{...slot,digest:'x'}]},6,3),null)
  assert.equal(decodeA5Art({...view,status:[slot,slot]},6,3),null)
})

test('待核对只能查原任务或显式选择无图，迟到图片需本人采用',async()=>{
  const {registerTsx}=await import('./load-tsx.ts')
  const hooks=registerTsx()
  const {StudentA5ArtSlot}=await import('../src/client/StudentA5Illustrations.tsx')
  hooks.deregister()
  const {renderToStaticMarkup}=await import('react-dom/server')
  const pending={slot:'cover',page:1,state:'pending',attempt:1,canGenerate:false}
  const decode=(data:unknown)=>decodeA5Art({available:true,scope:{planningRevision:6,draftRevision:3},status:[data]},6,3)
  const calls:unknown[][]=[]
  const slot=(data:unknown)=>StudentA5ArtSlot({s:decode(data)!.status[0],endpoint:'/test',available:true,busy:false,price:500,act:(...args)=>calls.push(args)})
  const html=(data:unknown)=>renderToStaticMarkup(slot(data))
  const walk=(node:any,label:string):void=>{
    if(Array.isArray(node)){for(const child of node)walk(child,label);return}
    if(!node?.props)return
    if(node.type==='button'&&node.props.children===label)node.props.onClick()
    else walk(node.props.children,label)
  }
  assert.match(html(pending),/结果尚未确认/)
  assert.doesNotMatch(html(pending),/单张重做|生成插画|未扣工作台积分/)
  const rejected={...pending,rejectedReason:'dimensions'}
  assert.match(html(rejected),/尺寸不合要求，.*未扣工作台积分/)
  walk(slot(rejected),'查询进度')
  walk(slot(rejected),'保留无图')
  assert.deepEqual(calls.map(c=>c.slice(1)),[['reconcile'],['decision',{choice:'skip-pending',expectedAttempt:1}]])
  const skipped={...pending,skipArt:true}
  assert.doesNotMatch(html(skipped),/>保留无图<|单张重做/)
  assert.match(html(skipped),/已保留无图，可继续出件/)
  const digest='e'.repeat(64)
  const late={...skipped,state:'review',digest}
  assert.match(html(late),/已收到插画，目前保留无图/)
  assert.match(html(late),/查看插画/)
  walk(slot(late),'采用插画')
  assert.deepEqual(calls.at(-1)?.slice(1),['decision',{choice:'adopt',digest}])
  for(const bad of [{...pending,canGenerate:true},{...pending,attempt:0},{...pending,rejectedReason:'guessed'},
                    {...pending,skipArt:'true'},{...late,state:'accepted'}]) assert.equal(decode(bad),null)
})
