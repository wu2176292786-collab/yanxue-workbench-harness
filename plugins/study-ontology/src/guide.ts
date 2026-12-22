import snapshot from './snapshot.json' with { type: 'json' }

const { registry: book, overlay } = snapshot
export const version = book.version
export const sourceCommit = snapshot.sourceCommit
export const groups = {
  rules: '业务规则',
  objects: '业务对象',
  actions: '业务行动',
  metrics: '经营指标',
  settings: '企业设置',
  policies: '审批与权限',
  events: '业务事件',
  links: '业务关系',
  principles: '工作原则',
}
export type Group = keyof typeof groups
export const maturityNames: Record<string, string> = {
  implemented: '原定义已实现',
  planned: '规划中',
  derived: '由记录推算',
  external: '来自外部',
}
export const caution = '仅供参考，不代办、不审批、不拦截操作。未读取本机构设置或项目数据。线上启用情况请另行核实。'
export function status(maturity?: string) {
  return [
    maturity ? maturityNames[maturity] : '说明',
    maturity === 'planned' || maturity === 'external' ? '尚未强制执行' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

// These explanations are interpretations of the corresponding statements, not quotations.
const purpose: Record<string, string> = {
  R_EXPECTED_REVISION: '避免旧资料覆盖刚核对好的修改。',
  R_MONEY_INTEGER: '减少分项计算和加总时的舍入误差。',
  R_UNPRICED_NOT_ZERO: '未拿到价格的费用仍可能发生，按零元计算会低估成本。',
  R_QUOTE_APPEND_ONLY: '便于追溯每次改价，也能还原项目当时采用的价格。',
  R_SNAPSHOT_STABLE: '避免供应商改价后，已经核对的项目预算悄悄变化。',
  R_DEPENDENCY_STALE: '只复核受影响的部分，避免交付过时的方案。',
  R_FACTS_BY_PROGRAM: '避免方案、手册和预算中的同一数字互相矛盾。',
  R_STAGE_GATE: '避免在需求还会变化时提前定稿，造成返工。',
  R_STAGE_CONFIRM_USER_ONLY: '让负责交付的人决定是否接受当前阶段成果。',
  R_AGENT_NO_CONFIRMED_EDIT: '避免助手擅自改变双方已经确认的要求。',
  R_COST_LOCK: '避免擅改已经谈妥的价格或档期。',
  R_DELIVERABLE_REVIEWED: '避免未经核对或已经过期的文件交到学校手中。',
  R_PROPOSAL_COMPLETE: '防止交付时遗漏课程安排或沿用旧资料。',
  R_FILING_BEFORE_TRIP: '给学校和主管部门留出审查时间，具体时限须核对当地规定。',
  R_COST_WITHIN_BUDGET: '防止漏算成本或超过客户可接受的预算。',
  R_SOFT_PRICE_BEFORE_CONTRACT: '避免把未经供应商确认的估算当作签约依据。',
  R_MARGIN_IS_PREFERENCE: '避免为达到利润目标而牺牲安全或违反合同。',
  R_PRICE_DISCLOSURE: '让学校在订购前知道费用包含什么、取消后如何退款。',
  R_QUOTE_ARITHMETIC: '防止调整单价或人数后漏改小计、总计和人均费用。',
  R_CANCELLATION_TIERS: '示范文本按距离出发的时间区分扣费比例。实际处理请核对已签合同和适用规定。',
  R_TEACHER_RATIO: '帮助学校安排足够的带队教师。服务机构还需另行核对指导和随团人员。',
  R_SERVICE_STAFF_RATIO: '确保指导、随团服务两个岗位都有足够人手。学校带队教师人数不能代替这项核对。',
  R_LODGING_MATCHES_DAYS: '避免漏订住宿或多算房费。',
  R_RESOURCE_AVAILABLE: '防止把不能接待的场馆、车辆或服务排进行程。',
  R_SUPPLIER_QUALIFICATION: '避免选用资质过期或尚未核验的供应商。',
  R_ITINERARY_TIME: '确保每个活动有实际可用的时间，避免安排冲突。',
  R_MONDAY_CLOSURE: '部分场馆周一闭馆，需向具体场馆确认开放安排。',
  R_TRANSFER_GAP: '给换乘和路程留出时间，避免下一场活动迟到。',
  R_EMERGENCY_CONTACT: '突发情况时，带队人员需要立即联系负责人。',
  R_INSURANCE_REQUIRED: '提前核实保障安排，避免遗漏保险。保额请按学校采购条件核对。',
  R_AGENT_NO_CONTACT: '减少联系方式和收款信息在对话中泄露的风险。',
  R_AGENT_NO_ENTERPRISE_WRITE: '让机构人员核对后再更新共用资料。',
  R_STUDENT_PRIVACY: '仅保留带队必需的信息，保护未成年人隐私。',
}

// Plain language for operators. The snapshot retains the complete original wording.
const ratio = book.rules.find((r) => r.key === 'R_TEACHER_RATIO')!.parameters!
const summary: Record<string, string> = {
  R_QUOTE_ARITHMETIC:
    '单价 × 数量 = 小计，小计 × 人数 = 合计，各项合计相加得总计。人均费用为（总计 − 不含项）÷ 核算人数。请逐项复核历史报价。',
  R_CANCELLATION_TIERS:
    '示范文本按旅游费用总额计算扣费。行程开始前 6 至 4 日为 20%，前 3 至 1 日为 40%，当日为 60%。具体以适用规定和签订的合同为准。',
  R_STUDENT_PRIVACY: '不保存学生个人健康档案，特殊照护只写带队必须知道的信息。逐行检查学生手册，避免泄露隐私。',
  R_TEACHER_RATIO:
    '每名带队教师最多带 ' +
    ratio.primaryStudentsPerTeacher +
    ' 名小学生，其他学段最多带 ' +
    ratio.secondaryStudentsPerTeacher +
    ' 名学生。学段不明时按较严格的值核对。',
  R_EXPECTED_REVISION: '保存前核对资料版本。如已有新修改，先重读再核对。',
  R_MONEY_INTEGER: '按整数分记金额，数量保留到千分之一。',
  R_DEPENDENCY_STALE: '需求、行程、资源或费用变化后，重新核对受影响的方案、成果和阶段确认。',
  R_FACTS_BY_PROGRAM: '人数、行程、费用和安全信息统一取自策划资料，避免另抄一份行程表。',
  R_STAGE_GATE: '先确认需求，再依次开展课程规划、资源计调、方案和手册。用户可允许助手连续做到指定阶段。',
  R_STAGE_CONFIRM_USER_ONLY: '只有用户本人可以确认、撤回阶段或恢复历史版本。确认前先解决未通过的检查项。',
  R_AGENT_NO_CONFIRMED_EDIT: '需求确认后，助手只能提出修改建议，由用户决定是否采纳。',
  R_COST_WITHIN_BUDGET: '预算要列出成本并核清单价，合计应在客户人均预算乘以收费人数的范围内。',
  R_SUPPLIER_QUALIFICATION: '选用供应商时请人工核对资质名称、有效期和核验状态。',
  R_ITINERARY_TIME: '结束时间须晚于开始时间，日程不能重叠或超出活动天数。',
  R_TRANSFER_GAP: '同一天更换地点时，在两项活动之间预留路程时间。',
  R_EMERGENCY_CONTACT: '交付前请确认项目有应急联络人。',
  R_INSURANCE_REQUIRED: '请在预算或资源安排里列明保险，保额按各校采购条件核实。',
  R_AGENT_NO_CONTACT: '助手查阅供应商资料时不提供电话、地址和收款台账。',
  R_AGENT_NO_ENTERPRISE_WRITE: '企业资料由用户维护。助手可建议如何对应导入表格的各列，由用户确认导入。',
  POL_AHEAD_USER_ONLY:
    '只有用户能允许助手连续完成多个阶段，范围限于用户选定的阶段。用户下一次确认或撤回时，该授权失效。',
  POL_AGENT_NO_OVERRIDE_USER_EDIT: '用户亲手改过的方案内容由用户自行修改，助手应保留这些改动。',
  POL_AGENT_NO_ENTERPRISE_WRITE: '供应商、服务和报价由用户维护。助手可以建议导入表格各列的含义，提交导入由用户确认。',
  POL_USER_IDENTITY: '需要用户确认的操作由本人在工作台完成。',
  POL_PROJECT_VISIBILITY: '按所属机构、团队成员资格或项目归属确定能查看哪些项目。',
  POL_CONTEXT_SCOPE: '企业资料按机构或用户隔离。',
  POL_AGENT_NO_CONFIRMED_EDIT: '助手可以建议修改已确认的需求，由用户采纳。',
  Opportunity: '采购、招标或公开需求中值得跟进的机会，信息来自商机雷达。',
  Customer: '组织或委托活动的学校。根据校名归集已有项目和历史方案，同一学校的不同写法可能分开统计。',
  Quotation: '目前可核算项目成本。客户预算代表客户可花的金额，不能当作对客售价或利润。',
  Trip: '团单及相关文件，尚未与项目关联。',
  StaffAssignment: '记录研学指导、随团服务、安全员等岗位的人数和人选，供核对人员配比。',
  ontology_first: '先说清业务对象、关系、行动和规则，每条定义都要有据可查。',
  agent_native: '助手按业务定义和授权范围协助工作。',
  event_driven: '记录业务变化，明确哪些后续事项需要跟进。',
  human_in_the_loop: '正式报价、订单、采购、结算、阶段确认、改价和审核由人把关，安全问题优先处理。',
}
function plain(s: string) {
  return s
    .replaceAll('全部租户', '所有机构')
    .replaceAll(/ *Agent */g, '助手')
    .replaceAll('本体', '业务手册')
    .replaceAll('Spawner 商机雷达，研学后端读不到', '商机雷达，尚未接入')
    .replaceAll('（PageIndex 知识库）', '')
    .replaceAll(/（(?:冲突 )?C[0-9]+）/g, '')
    .replaceAll('MatchResources 只读不记事件', '查询后没有保存匹配结果')
    .replaceAll('质量门', '交付检查')
    .replaceAll('硬门槛', '必查项')
}
type Ref = {
  kind: string
  path?: string
  symbol?: string
  section?: string
  note?: string
  evidenceId?: string
  draftId?: string
}
export function citation(r: Ref) {
  switch (r.kind) {
    case 'library':
      return '资料库 ' + r.evidenceId
    case 'library_draft':
      return '业务草表 ' + r.draftId
    case 'doc':
      return '设计文档 · ' + r.section
    case 'practice':
      return '企业经验值 · ' + r.note
    case 'code':
      return [r.path, r.symbol].filter(Boolean).join(' · ')
    default:
      throw Error('未知出处类型 ' + r.kind)
  }
}
const names = (keys: string[], rows: { key: string; label: string }[]) =>
  keys.map((k) => plain(rows.find((r) => r.key === k)!.label)).join('、')
const objectNames = (keys: string[]) => names(keys, book.objects)
const settings: Record<string, string> = {
  ratio: '带队教师配比可按小学和其他学段分别收紧，不能放宽。',
  disabledRules: '可关闭的提醒仅限' + names(overlay.optionalRules, book.rules) + '。',
  approvalTightening:
    '审批要求只能加严。可增加用户确认的操作包括' + names(overlay.approvalActions, book.actions) + '。',
  schoolReviewMaterials: '需学校审稿的物料可增加。默认包括手册、证书、奖状、行程单、条幅和背景板。',
  pricing: '定价可设最低毛利率、人均报价取整单位（分）、按学生或全体师生收费。目标毛利率另见企业经营档案。',
  deliveryChecklist: '交付检查清单可列出交付前逐项核对的要求。',
  costCategories: '成本科目可以对应到策划资源类别及供应商类别。',
  externalSources: '外部资料来源可指定研学智库地址。手册不访问该地址。',
}
const permissions: Record<string, string> = {
  human_approval: '需要用户人工审批或确认，助手不能代办。',
  finance_confirm: '需要财务确认，助手不能代办。',
  authorized: '需取得用户授权后办理。',
  pre_authorized: '可事先授权，具体操作仍需核对权限。',
  auto: '按手册可自动办理，仍须遵守相关权限。',
}
export type Entry = {
  group: Group
  key: string
  label: string
  maturity?: string
  provenance: Ref[]
  lines: string[]
  mode?: 'advisory'
  enforcement?: string
  reason?: string
  related?: Entry[]
}
interface Base {
  key: string
  label: string
  maturity?: string
  provenance: Ref[]
}
function entry(group: Group, r: Base, lines: string[]): Entry {
  return {
    group,
    key: r.key,
    label: plain(r.label),
    ...(r.maturity && { maturity: r.maturity }),
    provenance: r.provenance,
    lines: lines.map(plain),
  }
}
const policies = book.policies.map((r) => entry('policies', r, [summary[r.key] ?? r.statement]))
const enterprise = entry(
  'settings',
  { key: 'OntologyOverlay', label: '企业可配置的八类事项', provenance: overlay.provenance },
  ['以下为可选设置，未读取本机构的实际配置。', ...overlay.fields.map((k) => settings[k])],
)
export const entries: Entry[] = [
  ...book.rules.map((r) => ({
    ...entry('rules', r, [
      r.key === 'R_TEACHER_RATIO' ? '企业经验值，实际要求以机构确认为准。' : r.scope,
      summary[r.key] ?? r.statement,
    ]),
    mode: 'advisory' as const,
    enforcement: r.enforcement,
    reason: purpose[r.key],
  })),
  ...book.objects.map((r) =>
    entry('objects', r, [
      summary[r.key] ?? r.definition,
      r.properties.length
        ? '字段包括' +
          r.properties
            .filter((p) => !('sensitivity' in p && p.sensitivity === 'agent_hidden'))
            .map((p) => p.label)
            .join('、') +
          '。'
        : '暂未列出具体字段。',
      ...(r.key === 'Quotation' ? ['对客报价字段尚无数据，利润目标仅供参考。'] : []),
    ]),
  ),
  ...book.actions.map((r) => ({
    ...entry('actions', r, [
      permissions[r.permission],
      '涉及' + objectNames(r.objects),
      ...(r.key === 'ConfirmQuotation' ? ['这里确认的是资源计调阶段，不代表已经向客户发出正式报价。'] : []),
      ...(r.maturity === 'planned' ? ['办理前需满足的条件包括' + r.contract.preconditions.join('、') + '。'] : []),
    ]),
    related: r.policies.map((k) => policies.find((p) => p.key === k)!),
  })),
  ...book.metrics.map((r) =>
    entry('metrics', r, [
      r.formula,
      r.missing ? '数据缺口 · ' + r.missing + '。' : '可由记录推算。手册不提供本机构实测值。',
    ]),
  ),
  enterprise,
  ...policies,
  ...book.events.map((r) =>
    entry('events', r, [
      '涉及' + objectNames(r.objects),
      ...r.subscriptions.map((s) => s.label + '（' + status(s.maturity) + '）'),
    ]),
  ),
  ...book.links.map((r) => entry('links', r, [objectNames([r.from]) + ' → ' + objectNames([r.to])])),
  ...book.principles.map((r) => entry('principles', r, [summary[r.key] ?? r.statement])),
]

const aliases: Record<string, string[]> = {
  R_TEACHER_RATIO: ['师生比', '人员配比', '带队配比', '带队老师'],
  R_SERVICE_STAFF_RATIO: ['师生比', '带队配比', '指导人员', '随团人员'],
  R_UNPRICED_NOT_ZERO: ['未报价', '未定价', '未核价', '未核算', '没有单价', '没报价', '没价格', '零元'],
  R_QUOTE_ARITHMETIC: ['报价口径', '报价怎么算'],
  R_PRICE_DISCLOSURE: ['报价口径', '退改'],
  Quotation: ['报价口径', '报价单'],
  OntologyOverlay: [
    '企业设置',
    '企业配置',
    '企业覆盖层',
    '机构设置',
    '企业习惯',
    '审批加严',
    '报价口径',
    ...overlay.fields,
  ],
  ApprovePurchase: ['采购审批', '采购需要', '采购谁'],
  SettleProject: ['结算需要', '结算谁'],
}
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replaceAll(/\s+/g, '')
const index = entries.map((item) => ({
  item,
  id: normalize(item.key),
  title: normalize(item.label),
  tags: (aliases[item.key] ?? []).map(normalize),
  body: normalize([...item.lines, ...item.provenance.map(citation), item.reason ?? ''].join(' | ')),
}))
export function search(input: string, group?: Group) {
  const q = normalize(input)
  const rows = index.filter((row) => !group || row.item.group === group)
  if (!q) return rows.map((r) => r.item)
  const exact = rows.find((row) => row.id === q)
  if (exact) return [exact.item]
  return rows
    .map(({ item, id, title, tags, body }) => {
      const score =
        title === q
          ? 10
          : tags.includes(q)
            ? 9
            : title.includes(q)
              ? 8
              : q.includes(title)
                ? 7
                : tags.some((tag) => q.includes(tag))
                  ? 6
                  : id.includes(q) || tags.some((tag) => tag.includes(q))
                    ? 5
                    : body.includes(q)
                      ? 4
                      : 0
      return { item, score }
    })
    .filter((r) => r.score)
    .sort((a, b) => b.score - a.score)
    .map((r) => r.item)
}
