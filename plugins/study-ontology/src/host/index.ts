import { existsSync, readFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { caution, citation, groups, search, sourceCommit, status, version, type Entry, type Group } from '../guide.ts'

export const name = 'dsh-study-ontology'
export const inject = ['tools', 'skills']

const tools = [
  [
    'search',
    undefined,
    '查研学业务手册，含企业习惯、企业设置、报价口径、审批权限和资料库证据号。查企业可配置的八类事项请用“企业设置”。',
  ],
  ['object', 'objects', '查研学业务对象的含义和字段，如“研学项目”“供应商”“项目报价”。'],
  ['rule', 'rules', '查业务规则、适用范围、原因解读和出处。如“未报价”“师生比”。区分学校教师经验值和服务人员行业标准。'],
  ['metric', 'metrics', '查经营指标的算法和缺少的数据，如“毛利率”。'],
  ['action', 'actions', '查行动由谁批准、涉及哪些对象和权限，如“项目结算”“确认采购”。'],
] as const

function describe(row: Entry): string {
  return [
    groups[row.group] + ' · ' + row.label + ' [' + row.key + ']',
    status(row.maturity) + (row.mode ? ' · 仅供参考 · advisory' : ''),
    ...row.lines,
    ...(row.reason ? ['原因解读（非原文） · ' + row.reason] : []),
    '出处 · ' + row.provenance.map(citation).join(' / '),
    ...(row.related ?? []).map(describe),
  ].join('\n')
}
function answer(query: string, group?: Group) {
  const matches = query.trim() ? search(query, group) : []
  const results = matches.slice(0, 5)
  const text = [
    '业务手册 ' + version + ' · ' + caution,
    ...(results.length
      ? ['答复请附条目编号和出处，保留适用范围和“尚未强制执行”等说明。', ...results.map(describe)]
      : ['手册没有匹配的条目，请换用业务名称、编号或证据号。不能据此推断本机构的规定。']),
    ...(matches.length > results.length
      ? ['共匹配 ' + matches.length + ' 项，先列出前 5 项。请用更具体的名称查询。']
      : []),
  ].join('\n\n')
  return { text, version, sourceCommit, mode: 'advisory', total: matches.length, results }
}
export function apply(ctx: Context) {
  const file = ['../', '../../']
    .map((dir) => new URL(dir + 'skills/yanxue-ontology/SKILL.md', import.meta.url))
    .find((url) => existsSync(url))
  if (!file) throw Error('未找到业务手册使用说明')
  const host = ctx as any
  ctx.effect(() =>
    host.skills.register({
      name: 'yanxue-ontology',
      source: 'runtime',
      description: '用户问研学规矩、企业习惯、人员配比、报价口径、审批人、字段或经营指标时，查阅业务手册并说明出处。',
      content: readFileSync(file, 'utf8'),
    }),
  )
  for (const [suffix, group, description] of tools) {
    host.tools.register(
      defineTool({
        name: 'study_ontology_' + suffix,
        description: description + ' 只读。回答须附条目编号和出处，保留“尚未强制执行”提示，不能推断机构现状。',
        parameters: {
          query: { type: 'string', required: true, description: '一个业务名称、关键短语或准确的条目编号。' },
        },
        async execute(args) {
          return answer(args.query, group)
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: String(value.text) }],
        },
      }),
    )
  }
}
