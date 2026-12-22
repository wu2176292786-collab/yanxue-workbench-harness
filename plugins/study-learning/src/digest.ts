/**
 * 对话摘要：在实例里把会话历史压成一段文字发给后端复盘。最近 24 条原样保留（每条截断），
 * 更早的压成每回合一两行；保留的一段不以工具结果开头。手机号、身份证号先抹掉。
 *
 * 译自 NousResearch/hermes-agent v1.0.8（a6a7059）agent/background_review.py：`_msg_text`、`_digest_history`。
 * Copyright (c) 2025 Nous Research，MIT 许可，全文见 study-mock/server/src/learning/LICENSE-hermes.txt。
 */

/** dsh 会话消息里用到的最小形状（@deepseek-ai/dsh-llm 的 Message）。 */
export interface DigestMessage {
  id?: string;
  role: string;
  content: readonly { type: string; text?: string; name?: string; arguments?: string; id?: string }[];
  source?: { kind?: string; name?: string; summary?: string; studyLearningScope?: string };
  toolCallId?: string;
  isError?: boolean;
}

export interface DigestOptions { tail?: number; maxChars?: number }

const PII = /(?<!\d)1[3-9]\d{9}(?!\d)|(?<![\dA-Za-z])\d{17}[\dXx](?![\dA-Za-z])/g;
export const redactPii = (text: string): string => text.replace(PII, (m) => (m.length === 11 ? '[手机号]' : '[身份证号]'));

const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n)}…` : text);

/** 一条消息的正文（原版 _msg_text）：只取文字块。 */
export function messageText(m: DigestMessage): string {
  return m.content.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join(' ').trim();
}

const toolCalls = (m: DigestMessage) => m.content.filter((b) => b.type === 'tool-call');

/**
 * 用户角色的消息不一定是用户打的字：提示词上下文快照、技能目录、技能注入、插件附注也是 user 角色。
 * 这些不是用户的话，复盘不该从里面学（快照里还有已经学到的偏好，带进去会被重复记），一律跳过。
 */
function userLabel(m: DigestMessage): string | null {
  return (m.source?.kind ?? 'user') === 'user' ? '用户' : null;
}

/** 先按消息顺序剔除学习工具和回执，再做截断。学习工具返回后，助手可能逐字
 * 复述反馈。写入或通知后的上下文只保留用户原话，查阅则跳过该轮余下内容。孤立工具结果无从
 * 确认来源，一律跳过。技能的使用信息只通过 loadedMethods 的正式目录白名单上报。
 */
function reviewable(messages: readonly DigestMessage[]) {
  const out: DigestMessage[] = []
  const ordinary = new Set<string>()
  let userOnly = false
  let feedback = false
  for (const m of messages) {
    if (m.role === 'user') {
      if (userLabel(m)) {
        feedback = userOnly
        ordinary.clear()
        out.push(m)
      } else if (m.source?.kind === 'study-learning') {
        feedback = true
        if (m.source.summary !== '学习工具范围') userOnly = true
      } else if (m.source?.kind === 'skill-invocation') feedback = true
    } else if (m.role === 'assistant' && !userOnly) {
      const calls = toolCalls(m)
      if (calls.some(b => b.name === 'study_memory' || b.name === 'study_method_manage' || b.name === 'study_method_import')) userOnly = true
      if (userOnly || feedback || calls.some(b => b.name === 'skill' || b.name?.startsWith('study_method_'))) {
        feedback = true
        continue
      }
      for (const b of calls) if (b.id) ordinary.add(b.id)
      out.push(m)
    } else if (m.role === 'tool' && !feedback && m.toolCallId && ordinary.delete(m.toolCallId)) out.push(m)
  }
  return out
}

export function digestHistory(messages: readonly DigestMessage[], opts: DigestOptions = {}): string {
  const msgs = reviewable(messages);
  let tail = opts.tail ?? 24;
  while (msgs.length > tail && msgs[msgs.length - tail]?.role === 'tool') tail += 1;
  const keep = msgs.length > tail ? msgs.slice(-tail) : msgs;
  const older = msgs.length > tail ? msgs.slice(0, -tail) : [];
  const names = new Map<string, string>();
  for (const m of msgs) for (const b of toolCalls(m)) if (b.id && b.name) names.set(b.id, b.name);

  const lines: string[] = [];
  if (older.length) {
    lines.push('[较早的对话摘要——更早的回合已压缩，最近的消息原样在后]');
    for (const m of older) {
      const text = messageText(m).replace(/\n/g, ' ');
      if (m.role === 'user') {
        const label = userLabel(m);
        if (label && text) lines.push(`${label}：${clip(text, 300)}`);
      } else if (m.role === 'assistant') {
        const calls = toolCalls(m);
        if (calls.length) lines.push(`助手[调用工具：${calls.map((b) => b.name ?? '?').join('、')}]`);
        if (text) lines.push(`助手：${clip(text, 200)}`);
      } else if (m.isError) lines.push(`工具 ${names.get(m.toolCallId ?? '') ?? '?'} 失败`);
    }
    lines.push('', '--- 最近的消息 ---');
  }
  for (const m of keep) {
    const text = messageText(m);
    if (m.role === 'user') {
      const label = userLabel(m);
      if (label && text) lines.push(`【${label}】${clip(text, 1500)}`);
    } else if (m.role === 'assistant') {
      const calls = toolCalls(m).map((b) => `${b.name ?? '?'} ${clip(b.arguments ?? '', 300)}`);
      if (text) lines.push(`【助手】${clip(text, 1500)}`);
      if (calls.length) lines.push(`【助手调用工具】${calls.join('；')}`);
    } else {
      lines.push(`【工具结果 ${names.get(m.toolCallId ?? '') ?? '?'}${m.isError ? '（失败）' : ''}】${clip(text, 600)}`);
    }
  }
  const out = redactPii(lines.join('\n'));
  const max = opts.maxChars ?? 40_000;
  return out.length > max ? out.slice(-max) : out;
}

/** 这次对话里通过技能工具加载过的方法名（只算方法目录里有的）。 */
export function loadedSkillNames(messages: readonly DigestMessage[], known: Pick<ReadonlySet<string>, 'has'>): string[] {
  const out = new Set<string>();
  for (const m of messages) {
    if (m.role === 'user' && m.source?.kind === 'skill-invocation' && m.source.name && known.has(m.source.name)) out.add(m.source.name);
    for (const b of toolCalls(m)) {
      if (b.name !== 'skill' && b.name !== 'study_method_read') continue;
      try {
        const args = JSON.parse(b.arguments ?? '{}') as { name?: unknown };
        if (typeof args.name === 'string' && known.has(args.name)) out.add(args.name);
      } catch { /* 参数不是 JSON：忽略 */ }
    }
  }
  return [...out];
}

/** 回合是否有回复：最后一条助手消息带文字（原版 final_response 非空）。 */
export function hasFinalReply(messages: readonly DigestMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]!;
    if (m.role === 'assistant') return messageText(m).length > 0;
    if (m.role === 'user' && (m.source?.kind ?? 'user') === 'user') return false;
  }
  return false;
}
