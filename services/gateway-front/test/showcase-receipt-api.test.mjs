import test from 'node:test'
import assert from 'node:assert/strict'
import { crc32, deflateSync } from 'node:zlib'
function chunk(name, data) {
  const b = Buffer.alloc(12 + data.length)
  b.writeUInt32BE(data.length)
  b.write(name, 4)
  data.copy(b, 8)
  b.writeUInt32BE(crc32(b.subarray(4,-4)), b.length - 4)
  return b
}
function image(width=640, len=(width*3+1)*360) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(360,4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), chunk('IHDR',header),
    chunk('IDAT',deflateSync(Buffer.alloc(len))), chunk('IEND',Buffer.alloc(0))])
}
import { createHash } from 'node:crypto'
import { createShowcaseReceiptHandler as create } from '../src/showcase-receipt-api.ts'
const key = 'z'.repeat(48)
const q = {requestKey:'job:1:1', requestSha:'a'.repeat(64)}
const caller = {tenantId:'t',instanceId:'i',actorId:'a'}
const authorize = async (k,query) => k === key && query.requestKey === q.requestKey && query.requestSha === q.requestSha ? caller : null
const hash = b => createHash('sha256').update(b).digest('hex')
async function check(response,status,state) {
  assert.equal(response.status,status)
  assert.match(response.headers.get('cache-control'),/no-store/)
  assert.deepEqual(await response.json(),{state})
}
test('reject malformed and forged scopes; no lookup until per-attempt authorization',async()=>{
  let reads=0
  const read = create({authorize,lookup:()=>{reads++;return null}})
  for(const k of [null,'','x'.repeat(48)]) await check(await read(k,q),403,'denied')
  for(const bad of [null,{}, {...q,tenantId:'x'}, {...q,requestKey:'a\0'}, {...q,requestSha:'A'.repeat(64)}])
    await check(await read(key,bad),400,'invalid')
  await check(await read(key,{...q,requestSha:'b'.repeat(64)}),403,'denied')
  await check(await read(key,{...q,requestKey:'other'}),403,'denied')
  assert.equal(reads,0)
})
test('scope derives from auth; lifecycle never confuses missing with not dispatched',async()=>{
  for(const [s,status] of [['not-found',404],['reserved',202],['unknown',409],['not-dispatched',422]]) {
    const read=create({authorize,lookup:scope=>{
      assert.deepEqual(scope,{...q,tenantId:'t',instanceId:'i'})
      return s==='not-found'?null:{state:s,updatedAt:1}
    }})
    await check(await read(key,q),status,s)
  }
})
test('completed PNG bytes and verified digest only',async()=>{
  const png=image()
  const read=create({authorize,lookup:()=>({state:'completed',updatedAt:1,png,sha256:hash(png)})})
  const result=await read(key,q)
  assert.equal(result.status,200)
  assert.equal(result.headers.get('content-type'),'image/png')
  assert.equal(result.headers.get('x-showcase-sha256'),hash(png))
  assert.match(result.headers.get('cache-control'),/no-store/)
  assert.deepEqual(Buffer.from(await result.arrayBuffer()),png)
})
test('corrupt, contradictory, undersized, unrecognized and failed reads fail closed',async()=>{
  for(const row of [{state:'completed',png:image(),sha256:'bad'}, {state:'reserved',png:image()},
    {state:'arbitrary'}, ...[image(639),image(640,1),Buffer.from('bad')].map(png=>({state:'completed',png,sha256:hash(png)}))])
    await check(await create({authorize,lookup:()=>({...row,updatedAt:1})})(key,q),503,'unavailable')
  await check(await create({authorize,lookup:()=>{throw Error('secret')}})(key,q),503,'unavailable')
})
