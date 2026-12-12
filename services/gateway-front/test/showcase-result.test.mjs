import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeShowcaseResult as parse } from '../src/showcase-result.ts'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const image = { b64_json:png }
const json = value => Buffer.from(JSON.stringify(value))
const inline = b64_json => json({data:[{b64_json}]})
const reject = payload => assert.deepEqual(parse(payload), {kind:'unknown'})

test('accepts one inline candidate without interpreting URL metadata; ledger verifies dimensions', () => {
  const expected = {kind:'png',bytes:Buffer.from(png,'base64')}
  assert.deepEqual(parse(inline(png)),expected)
  assert.deepEqual(parse(new Uint8Array(json({data:[{...image,url:'invalid:'}]}))),expected)
})
test('missing, URL-only, error, ambiguous or malformed responses never signal retry', () => {
  for (const data of [undefined, null, [], {}, [null], [{url:'https://example.invalid'}],
    [image,image], [image,null], [{...image,error:'bad'}]]) reject(json({data}))
  reject(json({data:[image],error:{}}))
  for (const input of [undefined, null, {}, Buffer.alloc(0),Buffer.from('{')]) reject(input)
  const bad = json({data:[image],note:'X'})
  bad[bad.indexOf('X"')] = 0xff
  reject(bad)
})
test('requires canonical base64 and PNG framing', () => {
  for (const value of [null, 1, {}, '', png.slice(0,-1), png.slice(0,-2)+'J=', png+'    ',
    png.replace('+','-'), 'data:image/png;base64,'+png, Buffer.alloc(80).toString('base64'),
    Buffer.from(png,'base64').subarray(0,-1).toString('base64')]) reject(inline(value))
})
test('bounds raw envelope and decoded bytes independently', () => {
  reject(Buffer.alloc(12*1024*1024))
  const oversized = Buffer.alloc(8*1024*1024+1)
  const sample = Buffer.from(png,'base64')
  oversized.set(sample)
  oversized.set(sample.subarray(-12), oversized.length-12)
  reject(inline(oversized.toString('base64')))
})
