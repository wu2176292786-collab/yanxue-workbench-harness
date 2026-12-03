export type MaterialId =
  | 'banner'
  | 'poster'
  | 'backdrop'
  | 'flag'
  | 'sign'
  | 'badge'
  | 'handbook'
  | 'more'
  | 'certificate'
  | 'wristband'
  | 'award'
  | 'tent-card'
  | 'itinerary'
  | 'checkin'
  | 'rollup'
  | 'social'
  | 'invitation'
  | 'brochure'
  | 'course-card'
  | 'wechat-cover'
  | 'square-post'
  | 'postcard'
  | 'road-sign'
  | 'bus-sticker'
  | 'photo-frame'
  | 'banner-vertical';

export interface Material {
  id: MaterialId;
  /** Full display name, e.g. 研学条幅 */
  name: string;
  /** Short name used in tags and template labels, e.g. 条幅 */
  short: string;
  /** Size presets offered in the 尺寸 dropdown (in addition to 自动 / 自定义…) */
  sizes: string[];
  /** Prompt prefix inserted into the composer when the material is picked */
  prompt: string;
  /** Short description used in the 全部物料 modal */
  desc: string;
  /** Featured materials appear in the homepage grid; others only in the modal */
  featured: boolean;
  /** Accent colour for the generic icon used by non-featured materials */
  accent?: string;
}

/** Physical print aspect ratios (width/height mm) per material, aligned with the backend truth table.
    Used by the result workbench to shape the preview stage. */
export const materialAspect: Record<MaterialId, [number, number]> = {
  banner: [4000, 1000],
  poster: [600, 900],
  backdrop: [6000, 3000],
  flag: [1500, 1000],
  sign: [400, 300],
  badge: [90, 120],
  handbook: [210, 297],
  more: [210, 297],
  certificate: [297, 210],
  wristband: [202, 25],
  award: [297, 210],
  'tent-card': [200, 100],
  itinerary: [210, 297],
  checkin: [100, 140],
  rollup: [800, 2000],
  social: [91.4, 162.6],
  invitation: [210, 148],
  brochure: [210, 297],
  'course-card': [105, 148],
  'wechat-cover': [235, 100],
  'square-post': [210, 210],
  postcard: [148, 100],
  'road-sign': [600, 900],
  'bus-sticker': [600, 400],
  'photo-frame': [2000, 1200],
  'banner-vertical': [1000, 3000],
};

export const materials: Material[] = [
  {
    id: 'banner', name: '研学条幅', short: '条幅', featured: true,
    sizes: ['4m × 1m'],
    prompt: '设计一条研学活动横幅条幅，主题：',
    desc: '出发合影、营地入口横幅',
  },
  {
    id: 'poster', name: '宣传海报', short: '海报', featured: true,
    sizes: ['A3', '60 × 90cm'],
    prompt: '设计一张研学活动宣传海报，主题：',
    desc: '招生宣传、活动预告',
  },
  {
    id: 'backdrop', name: '活动背景板', short: '背景板', featured: true,
    sizes: ['6m × 3m'],
    prompt: '设计一块研学活动舞台背景板，主题：',
    desc: '开营仪式、结营汇报',
  },
  {
    id: 'flag', name: '队旗 / 营旗', short: '队旗', featured: true,
    sizes: ['1.5m × 1m'],
    prompt: '设计一面研学营队旗，队名：',
    desc: '小队识别、营地展示',
  },
  {
    id: 'sign', name: '手举牌', short: '手举牌', featured: true,
    sizes: ['60 × 40cm'],
    prompt: '设计一块研学合影手举牌，文案：',
    desc: '集合引导、打卡合影',
  },
  {
    id: 'badge', name: '胸牌 / 工作证', short: '胸牌', featured: true,
    sizes: ['9 × 12cm'],
    prompt: '设计一套研学学员胸牌，包含姓名与小队信息，活动：',
    desc: '学员证、导师工作证',
  },
  {
    id: 'handbook', name: '研学手册', short: '手册', featured: true,
    sizes: ['A5'],
    prompt: '设计一本研学手册封面，课程主题：',
    desc: '行前须知、任务记录',
  },
  {
    id: 'invitation', name: '活动邀请函', short: '邀请函', featured: false, accent: '#C8362B',
    sizes: ['A5 横版'], prompt: '设计一张研学活动邀请函，活动：', desc: '致家长与嘉宾的正式邀请',
  },
  {
    id: 'brochure', name: '招生简章', short: '简章', featured: false, accent: '#2F62DE',
    sizes: ['A4 竖版'], prompt: '设计一份研学招生简章，活动：', desc: '课程与行程介绍单页',
  },
  {
    id: 'course-card', name: '课程卡', short: '课程卡', featured: false, accent: '#278B5E',
    sizes: ['A6 竖版'], prompt: '设计一张研学课程介绍卡，课程：', desc: '单个课程说明小卡',
  },
  {
    id: 'wechat-cover', name: '公众号封面', short: '公众号', featured: false, accent: '#16A085',
    sizes: ['900 × 383'], prompt: '设计一张公众号文章封面，主题：', desc: '文章头图，宽幅横版',
  },
  {
    id: 'square-post', name: '方形传播图', short: '方形图', featured: false, accent: '#E8357A',
    sizes: ['1:1'], prompt: '设计一张 1:1 方形传播图，主题：', desc: '社交平台方图',
  },
  {
    id: 'postcard', name: '明信片', short: '明信片', featured: false, accent: '#8FB4E8',
    sizes: ['148 × 100mm'], prompt: '设计一张研学活动纪念明信片，主题：', desc: '活动纪念明信片',
  },
  {
    id: 'road-sign', name: '指引牌', short: '指引牌', featured: false, accent: '#12B5A5',
    sizes: ['60 × 90cm'], prompt: '设计一块研学现场指引牌，方向或区域：', desc: '现场动线引导立牌',
  },
  {
    id: 'bus-sticker', name: '车贴', short: '车贴', featured: false, accent: '#3DB6FF',
    sizes: ['60 × 40cm'], prompt: '设计一张研学接送车车贴，活动：', desc: '大巴车身贴',
  },
  {
    id: 'photo-frame', name: '拍照框', short: '拍照框', featured: false, accent: '#7899B9',
    sizes: ['2m × 1.2m'], prompt: '设计一个研学活动合影拍照框，活动：', desc: '合影打卡镂空框',
  },
  {
    id: 'banner-vertical', name: '竖幅', short: '竖幅', featured: false, accent: '#EE3025',
    sizes: ['1m × 3m'], prompt: '设计一条研学活动竖幅，活动：', desc: '窄长竖挂幅',
  },
  {
    id: 'more', name: '其他物料', short: '其他', featured: true,
    sizes: [],
    prompt: '设计一份研学活动物料，用途：',
    desc: '浏览全部物料类型',
  },
  // ----- Extended catalogue (全部物料 modal only) -----
  {
    id: 'certificate', name: '研学证书', short: '证书', featured: false, accent: '#C8362B',
    sizes: ['A4 横版'], prompt: '设计一张研学结业证书，活动：', desc: '结业认证、荣誉证明',
  },
  {
    id: 'wristband', name: '分队手环', short: '手环', featured: false, accent: '#12B5A5',
    sizes: ['202 × 25mm'], prompt: '设计一条研学分队手环的展开图案，小队主题：', desc: '小队分组、营地识别',
  },
  {
    id: 'award', name: '结营奖状', short: '奖状', featured: false, accent: '#8FB4E8',
    sizes: ['A4'], prompt: '设计一张研学营优秀学员奖状，奖项：', desc: '优秀学员、团队嘉奖',
  },
  {
    id: 'tent-card', name: '桌牌 / 座签', short: '桌牌', featured: false, accent: '#2F62DE',
    sizes: ['20 × 10cm'], prompt: '设计一组研学活动桌牌座签，场合：', desc: '会议座签、分组桌牌',
  },
  {
    id: 'itinerary', name: '行程单', short: '行程单', featured: false, accent: '#278B5E',
    sizes: ['A4'], prompt: '设计一份研学行程单，行程：', desc: '日程安排、集合信息',
  },
  {
    id: 'checkin', name: '打卡任务卡', short: '任务卡', featured: false, accent: '#E8357A',
    sizes: ['10 × 14cm'], prompt: '设计一组研学打卡任务卡，任务：', desc: '闯关打卡、观察记录',
  },
  {
    id: 'rollup', name: '易拉宝', short: '易拉宝', featured: false, accent: '#3DB6FF',
    sizes: ['80 × 200cm'], prompt: '设计一个研学活动易拉宝，内容：', desc: '签到处、展位导视',
  },
  {
    id: 'social', name: '朋友圈海报', short: '朋友圈', featured: false, accent: '#16A085',
    sizes: ['1080 × 1920px'], prompt: '设计一张研学活动朋友圈分享海报，主题：', desc: '线上招生、活动回顾',
  },
];

export const featuredMaterials = materials.filter((m) => m.featured);

export function getMaterial(id: MaterialId | null | undefined): Material | undefined {
  return id ? materials.find((m) => m.id === id) : undefined;
}

/** Map a short label (as used in template / filter chips) to a material. */
export function materialByShort(short: string): Material | undefined {
  return materials.find((m) => m.short === short);
}
