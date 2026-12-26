/**
 * 图像工作台物料层的两个 Agent 工具：看物料目录、拼生图提示词。
 *
 * 规格和提示词都由研学后端给出（/api/studio/*），和用户在图像工作台里点出来的是同一套；
 * 这里只负责把请求发过去，再把结果整理成模型读得懂、照着做不会错的一段话。
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { MaterialInfo, StudioCatalog, StudioMaterial, StudioPromptRequest, StudioPromptResult, StudioSheet, StudioSheetAddItem, StudioSheetItem, StudioSheetUpdate } from './study-api.ts'

export interface StudioToolApi {
  materials(signal?: AbortSignal): Promise<MaterialInfo[]>
  studioMaterials(signal?: AbortSignal): Promise<StudioCatalog>
  studioPrompt(body: StudioPromptRequest, signal?: AbortSignal): Promise<StudioPromptResult>
  sheet(projectId: string, signal?: AbortSignal): Promise<StudioSheet>
  sheetAdd(projectId: string, items: StudioSheetAddItem[], signal?: AbortSignal): Promise<{ added: StudioSheetItem[]; sheet: StudioSheet }>
  sheetUpdate(projectId: string, rowId: string, body: StudioSheetUpdate, signal?: AbortSignal): Promise<{ changed: boolean; item: StudioSheetItem }>
  sheetPrompt(projectId: string, rowId: string, body: { model?: string }, signal?: AbortSignal): Promise<StudioPromptResult & { rowId: string; hasHero: boolean; item: StudioSheetItem }>
}

const ROLE_TEXT: Record<StudioMaterial['fields'][number]['role'], string> = {
  drawn: '会逐字画进图里', design: '只影响画面，不是文字', context: '只作画面依据，不写成文字',
}

function fieldLine(field: StudioMaterial['fields'][number]): string {
  const notes = [
    field.required ? '必填' : '选填',
    ROLE_TEXT[field.role],
    field.max ? `最多 ${field.max} 字` : '',
    field.options ? `只能是：${field.options.join(' / ')}` : '',
    field.fromProject ? '带 projectId 时没填会从项目资料带入' : '',
  ].filter(Boolean).join('；')
  return `  - ${field.key}（${field.label}）：${notes}`
}

export function describeMaterial(material: StudioMaterial): string {
  return [
    `${material.id} · ${material.name}（${material.groupLabel}，${material.modeLabel}）`,
    `  尺寸（不填 sizeIndex 用 ${material.defaultSizeIndex}）：${material.sizes.map(size => `${size.index} = ${size.text}`).join('；')}`,
    ...material.fields.map(fieldLine),
    material.reserved.length ? `  只留位置、不让模型画：${material.reserved.join('、')}` : '',
    material.needsStructure ? '  有缝边、夹持或刀模等结构区域，要向制作厂家确认' : '',
  ].filter(Boolean).join('\n')
}

/** 一张物料表：全部物料（all）+ 其中图像工作台做得了的那些的规格（catalog）。 */
export interface MaterialTable { all: MaterialInfo[]; catalog: StudioCatalog }

const sizeOf = (info: MaterialInfo) => (info.physicalMm ? `${info.physicalMm.width} × ${info.physicalMm.height} mm` : '尺寸未定')

export function describeMaterials({ all, catalog }: MaterialTable, materialId?: string): string {
  const studio = new Map(catalog.materials.map(m => [m.id, m]))
  if (materialId) {
    const material = studio.get(materialId)
    if (material) return `${describeMaterial(material)}\n可选风格：${catalog.styles.join('、')}（也可以自己描述）`
    const info = all.find(m => m.id === materialId)
    if (!info) return `没有物料 ${materialId}。可用的物料：${all.map(m => `${m.id}（${m.name}）`).join('、')}`
    return [
      `${info.id} · ${info.name}（${sizeOf(info)}）`,
      '  图像工作台还没有这种物料的规格：不能加进物料清单，也不能用 study_studio_prompt 拼提示词。',
      '  如实告诉用户现在做不了；不要拿别的物料顶替，也不要自己编提示词硬做。用户点名要用模板中心的模板时，可以用 study_list_templates 看有没有这种物料的模板。',
    ].join('\n')
  }
  const able = all.filter(m => studio.has(m.id))
  const unable = all.filter(m => !studio.has(m.id))
  // 项目主视觉不在项目物料清单里，但图像工作台能做。
  const extra = catalog.materials.filter(m => !all.some(info => info.id === m.id))
  return [
    `研学物料共 ${all.length + extra.length} 种（要看某一种的全部字段，带 materialId 再查一次）。`,
    `图像工作台做得了的 ${able.length + extra.length} 种：`,
    ...[...able.map(info => studio.get(info.id)!), ...extra].map(m => `- ${m.id} · ${m.name}：默认 ${m.sizes[m.defaultSizeIndex]?.text ?? '—'}；必填 ${m.fields.filter(f => f.required).map(f => f.key).join('、') || '无'}${m.projectMaterialId === null ? '（不进物料清单，生成后设为项目主视觉）' : ''}`),
    ...(unable.length ? [`图像工作台还做不了的 ${unable.length} 种（不能加进物料清单生成；用户要这些时如实说现在做不了）：`, ...unable.map(info => `- ${info.id} · ${info.name}（${sizeOf(info)}）`)] : []),
    `可选风格：${catalog.styles.join('、')}（也可以自己描述）`,
  ].join('\n')
}

export function describePrompt(result: StudioPromptResult): string {
  return [
    `已按图像工作台的规则拼好「${result.material.name}」的生图提示词：成品 ${result.size.text}，出图比例 ${result.aspectRatio}${result.exactRatio ? '' : '（和成品比例不同）'}。`,
    result.filledFromProject.length ? `从项目资料带入：${result.filledFromProject.map(f => `${f.label}「${f.value}」`).join('、')}。` : '',
    result.visualSpecRevision !== null ? `已用上这个项目的视觉规范（第 ${result.visualSpecRevision} 版）。` : '',
    '服务端权威提示词如下，不要改写；项目物料生成只能经 study_generate_approved_image 使用它：',
    JSON.stringify(result.imageGenArgs, null, 2),
    ...result.notes.map(note => `注意：${note}`),
    result.drawn.length ? `出图后逐字核对这些文字：${result.drawn.map(d => `${d.label}「${d.value}」`).join('、')}。` : '这张图不应出现任何文字。',
    result.material.projectMaterialId ? `保存素材时 study_register_asset 的 materialId 用 ${result.material.projectMaterialId}。` : '',
  ].filter(Boolean).join('\n')
}

const SOURCE_TEXT = { project: '项目资料', user: '用户填', agent: '助手填' } as const
const NEXT_TEXT: Record<string, string> = {
  confirm: '等用户在物料清单里确认；确认前不能生成，不要替用户确认',
  fill: '补齐必填项（问用户，或用 study_sheet_update 填用户说过的内容）',
  generate: '内容齐了。要生成得先有用户批准的批次：告诉用户这次要生成哪几行、共几张，请用户在物料清单里勾选并点「交给助手生成」',
  archive: '用 study_register_asset 保存用户选定的稿件（带 projectId 和 materialRowId），请用户在素材中心点「验收物料」',
}

export function describeSheetItem(item: StudioSheetItem): string {
  if (!item.supported) return `- ${item.rowId} · ${item.name} ×${item.quantity}：${item.note ?? '图像工作台没有这种物料的规格'}${item.assetId ? '（已归档）' : ''}`
  const values = Object.entries(item.values ?? {}).map(([key, value]) => `${key}「${value}」（${SOURCE_TEXT[item.sources?.[key] ?? 'user']}）`).join('；')
  return [
    `- ${item.rowId} · ${item.name} ×${item.quantity} · ${item.size?.text ?? ''} · 第 ${item.revision} 版 · ${item.stateLabel}${item.addedBy === 'agent' ? (item.requestedAs ? `（用户点名：${item.requestedAs}）` : '（你提议的，用户没点名）') : ''}${item.changedAfterArchive ? '（归档后内容又改过，成品可能对不上）' : ''}`,
    values ? `  内容：${values}` : '  内容：还没填',
    item.missing?.length ? `  缺必填：${item.missing.map(m => `${m.key}（${m.label}）`).join('、')}` : '',
    item.assetId ? (item.acceptance ? (item.acceptance.acceptedWarnings ? '  用户已验收并接受自检风险。' : '  用户已验收。') : '  历史归档没有人工验收记录，请勿声称用户已验收。') : '',
    item.check ? `  出稿自检：${item.check.items.filter(i => i.level !== 'ok').map(i => i.text).join('；') || '像素、比例、印刷精度都对得上'}。把没过的项如实告诉用户，不要说「已检查无误」。` : '',
    item.run?.background ? `  后台任务 ${item.run.background.reason ?? item.run.background.state}，不要手动派发或自动归档，候选由用户验收。` : item.run ? `  生成批次：${item.run.claimed ? '已按用户的批准派发过生成，不要再生成第二次' : item.run.valid ? '用户已批准：用户在当前对话里明确让生成（如「开始吧」）即可用 study_generate_approved_image 执行一次，不要求固定格式的确认指令；用户还没发话就先等用户' : '用户批准后内容又改过，批准失效，请用户重新批准'}` : '',
    item.next && !item.run?.background && !(item.run && item.next === 'generate') ? `  下一步：${NEXT_TEXT[item.next] ?? item.next}` : '',
  ].filter(Boolean).join('\n')
}

export function describeSheet(sheet: StudioSheet): string {
  if (sheet.items.length === 0) return '这个项目的物料清单还是空的。可以用 study_sheet_add 提议要做的物料，由用户确认。'
  const c = sheet.counts
  return [
    `物料清单共 ${c.total} 行：待确认 ${c.unconfirmed}、待补内容 ${c.incomplete}、可以生成 ${c.ready}、已发起生成 ${c.requested}、需要重新生成 ${c.changed}、已归档 ${c.done}${c.unsupported ? `、工作台不支持 ${c.unsupported}` : ''}。`,
    sheet.visual.specRevision !== null ? `项目视觉规范第 ${sheet.visual.specRevision} 版${sheet.visual.hasHero ? '，已有项目主视觉' : '，还没有项目主视觉'}。` : '项目还没有视觉规范。',
    sheet.run ? `用户批准的生成批次：共 ${sheet.run.total} 张，已发起 ${sheet.run.claimed}，还可以发起 ${sheet.run.remaining}${sheet.run.outdated ? `，${sheet.run.outdated} 行批准已失效` : ''}，已归档 ${sheet.run.archived}。只能做批次里的行，每行一次。` : '还没有用户批准的生成批次：助手现在不能发起生成。',
    ...sheet.items.map(describeSheetItem),
  ].join('\n')
}

// 专家仅获得印前核对所需信息，不交付原始批次、素材标识、派发参数或普通助手的操作指引。
function expertSheet(sheet: StudioSheet, projectId: string) {
  if (sheet.projectId !== projectId) throw new Error('物料清单与当前项目不一致。')
  const rows = sheet.items.map(item => ({
    rowId: item.rowId, name: item.name, materialId: item.materialId ?? item.projectMaterialId,
    revision: item.revision, quantity: item.quantity, size: item.size?.text,
    values: item.values, sources: item.sources, missing: item.missing?.map(field => field.label),
    state: item.stateLabel, supported: item.supported, archived: Boolean(item.assetId),
    changedAfterArchive: item.changedAfterArchive, accepted: Boolean(item.acceptance),
    approval: item.run && {valid: item.run.valid, claimed: item.run.claimed, progress: item.run.background?.state},
  }))
  return {expertText: '物料清单（只读，空清单不代表未派发或未扣费）' + JSON.stringify(rows)}
}

export function studioTools(api: StudioToolApi, isMaterialExpert: (agent: object) => boolean = () => false) {
  const PROJECT_ID = { type: 'string', required: true, description: '研学项目编号（p_ 开头）' } as const
  const CUSTOM_SIZE = {
    type: 'object', additionalProperties: false, description: '自定义成品尺寸；填了就不用 sizeIndex',
    properties: { w: { type: 'number', description: '宽' }, h: { type: 'number', description: '高' }, unit: { type: 'string', enum: ['cm', 'mm', 'px'] } },
  } as const
  return [
    defineTool({
      name: 'study_sheet_get',
      description: '读取一个项目的物料清单（和用户在图像工作台里看到的是同一份）：每种物料的内容和来源、尺寸、份数、状态、版本号和下一步。改清单或发起生成之前先读。',
      parameters: { projectId: PROJECT_ID },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value: any) => [{ type: 'text', text: value.expertText ?? describeSheet(value as StudioSheet) }],
      },
      async execute(args, exec) {
        const sheet = await api.sheet(args.projectId, exec.signal)
        return exec.agent && isMaterialExpert(exec.agent) ? expertSheet(sheet, args.projectId) : sheet as any
      },
    }),
    defineTool({
      name: 'study_sheet_add',
      description: '往项目的物料清单里提议要做的物料。你加的行是「待确认」，要用户在物料清单里确认后才能生成——加完要告诉用户去确认。用户点名要的物料，在 requestedAs 里写用户原话里的叫法；后端会核对叫法和物料是不是同一种，不是就拒绝——目录里没有用户要的物料时如实说现在做不了，不要拿别的顶替。空着的字段会从项目资料带入：标题、机构、日期、营名这类字段留空即可，不要自己填——填了就要精确到字，格式稍有不同（日期写法、多一个空格）都会被拒绝。也不要把项目名、主题挪到别的字段里（比如拿营名当队名）。values 里的文字会印出来：只填用户原话里说过的，并在 evidence 里给出那句原话——必须是用户真的说过的话，逐字引用，绝不允许编造一句「用户原话」或引用你自己的建议；没有出处会被拒绝。用户没说的队名、队色、口号、副标题留空，想给建议就写在回复里让用户挑。',
      parameters: {
        projectId: PROJECT_ID,
        items: {
          type: 'array', required: true, description: '要加的物料，一次最多 20 种',
          items: {
            type: 'object', additionalProperties: false,
            properties: {
              materialId: { type: 'string', required: true, description: '物料 id，来自 study_list_materials' },
              requestedAs: { type: 'string', description: '用户原话里对这种物料的叫法，例如「横幅」「车头牌」。用户点名要的才填；你自己提议的不填' },
              quantity: { type: 'integer', description: '份数，默认 1' },
              sizeIndex: { type: 'integer', description: '用第几个预设尺寸；不填用默认尺寸' },
              customSize: CUSTOM_SIZE,
              values: { type: 'object', additionalProperties: true, description: '字段 key → 文字。项目资料里有的不用填' },
              evidence: { type: 'object', additionalProperties: true, description: '字段 key → 用户原话。values 里每个不是项目资料的文字都要给：那几个字要逐字出现在这句原话里' },
              style: { type: 'string', description: '风格词或一句描述' },
              extra: { type: 'string', description: '用户原话里提过的画面要求，最多 200 字；要在 evidence.extra 里给出那句原话。用户没提就不填，不要用它把物料改成别的东西' },
            },
          },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value: any) => [{ type: 'text', text: `已提议 ${value.added.length} 种物料，都是「待确认」：请用户在图像工作台的物料清单里确认。\n${describeSheet(value.sheet as StudioSheet)}` }],
      },
      async execute(args, exec) {
        return await api.sheetAdd(args.projectId, args.items as StudioSheetAddItem[], exec.signal) as any
      },
    }),
    defineTool({
      name: 'study_sheet_update',
      description: '改物料清单里一行的内容、尺寸、风格或份数。要带上 study_sheet_get 读到的这一行的版本号。values 里的文字会印出来：只填用户原话里说过的，并在 evidence 里给出那句原话——必须是用户真的说过的话，逐字引用，绝不允许编造一句「用户原话」或引用你自己的建议；没有出处会被拒绝。用户亲手填的内容你不能改（会被拒绝，这时去问用户）；已归档的行也不能改。把某个字段设为空字符串是清空它。',
      parameters: {
        projectId: PROJECT_ID,
        rowId: { type: 'string', required: true, description: '物料行编号（pm_ 开头）' },
        expectedRevision: { type: 'integer', required: true, description: '你读到的这一行的版本号' },
        values: { type: 'object', additionalProperties: true, description: '要填或要改的字段 key → 文字' },
        evidence: { type: 'object', additionalProperties: true, description: '字段 key → 用户原话。values 里每个不是项目资料的文字都要给：那几个字要逐字出现在这句原话里' },
        quantity: { type: 'integer', description: '份数' },
        sizeIndex: { type: 'integer', description: '改用第几个预设尺寸' },
        customSize: CUSTOM_SIZE,
        style: { type: 'string', description: '风格词或一句描述' },
        extra: { type: 'string', description: '用户原话里提过的画面要求，最多 200 字；要在 evidence.extra 里给出那句原话。用户没提就不填' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value: any) => [{ type: 'text', text: `${value.changed ? '已保存。' : '内容没有变化，没有保存。'}\n${describeSheetItem(value.item as StudioSheetItem)}` }],
      },
      async execute(args, exec) {
        const { projectId, rowId, ...rest } = args
        const body = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)) as unknown as StudioSheetUpdate
        return await api.sheetUpdate(projectId, rowId, body, exec.signal) as any
      },
    }),
    defineTool({
      name: 'study_sheet_prompt',
      description: '按物料清单上这一行的内容预览生图提示词。只有用户在物料清单里确认过的行才能预览，待确认的行会被后端拒绝，不要调用。它是只读检查，不派发、不扣积分，也不代表可以生成。真正生成必须用 study_generate_approved_image；它会领取服务端一次性派单并原样提交一次。没有批次时请用户在图像工作台的物料清单里勾选并点「交给助手生成」。不要直接调用 generate_image/generate_images/edit_image。',
      parameters: {
        projectId: PROJECT_ID,
        rowId: { type: 'string', required: true, description: '物料行编号（pm_ 开头）' },
        model: { type: 'string', description: '打算用的生图模型 id；不填只用所有模型都接受的比例' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value: any) => [{ type: 'text', text: value.expertText ?? `${value.alreadyRequested ? '注意：这一行在本批次里已经发起过生成。如果上一次已经把参数交给了 generate_image，不要再生成第二次（会重复扣费）；只有确认上一次没有提交成功时才用下面的参数。\n' : ''}${describePrompt(value as StudioPromptResult)}\n入库时 study_register_asset 带 projectId 和 materialRowId ${value.rowId}。` }],
      },
      async execute(args, exec) {
        const result = await api.sheetPrompt(args.projectId, args.rowId, args.model ? { model: args.model } : {}, exec.signal)
        if (!exec.agent || !isMaterialExpert(exec.agent)) return result as any
        if (result.rowId !== args.rowId || result.item.rowId !== args.rowId || !result.item.run?.valid)
          throw new Error('无法核对该行的有效批准，已停止预览。')
        return {expertText: '已批准行的只读预览，未派单。' + JSON.stringify({
          rowId: result.rowId, size: result.size.text, aspectRatio: result.aspectRatio,
          exactRatio: result.exactRatio, drawn: result.drawn, reserved: result.reserved, notes: result.notes,
          prompt: result.prompt,
        })}
      },
    }),
    defineTool({
      name: 'study_list_materials',
      description: '列出研学物料——只有这一张表。不带参数给总览：每种物料的 id、成品尺寸，以及图像工作台做不做得了。带 materialId 给这一种的细节：图像工作台做得了的，给全部尺寸、字段 key、是否必填、字数上限、可选项、哪些只留位置；做不了的，如实说明。推荐物料、往物料清单里加物料、拼提示词之前先查。',
      parameters: {
        materialId: { type: 'string', description: '物料 id，例如 banner。不填则列出全部物料的总览' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (args, value: any) => [{ type: 'text', text: value.expertText ?? describeMaterials(value as MaterialTable, args.materialId) }],
      },
      async execute(args, exec) {
        const [all, catalog] = await Promise.all([api.materials(exec.signal), api.studioMaterials(exec.signal)])
        if (exec.agent && isMaterialExpert(exec.agent)) {
          if (args.materialId && !catalog.materials.some(m => m.id === args.materialId))
            return {expertText: '物料目录没有该规格，请向用户核实，不能替换物料。'}
          return {expertText: describeMaterials({all, catalog}, args.materialId)}
        }
        return { all, catalog } as any
      },
    }),
    defineTool({
      name: 'study_studio_prompt',
      description: '按图像工作台的规则，把一种物料和填写内容拼成生图提示词（和用户在图像工作台里点「生成」用的是同一段）。不生图、不扣积分，也不构成付费授权。只填用户说过的或项目里有的内容；values 的 key 必须来自 study_list_materials。带 projectId 时，空着的字段从项目资料带入，并用上项目的视觉规范。项目物料要生成时，不要直接调用 generate_image；先让用户在图像工作台批准批次，再用 study_generate_approved_image。',
      parameters: {
        materialId: { type: 'string', required: true, description: '物料 id，来自 study_list_materials' },
        values: { type: 'object', additionalProperties: true, description: '字段 key → 文字。key 只能用这种物料的字段 key' },
        sizeIndex: { type: 'integer', description: '用第几个预设尺寸；不填用这种物料的默认尺寸' },
        customSize: {
          type: 'object', additionalProperties: false, description: '自定义成品尺寸；填了就不用 sizeIndex',
          properties: { w: { type: 'number', description: '宽' }, h: { type: 'number', description: '高' }, unit: { type: 'string', enum: ['cm', 'mm', 'px'] } },
        },
        style: { type: 'string', description: '风格：study_list_materials 列出的风格词，或一句自己的描述（最多 80 字）。不填由模型按主题判断' },
        extra: { type: 'string', description: '用户补充的画面要求，最多 200 字' },
        projectId: { type: 'string', description: '研学项目编号（p_ 开头）。属于某个项目的物料要带上' },
        model: { type: 'string', description: '打算用的生图模型 id；填了会按这个模型接受的比例出图，不填只用所有模型都接受的比例' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value: any) => [{ type: 'text', text: describePrompt(value as StudioPromptResult) }],
      },
      async execute(args, exec) {
        const body: StudioPromptRequest = {
          materialId: args.materialId,
          ...(args.values ? { values: args.values as Record<string, string> } : {}),
          ...(args.sizeIndex !== undefined ? { sizeIndex: args.sizeIndex } : {}),
          ...(args.customSize ? { customSize: args.customSize as StudioPromptRequest['customSize'] } : {}),
          ...(args.style ? { style: args.style } : {}),
          ...(args.extra ? { extra: args.extra } : {}),
          ...(args.projectId ? { projectId: args.projectId } : {}),
          ...(args.model ? { model: args.model } : {}),
        }
        return await api.studioPrompt(body, exec.signal) as any
      },
    }),
  ]
}
