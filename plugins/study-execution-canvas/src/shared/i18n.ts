/**
 * 网关错误文案词典。
 *
 * 结构按语言分层：新增语言时在 `DICT` 里加一个 locale，缺失的键自动回退到
 * 中文。Key 与 `docs/deploy/contracts/instance-gateway.md` §6.2 的建议一致
 * （`gateway.<code>`），宿主 locale 服务也注册同一份词典。
 */

export const GATEWAY_NAMESPACE = 'study-gateway'

export type GatewayLocale = 'zh' | 'en'

/** 词典条目；支持 `{name}` 形式的占位符。 */
const ZH: Record<string, string> = {
  // 额度类（按 Asia/Shanghai 自然日）
  'gateway.budget_exhausted.title': '今日额度已用完',
  'gateway.budget_exhausted.detail': '{reset}',
  'gateway.image_quota_exhausted.title': '今日生图张数已用完',
  'gateway.image_quota_exhausted.detail': '{reset}',
  'gateway.global_budget_exhausted.title': '系统本月总额度已用完',
  'gateway.global_budget_exhausted.detail': '暂时只能查看，请联系管理员',
  'gateway.reset.next_midnight': '次日 00:00（北京时间）恢复',
  'gateway.reset.at': '北京时间 {month} 月 {day} 日 {time} 恢复',

  // 排队 / 限流
  'gateway.queue.title': '排队中',
  'gateway.queue.position': '第 {position} 位',
  'gateway.rate_limited.title': '请求太频繁，请稍后再试',
  'gateway.concurrency_limited.title': '还有任务正在进行，请稍后再试',
  'gateway.queue_full.title': '排队人数已满，请稍后再试',
  'gateway.queue_timeout.title': '排队时间过长，请稍后再试',
  'gateway.retry.after': '约 {seconds} 秒后可重试',

  // 鉴权 / 权限 / 请求
  'gateway.invalid_api_key.title': '登录凭据已失效，请重新登录',
  'gateway.model_not_allowed.title': '当前账号没有使用该模型的权限',
  'gateway.invalid_request.title': '请求内容不完整或格式不对，请检查后重试',
  'gateway.content_policy.title': '内容不符合模型服务的使用规范',
  'gateway.image_too_large.title': '图片太大，请压缩后再试',
  'gateway.unsupported_media.title': '不支持这种图片格式',

  // 上游
  'gateway.upstream_rate_limited.title': '模型服务繁忙，请稍后再试',
  'gateway.invalid_tool_arguments.title': '这次工具参数不完整或格式有误，请缩短内容后重试',
  'gateway.upstream_quota_exceeded.title': '模型服务的可用额度已用完，请联系管理员',
  'gateway.context_window_exceeded.title': '这次对话内容过长，请缩短内容或开始新对话',
  'gateway.upstream_error.title': '模型服务暂时不可用，请稍后再试',
  'gateway.upstream_timeout.title': '模型服务响应超时，请稍后再试',
  'gateway.internal_error.title': '服务出现异常，请稍后再试',

  // 无法识别
  'gateway.unknown.title': '生成服务暂时不可用，请稍后重试',
  'gateway.unknown.code': '错误代码：{code}',

  // 对话区
  'conversation.turn_error.title': '本轮执行失败',
  'conversation.turn_error.stopped': '任务已停止',
  'conversation.gateway.pill': '额度与排队',
}

const EN: Record<string, string> = {
  'gateway.budget_exhausted.title': 'Today’s quota is used up',
  'gateway.budget_exhausted.detail': 'Resets {reset}',
  'gateway.image_quota_exhausted.title': 'Today’s image quota is used up',
  'gateway.image_quota_exhausted.detail': 'Resets {reset}',
  'gateway.global_budget_exhausted.title': 'The monthly service quota is used up',
  'gateway.global_budget_exhausted.detail': 'Viewing only until it resets; contact an administrator',
  'gateway.reset.next_midnight': 'tomorrow at 00:00 (Asia/Shanghai)',
  'gateway.reset.at': '{month}/{day} {time} (Asia/Shanghai)',
  'gateway.queue.title': 'Queued',
  'gateway.queue.position': 'position {position}',
  'gateway.rate_limited.title': 'Too many requests, please try again shortly',
  'gateway.concurrency_limited.title': 'Another task is still running, please try again shortly',
  'gateway.queue_full.title': 'The queue is full, please try again shortly',
  'gateway.queue_timeout.title': 'Waited too long in the queue, please try again',
  'gateway.retry.after': 'Retry in about {seconds} s',
  'gateway.invalid_api_key.title': 'Your sign-in has expired, please sign in again',
  'gateway.model_not_allowed.title': 'This account cannot use that model',
  'gateway.invalid_request.title': 'The request was incomplete or malformed; please check and retry',
  'gateway.content_policy.title': 'The content does not meet the model service policy',
  'gateway.image_too_large.title': 'The image is too large; compress it and retry',
  'gateway.unsupported_media.title': 'That image format is not supported',
  'gateway.upstream_rate_limited.title': 'The model service is busy, please try again shortly',
  'gateway.invalid_tool_arguments.title': 'The tool arguments were incomplete or invalid. Shorten the content and try again.',
  'gateway.upstream_quota_exceeded.title': 'The model service has exhausted its quota. Contact an administrator.',
  'gateway.context_window_exceeded.title': 'The conversation is too long. Shorten the content or start a new conversation.',
  'gateway.upstream_error.title': 'The model service is temporarily unavailable; please retry',
  'gateway.upstream_timeout.title': 'The model service timed out; please retry',
  'gateway.internal_error.title': 'The service hit an error; please retry shortly',
  'gateway.unknown.title': 'The generation service is temporarily unavailable; please retry',
  'gateway.unknown.code': 'Error code: {code}',
  'conversation.turn_error.title': 'This turn failed',
  'conversation.turn_error.stopped': 'Task stopped',
  'conversation.gateway.pill': 'Quota and queue',
}

export const GATEWAY_DICT: Record<GatewayLocale, Record<string, string>> = { zh: ZH, en: EN }

/** Translate one key, falling back to Chinese and then to the key itself. */
export function tr(locale: GatewayLocale, key: string, vars?: Record<string, string | number>): string {
  const template = GATEWAY_DICT[locale]?.[key] ?? GATEWAY_DICT.zh[key] ?? key
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (vars[name] === undefined ? whole : String(vars[name])))
}
