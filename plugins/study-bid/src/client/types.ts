/** 手写镜像 server/src/bid/types.ts 的视图类型（不跨包 import 服务端源码）。 */

export type BidStage = 'created' | 'parsed' | 'analyzed';
export type BidFileRole = 'tender' | 'original_plan' | 'clarification' | 'reference';
export type BidParseStatus = 'pending' | 'parsing' | 'ready' | 'needs_ocr' | 'failed';
export type BidItemStatus = 'missing' | 'success' | 'error' | 'edited' | 'stale';

export const BID_ROLE_LABELS: Record<BidFileRole, string> = {
  tender: '招标文件',
  original_plan: '原方案',
  clarification: '澄清文件',
  reference: '参考资料',
};

export const BID_STAGE_LABELS: Record<BidStage, string> = {
  created: '已创建',
  parsed: '已解析',
  analyzed: '已解析确认',
};

export const BID_PARSE_STATUS_LABELS: Record<BidParseStatus, string> = {
  pending: '待解析',
  parsing: '解析中',
  ready: '已解析',
  needs_ocr: '需文字版',
  failed: '解析失败',
};

export const BID_ITEM_STATUS_LABELS: Record<BidItemStatus, string> = {
  missing: '待解析',
  success: '模型结果',
  error: '解析失败',
  edited: '人工已修正',
  stale: '已过期',
};

/** 18 项关键信息的 itemId → 中文标签，顺序与后端 BID_ITEMS 注册表一致；用于展示 sourceItems / missing 的 itemId。 */
export const BID_ITEM_LABELS: Record<string, string> = {
  projectOverview: '项目概述',
  projectInfo: '项目基本信息',
  buyerInfo: '采购人信息',
  serviceRequirements: '服务需求',
  procurementList: '采购清单',
  qualificationReview: '资格审查',
  complianceCheck: '符合性审查',
  responseFileRequirements: '投标文件要求',
  keyInfo: '关键信息',
  marginInfo: '保证金信息',
  evaluationBid: '评标与定标',
  techRequirements: '技术要求',
  businessScoring: '商务评分',
  discardedBids: '废标条款',
  signingProcess: '签订流程',
  terminationCondition: '终止条件',
  openBid: '开标信息',
  agentInfo: '代理服务费',
};

export interface BidProject {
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

export interface BidParseError {
  code?: string;
  message?: string;
  detail?: string;
  warnings?: string[];
}

export interface BidFile {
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

export interface BidParseTaskSummary {
  taskId: string;
  state: string;
  fileId: string | null;
  progress: { done: number; total: number } | null;
  errorCode?: string;
  errorMessage?: string;
}

export interface BidProjectDetail {
  project: BidProject;
  files: BidFile[];
  activeParseTask: BidParseTaskSummary | null;
}

export interface BidFileContent {
  fileId: string;
  markdown: string;
  lineCount: number;
  warnings: string[];
}

export interface BidItem {
  itemId: string;
  label: string;
  outputMode: 'json';
  status: BidItemStatus;
  result: unknown | null;
  resultMarkdown: string | null;
  inputSignature: string;
  revision: number;
  editedBy: string | null;
  protected: boolean;
  error: string | null;
  updatedAt: number | null;
}

export interface BidAnalysisProgress {
  done: number;
  total: number;
  success: number;
  error: number;
  discarded: number;
}

export interface BidAnalyzeTaskSummary {
  taskId: string;
  state: string;
  fileId: string | null;
  progress: BidAnalysisProgress | null;
  errorCode?: string;
  errorMessage?: string;
}

export interface BidAnalysisView {
  fileId: string;
  sectionId: string;
  signature: string;
  promptVersion: string;
  items: BidItem[];
  missing: string[];
  needsReview: string[];
  task: BidAnalyzeTaskSummary | null;
  progress: BidAnalysisProgress | null;
}

export interface BidTaskLogLine {
  seq: number;
  at: number;
  message: string;
}

export interface BidTaskPollResponse {
  task: {
    taskId: string;
    taskType?: string;
    state: string;
    fileId: string | null;
    projectId?: string | null;
    progress: Record<string, unknown> | null;
    resultRef?: Record<string, unknown>;
    errorCode?: string;
    errorMessage?: string;
    error?: { message?: string; nextStep?: string };
    createdAt?: number;
    updatedAt?: number;
  };
  logs: BidTaskLogLine[];
  nextSince: number;
  logTotal: number;
}

export interface BidUploadResult {
  file: BidFile;
  taskId: string;
  poll: string;
  reused: boolean;
}

export interface BidAnalysisCreateResult {
  taskId: string;
  poll: string;
  itemIds: string[];
  reused: boolean;
}

export interface BidDraftSection {
  id: string;
  title: string;
  markdown: string;
  sourceItems: string[];
}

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

export interface BidDraftGenerateResult {
  draft: BidDraftView;
}

export interface BidUser {
  id: string;
  phone?: string;
  name?: string;
}
