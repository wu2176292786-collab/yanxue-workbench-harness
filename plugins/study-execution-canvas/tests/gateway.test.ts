import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foldEvent, initialState } from '../src/shared/fold.ts'
import {
  gatewayNoticeExpired, nextShanghaiMidnight, parseGatewayError, resetLabel, shanghaiDayStart,
} from '../src/shared/gateway.ts'
import { latestGatewayIssue } from '../src/client/gateway-state.ts'

const NOW = new Date('2026-12-03T10:00:00+08:00')
const SESSION = 'session-gateway-test'

const envelope = (code: string, details: Record<string, unknown> = {}, status = 422) => JSON.stringify({
  error: { message: `[YX:${code}] 测试`, type: 'yanxue_gateway_error', code, param: null, request_id: 'req_x', details },
}) + ` (${status})`

test('budget_exhausted 422: title and Asia/Shanghai next-midnight reset', () => {
  const notice = parseGatewayError(envelope('budget_exhausted', { scope: 'user_daily_budget', remaining: 0, reset_at: '2026-12-04T00:00:00+08:00' }), 'zh', NOW)
  assert.ok(notice)
  assert.equal(notice.code, 'budget_exhausted')
  assert.equal(notice.title, '今日额度已用完')
  assert.equal(notice.detail, '次日 00:00（北京时间）恢复')
  assert.equal(notice.tone, 'quota')
  assert.equal(notice.retryable, false)
})

test('dsh-image-gen error string keeps the [YX:] code through the wrapper', () => {
  const message = `openai-compat image request failed (422): ${JSON.stringify({
    error: { message: '[YX:budget_exhausted] 今日额度已用完', type: 'yanxue_gateway_error', code: 'budget_exhausted', details: { reset_at: '2026-12-04T00:00:00+08:00' } },
  })}`
  const notice = parseGatewayError(message, 'zh', NOW)
  assert.ok(notice)
  assert.equal(notice.code, 'budget_exhausted')
  assert.equal(notice.status, 422)
  assert.equal(notice.text, '今日额度已用完 · 次日 00:00（北京时间）恢复')
})

test('rate_limited with a real queue_position shows the position', () => {
  const notice = parseGatewayError(envelope('rate_limited', { queue_position: 2, retry_after_seconds: 3 }, 429), 'zh', NOW)
  assert.ok(notice)
  assert.equal(notice.title, '排队中')
  assert.equal(notice.detail, '第 2 位')
  assert.equal(notice.queuePosition, 2)
})

test('rate_limited without queue data never invents a position', () => {
  const notice = parseGatewayError(envelope('rate_limited', {}, 429), 'zh', NOW)
  assert.ok(notice)
  assert.equal(notice.title, '请求太频繁，请稍后再试')
  assert.equal(notice.queuePosition, null)
  assert.ok(!notice.text.includes('第'))
})

test('queue_timeout keeps its last known position and retry hint', () => {
  const notice = parseGatewayError(envelope('queue_timeout', { queue_position: 1, retry_after_seconds: 5 }, 503), 'zh', NOW)
  assert.ok(notice)
  assert.equal(notice.title, '排队时间过长，请稍后再试')
  assert.equal(notice.detail, '第 1 位 · 约 5 秒后可重试')
  assert.equal(notice.retryable, true)
})

test('image_quota_exhausted 402 uses the image-specific copy', () => {
  const notice = parseGatewayError(envelope('image_quota_exhausted', { scope: 'user_daily_images', remaining: 0, reset_at: '2026-12-04T00:00:00+08:00' }, 402), 'zh', NOW)
  assert.ok(notice)
  assert.equal(notice.title, '今日生图张数已用完')
  assert.equal(notice.detail, '次日 00:00（北京时间）恢复')
})

test('unknown [YX:] code degrades to generic copy with the raw code kept small', () => {
  const notice = parseGatewayError('[YX:some_new_limit] 新的限制', 'zh', NOW)
  assert.ok(notice)
  assert.equal(notice.code, 'unknown')
  assert.equal(notice.rawCode, 'YX:some_new_limit')
  assert.equal(notice.detail, null)
  assert.equal(notice.text, '生成服务暂时不可用，请稍后重试 · 错误代码：YX:some_new_limit')
})

test('LiteLLM native budget_exceeded is mapped even without the [YX:] prefix', () => {
  const notice = parseGatewayError(JSON.stringify({
    error: { type: 'budget_exceeded', message: 'Current cost 5.02 / Max budget 5.00' },
  }), 'zh', NOW)
  assert.ok(notice)
  assert.equal(notice.code, 'budget_exhausted')
  assert.equal(notice.title, '今日额度已用完')
})

test('a bare 422 is ambiguous and is not claimed as a quota error', () => {
  assert.equal(parseGatewayError({ message: 'request failed', status: 422 }, 'zh', NOW), null)
})

test('content_policy 422 stays content policy, not quota', () => {
  const notice = parseGatewayError(envelope('content_policy', {}, 422), 'zh', NOW)
  assert.ok(notice)
  assert.equal(notice.title, '内容不符合模型服务的使用规范')
})

test('non-gateway tool codes (NO_KEY) are left to the existing display', () => {
  assert.equal(parseGatewayError({ message: 'missing key', code: 'NO_KEY' }, 'zh', NOW), null)
  assert.equal(parseGatewayError('plain failure text', 'zh', NOW), null)
})

test('an off-midnight reset_at is shown as a specific Beijing time', () => {
  assert.equal(resetLabel('2026-12-04T01:30:00+08:00', 'zh', NOW), '北京时间 12 月 4 日 01:30 恢复')
})

test('Shanghai natural-day boundaries are computed independently of the host timezone', () => {
  assert.equal(nextShanghaiMidnight(NOW).toISOString(), '2026-12-03T16:00:00.000Z')
  assert.equal(shanghaiDayStart(NOW).toISOString(), '2026-12-02T16:00:00.000Z')
})

test('quota notices expire when the Shanghai day rolls over; queue notices after 5 minutes', () => {
  const quota = parseGatewayError(envelope('budget_exhausted'), 'zh', NOW)
  const queue = parseGatewayError(envelope('rate_limited', { queue_position: 1 }, 429), 'zh', NOW)
  assert.ok(quota && queue)
  assert.equal(gatewayNoticeExpired(quota, new Date('2026-12-02T23:00:00+08:00').getTime(), NOW), true)
  assert.equal(gatewayNoticeExpired(quota, new Date('2026-12-03T09:00:00+08:00').getTime(), NOW), false)
  assert.equal(gatewayNoticeExpired(queue, NOW.getTime() - 6 * 60_000, NOW), true)
  assert.equal(gatewayNoticeExpired(queue, NOW.getTime() - 60_000, NOW), false)
})

function failedImageCall(errorText: string, time: number, callId = 'c1') {
  let s = initialState(SESSION)
  s = foldEvent(s, { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
  s = foldEvent(s, { type: 'tool/call', seq: 2, time, data: { turn: 1, callId, name: 'generate_image', arguments: '{"prompt":"海报"}' } })
  s = foldEvent(s, {
    type: 'tool/result', seq: 3, time: time + 1,
    data: { message: { toolCallId: callId, isError: true, content: [{ type: 'text', text: errorText }] } },
  })
  return s
}

test('the canvas picks up the latest failed gateway call', () => {
  const now = new Date()
  const text = envelope('budget_exhausted', { reset_at: new Date(nextShanghaiMidnight(now).getTime()).toISOString() }, 422)
  const s = failedImageCall(text, now.getTime() - 1000)
  const issue = latestGatewayIssue(s, now)
  assert.ok(issue)
  assert.equal(issue.notice.code, 'budget_exhausted')
  assert.equal(issue.callId, 'c1')
})

test('a later successful call clears the banner; a stale prior-day quota does not return', () => {
  const now = new Date('2026-12-03T10:00:00+08:00')
  const text = envelope('budget_exhausted', {}, 422)
  let s = failedImageCall(text, new Date('2026-12-02T09:00:00+08:00').getTime())
  assert.equal(latestGatewayIssue(s, now), null, 'previous-day quota is stale')
  // yesterday's failure followed by a success today: nothing to show.
  s = failedImageCall(text, now.getTime() - 60_000)
  s = foldEvent(s, { type: 'tool/call', seq: 4, time: now.getTime(), data: { turn: 1, callId: 'c2', name: 'study_list_materials', arguments: '{}' } })
  s = foldEvent(s, { type: 'tool/result', seq: 5, time: now.getTime() + 1, data: { message: { toolCallId: 'c2', content: [{ type: 'text', text: '[]' }] } } })
  assert.equal(latestGatewayIssue(s, now), null, 'a later success clears the failure')
})

test('上游失败使用可读提示，已识别的技术码不进入展示数据', () => {
  for (const [raw, expected] of Object.entries({
    PI_AI_ERROR: 'upstream_error', SERVER: 'upstream_error', TRANSPORT: 'upstream_error',
    TIMEOUT: 'upstream_timeout', RATE_LIMIT: 'upstream_rate_limited',
    EMPTY_RESPONSE: 'upstream_error', INVALID_TOOL_ARGUMENTS: 'invalid_tool_arguments',
    QUOTA: 'upstream_quota_exceeded', CONTEXT_WINDOW_EXCEEDED: 'context_window_exceeded',
    INVALID_REQUEST: 'invalid_request', AUTH: 'invalid_api_key',
  })) {
    const notice = parseGatewayError({ code: raw })
    assert.equal(notice?.code, expected)
    assert.equal(notice.rawCode, null)
    assert.ok(!notice.text.includes(raw))
  }
})
