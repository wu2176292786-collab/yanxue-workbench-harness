/**
 * 研学策划工作台（Study Planning Studio）共享契约与领域模型。
 *
 * 一个项目一份策划文档（PlanningDoc），右侧工作台和 Agent 工具读写的是同一份：
 * - 每次写入 revision + 1，写入方必须带 expectedRevision，旧结果不能覆盖新编辑；
 * - 需求字段带来源与确认状态，已确认的值不会被 Agent 悄悄改掉；
 * - 金额一律是整数「分」，数量是整数「千分之一」，不出现浮点运算；
 * - 缺失的信息保持为空（null），不补默认值。
 */
import { randomUUID } from 'node:crypto';
import { HttpError } from '../errors.ts';

export const STAGES = ['requirements', 'curriculum', 'resources', 'proposal', 'handbook', 'delivery'] as const;
export type StageKey = (typeof STAGES)[number];
export const STAGE_LABEL: Record<StageKey, string> = {
  requirements: '需求采集',
  curriculum: '课程规划',
  resources: '资源计调',
  proposal: '研学方案',
  handbook: '研学手册',
  delivery: '质检交付',
};

/** 变更传播用的依赖键：字段或数据块属于哪一类业务事实。 */
export const DEP_KEYS = ['client', 'audience', 'headcount', 'dates', 'route', 'theme', 'budget', 'logistics', 'care', 'itinerary', 'resources', 'costs', 'proposal'] as const;
export type DepKey = (typeof DEP_KEYS)[number];
export const DEP_LABEL: Record<DepKey, string> = {
  client: '学校与联系人',
  audience: '学段年级',
  headcount: '师生人数',
  dates: '活动日期',
  route: '出发地与目的地',
  theme: '课程主题',
  budget: '预算口径',
  logistics: '交通住宿餐饮偏好',
  care: '特殊照护要求',
  itinerary: '课程行程',
  resources: '资源配置',
  costs: '成本预算表',
  proposal: '方案正文',
};

export type FieldType = 'text' | 'int' | 'date' | 'money' | 'enum';
export interface FieldSpec {
  label: string;
  type: FieldType;
  dep: DepKey;
  /** 核心字段：缺失时需求阶段不能确认。 */
  core?: boolean;
  max?: number;
  options?: { value: string; label: string }[];
  hint?: string;
}

export const REQUIREMENT_FIELDS: Record<string, FieldSpec> = {
  school: { label: '学校', type: 'text', dep: 'client', core: true, max: 80 },
  schoolStage: { label: '学段', type: 'enum', dep: 'audience', options: [{ value: 'primary', label: '小学' }, { value: 'junior', label: '初中' }, { value: 'senior', label: '高中' }, { value: 'other', label: '其他' }] },
  grade: { label: '年级', type: 'text', dep: 'audience', core: true, max: 40 },
  students: { label: '学生人数', type: 'int', dep: 'headcount', core: true },
  teachers: { label: '教师人数', type: 'int', dep: 'headcount' },
  startDate: { label: '开始日期', type: 'date', dep: 'dates', core: true },
  endDate: { label: '结束日期', type: 'date', dep: 'dates', core: true },
  departure: { label: '出发地', type: 'text', dep: 'route', max: 80 },
  destination: { label: '目的地', type: 'text', dep: 'route', core: true, max: 100 },
  theme: { label: '课程主题', type: 'text', dep: 'theme', core: true, max: 80 },
  budgetPerHead: { label: '人均预算（元）', type: 'money', dep: 'budget' },
  budgetBasis: { label: '收费口径', type: 'enum', dep: 'budget', options: [{ value: 'students', label: '按学生人数收费' }, { value: 'all', label: '按师生总人数收费' }] },
  transportPref: { label: '交通偏好', type: 'text', dep: 'logistics', max: 200 },
  lodgingPref: { label: '住宿偏好', type: 'text', dep: 'logistics', max: 200 },
  mealPref: { label: '餐饮偏好', type: 'text', dep: 'logistics', max: 200 },
  specialCare: { label: '特殊照护要求', type: 'text', dep: 'care', max: 300, hint: '只写带队必须知道的信息，不要记录学生个人健康档案' },
  contact: { label: '项目联系人', type: 'text', dep: 'client', max: 80, hint: '校方或机构的对接人，也是应急联络人' },
  notes: { label: '备注', type: 'text', dep: 'client', max: 500 },
};

export type FieldSource = 'project' | 'user' | 'agent' | 'document';
export const FIELD_SOURCES: FieldSource[] = ['project', 'user', 'agent', 'document'];
export const FIELD_SOURCE_LABEL: Record<FieldSource, string> = {
  project: '项目资料', user: '手动填写', agent: 'Agent 填写', document: '文件提取',
};
export type Actor = 'user' | 'agent';

export interface RequirementField {
  value: string | number | null;
  source: FieldSource;
  sourceRef: string | null;
  status: 'confirmed' | 'pending';
  updatedAt: number;
}

export const ITEM_KINDS = ['course', 'transfer', 'meal', 'rest', 'other'] as const;
export const COURSE_LABELS = {
  day: '活动日', startAt: '开始时间', endAt: '结束时间', title: '课程名称', location: '地点',
  objective: '学习目标', activity: '教学活动', assessment: '学习评价', resourceNeeds: '所需资源', risk: '风险提示',
} as const;
export type CourseField = keyof typeof COURSE_LABELS;
export function verifiedGroup(item: ItineraryItem) {
  return item.groupId && item.groupEvidence ? item.groupId : null;
}

export interface ItineraryItem {
  prerequisite?: { courseId: string | null; status: 'verified' | 'pending'; basis: string };
  groupId?: string;
  groupSize?: number;
  groupEvidence?: string;
  itemId: string;
  /** 第几天，从 1 开始。 */
  day: number;
  startAt: string;
  endAt: string;
  kind: (typeof ITEM_KINDS)[number];
  title: string;
  location: string | null;
  objective: string | null;
  activity: string | null;
  assessment: string | null;
  resourceNeeds: string | null;
  risk: string | null;
  source: Actor;
  /** 创建者不等于字段最后编辑者。缺失表示旧数据来源不明。 */
  fieldSources?: Partial<Record<CourseField, Actor | 'empty'>>;
}

export const RESOURCE_CATEGORIES = ['base', 'transport', 'lodging', 'catering', 'mentor', 'insurance', 'materials', 'other'] as const;
export type ResourceCategory = (typeof RESOURCE_CATEGORIES)[number];
export const CATEGORY_LABEL: Record<ResourceCategory, string> = {
  base: '研学基地', transport: '交通用车', lodging: '住宿', catering: '餐饮', mentor: '研学导师', insurance: '保险', materials: '物料', other: '其他',
};
/** 企业供应商库的类别（12 种）→ 策划的资源类别（8 种）。企业库里多出来的几种都归到「其他」。 */
const SUPPLIER_CATEGORY_MAP: Record<string, ResourceCategory> = {
  base: 'base', course: 'base', transport: 'transport', lodging: 'lodging', catering: 'catering', mentor: 'mentor', insurance: 'insurance', materials: 'materials',
  venue: 'other', ground: 'other', media: 'other', other: 'other',
};
/**
 * 资源 / 成本类别：除了策划自己的 8 个键，也接受企业库的类别键（Agent 从供应商库里抄类别是常事，不该因此报错重试）。
 * 接受归接受，存下来的一律是策划的 8 类之一。
 */
export function coerceResourceCategory(value: unknown, what: string): ResourceCategory {
  if (typeof value === 'string') {
    const key = value.trim();
    if ((RESOURCE_CATEGORIES as readonly string[]).includes(key)) return key as ResourceCategory;
    if (key.startsWith('custom:')) return 'other';
    const mapped = SUPPLIER_CATEGORY_MAP[key];
    if (mapped) return mapped;
  }
  return oneOf(value, RESOURCE_CATEGORIES, what);
}
export const AVAILABILITY = ['unknown', 'pending', 'confirmed', 'unavailable'] as const;

export interface ResourceSelection {
  resourceId: string;
  category: ResourceCategory;
  name: string;
  provider: string | null;
  capacity: string | null;
  venueDate?: string;
  venueStart?: string;
  venueEnd?: string;
  venueValidUntil?: string;
  availability: (typeof AVAILABILITY)[number];
  contact: string | null;
  evidenceRef: string | null;
  note: string | null;
  source: Actor;
  /** 来自企业供应商库（只能由 hub-select 写入，普通 PATCH 不能设置或改动）。 */
  hubRef?: { supplierId: string; serviceId: string };
}

/** 价格来源由弱到强：参考价、人工估算、供应商报价、确认价、合同价、实际成本。 */
export const PRICE_SOURCES = ['reference', 'estimate', 'quote', 'confirmed', 'contract', 'actual'] as const;
export type PriceSource = (typeof PRICE_SOURCES)[number];
export const PRICE_SOURCE_LABEL: Record<PriceSource, string> = {
  reference: '参考价', estimate: '估算', quote: '供应商报价', confirmed: '确认价', contract: '合同价', actual: '实际成本',
};

export interface BudgetItem {
  itemId: string;
  category: ResourceCategory;
  name: string;
  resourceId: string | null;
  /** 数量 × 1000（支持三位小数）。 */
  quantityMilli: number;
  unit: string;
  /** 单价（分）；null = 还没有价格，不当作 0。 */
  unitPriceMinor: number | null;
  priceSource: PriceSource;
  validUntil: string | null;
  note: string | null;
  source: Actor;
  /** 企业供应商库快照（只能由 hub-select / hub-refresh 写入，普通 PATCH 不能设置或改动）。 */
  hubRef?: BudgetHubRef;
}

/** 选用企业库报价时留下的快照：之后企业库再改价，项目里的数字不会跟着变。 */
export interface BudgetHubRef {
  supplierId: string;
  serviceId: string;
  quoteId: string | null;
  quoteRevision: number | null;
  snapshot: {
    supplierName: string;
    serviceName: string;
    billingUnit: string;
    priceState: string | null;
    amountMinor: number | null;
    priceSource: string | null;
    validUntil: string | null;
    status: 'pending' | 'confirmed' | null;
    takenAt: number;
  };
}

export const ARTIFACT_TYPES = ['proposal', 'student_handbook', 'teacher_handbook', 'budget_sheet', 'other'] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];
export const ARTIFACT_LABEL: Record<ArtifactType, string> = {
  proposal: '研学方案', student_handbook: '学生手册', teacher_handbook: '教师带队手册', budget_sheet: '预算表', other: '其他成果',
};

export interface Artifact {
  handbookVersion?: number;
  artifactId: string;
  type: ArtifactType;
  title: string;
  url: string | null;
  note: string | null;
  version: number;
  /** 生成这份成果时依据的策划版本。 */
  inputRevision: number;
  dependsOn: DepKey[];
  stale: boolean;
  staleReason: string | null;
  reviewStatus: 'draft' | 'approved';
  createdAt: number;
  createdBy: Actor;
}

/**
 * 研学方案的 12 个标准模块（现行课程方案规范，见 plugins/study-manual/references/domain/course-plan-spec.md）。
 * deps：这个模块的内容依据哪些业务事实；事实变了，只有相关模块过期。
 */
export const PROPOSAL_MODULES: { key: string; title: string; deps: DepKey[] }[] = [
  { key: 'm01', title: '一、课程背景', deps: ['route', 'theme', 'audience'] },
  { key: 'm02', title: '二、实施对象', deps: ['client', 'audience', 'headcount'] },
  { key: 'm03', title: '三、课程主题', deps: ['theme'] },
  { key: 'm04', title: '四、课程地点', deps: ['route', 'resources'] },
  { key: 'm05', title: '五、课程目标', deps: ['theme', 'audience'] },
  { key: 'm06', title: '六、课程安排', deps: ['dates', 'itinerary'] },
  { key: 'm07', title: '七、课程亮点', deps: ['theme', 'itinerary'] },
  { key: 'm08', title: '八、课程内容', deps: ['theme', 'itinerary'] },
  { key: 'm09', title: '九、活动准备', deps: ['headcount', 'logistics', 'resources', 'costs', 'budget'] },
  { key: 'm10', title: '十、安全注意事项', deps: ['headcount', 'care', 'route', 'itinerary', 'resources'] },
  { key: 'm11', title: '十一、课程考核评价', deps: ['audience', 'itinerary'] },
  { key: 'm12', title: '十二、附件：研学任务单', deps: ['itinerary'] },
];
export const PROPOSAL_MODULE_BY_KEY = new Map(PROPOSAL_MODULES.map((m) => [m.key, m]));

export interface ProposalSection {
  /** Markdown 正文。 */
  content: string;
  /** 最后一次是谁写的；用户改过的章节，Agent 不能不经同意就覆盖。 */
  source: Actor;
  updatedAt: number;
  /** 写下这一版时的策划版本。 */
  revision: number;
  stale: boolean;
  staleReason: string | null;
  /**
   * 这个模块的事实（人数、行程表、预算表……）由程序从策划数据生成（./facts.ts），正文只是叙述。
   * 改造前写的模块没有这个标记：正文里已有模型抄的表格，原样保留，不叠加事实块。
   */
  programFacts?: true;
}

/** 路线查询里的一个停靠点：input 是查询时写的，name/address/location 是地图解析出来的真实 POI。 */
export interface TransportStop {
  input: string;
  name: string;
  address: string;
  /** "lng,lat"（高德 GCJ-02）。 */
  location: string;
}

export interface TransportLeg {
  from: string;
  to: string;
  distanceMeters: number;
  durationSeconds: number;
  /** 驾车时高德返回的过路费（元）；步行或无数据为 null。 */
  tollsYuan: number | null;
}

/**
 * 一次真实的路线查询结果。只能是后端经 web-proxy 查高德得来的那一答，
 * 没有任何手工录入或 Agent 填写的路径——车程数字若不是来自查询，就不该出现在这里。
 * 大巴口径：研学机构一般向交通公司包大巴，durationSeconds 是小客车时间，
 * busMinutes 按 busTimeFactor 估算（不含上下车集合、不含大巴限行限高，以车队和踩点为准）。
 */
export interface TransportRoute {
  routeId: string;
  /** 「去程」「返程」这类用途标注；没有就是 null。 */
  label: string | null;
  mode: 'driving' | 'walking';
  stops: TransportStop[];
  legs: TransportLeg[];
  totalDistanceMeters: number;
  totalDurationSeconds: number;
  /** 全程大巴估算分钟（小客车 × busTimeFactor，每段向上取整后相加）。 */
  totalBusMinutes: number | null;
  tollsYuan: number | null;
  busTimeFactor: number;
  queriedAt: number;
  queriedBy: Actor;
  /** 查询那一刻 depRevisions.route 的值：之后出发地/目的地再改过，界面要提示「可能已不对应」。 */
  routeDepRevision: number;
  note: string | null;
}

/**
 * 分层必填规则（M3）：字段按业务用途分三层，而不是只保留一组核心字段。
 * 清单按任务卡原文落地；「政策口径」项没有对应字段，标注待确认，
 * 业务口径（收费口径、教师费用口径、名单隐私规则）不在代码里写默认值。
 */
export type RequiredLayerKey = 'quote' | 'resource' | 'execution';

export interface RequiredLayerItem {
  /** 需求字段键，或 policy:<名称> / resource:<类别> / derived:<名称>。 */
  ref: string;
  label: string;
  kind: 'field' | 'resource' | 'policy' | 'derived';
  /** kind=field 时对应的需求字段键。 */
  field?: string;
  /** kind=resource 时对应的资源类别。 */
  category?: ResourceCategory;
  /** 政策口径项：规则待与校方/机构确认，不补默认值。 */
  pendingConfirmation?: boolean;
  stage: StageKey;
}

export const REQUIREMENT_LAYERS: Record<RequiredLayerKey, { label: string; note: string; items: RequiredLayerItem[] }> = {
  quote: {
    label: '报价前必填',
    note: '这些信息不齐时，内部成本和对外报价口径都不完整；待确认项先保留草案状态。',
    items: [
      { ref: 'startDate', label: '开始日期', kind: 'field', field: 'startDate', stage: 'requirements' },
      { ref: 'endDate', label: '结束日期', kind: 'field', field: 'endDate', stage: 'requirements' },
      { ref: 'students', label: '学生人数', kind: 'field', field: 'students', stage: 'requirements' },
      { ref: 'teachers', label: '教师人数', kind: 'field', field: 'teachers', stage: 'requirements' },
      { ref: 'schoolStage', label: '学段', kind: 'field', field: 'schoolStage', stage: 'requirements' },
      { ref: 'destination', label: '目的地', kind: 'field', field: 'destination', stage: 'requirements' },
      { ref: 'budgetPerHead', label: '人均预算', kind: 'field', field: 'budgetPerHead', stage: 'requirements' },
      { ref: 'budgetBasis', label: '收费口径', kind: 'field', field: 'budgetBasis', stage: 'requirements' },
      { ref: 'policy:teacherFeeBasis', label: '教师费用口径', kind: 'policy', pendingConfirmation: true, stage: 'requirements' },
    ],
  },
  resource: {
    label: '资源确认前必填',
    note: '用车、用餐、住宿、场馆、导师、保险和联系人落实后，资源阶段才算确认。',
    items: [
      { ref: 'resource:transport', label: '用车', kind: 'resource', category: 'transport', stage: 'resources' },
      { ref: 'resource:catering', label: '用餐', kind: 'resource', category: 'catering', stage: 'resources' },
      { ref: 'resource:lodging', label: '住宿', kind: 'resource', category: 'lodging', stage: 'resources' },
      { ref: 'resource:base', label: '场馆', kind: 'resource', category: 'base', stage: 'resources' },
      { ref: 'resource:mentor', label: '导师', kind: 'resource', category: 'mentor', stage: 'resources' },
      { ref: 'resource:insurance', label: '保险', kind: 'resource', category: 'insurance', stage: 'resources' },
      { ref: 'contact', label: '项目联系人', kind: 'field', field: 'contact', stage: 'requirements' },
    ],
  },
  execution: {
    label: '执行前必填',
    note: '带队执行前必须落实分组、应急联络、集合安排、特殊照护和家长同意书。',
    items: [
      { ref: 'groupList', label: '分组名单', kind: 'derived', stage: 'curriculum' },
      { ref: 'contact', label: '紧急联系人', kind: 'field', field: 'contact', stage: 'requirements' },
      { ref: 'policy:meetingArrangement', label: '集合安排', kind: 'policy', pendingConfirmation: true, stage: 'requirements' },
      { ref: 'specialCare', label: '特殊照护要求', kind: 'field', field: 'specialCare', stage: 'requirements' },
      { ref: 'policy:parentConsent', label: '家长同意书', kind: 'policy', pendingConfirmation: true, stage: 'delivery' },
    ],
  },
};

export const REVIEW_LEVELS = ['error', 'warning', 'suggestion'] as const;
export interface ReviewIssue {
  dimension: string;
  level: (typeof REVIEW_LEVELS)[number];
  location: string | null;
  problem: string;
  fix: string | null;
}

/**
 * 教学质量审查（G2）的记录。这是审查者（通常是研学 Agent）的专业意见，
 * 只作为建议展示，永远不参与硬门槛的通过判定。
 */
export interface QualityReview {
  /** 审查时依据的策划版本。 */
  inputRevision: number;
  at: number;
  by: Actor;
  summary: string;
  issues: ReviewIssue[];
  /** 审查之后策划数据或方案正文又改过。 */
  stale: boolean;
}

export interface StageConfirmation {
  revision: number;
  at: number;
  stale: boolean;
  staleReason: string | null;
}

export interface PlanningEvent {
  seq: number;
  revision: number;
  type: 'restored' | 'created' | 'ahead' | 'suggestion' | 'handbook' | 'requirements' | 'itinerary' | 'resources' | 'budget' | 'proposal' | 'review' | 'artifact' | 'stage_confirmed' | 'stage_reopened' | 'transport';
  actor: Actor;
  at: number;
  summary: string;
}

export interface PlanningDoc {
  /** Read-only external hold. Planning edits never grant clearance. */
  safetyHold?: { insuranceVerified: boolean; venueReplyVerified: boolean };
  courseLocks?: Record<string, import('./course-lock.ts').CourseLock>;
  transport?: TransportRoute[];
  studentA5?: import('./student-a5/draft-store.ts').StudentA5State;
  suggestions?: import('./suggestions.ts').Suggestion[];
  handbooks?: Partial<Record<import('./handbook.ts').Audience, import('./handbook.ts').Handbook>>;
  projectId: string;
  tenantId: string | null;
  revision: number;
  createdAt: number;
  updatedAt: number;
  updatedBy: Actor;
  requirements: Record<string, RequirementField>;
  itinerary: ItineraryItem[];
  transferEvidence?: import('./transfer-evidence.ts').TransferEvidence[];
  resources: ResourceSelection[];
  budgetItems: BudgetItem[];
  artifacts: Artifact[];
  /** 方案正文，按模块 key 存。没写的模块不在这里。 */
  proposal: Record<string, ProposalSection>;
  review: QualityReview | null;
  confirmations: Partial<Record<StageKey, StageConfirmation>>;
  /** 每类业务事实最近一次被修改时的版本号，用来判断一份成果依据的数据是否已经变了。 */
  depRevisions: Partial<Record<DepKey, number>>;
  events: PlanningEvent[];
  eventSeq: number;
  /** 最近处理过的幂等键：同一个键重复提交不会再写一遍。 */
  idempotency: string[];
  /**
   * 用户允许「不等我逐步确认，连续做到 through 这个阶段」。在此期间 Agent 可以写 through 及之前还没轮到的阶段；
   * 用户下一次确认或重开任何阶段时作废（那是用户重新接手节奏的时刻）。只能由用户的浏览器请求写入。
   */
  ahead?: { through: 'curriculum' | 'resources' | 'proposal' | 'handbook'; grantedAt: number } | null;
}

export const LIMITS = { sectionChars: 20000, reviewIssues: 40, itinerary: 200, resources: 100, budgetItems: 200, artifacts: 60, events: 100, idempotency: 30, tripDays: 60, transportRoutes: 30, transportStops: 10 };

const bad = (message: string): never => { throw new HttpError(400, 'invalid_planning', message); };

export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
}

/**
 * 把十进制文本精确换算成整数（scale 位小数），不经过浮点乘法。
 * 例：parseDecimal('4500.5', 2) = 450050；多余小数位、指数写法、负数都拒绝。
 */
export function parseDecimal(input: unknown, scale: number, what: string): number {
  const text = typeof input === 'number' ? (Number.isFinite(input) ? String(input) : '') : typeof input === 'string' ? input.trim().replace(/,/g, '') : '';
  const match = /^(\d{1,12})(?:\.(\d+))?$/.exec(text);
  if (!match) return bad(`${what}需要是不带符号的数字，例如 320 或 4500.50`);
  const fraction = match[2] ?? '';
  if (fraction.length > scale && /[1-9]/.test(fraction.slice(scale))) return bad(`${what}最多保留 ${scale} 位小数`);
  const value = Number(match[1]) * 10 ** scale + Number((fraction + '0'.repeat(scale)).slice(0, scale) || '0');
  if (!Number.isSafeInteger(value)) return bad(`${what}数值过大`);
  return value;
}

function optText(value: unknown, max: number, what: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return bad(`${what}需要是文字`);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) return bad(`${what}不能超过 ${max} 个字`);
  return text;
}

function reqText(value: unknown, max: number, what: string): string {
  return optText(value, max, what) ?? bad(`${what}不能为空`);
}

function oneOf<T extends string>(value: unknown, list: readonly T[], what: string, fallback?: T): T {
  if ((value === undefined || value === null) && fallback !== undefined) return fallback;
  if (typeof value === 'string' && (list as readonly string[]).includes(value)) return value as T;
  return bad(`${what}不正确，可选：${list.join(' / ')}`);
}

function idOf(value: unknown, prefix: string, what: string): string {
  if (value === undefined || value === null || value === '') return newId(prefix);
  if (typeof value !== 'string' || !ID_RE.test(value)) return bad(`${what}编号不正确`);
  return value;
}

/** 校验并规范化一个需求字段的值；null 表示清空。 */
export function normalizeFieldValue(key: string, value: unknown): string | number | null {
  const spec = REQUIREMENT_FIELDS[key];
  if (!spec) return bad(`没有「${key}」这个需求字段`);
  if (value === null || value === undefined || value === '') return null;
  switch (spec.type) {
    case 'text': return optText(value, spec.max ?? 200, spec.label);
    case 'int': {
      const n = typeof value === 'string' && /^\d{1,6}$/.test(value.trim()) ? Number(value.trim()) : value;
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 100000) return bad(`${spec.label}需要是 0–100000 的整数`);
      return n;
    }
    case 'date': return isIsoDate(value) ? value : bad(`${spec.label}需要是 YYYY-MM-DD 格式的真实日期`);
    case 'money': {
      // 存储为整数分；接口两端都用分，界面与工具负责和「元」互转。
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100_000_000_00) return bad(`${spec.label}需要是以分为单位的非负整数`);
      return value;
    }
    case 'enum': return oneOf(value, spec.options!.map((o) => o.value), spec.label);
  }
}

function normalizePrerequisite(raw: unknown): ItineraryItem['prerequisite'] {
  if (raw == null) return;
  if (typeof raw !== 'object') return bad('先修要求格式不正确');
  const r = raw as Record<string, unknown>;
  return {
    courseId: r.courseId == null || r.courseId === '' ? null : idOf(r.courseId, 'it', '先修课程'),
    status: oneOf(r.status, ['verified', 'pending'] as const, '先修核实状态'),
    basis: reqText(r.basis, 160, '先修要求及依据'),
  };
}

export function normalizeItineraryItem(raw: unknown, actor: Actor, existing?: ItineraryItem): ItineraryItem {
  if (typeof raw !== 'object' || raw === null) return bad('行程条目格式不正确');
  if (actor === 'agent' && 'prerequisite' in raw)
    throw new HttpError(403, 'user_only', '先修要求须由用户核实');
  if (actor === 'agent' && ('groupId' in raw || 'groupEvidence' in raw || 'groupSize' in raw))
    throw new HttpError(403, 'user_only', '分组与轮转依据须由用户核实');
  const r = { ...existing, ...(raw as Record<string, unknown>) };
  const kind = oneOf(r.kind, ITEM_KINDS, '行程类型', 'course');
  const prerequisite = kind === 'course' ? normalizePrerequisite(r.prerequisite) : undefined;
  const groupId = optText(r.groupId, 32, '组别');
  const groupEvidence = groupId && (groupId === existing?.groupId || 'groupEvidence' in raw)
    ? optText(r.groupEvidence, 160, '分组依据') : null;
  const groupSize = groupId && (groupId === existing?.groupId || 'groupSize' in raw) ? r.groupSize : null;
  if (groupSize != null && (typeof groupSize !== 'number' || !Number.isInteger(groupSize) || groupSize < 1 || groupSize > 999999))
    return bad('请填写有效的分组人数');
  const day = r.day;
  if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > LIMITS.tripDays) return bad(`行程的天数需要是 1–${LIMITS.tripDays} 的整数`);
  const startAt = typeof r.startAt === 'string' && TIME_RE.test(r.startAt) ? r.startAt : bad('开始时间需要是 HH:MM（24 小时制）');
  const endAt = typeof r.endAt === 'string' && TIME_RE.test(r.endAt) ? r.endAt : bad('结束时间需要是 HH:MM（24 小时制）');
  return {
    itemId: idOf(r.itemId, 'it', '行程'),
    day, startAt, endAt,
    ...(groupId ? { groupId } : {}),
    ...(groupSize ? { groupSize } : {}),
    ...(groupEvidence ? { groupEvidence } : {}),
    kind,
    ...(prerequisite ? { prerequisite } : {}),
    title: reqText(r.title, 80, '行程名称'),
    location: optText(r.location, 100, '地点'),
    objective: optText(r.objective, 400, '学习目标'),
    activity: optText(r.activity, 600, '教学活动'),
    assessment: optText(r.assessment, 300, '学习评价'),
    resourceNeeds: optText(r.resourceNeeds, 300, '所需资源'),
    risk: optText(r.risk, 300, '风险提示'),
    source: existing?.source ?? actor,
  };
}

export function normalizeResource(raw: unknown, actor: Actor, existing?: ResourceSelection): ResourceSelection {
  if (typeof raw !== 'object' || raw === null) return bad('资源格式不正确');
  if (actor === 'agent' && ('venueDate' in raw || 'venueValidUntil' in raw || 'venueStart' in raw || 'venueEnd' in raw || existing?.venueDate))
    throw new HttpError(403, 'user_only', '场馆依据须由用户核实');
  const r = { ...existing, ...(raw as Record<string, unknown>) };
  const venueStart = optText(r.venueStart, 5, '场馆开放时刻');
  const venueEnd = optText(r.venueEnd, 5, '场馆结束时刻');
  if ((venueStart || venueEnd) && (!venueStart || !venueEnd || !TIME_RE.test(venueStart) || !TIME_RE.test(venueEnd) || venueStart >= venueEnd))
    return bad('请完整填写场馆适用时段，结束时间须晚于开始时间');
  const identityChanged = existing && (existing.name !== r.name || existing.category !== r.category || existing.provider !== r.provider);
  return {
    resourceId: idOf(r.resourceId, 'rs', '资源'),
    category: coerceResourceCategory(r.category, '资源类别'),
    name: reqText(r.name, 80, '资源名称'),
    provider: optText(r.provider, 80, '供应方'),
    capacity: optText(r.capacity, 80, '容量'),
    ...(!identityChanged && venueStart && venueEnd ? { venueStart, venueEnd } : {}),
    ...(!identityChanged && r.venueDate ? { venueDate: isIsoDate(r.venueDate) ? r.venueDate : bad('请核对场馆适用日期') } : {}),
    ...(!identityChanged && r.venueValidUntil ? { venueValidUntil: isIsoDate(r.venueValidUntil) ? r.venueValidUntil : bad('请核对场馆依据有效期') } : {}),
    // 档期只有用户能标成已确认：Agent 没有核实档期的手段。
    availability: oneOf(r.availability, AVAILABILITY, '档期状态', 'unknown'),
    contact: optText(r.contact, 80, '联系人'),
    evidenceRef: optText(r.evidenceRef, 300, '依据'),
    note: optText(r.note, 300, '备注'),
    source: existing?.source ?? actor,
    // 企业库关联只保留已有的那份；请求里带来的 hubRef 一律忽略（防止伪造来源）。
    ...(existing?.hubRef ? { hubRef: existing.hubRef } : {}),
  };
}

export function normalizeBudgetItem(raw: unknown, actor: Actor, existing?: BudgetItem): BudgetItem {
  if (typeof raw !== 'object' || raw === null) return bad('成本项格式不正确');
  const r = raw as Record<string, unknown>;
  const pick = <K extends keyof BudgetItem>(key: K): unknown => (key in r ? r[key as string] : existing?.[key]);
  let quantityMilli = existing?.quantityMilli;
  if ('quantity' in r) quantityMilli = parseDecimal(r.quantity, 3, '数量');
  else if ('quantityMilli' in r) quantityMilli = r.quantityMilli as number;
  if (typeof quantityMilli !== 'number' || !Number.isInteger(quantityMilli) || quantityMilli <= 0 || quantityMilli > 1_000_000_000) return bad('数量需要大于 0，且不超过 100 万');
  let unitPriceMinor = existing?.unitPriceMinor ?? null;
  if ('unitPrice' in r) unitPriceMinor = r.unitPrice === null || r.unitPrice === '' ? null : parseDecimal(r.unitPrice, 2, '单价');
  else if ('unitPriceMinor' in r) unitPriceMinor = r.unitPriceMinor as number | null;
  if (unitPriceMinor !== null && (!Number.isInteger(unitPriceMinor) || unitPriceMinor < 0 || unitPriceMinor > 1_000_000_000)) return bad('单价需要是 0–1000 万元之间的金额');
  const validUntil = pick('validUntil');
  return {
    itemId: idOf(pick('itemId'), 'bi', '成本项'),
    category: coerceResourceCategory(pick('category'), '成本类别'),
    name: reqText(pick('name'), 80, '成本项名称'),
    resourceId: optText(pick('resourceId'), 40, '关联资源'),
    quantityMilli,
    unit: optText(pick('unit'), 12, '单位') ?? '项',
    unitPriceMinor,
    priceSource: oneOf(pick('priceSource'), PRICE_SOURCES, '价格来源', 'estimate'),
    validUntil: validUntil === null || validUntil === undefined || validUntil === '' ? null : isIsoDate(validUntil) ? validUntil : bad('报价有效期需要是 YYYY-MM-DD'),
    note: optText(pick('note'), 300, '备注'),
    source: existing?.source ?? actor,
    // 企业库快照只保留已有的那份；请求里带来的 hubRef 一律忽略（防止伪造快照）。
    ...(existing?.hubRef ? { hubRef: existing.hubRef } : {}),
  };
}

/** 从项目资料里的活动日期文字取出日期（「2026年4月12日」「2026-04-12 至 2026-04-14」）。取不出就留空。 */
export function datesFromText(text: string | null | undefined): { start: string | null; end: string | null } {
  const found: string[] = [];
  for (const m of (text ?? '').matchAll(/(\d{4})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})/g)) {
    const iso = `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
    if (isIsoDate(iso)) found.push(iso);
  }
  return { start: found[0] ?? null, end: found[1] ?? null };
}

export interface ProjectFacts {
  projectId: string;
  tenantId: string | null;
  school: string | null;
  theme: string | null;
  activityDate: string | null;
  location: string | null;
  audience: string | null;
  headcount: number | null;
}

/** 还没有策划文档时的起点：只带入项目资料里已有的事实，其余全部留空。 */
export function seedDoc(project: ProjectFacts, now: number): PlanningDoc {
  const requirements: Record<string, RequirementField> = {};
  const put = (key: string, value: string | number | null) => {
    if (value === null || value === '') return;
    try {
      const normalized = normalizeFieldValue(key, value);
      if (normalized !== null) requirements[key] = { value: normalized, source: 'project', sourceRef: null, status: 'confirmed', updatedAt: now };
    } catch { /* 项目资料里的旧值不符合这里的格式时不带入，留给用户补 */ }
  };
  const dates = datesFromText(project.activityDate);
  put('school', project.school);
  put('grade', project.audience);
  put('students', project.headcount);
  put('startDate', dates.start);
  put('endDate', dates.end);
  put('destination', project.location);
  put('theme', project.theme);
  return {
    projectId: project.projectId, tenantId: project.tenantId, revision: 0, createdAt: now, updatedAt: now, updatedBy: 'user',
    requirements, itinerary: [], resources: [], budgetItems: [], artifacts: [], proposal: {}, review: null, confirmations: {}, depRevisions: {}, events: [], eventSeq: 0, idempotency: [],
  };
}

export function appendEvent(doc: PlanningDoc, type: PlanningEvent['type'], actor: Actor, summary: string, now: number): void {
  doc.eventSeq += 1;
  doc.events.push({ seq: doc.eventSeq, revision: doc.revision, type, actor, at: now, summary: summary.slice(0, 200) });
  if (doc.events.length > LIMITS.events) doc.events.splice(0, doc.events.length - LIMITS.events);
}

/** 旧版本存下来的文档没有后来新增的字段，读出来时补齐。 */
export function upgradeDoc(doc: PlanningDoc): PlanningDoc {
  doc.proposal ??= {};
  doc.transport ??= [];
  doc.review ??= null;
  doc.depRevisions ??= {};
  return doc;
}
