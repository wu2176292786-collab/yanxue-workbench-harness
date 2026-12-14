/**
 * 用 Agent 的真实工具代码（StudyApi + studioTools）对着本地后端走一遍物料清单，不经过模型（仅开发期）。
 * 打印的就是模型会读到的工具输出。不生图。
 *
 *   node dev/studio-bench/agent-check.ts --backend http://127.0.0.1:8897 --project p_xxx <步骤>
 *   步骤：propose（提议三种物料） | get（读清单） | fill <rowId> <版本> key=值...（补内容） | prompt <rowId> [模型]（发起生成）
 */
import { StudyApi, StudyApiError } from '../../src/study-api.ts'
import { studioTools } from '../../src/studio-tools.ts'

const args = process.argv.slice(2)
const flag = (name: string, fallback: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1]! : fallback }
const backend = flag('backend', 'http://127.0.0.1:8897')
const projectId = flag('project', '')
const [step, ...rest] = args
if (!projectId || !step) { console.error('用法见文件开头'); process.exit(2) }

const tools = studioTools(new StudyApi({ baseUrl: backend }))
const exec = { signal: new AbortController().signal }
async function run(name: string, input: Record<string, unknown>): Promise<void> {
  const tool = tools.find(t => t.name === name) as any
  console.log(`\n▶ ${name} ${JSON.stringify(input)}`)
  try {
    const value = await tool.execute(input, exec)
    console.log(tool.output.render(input, value)[0].text)
  } catch (error) {
    if (!(error instanceof StudyApiError)) throw error
    console.log(`✗ 后端拒绝（${error.status} ${error.code}）：${error.message}`)
  }
}

if (step === 'propose') {
  await run('study_sheet_add', { projectId, items: [{ materialId: 'banner' }, { materialId: 'flag', quantity: 6 }, { materialId: 'badge', quantity: 120, values: { role: '学生' } }] })
} else if (step === 'get') {
  await run('study_sheet_get', { projectId })
} else if (step === 'fill') {
  const [rowId, revision, ...pairs] = rest
  await run('study_sheet_update', { projectId, rowId, expectedRevision: Number(revision), values: Object.fromEntries(pairs.map(pair => { const i = pair.indexOf('='); return [pair.slice(0, i), pair.slice(i + 1)] })) })
} else if (step === 'prompt') {
  const [rowId, model] = rest
  await run('study_sheet_prompt', { projectId, rowId, ...(model ? { model } : {}) })
} else {
  console.error(`不认识的步骤 ${step}`); process.exit(2)
}
