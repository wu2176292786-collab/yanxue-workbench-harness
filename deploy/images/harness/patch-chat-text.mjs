import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// Embedded verbatim in the assistant Markdown renderer. Its input is the
// accumulated text block, so a closing tag may arrive in a later frame.
export function visibleAssistantText(text, streaming) {
  const clean = value => value
    .replace(/[（(][ \t]*`?\bexpectedRevision[ \t]*=[ \t]*\d+`?[ \t]*[）)]/g, '')
    .replace(/`?\bexpectedRevision[ \t]*=[ \t]*\d+\b`?/g, '')
    // E4b（2026-12-10 第四轮实证）：模型改用中文动词式解说内部版本控制
    // 「expectedRevision 填 6。」逃逸了赋值式过滤。
    .replace(/`?\bexpectedRevision`?[ \t]*(?:填|填写|填为|设为|设置为|置为|更新为|改成|改为)[ \t]*\d+\b`?[。]?/g, '')
    .replace(/行程与预算分两次写入[（(]避免整批被拒[）)][。]?/g, '')
    .replaceAll('仅可从已完成轮次的最后一条消息分支', '请等回复完成，再从最后一条回复开始新对话。')
    .replace(/正在准备调用[ \t]*(?:[。…！!.]+[ \t]*|(?=\r?$))(?:\r?\n)?/gm, '')
  const marker = ']<]minimax[>'
  // Both spellings occur around XML tags (the extra '[' is a token delimiter).
  const opens = /\]<\]minimax\[>\[?<invoke(?=\s|>)/g
  let visible = ''
  let from = 0
  for (;;) {
    const match = opens.exec(text)
    if (!match) break
    const start = match.index
    visible += text.slice(from, start)
    const close = text.indexOf('</invoke>', start + marker.length)
    if (close < 0) return clean(visible)
    from = close + '</invoke>'.length
    opens.lastIndex = from
  }
  const tail = text.slice(from)
  if (streaming) {
    // Hold a split sentinel until the next delta disambiguates it.
    for (const opening of [marker + '<invoke', marker + '[<invoke']) {
      for (let length = Math.min(opening.length, tail.length); length > 0; length--) {
        if (tail.endsWith(opening.slice(0, length))) return clean(visible + tail.slice(0, -length))
      }
    }
  }
  return clean(visible + tail)
}

function replaceLabel(source, key, oldText, newText) {
  const oldLabel = `"${key}":\`${oldText}\``
  const newLabel = `"${key}":\`${newText}\``
  if (source.split(newLabel).length === 2 && !source.includes(oldLabel)) return source
  if (source.split(oldLabel).length !== 2 || source.includes(newLabel)) throw new Error(`Unexpected locale entry: ${key}`)
  return source.replace(oldLabel, newLabel)
}

export function patchConversationText(source) {
  return replaceLabel(source, 'row.preparing', '正在准备调用', '准备中')
}

export function patchChatText(source) {
  source = replaceLabel(source, 'message.branchUnavailable', '仅可从已完成轮次的最后一条消息分支', '请等回复完成，再从最后一条回复开始新对话。')
  // turn/end with an error follows the last usable assistant text, so the tail
  // otherwise renders a disabled branch button (tooltip and screen-reader text).
  for (const [before, after] of [
    ['time:end.event.time,closing,branchUnavailable:', 'time:end.event.time,closing,failed:end.event.data.reason.kind===`error`,branchUnavailable:'],
    ['onBranch:forkAllowed?()=>{forkAt(data.seq)}', 'onBranch:forkAllowed&&!data.failed?()=>{forkAt(data.seq)}'],
  ]) {
    if (source.split(after).length === 2 && !source.includes(before)) continue
    if (source.split(before).length !== 2 || source.includes(after)) throw new Error('Unexpected turn-tail branch renderer')
    source = source.replace(before, after)
  }
  const anchor = 'MarkdownText,{text:block.text,streaming,labels,fileMentions:mentions'
  const replacement = anchor.replace('block.text', 'yxVisibleAssistantText(block.text,streaming)')
  const helper = visibleAssistantText.toString().replace('function visibleAssistantText', 'function yxVisibleAssistantText')
  if (source.includes(replacement)) {
    if (source.includes(anchor) || source.split(replacement).length !== 2 || source.split(helper).length !== 2) {
      throw new Error('Unexpected patched assistant Markdown renderer')
    }
    return source
  }
  if (source.split(anchor).length !== 2) throw new Error('Expected one assistant Markdown text renderer')
  return source.replace(anchor, replacement) + '\n' + helper + '\n'
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [index, patch] of [patchChatText, patchConversationText].entries()) {
    const file = process.argv[index + 2]
    const original = readFileSync(file, 'utf8')
    const patched = patch(original)
    if (patched !== original) writeFileSync(file, patched)
  }
}
