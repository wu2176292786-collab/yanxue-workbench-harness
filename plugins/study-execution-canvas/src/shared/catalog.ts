/**
 * Display metadata for the study tools and materials. Tool names here only label
 * records that the Harness Tool Registry and Session log actually contain; an entry
 * never makes a tool appear on the canvas by itself.
 */

export type StageId = 'parse' | 'plan' | 'generate' | 'qa' | 'review' | 'deliver'

export interface ToolMeta { label: string; verb: string; icon: string; hue: [string, string]; stage: StageId }

const VIOLET: [string, string] = ['#8b7cf6', '#6d5ce8']
const BLUE: [string, string] = ['#5aa9ff', '#2f7cf6']
const ORANGE: [string, string] = ['#ffb547', '#ff8a1f']
const GREEN: [string, string] = ['#36c68f', '#159a6a']
const TEAL: [string, string] = ['#5ccfd6', '#1d9aa6']
const CORAL: [string, string] = ['#ff8a6a', '#f2553a']
const SLATE: [string, string] = ['#7fb3c9', '#4f8aa6']

export const TOOL_META: Record<string, ToolMeta> = {
  skill: { label: '研学技能加载', verb: '加载研学物料设计流程', icon: 'book', hue: VIOLET, stage: 'parse' },
  study_list_materials: { label: '物料目录', verb: '读取可制作的物料类型与尺寸', icon: 'list', hue: BLUE, stage: 'parse' },
  study_sheet_get: { label: '物料清单读取', verb: '读取本项目的物料清单和每行状态', icon: 'list', hue: BLUE, stage: 'parse' },
  study_sheet_add: { label: '提议物料', verb: '把要做的物料加进清单，等你确认', icon: 'clipboard', hue: ORANGE, stage: 'plan' },
  study_sheet_update: { label: '补物料内容', verb: '按你说的补清单上的内容', icon: 'pen', hue: ORANGE, stage: 'plan' },
  study_sheet_prompt: { label: '物料提示词', verb: '按清单上的一行拼出生图提示词', icon: 'wand', hue: TEAL, stage: 'plan' },
  study_studio_prompt: { label: '物料提示词', verb: '按物料规格拼出生图提示词', icon: 'wand', hue: TEAL, stage: 'plan' },
  study_list_projects: { label: '项目查询', verb: '查找已有研学项目', icon: 'folder', hue: BLUE, stage: 'parse' },
  study_get_project: { label: '项目读取', verb: '读取项目事实与物料清单', icon: 'folder', hue: BLUE, stage: 'parse' },
  study_create_project: { label: '项目记录', verb: '记录项目事实与物料清单', icon: 'clipboard', hue: ORANGE, stage: 'parse' },
  study_planning_get: { label: '策划读取', verb: '读取策划工作台的数据与版本', icon: 'clipboard', hue: BLUE, stage: 'parse' },
  study_planning_update: { label: '策划修改', verb: '修改需求、行程、资源或预算', icon: 'clipboard', hue: ORANGE, stage: 'plan' },
  study_planning_suggest: { label: '提请核对需求和报价', verb: '列出建议，等待逐项核对，不直接改表', icon: 'clipboard', hue: ORANGE, stage: 'plan' },
  study_planning_get_handbook: { label: '查看手册正文', verb: '读取学生或教师带队手册', icon: 'book', hue: BLUE, stage: 'parse' },
  study_planning_write_handbook: { label: '保存手册草稿', verb: '更新指定手册的章节，不覆盖人工编辑', icon: 'pen', hue: ORANGE, stage: 'plan' },
  study_planning_record_review: { label: '审查记录', verb: '记录教学质量审查意见', icon: 'clipboard', hue: TEAL, stage: 'plan' },
  study_planning_record_artifact: { label: '成果登记', verb: '把成果登记到策划工作台', icon: 'clipboard', hue: TEAL, stage: 'plan' },
  study_trip_lock_brief: { label: '锁定团单', verb: '确认并锁定团单信息', icon: 'clipboard', hue: ORANGE, stage: 'parse' },
  study_confirm_plan: { label: '方案整理与确认', verb: '整理方案事实并生成物料清单', icon: 'clipboard', hue: ORANGE, stage: 'parse' },
  study_list_templates: { label: '模板检索', verb: '查找合适的设计模板', icon: 'layout', hue: TEAL, stage: 'plan' },
  study_fill_template: { label: '提示词配方', verb: '用模板展开生图提示词', icon: 'wand', hue: TEAL, stage: 'plan' },
  study_list_assets: { label: '素材查询', verb: '查找参考图与 Logo 素材', icon: 'images', hue: TEAL, stage: 'plan' },
  find_inspiration: { label: '灵感检索', verb: '检索风格与排版灵感', icon: 'sparkle', hue: VIOLET, stage: 'plan' },
  generate_image: { label: '图像生成', verb: '调用生图模型生成设计', icon: 'image', hue: GREEN, stage: 'generate' },
  generate_images: { label: '批量生图', verb: '调用生图模型批量生成', icon: 'image', hue: GREEN, stage: 'generate' },
  edit_image: { label: '改图', verb: '按参考图修改设计', icon: 'pen', hue: GREEN, stage: 'generate' },
  decompose_image_layers: { label: '图层拆分', verb: '把设计拆成可编辑图层', icon: 'layers', hue: GREEN, stage: 'generate' },
  study_generate_designs: { label: '图像生成', verb: '调用生图服务生成设计', icon: 'image', hue: GREEN, stage: 'generate' },
  study_task_status: { label: '任务进度查询', verb: '查询生成任务进度', icon: 'activity', hue: SLATE, stage: 'generate' },
  study_generate_manual: { label: '排版研学手册', verb: '生成手册的 Word 和 PDF 文件', icon: 'book', hue: CORAL, stage: 'generate' },
  study_list_decks: { label: '查看演示文稿', verb: '查看已有的演示文稿', icon: 'list', hue: BLUE, stage: 'parse' },
  study_inspect_slide: { label: '查看页面内容', verb: '检查文字和排版', icon: 'scan', hue: BLUE, stage: 'qa' },
  study_edit_slide: { label: '调整演示页面', verb: '只修改选中的页面内容', icon: 'pen', hue: TEAL, stage: 'generate' },
  study_undo_slide: { label: '撤销页面修改', verb: '把指定页面恢复到上一个版本', icon: 'pen', hue: ORANGE, stage: 'generate' },
  study_generate_deck: { label: '制作手册演示文稿', verb: '把结构化手册排版为可编辑文件', icon: 'book', hue: GREEN, stage: 'generate' },
  study_make_handbook_document: { label: '制作项目手册文档', verb: '按所选版本制作学生或教师手册的 Word 或 PDF', icon: 'book', hue: GREEN, stage: 'generate' },
  study_generate_handbook_deck: { label: '导出项目手册演示文稿', verb: '按所选版本排版学生或教师手册', icon: 'book', hue: GREEN, stage: 'generate' },
  study_generate_proposal_deck: { label: '导出方案演示文稿', verb: '用当前策划数据制作可编辑演示文稿', icon: 'layout', hue: GREEN, stage: 'generate' },
  view_canvas: { label: '画布查看', verb: '查看画布上的设计', icon: 'scan', hue: ['#ffcf5a', '#f5a524'], stage: 'qa' },
  canvas_state: { label: '画布状态', verb: '读取画布状态', icon: 'scan', hue: ['#ffcf5a', '#f5a524'], stage: 'qa' },
  study_request_review: { label: '人工审核', verb: '提交设计成果等待人工审核', icon: 'shield', hue: CORAL, stage: 'review' },
  study_trip_open: { label: '团单读取', verb: '打开研学团单', icon: 'folder', hue: BLUE, stage: 'parse' },
  study_trip_package_plan: { label: '方案打包', verb: '把方案整理成正式文档', icon: 'package', hue: TEAL, stage: 'plan' },
  study_trip_submit_document: { label: '文档提交', verb: '把文档送质量检查', icon: 'clipboard', hue: CORAL, stage: 'qa' },
  study_trip_record_external: { label: '文档登记', verb: '登记手工完成的文档', icon: 'clipboard', hue: TEAL, stage: 'deliver' },
  study_map_place: { label: '地点查询', verb: '查询目的地位置信息', icon: 'scan', hue: SLATE, stage: 'plan' },
  study_map_nearby: { label: '周边查询', verb: '查询周边医院与设施', icon: 'scan', hue: SLATE, stage: 'plan' },
  study_map_route: { label: '路线查询', verb: '查询车程与路线', icon: 'scan', hue: SLATE, stage: 'plan' },
  study_rag_query: { label: '知识检索', verb: '检索研学业务知识', icon: 'book', hue: VIOLET, stage: 'parse' },
  yx_web_search: { label: '网络搜索', verb: '搜索公开资料', icon: 'scan', hue: SLATE, stage: 'plan' },
  study_list_suppliers: { label: '供应商查询', verb: '查询企业供应商库', icon: 'list', hue: TEAL, stage: 'plan' },
  study_complete_material: { label: '物料完成登记', verb: '把物料标记为已完成', icon: 'package', hue: GREEN, stage: 'deliver' },
  study_register_asset: { label: '素材登记', verb: '把成品登记进素材中心', icon: 'images', hue: GREEN, stage: 'generate' },
}

/** Miniature object per tool for the tool-invocation cards. */
export const TOOL_FIGURE: Record<string, string> = {
  skill: '📖', study_list_materials: '🗂️', study_list_projects: '🗄️', study_get_project: '📂',
  study_sheet_get: '🗂️', study_sheet_add: '📋', study_sheet_update: '✏️', study_sheet_prompt: '🪄', study_studio_prompt: '🪄',
  study_create_project: '📁', study_planning_get: '📋', study_planning_update: '✏️', study_planning_record_artifact: '🗃️', study_confirm_plan: '📋', study_list_templates: '🔍', study_fill_template: '🧪',
  study_list_assets: '🏞️', find_inspiration: '💡', generate_image: '🖨️', generate_images: '🖨️',
  edit_image: '🖌️', decompose_image_layers: '🧩', study_generate_designs: '🖨️', study_task_status: '📈',
  study_planning_suggest: '📋', study_make_handbook_document: '📄',
  study_planning_get_handbook: '📖', study_planning_write_handbook: '✏️',
  study_list_decks: '📂', study_inspect_slide: '🔍', study_edit_slide: '✏️', study_undo_slide: '↩️',
  study_generate_deck: '📒', study_generate_handbook_deck: '📒', study_generate_proposal_deck: '📑',
  study_generate_manual: '📒', view_canvas: '🖼️', canvas_state: '📐', study_request_review: '🛡️',
}
export function toolFigure(name: string): string { return TOOL_FIGURE[name] ?? '🧰' }

export const IMAGE_TOOLS = new Set(['generate_image', 'generate_images', 'edit_image'])

export function toolMeta(name: string): ToolMeta {
  return TOOL_META[name] ?? { label: '其他操作', verb: '执行工作台中的其他操作', icon: 'wrench', hue: ['#a3aab6', '#7c8594'], stage: 'generate' }
}

/** Preview container per material; sizes come from the study backend's material catalog. */
export type ShapeKind = 'portrait' | 'wide' | 'ultrawide' | 'flag' | 'badge' | 'book' | 'document' | 'sign'

const SHAPE: Record<string, ShapeKind> = {
  poster: 'portrait', banner: 'ultrawide', backdrop: 'wide', flag: 'flag', badge: 'badge', handbook: 'book',
  certificate: 'document', itinerary: 'document', sign: 'sign', wristband: 'wide', rollup: 'portrait',
}

export function shapeKind(materialId: string): ShapeKind {
  return SHAPE[materialId] ?? 'portrait'
}

export interface MaterialInfo { id: string; name: string; aspectLabel: string | null; widthMm: number | null; heightMm: number | null }

/** Words that name a material in prompts, besides its catalog name. */
export const MATERIAL_ALIASES: Record<string, string[]> = {
  banner: ['条幅', '横幅'], poster: ['海报'], backdrop: ['背景板'], flag: ['队旗', '营旗'], badge: ['胸牌', '工作证'],
  handbook: ['手册'], certificate: ['证书'], itinerary: ['行程单'], sign: ['手举牌'],
  wristband: ['手环', '腕带', '硅胶手环', '织唛手环', '手带'],
}

export function specLabel(m: MaterialInfo | undefined): string {
  if (!m?.widthMm || !m.heightMm) return m?.aspectLabel ?? ''
  const cm = m.widthMm >= 1000 || m.heightMm >= 1000
  const f = (v: number) => cm ? `${+(v / 10).toFixed(1)}` : `${v}`
  return `${f(m.widthMm)} × ${f(m.heightMm)} ${cm ? 'cm' : 'mm'}`
}

export function ratioOf(m: MaterialInfo | undefined): number | null {
  return m?.widthMm && m.heightMm ? m.widthMm / m.heightMm : null
}
