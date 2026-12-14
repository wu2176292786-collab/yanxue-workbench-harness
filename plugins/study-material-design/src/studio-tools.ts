/**
 * 图像工作台物料层的两个 Agent 工具：看物料目录、拼生图提示词。
 *
 * 规格和提示词都由研学后端给出（/api/studio/*），和用户在图像工作台里点出来的是同一套；
 * 这里只负责把请求发过去，再把结果整理成模型读得懂、照着做不会错的一段话。
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { StudioCatalog, StudioMaterial, StudioPromptRequest, StudioPromptResult } from './study-api.ts'

export interface StudioToolApi {
  studioMaterials(signal?: AbortSignal): Promise<StudioCatalog>
  studioPrompt(body: StudioPromptRequest, signal?: AbortSignal): Promise<StudioPromptResult>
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

export function describeCatalog(catalog: StudioCatalog, materialId?: string): string {
  if (materialId) {
    const material = catalog.materials.find(m => m.id === materialId)
    if (!material) return `没有物料 ${materialId}。可用的物料：${catalog.materials.map(m => `${m.id}（${m.name}）`).join('、')}`
    return `${describeMaterial(material)}\n可选风格：${catalog.styles.join('、')}（也可以自己描述）`
  }
  return [
    `图像工作台共 ${catalog.materials.length} 种物料（要看某一种的全部字段，带 materialId 再查一次）：`,
    ...catalog.materials.map(m => `- ${m.id} · ${m.name}：默认 ${m.sizes[m.defaultSizeIndex]?.text ?? '—'}；必填 ${m.fields.filter(f => f.required).map(f => f.key).join('、') || '无'}`),
    `可选风格：${catalog.styles.join('、')}（也可以自己描述）`,
  ].join('\n')
}

export function describePrompt(result: StudioPromptResult): string {
  return [
    `已按图像工作台的规则拼好「${result.material.name}」的生图提示词：成品 ${result.size.text}，出图比例 ${result.aspectRatio}${result.exactRatio ? '' : '（和成品比例不同）'}。`,
    result.filledFromProject.length ? `从项目资料带入：${result.filledFromProject.map(f => `${f.label}「${f.value}」`).join('、')}。` : '',
    result.visualSpecRevision !== null ? `已用上这个项目的视觉规范（第 ${result.visualSpecRevision} 版）。` : '',
    '把下面的参数原样传给 generate_image，不要改写提示词：',
    JSON.stringify(result.imageGenArgs, null, 2),
    ...result.notes.map(note => `注意：${note}`),
    result.drawn.length ? `出图后逐字核对这些文字：${result.drawn.map(d => `${d.label}「${d.value}」`).join('、')}。` : '这张图不应出现任何文字。',
    result.material.projectMaterialId ? `归档时 study_register_asset 的 materialId 用 ${result.material.projectMaterialId}。` : '',
  ].filter(Boolean).join('\n')
}

export function studioTools(api: StudioToolApi) {
  return [
    defineTool({
      name: 'study_studio_materials',
      description: '列出图像工作台的研学物料（和用户在图像工作台左侧看到的是同一份）。不带参数给总览；带 materialId 给这一种的全部尺寸、字段 key、是否必填、字数上限、可选项、哪些只留位置。调用 study_studio_prompt 之前先查这一种。',
      parameters: {
        materialId: { type: 'string', description: '物料 id，例如 banner。不填则列出全部物料的总览' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (args, value: any) => [{ type: 'text', text: describeCatalog(value as StudioCatalog, args.materialId) }],
      },
      async execute(_args, exec) {
        return await api.studioMaterials(exec.signal) as any
      },
    }),
    defineTool({
      name: 'study_studio_prompt',
      description: '按图像工作台的规则，把一种物料和填写内容拼成生图提示词（和用户在图像工作台里点「生成」用的是同一段）。不生图、不扣积分。只填用户说过的或项目里有的内容；values 的 key 必须来自 study_studio_materials。带 projectId 时，空着的字段从项目资料带入，并用上项目的视觉规范。拿到 imageGenArgs 后原样交给 generate_image。',
      parameters: {
        materialId: { type: 'string', required: true, description: '物料 id，来自 study_studio_materials' },
        values: { type: 'object', additionalProperties: true, description: '字段 key → 文字。key 只能用这种物料的字段 key' },
        sizeIndex: { type: 'integer', description: '用第几个预设尺寸；不填用这种物料的默认尺寸' },
        customSize: {
          type: 'object', additionalProperties: false, description: '自定义成品尺寸；填了就不用 sizeIndex',
          properties: { w: { type: 'number', description: '宽' }, h: { type: 'number', description: '高' }, unit: { type: 'string', enum: ['cm', 'mm', 'px'] } },
        },
        style: { type: 'string', description: '风格：study_studio_materials 列出的风格词，或一句自己的描述（最多 80 字）。不填由模型按主题判断' },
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
