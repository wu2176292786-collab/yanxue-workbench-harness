import assert from 'node:assert/strict'
import test from 'node:test'
import { looksLikeGatewayError, plainGatewayErrorText } from './plain-gateway-error.mjs'

test('[YX:code] 前缀换成人话（T2 回归）', () => {
  assert.equal(plainGatewayErrorText('[YX:upstream_error] 模型服务暂时不可用'), '模型服务暂时不可用，请稍后再试')
  assert.equal(plainGatewayErrorText('[YX:rate_limited] x（HTTP 429）'), '请求太频繁，请稍后再试')
  assert.equal(plainGatewayErrorText('[YX:image_quota_exhausted]'), '今日生图张数已用完')
})

test('网关 JSON 原文（yanxue_gateway_error + request_id）不暴露机器字段', () => {
  const raw = 'image request failed (502): {"error":{"message":"[YX:upstream_error] 服务暂时不可用","type":"yanxue_gateway_error","code":"upstream_error","request_id":"req_abc123def456"}}'
  const out = plainGatewayErrorText(raw)
  assert.equal(out, '模型服务暂时不可用，请稍后再试')
  assert.ok(!out.includes('YX:') && !out.includes('request_id') && !out.includes('yanxue_gateway_error'))
})

test('未知网关 code 给通用文案，不暴露机器码；非网关错误返回 null 保留原文', () => {
  assert.equal(plainGatewayErrorText('{"error":{"type":"yanxue_gateway_error","code":"brand_new_code"}}'), '生成服务暂时不可用，请稍后重试')
  assert.equal(plainGatewayErrorText('完全无关的错误：磁盘满了'), null)
  assert.equal(plainGatewayErrorText(''), null)
  assert.equal(plainGatewayErrorText(null), null)
})

test('looksLikeGatewayError 只认网关形态', () => {
  assert.ok(looksLikeGatewayError('[YX:upstream_error] x'))
  assert.ok(looksLikeGatewayError('{"type":"yanxue_gateway_error"}'))
  assert.ok(!looksLikeGatewayError('普通错误'))
})

test('补丁脚本内联这两个函数且锚点唯一', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('./patch-tool-output.mjs', import.meta.url), 'utf8')
  assert.ok(src.includes('plainGatewayErrorText.toString()'))
  assert.ok(src.includes('looksLikeGatewayError.toString()'))
})
