/**
 * 容错解析「尾部不完整」的 JSON：模型把巨型手册作为双重编码字符串生成时，
 * 结尾常常缺 1–2 个 `}`/`]`，或在中途被截断（stress5 截断、stress7 缺括号，
 * 同一根因：超长字符串生成中括号配平漂移）。内容本身完好，缺的是收尾结构符，
 * 让模型整篇重写 9 次也补不回来。
 *
 * 策略：扫描到最后一个**完整值**的结束位置，截断其后的一切（不完整字符串、
 * 半个字面量、悬空冒号逗号），再按当时的括号栈补齐收尾符。
 * 修复成功时返回解析结果与被丢弃的尾部说明；无法修复返回 null。
 * 纯函数，无宿主依赖，可独立单测。
 */

interface ScanFrame {
  open: '{' | '['
}

interface ScanResult {
  /** 最后一个完整值结束后的下标（exclusive）；没有任何完整值时为 -1。 */
  lastValueEnd: number
  /** 最后完整值结束时刻的括号栈快照。 */
  stackAtLastValue: ScanFrame[]
  /** 扫描结束时是否在一个未终结的字符串内部。 */
  inString: boolean
}

const LITERALS = ['true', 'false', 'null'] as const

function scanJson(text: string): ScanResult {
  const stack: ScanFrame[] = []
  let i = 0
  let inString = false
  let lastValueEnd = -1
  let stackAtLastValue: ScanFrame[] = []
  const markValueEnd = (pos: number) => {
    lastValueEnd = pos
    stackAtLastValue = [...stack]
  }
  const scanString = (start: number): number => {
    // start 是开引号；返回闭引号之后的下标，未终结返回 -1。
    let j = start + 1
    while (j < text.length) {
      const ch = text[j]!
      if (ch === '\\') { j += 2; continue }
      if (ch === '"') return j + 1
      j += 1
    }
    return -1
  }
  while (i < text.length) {
    const ch = text[i]!
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i += 1; continue }
    if (ch === '{' || ch === '[') { stack.push({ open: ch }); i += 1; continue }
    if (ch === '}' || ch === ']') {
      // 配对的收尾符：该位置同时也完成一个值（容器本身是值）。
      const top = stack[stack.length - 1]
      if (top && ((top.open === '{' && ch === '}') || (top.open === '[' && ch === ']'))) {
        stack.pop()
        markValueEnd(i + 1)
      }
      i += 1
      continue
    }
    if (ch === ',') {
      // 逗号后内容可能被截断：完整值边界已在 markValueEnd 记录，逗号本身不构成值。
      i += 1
      continue
    }
    if (ch === ':') { i += 1; continue }
    if (ch === '"') {
      const end = scanString(i)
      if (end === -1) {
        inString = true
        return { lastValueEnd, stackAtLastValue, inString }
      }
      // 字符串可能是 key（后跟冒号）或值；只有值才算完整值边界——key 没有值，
      // 截断时靠悬空 key 后退逻辑剥掉。
      let k = end
      while (k < text.length && /\s/.test(text[k]!)) k += 1
      if (text[k] !== ':') markValueEnd(end)
      i = end
      continue
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      let j = i + 1
      while (j < text.length && /[0-9eE+\-.]/.test(text[j]!)) j += 1
      // 末尾的数字可能没写完，但保留它是无害的：截断在数字中间时，
      // 数字本身仍是合法 JSON 值。
      markValueEnd(j)
      i = j
      continue
    }
    if (/[a-z]/.test(ch)) {
      const word = /^[a-z]+/.exec(text.slice(i))?.[0] ?? ''
      const literal = LITERALS.find((lit) => lit === word)
      if (literal) {
        markValueEnd(i + literal.length)
        i += literal.length
        continue
      }
      // 半个字面量（tru / nul…）或垃圾字符：不是完整值，直接跳过。
      i += Math.max(word.length, 1)
      continue
    }
    i += 1
  }
  return { lastValueEnd, stackAtLastValue, inString }
}

export interface RepairedJson {
  value: unknown
  /** 补上的收尾符序列，例如 '"}]"' 去掉引号即 }]。 */
  closers: string
  /** 被丢弃的尾部字符数（不含补的收尾符）。 */
  droppedChars: number
}

/**
 * 尝试修复尾部不完整的 JSON。输入必须是 JSON.parse 已经失败的字符串。
 * 修复路径：截到最后一个完整值 → 丢弃悬空 key/逗号/半个 token → 补齐括号栈。
 */
export function repairTruncatedJson(text: string): RepairedJson | null {
  const scan = scanJson(text)
  if (scan.lastValueEnd <= 0) return null
  let prefix = text.slice(0, scan.lastValueEnd)
  // 完整值之后、截断点之前不会有悬空逗号；但栈顶若是个空容器里只有一个 key，
  // 该 key 没有值，JSON 不允许——把末尾悬空的 "key": 逐段退掉。
  let changed = true
  while (changed) {
    changed = false
    const dangling = /(?:^|[{,])\s*"(?:\\.|[^"\\])*"\s*:\s*$/.exec(prefix)
    if (dangling) {
      // 退到悬空 key 的开引号之前：保留容器开括号或前一个值。
      const keyStart = dangling.index + dangling[0].indexOf('"')
      prefix = prefix.slice(0, keyStart)
      // 去掉悬空 key 后，前面可能剩下一个逗号。
      prefix = prefix.replace(/,\s*$/, '')
      changed = true
    }
  }
  if (!prefix.trim()) return null
  const closers = scan.stackAtLastValue
    .slice()
    .reverse()
    .map((frame) => (frame.open === '{' ? '}' : ']'))
    .join('')
  const candidate = prefix + closers
  try {
    const value = JSON.parse(candidate)
    // 质量门：修复结果为空容器时说明完整内容一点都没保住，让模型重写比重用空壳更诚实。
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) return null
    if (Array.isArray(value) && value.length === 0) return null
    return { value, closers, droppedChars: text.length - scan.lastValueEnd }
  } catch {
    return null
  }
}
