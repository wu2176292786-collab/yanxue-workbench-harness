/**
 * 研学标书域 — 领域类型（S0–S2 单标段切片）。
 * 视图形状（去掉 storageKey 等内部键）由 projects.ts / files.ts / service.ts 产出。
 */

/** 十八项招标解析的固定注册顺序（闭集；前端按此顺序展示）。 */
export const BID_ITEM_IDS = [
  'projectOverview',
  'projectInfo',
  'buyerInfo',
  'serviceRequirements',
  'procurementList',
  'qualificationReview',
  'complianceCheck',
  'responseFileRequirements',
  'keyInfo',
  'marginInfo',
  'evaluationBid',
  'techRequirements',
  'businessScoring',
  'discardedBids',
  'signingProcess',
  'terminationCondition',
  'openBid',
  'agentInfo',
] as const;
export type BidItemId = (typeof BID_ITEM_IDS)[number];

export const BID_STAGES = ['created', 'parsed', 'analyzed'] as const;
export type BidStage = (typeof BID_STAGES)[number];

export const BID_FILE_ROLES = ['tender', 'original_plan', 'clarification', 'reference'] as const;
export type BidFileRole = (typeof BID_FILE_ROLES)[number];

export type BidParseStatus = 'pending' | 'parsing' | 'ready' | 'needs_ocr' | 'failed';

export interface BidParseError {
  code?: string;
  message?: string;
  /** Machine-readable sub-reason for worker failures (corrupt_pdf / encrypted_pdf / limit / invalid_doc …). */
  detail?: string;
  warnings?: string[];
}

export interface BidProject {
  id: string;
  tenantId: string;
  userId: string | null;
  name: string;
  schoolName: string | null;
  stage: BidStage;
  config: Record<string, unknown>;
  activeFileId: string | null;
  outlineRevision: number;
  revision: number;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface BidFile {
  id: string;
  projectId: string;
  tenantId: string;
  role: BidFileRole;
  filename: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
  storageKey: string;
  parseStatus: BidParseStatus;
  parser: string | null;
  markdownKey: string | null;
  lineCount: number | null;
  parseError: BidParseError | null;
  parseTaskId: string | null;
  createdAt: number;
  updatedAt: number;
}

export type BidItemStatus = 'missing' | 'success' | 'error' | 'edited' | 'stale';

export interface BidAnalysisItem {
  id: string;
  projectId: string;
  fileId: string;
  tenantId: string;
  sectionId: string;
  taskId: string | null;
  itemId: string;
  label: string;
  outputMode: 'json';
  resultJson: unknown | null;
  resultMarkdown: string | null;
  inputSignature: string;
  status: BidItemStatus;
  error: string | null;
  editedBy: string | null;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

// ---------------------------------------------------------------- views

export interface BidProjectView {
  projectId: string;
  name: string;
  schoolName: string | null;
  stage: BidStage;
  config: Record<string, unknown>;
  activeFileId: string | null;
  outlineRevision: number;
  revision: number;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface BidFileView {
  fileId: string;
  projectId: string;
  role: BidFileRole;
  filename: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
  parseStatus: BidParseStatus;
  parser: string | null;
  lineCount: number | null;
  parseError: BidParseError | null;
  parseTaskId: string | null;
  createdAt: number;
  updatedAt: number;
}

export type BidTaskType = 'bid_parse' | 'bid_analyze';

export interface BidTaskSummary {
  taskId: string;
  state: string;
  fileId: string | null;
  progress: { done: number; total: number } | null;
  errorCode?: string;
  errorMessage?: string;
}

/** 方案初稿的一个章节；`sourceItems` 列出该章依据的解析项 id。 */
export interface BidDraftSection {
  id: string;
  title: string;
  markdown: string;
  sourceItems: string[];
}

/** 方案初稿视图（持久化记录同形；不暴露 storage key / tenantId / userId）。 */
export interface BidDraftView {
  projectId: string;
  fileId: string;
  revision: number;
  generatedAt: number;
  title: string;
  markdown: string;
  sections: BidDraftSection[];
  warnings: string[];
  inputSignature: string;
}

export interface BidItemView {
  itemId: string;
  label: string;
  outputMode: 'json';
  status: BidItemStatus;
  result: unknown | null;
  resultMarkdown: string | null;
  inputSignature: string;
  revision: number;
  editedBy: string | null;
  /** editedBy !== null：人工编辑过的项受保护，模型写回不会覆盖。 */
  protected: boolean;
  error: string | null;
  updatedAt: number | null;
}
