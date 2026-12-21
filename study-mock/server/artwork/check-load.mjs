// Serial worker benchmark. This does not exercise the web gateway or container memory limit.
import { readFileSync,writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { processArtwork } from '../src/studio/artwork.ts'
import assert from 'node:assert/strict'
const source='poster/seed-naturalist-01.jpg'
const buf=readFileSync(new URL('../../../template-refs/'+source,import.meta.url))
const run=()=>processArtwork(buf,'upscale','poster',{w:420,h:594,unit:'mm'})
const ms=[]
let signature,original
for(let i=0;i<30;i++){
  const t=performance.now()
  const job=run()
  if(!i) await assert.rejects(run(),{code:'artwork_busy'})
  const out=await job
  ms.push(Math.ceil(performance.now()-t))
  original=out.original
  assert.ok(original.width*original.height>=1000000)
  const hash=createHash('sha256').update(out.data,'base64').digest('hex')
  signature??=hash
  assert.equal(signature,hash)
}
const report={source,original,signature,jobs:ms.length,p95Ms:[...ms].sort((a,b)=>a-b)[28],rejectedConcurrent:true,ms}
console.log(JSON.stringify(report))
writeFileSync(process.argv[2],JSON.stringify(report,null,2))
assert.ok(report.p95Ms<=10000)
