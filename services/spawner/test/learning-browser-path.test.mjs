import { test } from 'node:test'
import assert from 'node:assert/strict'
import { proofPath } from '../src/proxy/browser-proof.ts'

test('企业空间的学习请求进入已有的浏览器身份核验流程，并保留查询参数', () => {
  for (const path of ['settings', 'snapshot', 'candidates?limit=20', 'candidates/ca_1/decision',
    'ledger?limit=100', 'ledger/lg_1/rollback?scope=shared', 'memory', 'methods?state=all', 'reviews']) {
    assert.equal(proofPath('/study/api/learning/' + path), '/api/learning/' + path)
  }
  for (const path of ['/study/api/learnings', '/study/api/learning-admin', '/api/learning/settings', '/internal/learning/admin']) {
    assert.equal(proofPath(path), null)
  }
})
