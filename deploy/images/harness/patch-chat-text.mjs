import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// Embedded verbatim in the assistant Markdown renderer. Its input is the
// accumulated text block, so a closing tag may arrive in a later frame.
export function visibleAssistantText(text, streaming) {
  const clean = value => value
    .replace(/[（(][ \t]*`?\bexpectedRevision[ \t]*=[ \t]*\d+`?[ \t]*[）)]/g, '')
    .replace(/`?\bexpectedRevision[ \t]*=[ \t]*\d+\b`?/g, '')
    .replace(/行程与预算分两次写入[（(]避免整批被拒[）)][。]?/g, '')
    .replace(/^[ \t]*正在准备调用[。…\.]*[ \t]*(?:\r?\n|$)/gm, '')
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

export function patchChatText(source) {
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
  const file = process.argv[2]
  const original = readFileSync(file, 'utf8')
  const patched = patchChatText(original)
  if (patched !== original) writeFileSync(file, patched)
}
