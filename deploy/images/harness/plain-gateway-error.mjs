/**
 * 网关错误 → 一行人话（纯 JS、零依赖、可独立单测）。
 * 由 patch-tool-output.mjs 内联进宿主工具输出渲染器：
 * T2 回归——生图失败卡曾直出 [YX:upstream_error]、"type":"yanxue_gateway_error" 与
 * request_id，运营人员无法判断该重试还是换模型。识别不出来的输入返回 null，
 * 调用方保留原文。文案口径与 plugins/study-execution-canvas/src/shared/i18n.ts 一致；
 * 改动词典时两边同步。
 */
export function plainGatewayErrorText(input) {
  if (typeof input !== 'string' || !input) return null
  const TITLES = {
    budget_exhausted: '今日额度已用完',
    global_budget_exhausted: '系统本月总额度已用完',
    image_quota_exhausted: '今日生图张数已用完',
    rate_limited: '请求太频繁，请稍后再试',
    concurrency_limited: '还有任务正在进行，请稍后再试',
    queue_full: '排队人数已满，请稍后再试',
    queue_timeout: '排队时间过长，请稍后再试',
    invalid_api_key: '登录凭据已失效，请重新登录',
    model_not_allowed: '当前账号没有使用该模型的权限',
    invalid_request: '请求内容不完整或格式不对，请检查后重试',
    content_policy: '内容不符合模型服务的使用规范',
    image_too_large: '图片太大，请压缩后再试',
    unsupported_media: '不支持这种图片格式',
    upstream_rate_limited: '模型服务繁忙，请稍后再试',
    invalid_tool_arguments: '这次工具参数不完整或格式有误，请缩短内容后重试',
    upstream_quota_exceeded: '模型服务的可用额度已用完，请联系管理员',
    context_window_exceeded: '这次对话内容过长，请缩短内容或开始新对话',
    upstream_error: '模型服务暂时不可用，请稍后再试',
    upstream_timeout: '模型服务响应超时，请稍后再试',
    internal_error: '服务出现异常，请稍后再试',
  }
  const NATIVE = {
    EMPTY_RESPONSE: 'upstream_error', PI_AI_ERROR: 'upstream_error', SERVER: 'upstream_error',
    TRANSPORT: 'upstream_error', TIMEOUT: 'upstream_timeout', RATE_LIMIT: 'upstream_rate_limited',
    QUOTA: 'upstream_quota_exceeded', CONTEXT_WINDOW_EXCEEDED: 'context_window_exceeded',
    INVALID_TOOL_ARGUMENTS: 'invalid_tool_arguments', INVALID_REQUEST: 'invalid_request',
    AUTH: 'invalid_api_key', budget_exceeded: 'budget_exhausted', throttling_error: 'rate_limited',
    rate_limit_error: 'rate_limited', api_error: 'upstream_error', service_unavailable_error: 'upstream_error',
    internal_server_error: 'internal_error', api_connection_error: 'upstream_error',
    context_window_exceeded: 'invalid_request', timeout_error: 'upstream_timeout',
  }
  const STATUS = { 400: 'invalid_request', 401: 'invalid_api_key', 402: 'image_quota_exhausted', 403: 'model_not_allowed', 413: 'image_too_large', 415: 'unsupported_media', 429: 'rate_limited', 500: 'upstream_error', 502: 'upstream_error', 503: 'upstream_error', 504: 'upstream_timeout' }

  // 从夹带的 JSON 错误体（dsh-image-gen 把响应体拼进 message）里找 code/type。
  let body = null
  const trimmed = input.trim()
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(trimmed.slice(start, end + 1))
      if (parsed && typeof parsed === 'object') body = parsed
    } catch { /* 截断的 JSON 按文本处理 */ }
  }
  const bodyCode = body && typeof (body.error?.code ?? body.code) === 'string' ? (body.error?.code ?? body.code) : null
  const bodyType = body && typeof (body.error?.type ?? body.type) === 'string' ? (body.error?.type ?? body.type) : null
  const prefixed = /\[YX:([a-z_]+)\]/.exec(input)?.[1] ?? null

  const known = (value) => (value && (TITLES[value] ? value : NATIVE[value] ?? null))
  // 裸机器码（PI_AI_ERROR、TIMEOUT 等 LiteLLM 原生 code 直出时）也按词典翻译。
  const direct = known(input.trim())
  if (direct) return TITLES[direct]
  let code = known(prefixed) ?? known(bodyCode) ?? known(bodyType)
  if (!code) {
    // 只有状态码可辨认时也归类；422 有歧义不猜。完全认不出 → null（保留原文）。
    const statusMatch = /\b(?:status|HTTP)\s*"?[ :=]?\s*"?(4\d\d|5\d\d)\b/i.exec(input) ?? /\((\d{3})\)/.exec(input)
    const status = statusMatch ? Number(statusMatch[1]) : null
    if (bodyType === 'yanxue_gateway_error' || bodyCode || prefixed) {
      // 是网关错误但 code 不在词典：仍给通用文案，不暴露机器码。
      return '生成服务暂时不可用，请稍后重试'
    }
    if (status != null && STATUS[status]) code = STATUS[status]
    else return null
  }
  // 网关原文里若已带一截人话（"[YX:upstream_error] 模型服务暂时不可用…"），
  // 词典标题同义，用词典版本保持一致。
  return TITLES[code] ?? '生成服务暂时不可用，请稍后重试'
}

/** 工具失败卡里值得改写的错误文本判断。 */
export function looksLikeGatewayError(text) {
  return typeof text === 'string' && (/\[YX:[a-z_]+\]/.test(text) || /yanxue_gateway_error/.test(text))
}
