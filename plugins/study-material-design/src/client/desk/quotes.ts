export type Mode = 'single' | 'batch' | 'visual' | 'text';
export interface QuotePreset {mode:'single'|'batch'|'text'; ids:string[]; edit?:boolean; topic?:string; lettering?:'all'|'heading'|'clean'; showTask?:string; history?:boolean}
export interface QuoteLine {
  id: string;
  itemId: string | null;
  name: string;
  version: number;
  model: string;
  spec: string;
  useReference: boolean;
  quantity: number;
  unitPrice: number;
  cost: number;
}
export interface Quote {
  id: string;
  mode: Mode;
  visualVersion: number;
  lines: QuoteLine[];
  cap: number;
  fingerprint: string;
  requestedBy: string;
  createdAt: number;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  approvedBy?: string;
  rejectedBy?: string;
  decidedAt?: number;
}

export interface TestModel {
  id:string
  name:string
  maxRatio:number
  price:number | null
  reference:boolean
}
export interface Generation {
  textPrice?:number|null
  balance:number
  canQuote:boolean
  canApprove:boolean
  models:TestModel[]
}

export const quotes = (state:Record<string,unknown>) => (state.quotes ?? []) as Quote[]
export function incompatible(model:TestModel | undefined,ratio:number,reference:boolean) {
  if (!model) return '请选择有权限使用的模型'
  if (reference && !model.reference) return '不支持参考图'
  if (ratio>model.maxRatio) return '不支持此画幅'
  if (model.price===null) return '暂时无法报价'
  return ''
}
