/**
 * 图像工作台的报错文案：剥掉英文前缀、JSON 外壳和机器码标记，只留人话。
 *
 * 回归的毛病：限额用尽时界面显示的是
 *   openai-compat image request failed (422): {"error":{"message":"[YX:image_quota_exhausted] 今日生图张数已用完…",…}}
 * 用户既不知道是限额，也不知道什么时候能再用。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { humanizeStudioError, parseStudioError } from '../src/client/studio/errors.ts'

const QUOTA_BODY = JSON.stringify({
  error: {
    message: '[YX:image_quota_exhausted] 今日生图张数已用完，明日 00:00 重置',
    type: 'yanxue_gateway_error',
    code: 'image_quota_exhausted',
    param: null,
    request_id: 'req_JZ5FD4QLGNE2JLVW5PY7Z6UKBA',
    details: { scope: 'user_daily_image_quota', limit: 10, used: 10, remaining: 0, requested: 1, reset_at: '2026-12-12T00:00:00+08:00', action: 'wait_until_reset' },
  },
})

test('限额用尽：一句人话，带已用/上限，不带英文前缀和 JSON', () => {
  const shown = humanizeStudioError(`openai-compat image request failed (422): ${QUOTA_BODY}`)
  assert.equal(shown, '今日生图张数已用完（已用 10/10 张），明日 00:00 重置。')
  assert.ok(!/openai-compat|failed|\{|\}|YX:/.test(shown))
})

test('限额用尽但网关没带明细：仍然是那句人话', () => {
  const body = JSON.stringify({ error: { message: '[YX:image_quota_exhausted] 今日生图张数已用完，明日 00:00 重置', code: 'image_quota_exhausted', details: {} } })
  assert.equal(humanizeStudioError(`openai-compat image request failed (422): ${body}`), '今日生图张数已用完，明日 00:00 重置。')
})

test('上游 400（尺寸/比例被拒）：网关那句原因原样显示，去掉机器码标记', () => {
  const body = JSON.stringify({
    error: {
      message: '[YX:invalid_request] 该模型不支持这个尺寸/比例：invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1 (2013)',
      code: 'invalid_request',
      details: { reason: 'unsupported_image_size', action: 'edit_and_retry' },
    },
  })
  const shown = humanizeStudioError(`openai-compat image request failed (400): ${body}`)
  assert.equal(shown, '该模型不支持这个尺寸/比例：invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1 (2013)')
})

test('上游 502：显示网关文案，不加料', () => {
  const body = JSON.stringify({ error: { message: '[YX:upstream_error] 模型服务繁忙，请稍后重试', code: 'upstream_error', details: { action: 'retry' } } })
  assert.equal(humanizeStudioError(`openai-compat image request failed (502): ${body}`), '模型服务繁忙，请稍后重试')
})

test('没有 code、只有 [YX:…] 标记时也能剥掉标记', () => {
  const body = JSON.stringify({ error: { message: '[YX:rate_limited] 请求太频繁，请稍后再试' } })
  const parsed = parseStudioError(`openai-compat image request failed (429): ${body}`)
  assert.equal(parsed.code, 'rate_limited')
  assert.equal(parsed.status, 429)
  assert.equal(parsed.message, '请求太频繁，请稍后再试')
})

test('插件自己的中文报错原样显示；空值返回空串', () => {
  assert.equal(humanizeStudioError('该 Provider 不支持所选比例'), '该 Provider 不支持所选比例')
  assert.equal(humanizeStudioError('openai-compat image request failed (500): Internal Server Error'), 'Internal Server Error')
  assert.equal(humanizeStudioError(''), '')
  assert.equal(humanizeStudioError(null), '')
  assert.equal(humanizeStudioError(undefined), '')
})

test('解析不出结构时不吞错误：整句原样带回来', () => {
  const parsed = parseStudioError('openai-compat image request failed (422): {"error":{"message":"…被截断')
  assert.equal(parsed.status, 422)
  assert.equal(parsed.code, null)
  assert.equal(parsed.message, '{"error":{"message":"…被截断')
})

test('limit / used 不是数字时不编造数字', () => {
  const body = JSON.stringify({ error: { message: '[YX:image_quota_exhausted] 今日生图张数已用完，明日 00:00 重置', code: 'image_quota_exhausted', details: { limit: '10', used: null } } })
  assert.equal(humanizeStudioError(body), '今日生图张数已用完，明日 00:00 重置。')
})
