import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { messageText } from './digest.ts'

const learnSkill = 'yanxue-learn-method'
const lessonTools = ['skill', 'study_method_search', 'study_method_read', 'study_method_manage', 'study_method_import']
interface FileRef { name: string; bytes: number; attachmentId: string }
interface Input { role: string; source?: { kind?: string; name?: string }; content: {type:string; attachment?:FileRef; text?:string}[] }
interface Material { source: string; text: string }
interface Attachments { readFileStream(ref: FileRef, signal?: AbortSignal): AsyncIterable<Uint8Array> }

// 只接受材料之前的明确删减要求，保留省略标记，不能由模型重写原文。
function selected(source: string, text: string, instructions: string): Material {
  if (/(?:不要|不必|不|去掉|移除|略去|省略).{0,10}标准(?:号|编号)/u.test(instructions)) {
    text = text.replace(/\b(?:GB|LB|DB\d*|JGJ|NY|HJ|YY|JT|QB|LY|SL|HY|ISO|IEC|T)(?:\/[A-Z]+)?[ \t]*\d+(?:[.\-—]\d+)*/gi, '〔按要求省略标准编号〕')
  }
  return {source, text}
}
interface Turn {
  input: Input[]
  restricted: boolean
  document: boolean
  readOnly: boolean
  allowed: Set<string>
  calls: number
  searches: number
  release?: () => void
}
const ask = '请把要学习的原文粘贴在“《资料名》”下一行，或提供本轮的单个 TXT 或 Markdown 附件。不要搜索本机目录。'

/** 选段边界由宿主在用户输入中确定，工具参数不能指定任意文件路径或替换文字。 */
export function pastedMaterial(input: string): Material | undefined {
  const book = /《([^《》\n]{1,120})》/.exec(input)
  if (!book) return undefined
  const after = input.slice(book.index + book[0].length)
  const start = after.search(/(?:^|[。！？\n])\s*(?:#{1,4}\s*)?(?:第[零一二三四五六七八九十百0-9]+章|W\d+[：\s])/u)
  const text = (after.startsWith('\n') || after.startsWith('\r\n')) ? after.trim()
    : start >= 0 ? after.slice(start).replace(/^[。！？\s]+/u,'') : ''
  return text ? selected(book[0], text, input.slice(0, input.indexOf(text, book.index + book[0].length))) : undefined
}

/** 每个 Agent 的限制独立；工具目录收窄用于引导，执行守卫独立拒绝不在清单内的调用。 */
export function learningTurns(ctx: Context, catalog: () => string[],
  authorize: (agent: NonNullable<ToolExecution['agent']>, name: string, args: unknown) => string | undefined) {
  let attachments: Attachments | undefined
  ctx.inject(['attachments'], scope => {
    attachments = (scope as unknown as {attachments: Attachments}).attachments
    return () => { attachments = undefined }
  })
  const turns = new WeakMap<object, Turn>()
  function stop(agent: object) {
    const turn = turns.get(agent)
    turns.delete(agent)
    turn?.release?.()
  }
  function enter(agent: NonNullable<ToolExecution['agent']>, turn: Turn) {
    if (turn.restricted) return
    turn.restricted = true
    const allow = turn.readOnly
      ? ['skill', 'study_method_search', 'study_method_read']
      : lessonTools.filter(name => !turn.document || name !== 'study_method_manage')
    // 若宿主只提供部分工具，只限制当前可见的继承工具。执行守卫仍然生效。
    const service = agent.ctx?.tools
    if (service?.restrict) {
      const visible = new Set<string>(ctx.tools.getAll(agent).map((tool: {name:string}) => tool.name))
      turn.release = service.restrict({allow: allow.filter(name => visible.has(name))})
    }
  }
  function begin(agent: NonNullable<ToolExecution['agent']>, messages: Input[]) {
    const input = messages.filter(m => m.source?.kind === 'user')
    const explicit = messages.some(m => m.source?.kind === 'skill-invocation' && m.source.name === learnSkill)
    if (!input.length && !explicit) return
    stop(agent)
    const text = input.map(m => messageText(m)).join('\n')
    const document = /《[^》]+》|手册|制度文档|资料原文|上传的资料/.test(text) || input.some(m => m.content.some(b => b.type === 'file'))
    const learning = explicit || text.includes(learnSkill) || /学成|存成.{0,8}方法|记为.{0,8}方法|整理成.{0,10}方法|学为.{0,10}方法|把.{0,15}做法存下来/.test(text)
      || (document && /学习(?!目标|成果|记录|任务|证据|评价)|学一下|学会|学下|记住|提炼|沉淀/.test(text))
    const readOnly = !learning && /只(?:能|允许)?(?:使用|用|调用).{0,15}(?:学习工具|skill)|(?:加载|查阅|读取|检索|复用).{0,18}(?:已学|企业方法|方法目录)|study_method_(?:read|search)/i.test(text)
    const turn: Turn = { input, document, readOnly, restricted: false, allowed:new Set(), calls:0, searches:0 }
    turns.set(agent, turn)
    if (learning || readOnly) enter(agent, turn)
  }
  ctx.tools.guard(exec => {
    if (!exec.agent) return
    const {name} = exec
    const denied = authorize(exec.agent, name, exec.arguments)
    if (denied) return denied
    const turn = turns.get(exec.agent)
    if (!turn) return
    const args = exec.arguments as {name?: string; action?: string} | undefined
    if ((name === 'skill' && args?.name === learnSkill) || name === 'study_method_import') enter(exec.agent,turn)
    if (!turn.restricted) return
    const known = (key: string) => turn.allowed.has(key) || catalog().includes(key)
    if (turn.readOnly && !['skill','study_method_read','study_method_search'].includes(name)) return '查阅已学方法时只允许检索和读取，不能写入或调用其他工具。'
    if (!lessonTools.includes(name) || (name === 'skill' && (turn.readOnly ? !known(args?.name ?? '') : args?.name !== learnSkill))) return '当前回合不能调用此工具或技能，只能按学习目录操作。'
    if (name === 'study_method_manage' && (turn.document || !['create','patch'].includes(args?.action ?? ''))) return '本轮只可导入所选原文或整理对话做法，不能直接改写资料。'
    if (++turn.calls > 10) return '本轮学习操作已达上限，请停止工具调用并说明已完成的部分。'
    if (name === 'study_method_search' && ++turn.searches > 2) return '本轮检索已结束，请根据目录返回值决定，不要继续试探名称。'
    if (name === 'study_method_read' && !known(args?.name ?? '')) return '目录中没有此名称。不要猜名字，先用 study_method_search 检索，没有对应方法就按用户要求创建。'
  })
  ctx.on('agent/disposed', ({agent}:{agent:object}) => stop(agent))
  return {
    begin, stop,
    readOnly: (agent:object) => turns.get(agent)?.readOnly === true,
    active: (agent:object) => turns.get(agent)?.restricted === true,
    remember(agent:object, name:string) { turns.get(agent)?.allowed.add(name) },
    async material(agent:object, signal?:AbortSignal): Promise<Material> {
      const turn = turns.get(agent)
      if (!turn?.restricted) throw new Error(ask)
      const files = turn.input.flatMap(m=>m.content).filter(b=>b.type==='file' && b.attachment).map(b=>b.attachment!)
      if (files.length) {
        const ref=files[0]!
        if (files.length !== 1 || !/\.(txt|md|markdown)$/i.test(ref.name) || ref.bytes>128000 || !attachments?.readFileStream) throw new Error(ask)
        const parts:Buffer[]=[]
        let size=0
        for await (const chunk of attachments.readFileStream(ref,signal)) {
          size += chunk.byteLength
          if (size>128000) throw new Error(ask)
          parts.push(Buffer.from(chunk))
        }
        if (size !== ref.bytes) throw new Error('附件长度不完整，没有保存。')
        return selected(ref.name, new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)), turn.input.map(messageText).join('\n'))
      }
      const material = pastedMaterial(turn.input.map(m=>messageText(m)).join('\n'))
      if (!material) throw new Error(ask)
      return material
    },
  }
}
