import test from 'node:test'
import assert from 'node:assert/strict'
import {checkPage,manualReview} from '../src/showcase-checks.ts'
import {readOpaquePng} from '../src/showcase-png.ts'
import {crc32} from 'node:zlib'
import {png} from './showcase.test.ts'

const observed=(...values:string[])=>values.map(text=>({text,confidence:.97}))
test('a date change does not accuse the unchanged student and teacher counts',()=>{
  const row='2027-04-16，100 名学生、5 名教师'
  assert.deepEqual(checkPage([row],observed('2027-04-18，100 名学生、5 名教师')),[
    {kind:'date',expected:'2027-04-16',status:'changed',observed:'2027-04-18'},
    {kind:'people',expected:'100 名学生、5 名教师',status:'matched'},
  ])
  assert.deepEqual(checkPage([row],observed('2027-04-16，5 名学生、100 名教师')),[
    {kind:'people',expected:'100 名学生、5 名教师',status:'changed',observed:'5 名学生、100 名教师'},
    {kind:'date',expected:'2027-04-16',status:'matched'},
  ])
  assert.ok(checkPage([row],observed('2027-04-18 100名学生和5名教师')).every(c=>c.status==='uncertain'))
})
test('multiple lines, schedule context, duplicated text and safety substitutions are compared as paragraphs',()=>{
  const checks=checkPage(['安全提示：雨天改室内标本观察','08:00–09:10 集合与往程','五站记录表（食物网图）、互评表'],observed(
    '安全提示：雨天改变室内','标本观察','08:00-09:10 集合与住宿','五站记录表（食物网图图）、互评表'))
  assert.deepEqual(checks.map(c=>[c.kind,c.status]),[['safety','changed'],['date','changed'],['text','changed']])
  assert.equal(checks[0].observed,'安全提示：雨天改变室内标本观察')
})
test('missing/ambiguous/weak OCR and unsupported copy stay manual, never interpreted as a positive match',()=>{
  const source='集合时间 09:00'
  assert.equal(checkPage([source],observed(source,source))[0].status,'uncertain')
  assert.equal(checkPage([source],[{text:source,confidence:.35}])[0].status,'uncertain')
  assert.equal(checkPage([source],observed('无关内容'))[0].status,'uncertain')
  const result=manualReview([source],[source])
  assert.equal(result.state,'needs-review')
  assert.deepEqual(result.checks.map(c=>c.status),['uncertain','protected'])
  assert.deepEqual(manualReview(['课程介绍']).checks,[{kind:'text',status:'uncertain',expected:''}])
})
test('unsupported PNGs fail closed including checksum, dimensions, interlace, and over-inflation',()=>{
  const bad=png(8,8,8)
  bad[36]^=1
  assert.throws(()=>readOpaquePng(bad))
  for(const [offset,value] of [[16,100_000],[24,16],[25,3],[28,1]]){
    const input=png(8,8,8)
    if(offset===16)input.writeUInt32BE(value,offset)
    else input[offset]=value
    input.writeUInt32BE(crc32(input.subarray(12,29)),29)
    assert.throws(()=>readOpaquePng(input))
  }
  const inflated=png(8,8,8,1280,720)
  inflated.writeUInt32BE(640,16);inflated.writeUInt32BE(360,20)
  inflated.writeUInt32BE(crc32(inflated.subarray(12,29)),29)
  assert.throws(()=>readOpaquePng(inflated))
})
