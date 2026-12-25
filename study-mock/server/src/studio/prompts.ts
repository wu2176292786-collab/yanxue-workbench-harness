/**
 * 物料的内容字段与生图提示词（《研学物料设计与印刷交付规范》第 3、4 节）。
 *
 * 提示词由程序确定性拼装（第 4.2 节的通用结构 + 第 3 节的物料专属指令）：
 * 尺寸、预留区、禁止事项永远由程序写入；只有「画面方案」这一段来自文字模型，
 * 而且是结构化字段（见 ScenePlan），程序校验过才拼进来——不合格就不拼，用固定模板并告诉用户。
 * - 没填的可选字段整句不出现，不留占位符；
 * - 【2026-12-18 文字层倒置】art/text 字段的文字不再由模型绘制——模型只画插画底图，
 *   所有文字由合成器（studio/compositor）以矢量排版叠加，逐字精确、任意 DPI 锐利。
 *   模型渲染的文字随底图光栅化后无法达到印刷清晰度，且可能写错笔画——这是物理硬伤，
 *   详见 docs/plans/2026-12-18-studio-print-pipeline.md；
 * - art/text 字段的语义仍通过物料专属指令里的 {{key}} 占位进入提示词（主题指导画面内容），
 *   但明确禁止把内容写成画面中的文字；
 * - 没有对应填写项的东西（二维码、印章、Logo、每人不同的姓名和编号）只让模型留出位置——
 *   模型画出来的二维码、印章都是假的；
 * - 禁止模型自行编造学校、日期、联系方式和报名信息。
 *
 * 这个文件有两份，内容必须逐字相同：
 *   权威：study-mock/server/src/studio/（后端；界面和 Agent 工具最终都以它为准）
 *   镜像：plugins/study-material-design/src/client/studio/（浏览器里同步渲染表单和预览用）
 * 只改权威那份，然后运行 node scripts/sync-studio-core.mjs；两份不一致时两边的测试都会失败。
 */
import { MATERIAL_BY_ID, ratioLabel, type MaterialSize, type MaterialSpec } from './materials.ts'

/** art/text = 画进图里；reserve = 只影响画面或只留位置；context = 只作为画面依据，绝不画成文字。 */
export type TextStrategy = 'art' | 'text' | 'reserve' | 'context'
export interface FieldSpec {
  key: string
  label: string
  required?: boolean
  strategy: TextStrategy
  max?: number
  placeholder?: string
  /** 从当前项目资料带入时用哪一项。 */
  from?: 'theme' | 'school' | 'date' | 'location' | 'audience' | 'projectName'
  options?: string[]
  multiline?: boolean
}

export type DesignMode = 'ai_creative' | 'ai_precise' | 'batch_template'
export const MODE_LABEL: Record<DesignMode, string> = {
  ai_creative: 'AI 创意设计', ai_precise: 'AI 精准设计', batch_template: '批量套版母版',
}
export const MODE_NOTE: Record<DesignMode, string> = {
  ai_creative: '整张由 AI 生成，标题直接画成艺术字。',
  ai_precise: 'AI 生成艺术标题和主视觉，你填写的内容都会画进图里；二维码、Logo 这类只预留位置。',
  batch_template: '这次生成的是一张母版：姓名、编号等每人不同的内容只预留位置，不会画进图里。',
}

export interface MaterialPrompt {
  mode: DesignMode
  fields: FieldSpec[]
  /** 第 3 节的专属指令；{{key}} 取字段值，{{比例}} 取成品比例。含未填字段的句子会被整句去掉。 */
  directive: string
  /** 模型画字模式下的专属指令（文字层倒置前的版本，含艺术字指令）；只在 YX_STUDIO_MODEL_TEXT 开关打开时使用。 */
  inkedDirective?: string
  /** 需要后续叠加的真实信息区域（不属于字段的那些）。 */
  reserved?: string[]
  /** 工艺上的画面限制。 */
  craft?: string
}

/** 【2026-12-22 实验开关，用户决策「暂时去掉文字层倒置」】YX_STUDIO_MODEL_TEXT 非空时恢复模型画字：
 *  art/text 字段以「逐字照写」进生图提示词，物料指令用倒置前版本（inkedDirective），
 *  合成与制版链不再叠加程序文字（底图即成品）。关闭即回到倒置世界，两条路在代码里并存。
 *  注意：浏览器镜像里 process 不存在，恒按倒置模式拼预览——实验期「查看提示词」
 *  与生图实际所用提示词可能不一致，以服务端为准。 */
export function modelTextMode(): boolean {
  try {
    return typeof process !== 'undefined' && typeof process.env === 'object' && !!process.env?.YX_STUDIO_MODEL_TEXT
  } catch {
    return false
  }
}

const title = (label = '活动主标题', from: FieldSpec['from'] = 'theme'): FieldSpec => ({ key: 'title', label, required: true, strategy: 'art', max: 30, from })
const org: FieldSpec = { key: 'organization', label: '学校 / 机构名称', strategy: 'text', max: 30, from: 'school' }
const date: FieldSpec = { key: 'date', label: '日期', strategy: 'text', max: 24, from: 'date' }
const teamColor: FieldSpec = { key: 'teamColor', label: '队色', strategy: 'reserve', max: 12, placeholder: '例如 橙色', required: true }

export const MATERIAL_PROMPTS: Record<string, MaterialPrompt> = {
  keyvisual: {
    mode: 'ai_precise',
    fields: [{ key: 'title', label: '活动主题', required: true, strategy: 'context', max: 30, from: 'theme' }],
    directive: '设计一张无字研学主题插画：画面中心是项目最有代表性的一个场景或形象，主体明确、构图完整，四周留出可以向两边延展的余地。只表达主题和风格，不排版任何信息。',
    craft: '画面中不出现任何文字、标志、二维码和印章；不出现实物样机。',
  },
  banner: {
    mode: 'ai_creative',
    fields: [title(), { key: 'subtitle', label: '副标题 / 口号', strategy: 'text', max: 30 }, org, date],
    directive: '设计一张用于集体合影的超宽研学条幅插画底稿，成品比例 {{比例}}，主题为「{{title}}」。把完整的插画主体分别放在成品左右各约五分之一的区域，距离上下边至少一成，不让人物、船或建筑跨过中线，色彩明快、远距离有气势；画面中部横贯的主标题横带保持干净平整（后续程序在此叠加标题大字），不画任何文字。',
    inkedDirective: '设计一张用于集体合影的超宽研学条幅平面稿，成品比例 {{比例}}，主题为「{{title}}」。以专业定制中文艺术字作为视觉中心，艺术字与插画、色彩、空间关系融为一体，远距离清楚可读；主标题艺术字在画面中部横贯居中，学校名称在主标题下方居中，日期在学校名称下方居中，全部文字竖向居中叠排成一组；两端使用与活动主题相关的视觉元素，不把画面挤满，避免多行细小文字。',
    craft: '四周保留缝边和安装安全区；不出现旗杆、挂绳、人物持旗等实体效果。',
    reserved: ['真实 Logo'],
  },
  backdrop: {
    mode: 'ai_creative',
    fields: [title('活动主题'), org, { key: 'hosts', label: '主办 / 承办单位', strategy: 'text', max: 40 }, date],
    directive: '为研学活动设计完整横向舞台背景板插画底稿，主题「{{title}}」。两侧和中部延展主题插画与环境视觉，画面适合大面积远距离观看；中上部的主题区保持干净平整（后续程序在此叠加主题大字），下部装饰从简以避开合影人物遮挡，不画任何文字。',
    inkedDirective: '为研学活动设计完整横向舞台背景板，主题「{{title}}」。中上部采用有视觉气势的中文艺术字，两侧延展主题插画和环境视觉，下部减少重要文字以避开合影人物遮挡。控制文字数量，画面适合大面积远距离观看。',
    craft: '重要信息不集中在下方或靠近边缘；无舞台透视、无人物站在画面前、无实体展架。',
    reserved: ['真实 Logo'],
  },
  flag: {
    mode: 'ai_creative',
    fields: [{ key: 'title', label: '队名', required: true, strategy: 'art', max: 12 }, teamColor,
      { key: 'slogan', label: '队伍口号', strategy: 'text', max: 20 }, { key: 'teamNo', label: '队号', strategy: 'text', max: 6 },
      { key: 'camp', label: '营会名称', strategy: 'text', max: 24, from: 'projectName' }],
    directive: '设计「{{title}}」研学队旗旗面插画底稿，采用{{teamColor}}为主色，核心是鲜明易识别的队徽图形与主题符号。旗面必须简洁、高对比，避免细碎元素；中部的大字区保持平整（后续程序在此叠加队名），不画任何文字。',
    inkedDirective: '设计「{{title}}」研学队旗，采用{{teamColor}}为主色，核心是鲜明易识别的队徽及中文队名艺术字。旗面必须简洁、高对比，避免细碎元素。',
    craft: '为旗杆套和缝边保留安全区；只生成平面旗面图，不出现旗杆、飘动褶皱和环境样机。',
  },
  sign: {
    mode: 'ai_creative',
    fields: [{ key: 'title', label: '主口号 / 队名', required: true, strategy: 'art', max: 16 },
      { key: 'shape', label: '轮廓类型', strategy: 'reserve', required: true, options: ['矩形', '圆形', '云朵形', '盾牌形', '对话框形'] },
      { key: 'motif', label: '图形主题', strategy: 'reserve', max: 20, placeholder: '例如 小树苗、放大镜' }],
    directive: '设计主题为「{{title}}」的研学合影手举牌插画底稿，外轮廓为{{shape}}，图形活泼且与主题一致。画面里的主题图形是{{motif}}。保持轮廓连贯、边缘结构稳健，避免细长易折的结构；中部大字区保持平整（后续程序在此叠加手举文字），不画任何文字。',
    inkedDirective: '设计主题为「{{title}}」的研学合影手举牌，外轮廓为{{shape}}，艺术字饱满醒目，图形活泼且与主题一致。画面里的主题图形是{{motif}}。保持轮廓连贯、边缘结构稳健，避免细长易折的结构。',
    craft: '重要内容留在安全区域、远离切边；不出现手、手柄实体、人物或样机。切割路径由后续工艺确定。',
    reserved: ['真实 Logo'],
  },
  rollup: {
    mode: 'ai_precise',
    fields: [title('活动主题'), { key: 'brand', label: '品牌 / 机构', strategy: 'text', max: 24, from: 'school' },
      { key: 'highlights', label: '课程亮点', strategy: 'text', max: 80, multiline: true, placeholder: '每行一条，建议不超过 3 条' },
      { key: 'date', label: '时间', strategy: 'text', max: 24, from: 'date' }, { key: 'place', label: '地点', strategy: 'text', max: 30, from: 'location' }],
    directive: '设计用于研学招生或现场导视的竖长易拉宝插画底稿，主题「{{title}}」。中部是主题插画主视觉，顶部品牌标题带和底部约三分之一的信息带保持干净平整（后续程序在此叠加标题与活动信息）。输出 {{比例}} 的平面画面，极长画幅按比例重新构图，不机械拉伸，不画任何文字。',
    inkedDirective: '设计用于研学招生或现场导视的竖长易拉宝，主题「{{title}}」，上方品牌与艺术标题、中部主题插画及课程亮点、下方是活动信息和报名区域。输出 {{比例}} 的平面画面，极长画幅按比例重新构图，不机械拉伸。',
    craft: '重要文字不进入顶部夹持区和底部卷轴隐藏区；不出现支架、底座、透视或场景样机。',
    reserved: ['联系人与报名方式', '真实报名二维码'],
  },
  badge: {
    mode: 'batch_template',
    fields: [{ key: 'title', label: '活动名称', required: true, strategy: 'art', max: 24, from: 'projectName' },
      { key: 'role', label: '角色', strategy: 'text', required: true, options: ['学生', '带队教师', '研学导师', '工作人员', '安全员'] }],
    directive: '生成「{{title}}」的研学身份胸牌插画底稿，竖版卡片，具有统一视觉主题与精致装饰边框。顶部标识带保持平整（后续程序叠加活动标识），成品上部至高度的 63% 保持低细节，尤其 40% 到 62% 高度会覆盖姓名与角色信息。主插画完整放在底部三分之一，不画任何文字。',
    inkedDirective: '生成「{{title}}」的研学身份胸牌平面设计，具有统一视觉主题和精致艺术标题，以「{{role}}」角色标识、姓名及小队为信息中心。竖版卡片，姓名和角色所在区域最突出。',
    craft: '按卡套和打孔位置避让；正视平面卡片，无挂绳、无阴影。',
    reserved: ['姓名', '学校 / 班级', '小队', '编号', '带队老师联系电话'],
  },
  wristband: {
    mode: 'batch_template',
    fields: [{ key: 'title', label: '队名', required: true, strategy: 'art', max: 10 }, teamColor,
      { key: 'activity', label: '活动名称', strategy: 'text', max: 20, from: 'projectName' }],
    directive: '生成研学分队手环的细长平面展开插画底稿，使用{{teamColor}}为主色和简洁识别符号，避免复杂纹理。整带中部横贯的一行文字区保持平整（后续程序叠加队名），不画任何文字。多队可以统一复用的版式母版。',
    inkedDirective: '生成研学分队手环的细长平面展开视觉，队名「{{title}}」，使用{{teamColor}}和简洁识别符号，文字大而清晰，尽量少字，避免复杂纹理和小字。提供多队可以统一复用的版式母版。',
    craft: '粘贴区及接缝区不放重要信息，留足裁切和接扣空间；必须是平面展开稿，不要画成立体圆环。',
    reserved: ['编号'],
  },
  certificate: {
    mode: 'batch_template',
    fields: [{ key: 'title', label: '证书标题', required: true, strategy: 'art', max: 16, placeholder: '例如 研学结业证书' },
      { key: 'issuer', label: '发证机构', strategy: 'text', max: 30, from: 'school' }],
    directive: '设计正式典雅的「{{title}}」横版研学证书装饰底稿，使用精致边饰、角花与统一品牌配色，整体正式、克制，有教育机构的公信力。顶部标题区、中央正文区与右下落款区全部保持干净平整（后续程序叠加标题、姓名正文与落款），不画任何文字。',
    inkedDirective: '设计正式典雅的「{{title}}」横版研学证书母版，使用具有仪式感的中文艺术标题、精致边饰及统一品牌配色；中央预留获证人姓名和证书正文，下部是落款区，预留日期及真实签章位置。整体正式、克制，有教育机构的公信力。',
    craft: '不出现相框和桌面样机。',
    reserved: ['获证人姓名', '结业正文', '日期', '证书编号', '真实签章（不要画印章）'],
  },
  award: {
    mode: 'batch_template',
    fields: [{ key: 'title', label: '奖项名称', required: true, strategy: 'art', max: 16, placeholder: '例如 最佳探索小队' },
      { key: 'issuer', label: '颁发机构', strategy: 'text', max: 30, from: 'school' }],
    directive: '设计「{{title}}」结营奖状装饰底稿，以克制的徽章、边饰与庆祝感视觉元素营造表彰氛围。顶部标题区、中央授奖内容区与下部落款区保持干净平整（后续程序叠加奖项名称、获奖人信息与落款），不画任何文字。',
    inkedDirective: '设计「{{title}}」结营奖状，以有庆祝感和荣誉感的中文艺术字、克制的徽章与边饰营造表彰氛围。主奖项名称有足够的视觉权重；预留获奖人姓名、授奖理由和日期的准确排版区，下部是落款区。',
    craft: '完整平面设计，不出现奖框或实物场景。',
    reserved: ['获奖人 / 队伍', '授奖理由', '日期', '真实签章（不要画印章）'],
  },
  'tent-card': {
    mode: 'batch_template',
    fields: [{ key: 'title', label: '活动名称', required: true, strategy: 'text', max: 24, from: 'projectName' },
      { key: 'teamColor', label: '主题色', strategy: 'reserve', max: 12, placeholder: '例如 蓝色' }],
    directive: '设计「{{title}}」研学活动的桌牌平面插画底稿，以高识别度的主题色和简洁品牌图形装饰为主，主题色为{{teamColor}}。中部留大面积干净平整区域（后续程序叠加姓名或队名），装饰适量，不画任何文字。',
    craft: '按单面成品比例设计；避免细碎内容，不出现立体三角桌牌样机。',
    reserved: ['姓名 / 队名（中部大面积留白）', '机构与角色'],
  },
  handbook: {
    mode: 'ai_precise',
    fields: [title('研学主题'), { key: 'audience', label: '年龄段 / 年级', strategy: 'text', max: 20, from: 'audience' }, org],
    directive: '为「{{title}}」设计研学手册的封面插画底稿，主题插画与装饰适合{{audience}}学生，画面上部标题区保持干净平整（后续程序叠加书名）。成品区内的背景色和纹理延伸到四边，不留白条、白框或装订空带。封面与内页是同一套色彩和绘画语言，这次只生成封面这一页，不画任何文字。',
    inkedDirective: '为「{{title}}」设计研学手册的封面，主标题使用与主题融合的中文艺术字，画面适合{{audience}}学生。封面与内页是同一套色彩和绘画语言，这次只生成封面这一页。',
    craft: '竖版封面，装订边一侧留出安全距离；不生成密集正文，不出现书本透视样机。',
    reserved: ['真实 Logo'],
  },
  itinerary: {
    mode: 'ai_precise',
    fields: [title('活动主题')],
    directive: '为「{{title}}」设计清晰现代的研学行程单视觉底稿，使用主题小插画和时间轴装饰。顶部页眉区保持平整（后续程序叠加标题），版面的大部分面积是干净、可读的留白区域，用来后续排入结构化的行程表，不画任何文字。',
    inkedDirective: '为「{{title}}」设计清晰现代的研学行程单视觉模板，使用艺术标题、主题小插画和时间轴装饰。版面的大部分面积是干净、可读的留白区域，用来后续排入结构化的行程表。',
    craft: '按时间顺序自上而下组织版面；装饰轻量，不干扰阅读。',
    reserved: ['每日时间与地点', '课程 / 活动安排', '集合安排与注意事项', '联系人'],
  },
  checkin: {
    mode: 'ai_precise',
    fields: [{ key: 'title', label: '任务名称', required: true, strategy: 'art', max: 16 }],
    directive: '生成「{{title}}」研学打卡任务卡插画底稿，采用有探索趣味的简洁插画和可识别的任务模块装饰，顶部标题区保持平整（后续程序叠加任务主题），预留大面积书写、观察记录和盖章区。版面清晰，信息分块，不画任何文字。',
    inkedDirective: '生成「{{title}}」研学打卡任务卡视觉设计，采用有探索趣味的中文艺术字、简洁插画和可识别的任务模块，预留大面积书写、观察记录和盖章区。版面清晰，信息分块。',
    craft: '不使用实物卡片样机。',
    reserved: ['任务目标与步骤', '问题与记录区', '盖章位置'],
  },
  poster: {
    mode: 'ai_precise',
    fields: [title(), { key: 'subtitle', label: '活动副标题', strategy: 'text', max: 30 },
      { key: 'highlights', label: '课程亮点', strategy: 'text', max: 80, multiline: true, placeholder: '每行一条，建议不超过 3 条' },
      { key: 'date', label: '时间', strategy: 'text', max: 24, from: 'date' }, { key: 'place', label: '地点', strategy: 'text', max: 30, from: 'location' },
      { key: 'audience', label: '招生对象', strategy: 'text', max: 20, from: 'audience' }],
    directive: '生成具有专业广告设计水准的研学招生海报插画底稿，主题「{{title}}」，以富有感染力的主题插画构成主视觉。中部是主视觉画面，上部标题区和下部约三分之一的信息带保持干净平整（后续程序叠加标题、卖点与活动信息）。按 {{比例}} 构图，不画任何文字。',
    inkedDirective: '生成具有专业广告设计水准的研学招生海报，主题「{{title}}」，以富有个性的中文艺术字与主题插画构成主视觉。上部品牌与主题，中部主视觉及课程卖点，下部是活动信息和报名入口区域；信息层级清晰，避免满版小字。按 {{比例}} 构图。',
    craft: '底色延伸到画面边缘（出血区）；不呈现实物样机。',
    reserved: ['报名方式', '真实报名二维码', '真实 Logo'],
  },
  social: {
    mode: 'ai_creative',
    fields: [title('活动主题'), { key: 'highlights', label: '核心卖点', strategy: 'text', max: 40, placeholder: '一句话' },
      { key: 'date', label: '活动时间', strategy: 'text', max: 24, from: 'date' }, { key: 'audience', label: '对象', strategy: 'text', max: 20, from: 'audience' }],
    directive: '设计适合手机朋友圈传播的高品质研学活动海报插画底稿，主题「{{title}}」，单一视觉焦点、画面有传播力。上部标题区和下部信息带保持干净平整（后续程序叠加标题与活动信息）。按 {{比例}} 输出完整平面设计，不画任何文字。',
    inkedDirective: '设计适合手机朋友圈传播的高品质研学活动海报，主题「{{title}}」，以有传播力的中文艺术字与主题视觉吸引注意，单一视觉焦点，减少冗余文字。手机缩略图里仍能认出主标题。按 {{比例}} 输出完整平面设计。',
    craft: '四周保留平台裁切安全区域；无手机样机、无平台水印。',
    reserved: ['报名方式', '真实二维码'],
  },
}

/**
 * 每种物料的文字压排区域——告诉模型这些地方保持干净低细节，后续程序叠加文字。
 * 与 compositor/templates.ts 的版式槽位对应（那边管「字放在哪」，这边管「哪里别画复杂内容」）。
 * 写区域不写文字内容——模型知道哪里留白就够了。
 */
export const MATERIAL_TEXT_ZONES: Record<string, string> = {
  banner: '画面中部横贯的主标题横带，以及底部左右两端的小字区',
  backdrop: '画面上部的主题区和底部的两行信息区',
  flag: '画面中部的大字区和下部横带',
  sign: '画面中部的大字区',
  rollup: '画面顶部的品牌与标题带，以及底部约三分之一的信息带',
  badge: '画面顶部的标识带',
  wristband: '整带中部横贯的一行文字区',
  certificate: '画面顶部的标题区和右下角的落款区；中部正文区保持干净平整',
  award: '画面顶部的标题区和右下角的落款区；中部正文区保持干净平整',
  'tent-card': '画面底部的一行小字区',
  handbook: '画面上部的标题区和底部的机构行',
  itinerary: '画面顶部的页眉区',
  checkin: '画面顶部的标题区',
  poster: '画面上部的标题区，以及下部约三分之一处的卖点与信息带',
  social: '画面上部的标题区，以及下部约三分之一处的信息带',
}

export const ACTIVITY_TYPES = ['自然生态类', '红色研学类', '人文历史类', '科技科普类', '劳动实践类', '艺术审美类'] as const

/** 风格选项：用户只看到一个词，发给模型的是调好的完整描述。「自动」不指定，由模型按主题判断。 */
export const STYLE_CHOICES: { label: string; prompt: string }[] = [
  { label: '自动', prompt: '' },
  { label: '手绘插画', prompt: '手绘自然插画风格：清新的绿色和天空蓝，水彩与彩铅质感，阳光明亮' },
  { label: '国潮', prompt: '国潮中国风：传统纹样与水墨或工笔元素，朱红、石青、鎏金配色，庄重而不沉闷' },
  { label: '简约', prompt: '简约教育风格：干净的版面、克制的配色、几何图形与少量插画，专业可信' },
  { label: '卡通', prompt: '活力卡通插画：饱和明快的配色、圆润可爱的角色、充满动感，适合中小学生' },
  { label: '科技', prompt: '未来科技风格：深蓝与青色光效、几何线条与发光元素，简洁有未来感' },
  { label: '红底正式', prompt: '正式会标风格：大红底色，白色或黄色的粗黑体大字，居中排成一行，不加插画和装饰，庄重醒目' },
]

/** 一张图的画面方案：文字模型写、程序校验（后端 /visual/scene-plan）。 */
export interface ScenePlan {
  mainVisual: string
  coreElements: string[]
  primaryColor: string
  secondaryColor: string
  titleDirection: string
  mood: string
  styleSummary: string
}
/** 项目视觉规范：存在项目上，同项目的所有物料共用（后端 /visual）。 */
export interface VisualSpec {
  revision: number
  source: 'ai' | 'user'
  primaryColor: string
  secondaryColor: string
  accentColor: string
  illustrationStyle: string
  coreElements: string[]
  titleStyle: string
  forbiddenElements: string[]
}
/** 交给文字模型的「这种物料的规则」：模型只能在这个框里发挥。 */
export interface MaterialBrief {
  materialId: string
  name: string
  ratio: string
  directive: string
  craft: string | null
  drawn: { label: string; value: string }[]
  reserved: string[]
}

export interface PromptInput {
  materialId: string
  size: MaterialSize
  values: Record<string, string>
  style?: string
  activityType?: string
  /** 用户补充的风格或画面描述。 */
  extra?: string
  /** 模型实际输出的画布比例（例如 '3:2'），和成品比例不一致时才传。 */
  canvasRatio?: string
  /** 这次构思出来的画面方案；有它就不再用固定的风格描述。 */
  scenePlan?: ScenePlan | null
  /** 项目视觉规范；没有画面方案时也用它，保证同一项目的配色和插画风格一致。 */
  visualSpec?: VisualSpec | null
}

/** 只影响画面设计、本身不是文字内容的字段（队色、轮廓、图形主题）。 */
const DESIGN_PARAMS = new Set(['teamColor', 'shape', 'motif'])

/** 这种物料里，哪些填写项会画进图里、哪些只留位置。界面上的说明和提示词用的是同一份。 */
export function fieldRoles(materialId: string): { drawn: string[]; reserved: string[] } {
  const spec = MATERIAL_PROMPTS[materialId]
  if (!spec) return { drawn: [], reserved: [] }
  return {
    drawn: spec.fields.filter(f => f.strategy === 'art' || f.strategy === 'text').map(f => f.label),
    reserved: [...spec.fields.filter(f => f.strategy === 'reserve' && !DESIGN_PARAMS.has(f.key)).map(f => f.label), ...(spec.reserved ?? [])],
  }
}

const clean = (value: string | undefined) => (value ?? '').replace(/\s+/g, ' ').trim()

/** 必填但还没填的字段名称；为空表示可以生成。 */
export function missingFields(materialId: string, values: Record<string, string>): string[] {
  return (MATERIAL_PROMPTS[materialId]?.fields ?? []).filter(f => f.required && !clean(values[f.key])).map(f => f.label)
}

/** 专属指令：替换字段；某个 {{字段}} 没有值时，去掉它所在的那一句。 */
function fillDirective(directive: string, values: Record<string, string>, ratio: string): string {
  return directive.split(/(?<=[。；])/).map(sentence => {
    let missing = false
    const filled = sentence.replace(/\{\{([^}]+)\}\}/g, (_, key: string) => {
      const value = key === '比例' ? ratio : clean(values[key])
      if (!value) missing = true
      return value
    })
    return missing ? '' : filled
  }).join('')
}

/**
 * 每次生图的提示词末尾，程序固定写死了「不编造学校/日期/电话/网址、不画二维码/印章/Logo」。
 * 视觉规范的禁用元素清单里再出现这些类别是纯重复：多一条负面指令，生图模型的注意力就稀释一分，
 * 而且图像模型对「不要画 X」的遵循本来就弱——负面清单越短越准，效果越好。
 * 所以注入提示词时把重复类别滤掉，只留这个项目特有的禁用项。
 * 规范文档本身原样保留全部条目（用户可见、可编辑），过滤只发生在这一刻。
 */
const REDUNDANT_BAN = /学校|机构|日期|时间|电话|联系方式|网址|报名|二维码|条形码|印章|logo/iu
const promptForbidden = (items: string[]): string[] => items.filter(item => !REDUNDANT_BAN.test(item))

// 成品比请求画布更宽时才上下留白。例如 A4 横版放在 3:2 画布里，反而要左右留白。
function sameCanvas(size:Pick<MaterialSize,'w'|'h'>, ratio:string) {
  const [w,h]=ratio.split(':').map(Number)
  return !!w && !!h && w*size.h===h*size.w
}

export function paddingEdges(size: Pick<MaterialSize, 'w' | 'h'>, ratio: string): '上下' | '左右' {
  const [w, h] = ratio.split(':').map(Number)
  return size.w * h! > size.h * w! ? '上下' : '左右'
}

// 主视觉不排字。只去掉无字模式里与规则冲突的文字指令，不改动项目规范、用户原稿或其他物料。
const lettering = /标题|艺术字|字体|题字|文字|字样|字形|字重|文案|口号|标语|标识|落款|写上|印上|题款|logo|typograph|lettering|\b(?:title|text|font|headline)\b/iu
const visualOnly = (value: string | undefined) => (value ?? '').split(/[，,；;。\n]/u)
  .map(clean).filter(part => part && !lettering.test(part)).join('，')

export function buildPrompt(input: PromptInput): string {
  const material: MaterialSpec | undefined = MATERIAL_BY_ID.get(input.materialId)
  const spec = MATERIAL_PROMPTS[input.materialId]
  if (!material || !spec) throw new Error(`未知物料：${input.materialId}`)
  const ratio = ratioLabel(input.size)
  const filled = spec.fields.map(f => ({ field: f, value: f.multiline ? (input.values[f.key] ?? '').split('\n').map(clean).filter(Boolean).join('；') : clean(input.values[f.key]) })).filter(x => x.value)
  // 【文字层倒置】art/text 字段不再进入生图提示词作为「要画的文字」——它们的文字由合成器矢量叠加。
  // 这些字段的语义仍然通过物料专属指令里的 {{key}} 占位存在（见 fillDirective）。
  // 模型画字模式（YX_STUDIO_MODEL_TEXT）下恢复倒置前语义：逐字照写进提示词，程序不再叠加。
  const modelText = modelTextMode()
  const exact = modelText ? filled.filter(x => x.field.strategy === 'art' || x.field.strategy === 'text') : []
  const context = filled.filter(x => x.field.strategy === 'context')
  // reserve 类里，只有「留位置」才有意义的那些（时间、地点、发证机构等）才进预留区；队色、轮廓这类设计参数已经在专属指令里。
  const reservedFromFields = filled.filter(x => x.field.strategy === 'reserve' && !DESIGN_PARAMS.has(x.field.key)).map(x => x.field.label)
  const reserved = [...reservedFromFields, ...(spec.reserved ?? [])]
  // 【文字层倒置】所有物料统一为无字画面——文字永远由程序叠加，模型一个字都不画。
  // 模型画字模式退回倒置前的按物料判定：没有文字字段的物料（主视觉）仍是纯插画。
  const noText = modelText ? !spec.fields.some(f => f.strategy === 'art' || f.strategy === 'text') : true
  const describe = noText ? visualOnly : clean
  const elements = (list: string[]) => list.map(describe).filter(Boolean).join('、')
  const scenePlan = input.scenePlan ?? null
  const projectSpec = input.visualSpec ?? null
  const chosenStyle = describe(input.style)
  // 没有画面方案时退回固定模板；有项目视觉规范就按规范来，保证同一项目是一套。
  const visualStyle = chosenStyle
    || (projectSpec && describe(projectSpec.illustrationStyle) ? `按项目视觉规范：${describe(projectSpec.illustrationStyle)}` : '根据活动主题、物料类型和受众自行选择合适的设计风格；整体专业、清晰、适合教育场景')
  const specForbidden = projectSpec ? promptForbidden(projectSpec.forbiddenElements).map(describe).filter(Boolean) : []
  const specLine = projectSpec
    ? `项目视觉规范：主色 ${describe(projectSpec.primaryColor)}；辅色 ${describe(projectSpec.secondaryColor)}；强调色 ${describe(projectSpec.accentColor)}；插画风格 ${describe(projectSpec.illustrationStyle)}；核心元素 ${elements(projectSpec.coreElements)}${noText ? '' : `；标题风格 ${describe(projectSpec.titleStyle)}`}${specForbidden.length ? `；禁用元素 ${specForbidden.join('、')}` : ''}。`
    : ''
  const planLine = scenePlan
    ? `画面方案：主视觉：${describe(scenePlan.mainVisual)}；核心元素：${elements(scenePlan.coreElements)}；主色 ${describe(scenePlan.primaryColor)}，辅色 ${describe(scenePlan.secondaryColor)}${noText ? '' : `；标题设计方向：${describe(scenePlan.titleDirection)}`}；整体氛围：${describe(scenePlan.mood)}；风格总结：${describe(scenePlan.styleSummary)}。画面方案只描述画面，不因此增加任何文字。`
    : ''

  const lines = [
    '角色：你是一名具备专业平面设计、教育行业品牌设计和印刷构图经验的艺术指导。',
    `任务：为研学活动设计${material.name}，生成${modelText ? '最终的平面设计画面' : '无文字的平面设计底稿（插画与装饰图形）'}，而不是实体效果图。`,
    input.activityType ? `项目背景：${describe(input.activityType)}研学活动。` : '',
    `成品规格：宽 ${input.size.w} × 高 ${input.size.h} ${input.size.unit}，成品比例 ${ratio}。`,
    // 模型给不出成品比例时，让它把成品画面完整摆在画布里、四周留白，而不是把构图硬撑满——
    // 这样裁下来的仍是一张比例正确的设计稿（分辨率会比较低，界面上另有说明）。
    input.canvasRatio && !sameCanvas(input.size,input.canvasRatio)
      ? `输出画布：这次输出的画布比例是 ${input.canvasRatio}，和成品比例不同。请把比例为 ${ratio} 的成品画面完整、居中地放在画布里，${paddingEdges(input.size, input.canvasRatio) === '上下' ? '左右撑满画布宽度，上下' : '上下撑满画布高度，左右'}多出来的部分留纯白空白，不要在空白处画任何内容，也不要拉伸变形。`
      : '',
    spec.craft ? `工艺限制：${spec.craft}` : '',
    modelText
      ? exact.length
        ? `准确文字：画面中只出现下面这些文字，逐字照写，不增加、不删改、不翻译：${exact.map(x => `${x.field.label}「${x.value}」`).join('；')}。`
        : '准确文字：画面中不出现任何文字。'
      : spec.fields.some(f => f.strategy === 'art' || f.strategy === 'text')
        ? '分工说明：这张画面后续由程序叠加精确的文字排版（标题、信息、落款），你负责插画与装饰图形；画面中不出现任何文字。'
        : '准确文字：画面中不出现任何文字。',
    context.length ? `画面依据（只画场景，不把主题写在图里）：${context.map(x => describe(x.value.replace(/^【(?:仿真|测试|示例)】/, ''))).filter(Boolean).join('；')}。` : '',
    specLine,
    scenePlan
      ? `${planLine}${chosenStyle ? `风格约束：${chosenStyle}。` : ''}`
      : `视觉风格：${visualStyle}；${noText ? '突出自然的场景构图、色彩与空间层次。' : ''}`,
    noText ? '' : '让中文艺术字与插画、色彩、造型和空间深度融合。',
    describe(input.extra) ? `补充要求：${describe(input.extra)}。` : '',
    `物料专属构图规则：${fillDirective(modelText && spec.inkedDirective ? spec.inkedDirective : spec.directive, input.values, ratio)}`,
    !modelText && MATERIAL_TEXT_ZONES[input.materialId] ? `文字排版预留区：${MATERIAL_TEXT_ZONES[input.materialId]}——这些区域保持干净、平整、低细节（纯色、渐变或简洁肌理），不要画复杂主体或高对比纹理，后续由程序叠加文字。` : '',
    reserved.length ? `精确信息预留区：为以下内容留出干净、没有文字的区域，后续再叠加真实内容，不要自己填写：${reserved.join('、')}。` : '',
    noText ? '禁止事项：仅输出纯插画。整个画面不得出现任何文字、数字、字母、符号、标志、二维码、印章或水印。' : '禁止事项：不编造学校、机构、日期、姓名、电话、网址或报名信息；不绘制二维码、条形码、印章和 Logo；不出现提示词里没有给出的文字。',
    '交付限制：完整的正视平面设计，无透视、无展架或手机样机、无水印；重要内容不超出安全区。',
  ]
  return lines.filter(Boolean).join('\n')
}

/** 这种物料这次的规则：原样交给后端，让文字模型在这个框里写画面方案。 */
export function materialBrief(materialId: string, size: MaterialSize, values: Record<string, string>): MaterialBrief {
  const material = MATERIAL_BY_ID.get(materialId)
  const spec = MATERIAL_PROMPTS[materialId]
  if (!material || !spec) throw new Error(`未知物料：${materialId}`)
  const ratio = ratioLabel(size)
  const filled = spec.fields.map(f => ({ field: f, value: clean(values[f.key]) })).filter(x => x.value)
  return {
    materialId,
    name: material.name,
    ratio,
    directive: fillDirective(spec.directive, values, ratio),
    craft: spec.craft ?? null,
    drawn: filled.filter(x => x.field.strategy === 'art' || x.field.strategy === 'text').map(x => ({ label: x.field.label, value: x.value })),
    reserved: [...filled.filter(x => x.field.strategy === 'reserve' && !DESIGN_PARAMS.has(x.field.key)).map(x => x.field.label), ...(spec.reserved ?? [])],
  }
}

/** 把成品比例换成模型支持的最接近比例；exact 表示两者一致。 */
export function nearestRatio(size: Pick<MaterialSize, 'w' | 'h'>, supported: string[]): { value: string; exact: boolean } | null {
  const target = Math.log(size.w / size.h)
  let best: { value: string; distance: number } | null = null
  for (const value of supported) {
    const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(value)
    if (!match) continue
    const distance = Math.abs(Math.log(Number(match[1]) / Number(match[2])) - target)
    if (!best || distance < best.distance) best = { value, distance }
  }
  // 相差 3% 以内算一致（例如 50:7 的条幅用 7:1），这点差别裁切时可以忽略。
  return best ? { value: best.value, exact: best.distance < 0.03 } : null
}
