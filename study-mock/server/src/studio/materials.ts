/**
 * 研学物料规格（图像工作台左侧物料库与右侧生成面板的唯一数据源）。
 *
 * 数据来自《研学实践宝｜研学物料设计与印刷交付规范》第 2 节「十五种物料规格总表」：
 * 尺寸一律是 宽 × 高；默认尺寸是 sizes 的第 0 个，或 defaultSize 指定的那个。
 * 另加一种不属于规格表的「项目主视觉」（图像工作台差异化第一期 1.3）。
 * 这里只有规格，不含提示词（第 3、4 节）和印前参数（第 5 节，第二批再做）。
 * 2026-12-14 按公开资料校准了一批（依据见《研学物料与印刷规格调研》，仍未经合作印厂打样）：
 * 条幅默认 800 × 70 cm（学校会标常见 0.7 m 宽、7–9 m 长）；易拉宝默认 80 × 200 cm（印厂常用规格）；
 * 队旗标出国旗通用尺度的号数；海报补四开、对开成品尺寸；朋友圈海报补公众号头图。
 * 规格表注明：这些尺寸只是初始候选；手环、旗帜、易拉宝、桌牌、异形手举牌需要另外确认结构区域。
 *
 * 这个文件有两份，内容必须逐字相同：
 *   权威：study-mock/server/src/studio/（后端；界面和 Agent 工具最终都以它为准）
 *   镜像：plugins/study-material-design/src/client/studio/（浏览器里同步渲染表单和预览用）
 * 只改权威那份，然后运行 node scripts/sync-studio-core.mjs；两份不一致时两边的测试都会失败。
 */

export type SizeUnit = 'cm' | 'mm' | 'px'
export interface MaterialSize { w: number; h: number; unit: SizeUnit; label?: string }
export type MaterialGroup = 'project' | 'onsite' | 'identity' | 'teaching' | 'promotion'

export interface MaterialSpec {
  id: string
  name: string
  group: MaterialGroup
  /** 可选的成品尺寸；顺序只增不改，已保存的选择按序号记。 */
  sizes: MaterialSize[]
  /** 默认用第几个尺寸；不写是第 0 个。 */
  defaultSize?: number
  /** 建议有效 PPI（位图）；数字传播图不适用时为 null。 */
  ppi: string | null
  minPpi?: number
  delivery: string
  /** 不能只按成品宽高生成、需要确认结构区域的物料。 */
  needsStructure?: boolean
  /** 数字传播图，默认不是印刷品。 */
  digitalOnly?: boolean
}

export const GROUP_LABEL: Record<MaterialGroup, string> = {
  project: '项目', onsite: '活动现场', identity: '身份与团队', teaching: '课程教学', promotion: '招生宣传',
}
export const GROUP_ORDER: MaterialGroup[] = ['project', 'onsite', 'identity', 'teaching', 'promotion']

const cm = (w: number, h: number, label?: string): MaterialSize => ({ w, h, unit: 'cm', ...(label ? { label } : {}) })
const mm = (w: number, h: number, label?: string): MaterialSize => ({ w, h, unit: 'mm', ...(label ? { label } : {}) })
const px = (w: number, h: number, label?: string): MaterialSize => ({ w, h, unit: 'px', ...(label ? { label } : {}) })
/** 标准纸张（竖向，mm）。B5 开本有 ISO 与 JIS 两种，规格表要求明确实际开本，所以这里不提供 B5 预设。 */
const A = { A2: [420, 594], A3: [297, 420], A4: [210, 297], A5: [148, 210], A6: [105, 148] } as const
const paper = (name: keyof typeof A, landscape = false): MaterialSize => {
  const [w, h] = A[name]
  return landscape ? mm(h, w, `${name} 横`) : mm(w, h, name)
}

export const MATERIALS: MaterialSpec[] = [
  // 项目主视觉不是印刷品：它确认后作为参考图，让同一项目的其他物料保持视觉统一。
  { id: 'keyvisual', name: '项目主视觉', group: 'project', ppi: null, delivery: '参考图，不直接送印', digitalOnly: true,
    sizes: [px(1536, 1024), px(1920, 1080), px(1024, 1024)] },

  { id: 'banner', name: '研学条幅', group: 'onsite', ppi: '75–100', minPpi: 75, delivery: '超宽平面稿',
    sizes: [cm(500, 70), cm(300, 50), cm(400, 60), cm(600, 70), cm(800, 80), cm(1000, 100), cm(700, 70), cm(800, 70), cm(1200, 100)], defaultSize: 7 },
  { id: 'backdrop', name: '活动背景板', group: 'onsite', ppi: '75–100', minPpi: 75, delivery: '大幅面平面稿',
    sizes: [cm(600, 300), cm(300, 200), cm(400, 300), cm(500, 300), cm(800, 400)] },
  { id: 'flag', name: '队旗 / 营旗', group: 'onsite', ppi: '100–150', minPpi: 100, delivery: '平面旗面稿', needsStructure: true,
    sizes: [cm(90, 60), cm(60, 40, '6 号旗'), cm(96, 64, '5 号旗'), cm(144, 96, '4 号旗'), cm(192, 128, '3 号旗')] },
  { id: 'sign', name: '手举牌', group: 'onsite', ppi: '150–300', minPpi: 150, delivery: '平面稿及必要刀模', needsStructure: true,
    sizes: [cm(40, 30), cm(30, 20), cm(50, 35), cm(60, 40)] },
  { id: 'rollup', name: '易拉宝', group: 'onsite', ppi: '150', minPpi: 150, delivery: '竖长平面稿', needsStructure: true,
    sizes: [cm(80, 180), cm(80, 200), cm(100, 200)], defaultSize: 1 },

  { id: 'badge', name: '胸牌 / 工作证', group: 'identity', ppi: '300', minPpi: 300, delivery: '正反面及批量稿',
    sizes: [mm(70, 100), mm(54, 86), mm(85, 120), mm(90, 130)] },
  { id: 'wristband', name: '分队手环', group: 'identity', ppi: '300 或矢量', minPpi: 300, delivery: '平面展开稿', needsStructure: true,
    sizes: [mm(250, 19, '纸质总长示例'), mm(254, 25), mm(250, 25)] },
  { id: 'certificate', name: '研学证书', group: 'identity', ppi: '300', minPpi: 300, delivery: '横版单页、批量稿',
    sizes: [paper('A4', true), paper('A5', true), paper('A3', true)] },
  { id: 'award', name: '结营奖状', group: 'identity', ppi: '300', minPpi: 300, delivery: '横版单页、批量稿',
    sizes: [mm(297, 210), mm(260, 190), mm(420, 297)] },
  { id: 'tent-card', name: '桌牌 / 座签', group: 'identity', ppi: '300', minPpi: 300, delivery: '单面稿或折叠展开稿', needsStructure: true,
    sizes: [mm(200, 100, '单面'), mm(150, 80), mm(210, 100)] },

  { id: 'handbook', name: '研学手册', group: 'teaching', ppi: '300', minPpi: 300, delivery: '封面、内页、封底',
    sizes: [paper('A5'), paper('A4')] },
  { id: 'itinerary', name: '行程单', group: 'teaching', ppi: '300', minPpi: 300, delivery: '单页或多页稿',
    sizes: [paper('A4'), paper('A5'), paper('A3')] },
  { id: 'checkin', name: '打卡任务卡', group: 'teaching', ppi: '300', minPpi: 300, delivery: '单页或正反面稿',
    sizes: [paper('A6'), paper('A5'), mm(90, 54), mm(100, 150)] },

  { id: 'poster', name: '宣传海报', group: 'promotion', ppi: '150–300', minPpi: 150, delivery: '单页平面稿',
    sizes: [cm(60, 90), paper('A4'), paper('A3'), paper('A2'), cm(50, 70), cm(80, 120), cm(42, 57, '四开'), cm(57, 84, '对开')] },
  { id: 'social', name: '朋友圈海报', group: 'promotion', ppi: null, delivery: 'RGB 数字传播图', digitalOnly: true,
    sizes: [px(1080, 1440), px(1080, 1920), px(1080, 1080), px(900, 383, '公众号头图')] },
]

export const MATERIAL_BY_ID = new Map(MATERIALS.map(m => [m.id, m]))

/** 没选过尺寸时用哪一个。 */
export const defaultSizeIndex = (material: Pick<MaterialSpec, 'sizes' | 'defaultSize'>): number =>
  material.defaultSize !== undefined && material.defaultSize < material.sizes.length ? material.defaultSize : 0

/** 「500 × 70 cm」；有名称的写成「A4（210 × 297 mm）」。 */
export function sizeLabel(size: MaterialSize): string {
  const text = `${size.w} × ${size.h} ${size.unit}`
  return size.label ? `${size.label}（${text}）` : text
}

/** 最简整数比，例如 500×70 → 「50 : 7」。 */
export function ratioLabel(size: Pick<MaterialSize, 'w' | 'h'>): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
  const g = gcd(Math.round(size.w), Math.round(size.h)) || 1
  return `${Math.round(size.w) / g} : ${Math.round(size.h) / g}`
}

export function materialsByGroup(query = ''): { group: MaterialGroup; label: string; items: MaterialSpec[] }[] {
  const q = query.trim()
  return GROUP_ORDER.map(group => ({
    group, label: GROUP_LABEL[group],
    items: MATERIALS.filter(m => m.group === group && (!q || m.name.includes(q))),
  })).filter(section => section.items.length > 0)
}
