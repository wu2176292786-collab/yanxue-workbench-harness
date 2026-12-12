import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { patchToolOutput } from './patch-tool-output.mjs'

const host = `function resultText(node,formatImage){return node.x}\n`

function evalBundle(src) {
  // 在干净沙箱里执行补丁产物，返回 resultText
  const sandbox = {}
  vm.createContext(sandbox)
  new vm.Script(`${src}\nthis.__rt = resultText`).runInContext(sandbox)
  return sandbox.__rt
}

test('补丁产物是合法 JS（锁 2026-12-11 转义事故：\\n 不能在产物里变成字面换行）', () => {
  const patched = patchToolOutput(host)
  assert.doesNotThrow(() => new vm.Script(patched), 'patched bundle must parse')
})

test('网关错误渲染成人话，原文的机器字段不外泄', () => {
  const resultText = evalBundle(patchToolOutput(host))
  const node = {
    isError: true, name: 'generate_image',
    content: [{ type: 'text', text: 'image request failed (502): {"error":{"message":"[YX:upstream_error] x","type":"yanxue_gateway_error","request_id":"req_abc"}}' }],
    error: { message: '' },
    args: { text: () => '' },
  }
  const out = resultText(node, (x) => x)
  assert.equal(out, '模型服务暂时不可用，请稍后再试')
  assert.ok(!String(out).includes('request_id') && !String(out).includes('yanxue_gateway_error'))
})

test('非网关错误保留原文/原有路径，不误伤', () => {
  const resultText = evalBundle(patchToolOutput(host))
  const node = {
    isError: true, name: 'generate_image',
    content: [{ type: 'text', text: '磁盘满了' }],
    error: { message: '磁盘满了' },
    args: { text: () => '' },
  }
  // 普通中文错误不是机器码、不是网关错误：落不到任何替换分支，返回 undefined 走原渲染
  const out = resultText(node, (x) => x)
  assert.ok(!String(out ?? '').includes('模型服务'), `unexpected rewrite: ${out}`)
})

test('补丁幂等，锚点缺失报错', () => {
  const patched = patchToolOutput(host)
  assert.equal(patchToolOutput(patched), patched)
  assert.throws(() => patchToolOutput('function other(){}'), /renderer/)
})
