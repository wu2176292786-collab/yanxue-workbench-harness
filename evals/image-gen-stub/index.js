/**
 * 评测专用的生图替身（只在 evals 的无界面 Harness 里安装）。
 *
 * 真实的生图插件 dsh-image-gen 会花钱出图；评测台不装它，但
 * study_generate_approved_image 的执行链预检宿主有没有 generate_image /
 * edit_image 工具——没有就会在领取派单前失败，整条「批准批次 → 一次性派单 →
 * 提交生图」链路根本走不到后端，评测也就量不到它。
 *
 * 这个替身注册同名工具：参数照收，但不调用任何上游模型、不出图、不花钱，
 * 只在会话工作区写一张 1×1 的占位 PNG 并返回 savedTo。它让派单链路端到端
 * 走通：后端照样做批准/派单/防重的权威判定（那才是评测的对象），
 * 而「生图」这一步换成零成本的确定性替身。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const name = 'dsh-eval-image-gen-stub'
export const inject = ['tools']

// 1×1 透明 PNG。
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

/** 参数照单全收：替身不校验，由派发一侧按宿主 schema 预检的真实行为留给真实插件。 */
const PERMISSIVE = { type: 'object', additionalProperties: true }

let sequence = 0

function stubTool(toolName, filePrefix) {
  return {
    name: toolName,
    description: `${toolName} 的评测替身：不调用生图模型、不产生费用，只写一张占位图并返回路径。评测台用它验证派单链路，不用于真实出图。`,
    parameters: PERMISSIVE,
    output: {
      schema: PERMISSIVE,
      render: (_args, value) => [{ type: 'text', text: `（评测替身，未真实出图）文件：${value.savedTo}` }],
    },
    async execute(_args, exec) {
      const workspace = exec?.agent?.session?.header?.cwd
      if (typeof workspace !== 'string' || !workspace.trim()) throw new Error('没有可用的会话工作区')
      const dir = join(workspace, '.study-evals-stub')
      await mkdir(dir, { recursive: true })
      sequence += 1
      const savedTo = join(dir, `${filePrefix}-${Date.now()}-${sequence}.png`)
      await writeFile(savedTo, PIXEL)
      return { savedTo, attachmentId: null }
    },
  }
}

export function apply(ctx) {
  ctx.tools.register(stubTool('generate_image', 'gen'))
  ctx.tools.register(stubTool('edit_image', 'edit'))
}
