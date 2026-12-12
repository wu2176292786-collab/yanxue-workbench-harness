import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { verifyShowcaseProof } from '../src/showcase-proof.ts'

const secret = '0123456789abcdef'.repeat(2)
const bindings = {
  tenantId: 'org', instanceId: 'inst', projectId: 'project', model: 'provider/model',
  actorId: 'reviewer', requestKey: 'job:1:1', page: 1, attempt: 1, maxCostMinor: 25,
  sourceSha: 'a'.repeat(64), imageSha: 'b'.repeat(64), promptSha: 'c'.repeat(64),
}
const claims = { purpose: 'yx-showcase-page-v1', ...bindings, iat: 100, exp: 220 }
const sign = payload => payload + '.' + createHmac('sha256', secret).update(payload).digest('base64url')
const raw = data => sign(Buffer.from(data).toString('base64url'))
const token = (patch = {}) => raw(JSON.stringify({ ...claims, ...patch }))
const check = (proof, expected = bindings, now = 100) => verifyShowcaseProof(proof, secret, expected, now)

test('valid at issuance, never before issuance or at expiration', () => {
  assert.deepEqual(check(token()), claims)
  assert.deepEqual(check(token(), bindings, 219), claims)
  for (const t of [99, 220, NaN, 100.1]) assert.equal(check(token(), bindings, t), null)
  for (const patch of [{iat:99}, {exp:100}, {iat:'100'}, {exp:101.2}, {purpose:'other'}, {role:'admin'}]) {
    assert.equal(check(token(patch)), null)
  }
})

test('binds every field independently to trusted values', () => {
  for (const [key, value] of Object.entries(bindings)) {
    const changed = typeof value === 'number' ? value + 1 : key.endsWith('Sha') ? 'd'.repeat(64) : value + '2'
    assert.equal(check(token(), {...bindings, [key]:changed}), null, key)
    assert.equal(check(token({[key]:changed})), null, key)
    assert.equal(check(token({[key]:undefined}), {...bindings, [key]:undefined}), null, key)
  }
})

test('rejects invalid types and ranges even when issuer and caller agree', () => {
  const cases = {
    page:[0,181,'1',false,1.1], attempt:[0,4], maxCostMinor:[-1,0,1.2,2**53],
    actorId:['','x y',null,{},['x'],'x'.repeat(257)], imageSha:['A'.repeat(64), 'a'.repeat(63)],
  }
  for (const [key, values] of Object.entries(cases)) for (const value of values) {
    const patch = {[key]:value}
    assert.equal(check(token(patch), {...bindings,...patch}), null, key)
  }
  const boundary = {page:180, attempt:3, maxCostMinor:1}
  assert.ok(check(token(boundary), {...bindings,...boundary}))
})

test('rejects malformed tokens, altered MACs, ambiguous encodings and bad keys', () => {
  const valid = token()
  const [body, mac] = valid.split('.')
  for (const invalid of [undefined, [], {}, '', 'x'.repeat(16385), valid+'.', valid+'=', valid+'\n',
    body+'.'+(mac[0]==='A'?'B':'A')+mac.slice(1), 'x'+valid, sign(body+'='), raw('{'), raw('null'),
    raw('{"page":2,'+JSON.stringify(claims).slice(1)), raw([255])]) {
    assert.equal(check(invalid), null)
  }
  for (const key of [null, 'short', 'x'.repeat(32)]) assert.equal(verifyShowcaseProof(valid,key,bindings,100), null)
})

test('accepts a real spawner approval and rejects changed rendering instructions', async () => {
  const { issueShowcaseApproval } = await import('../../spawner/src/showcase-approval.ts')
  const {actorId, tenantId, instanceId, projectId, ...scope} = bindings
  const proof = issueShowcaseApproval({
    session:{userId:actorId, tenantId}, instance:{id:instanceId,user_id:actorId,tenant_id:tenantId},
    projectId, humanApproved:true,
  }, scope, secret)
  assert.equal(verifyShowcaseProof(proof,secret,bindings)?.actorId, actorId)
  assert.equal(verifyShowcaseProof(proof,secret,{...bindings,promptSha:'0'.repeat(64)}), null)
})
