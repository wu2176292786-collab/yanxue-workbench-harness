import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'dsh-study-rag'
// 用了 ctx.tools 就必须声明 inject——cordis 只给声明过的服务，不声明就读会报
// 「cannot get property "tools" without inject」，插件整个激活失败（rag 线此前一直卡在这里）。
export const inject = ['tools']
export interface Config {
  proxyPath?: string
  timeoutMs?: number
}

/**
 * 研学智库检索：把研学 agent 接上用户自部署的 PageIndex 知识库
 * （rag.dntai.online，27+ 篇研学行业原始资料全文：军训方案、课程案例、
 * 安全预案、基地资料等）。实例在隔离网络无外网——请求走平台 web 代理的
 * /v1/tools/rag 端点转发，上游地址由平台固定配置，实例无法转向他处。
 * 与本地 markdown 规范知识（study-manual 的技能）互补：
 * 规范是编写好的写作标准，智库是原始资料的全文检索。
 */
export function apply(ctx: Context, config: Config = {}): void {
  const proxyPath = config.proxyPath ?? '/v1/tools/rag'
  const timeoutMs = config.timeoutMs ?? 95_000

  ctx.tools.register(defineTool({
    name: 'study_rag_query',
    description: '检索研学智库——研学行业原始资料全文知识库（军训/研学课程方案、安全预案、基地与营地资料、活动案例等数十篇文档）。当任务涉及具体课程设计参考、安全措施细节、基地信息、行业案例素材时用它查原始资料；返回带出处的内容片段。它是资料库不是写作规范——写手册/课程的格式要求仍以 yanxue-manual-writing 等技能为准。一个问题查一次，提炼关键词再查，不要整段粘贴任务原文。',
    parameters: {
      query: { type: 'string', required: true, description: '检索问题或关键词组，例如「研学活动安全预案 应急处理流程」「军训 14天 训练科目安排」。2000 字以内。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value: any) => [{
        type: 'text',
        text: typeof value?.text === 'string' ? value.text : JSON.stringify(value).slice(0, 4000),
      }],
    },
    async execute(args: { query: string }) {
      const base = process.env.YX_WEB_PROXY_BASE
      const token = process.env.YX_WEB_PROXY_TOKEN
      if (!base || !token) return { ok: false, error: '研学智库通道未配置（缺 YX_WEB_PROXY_BASE/TOKEN）', text: '研学智库当前不可用：平台代理配置缺失。' }
      const query = String(args.query ?? '').trim()
      if (!query) return { ok: false, error: 'empty_query', text: '检索问题不能为空。' }
      try {
        const root = base.replace(/\/+$/, '')
        const url = root.endsWith('/v1/tools') ? `${root}/rag` : `${root}${proxyPath}`
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ query }),
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).slice(0, 300)
          return { ok: false, error: `proxy_${res.status}`, text: `研学智库检索失败（${res.status}）：${detail}` }
        }
        const data: any = await res.json().catch(() => null)
        if (!data) return { ok: false, error: 'bad_response', text: '研学智库返回了无法解析的响应。' }
        // PageIndex /api/query 的响应形态未知——原样透传主体，text 字段给渲染层
        return { ok: true, ...data, text: typeof data === 'object' ? JSON.stringify(data, null, 2).slice(0, 6000) : String(data) }
      } catch (error) {
        return { ok: false, error: 'unreachable', text: `研学智库暂时连不上：${error instanceof Error ? error.message : String(error)}` }
      }
    },
  }))
}
