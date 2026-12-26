import type { Brief } from './brief.ts';
import type { MaterialRow, ProjectRecord } from '../../projects/store.ts';
import type { WorkspaceRole } from '../../workspaces/model.ts';

export interface DeskAccess {
  actorId: string;
  role: WorkspaceRole | 'tenant' | 'local';
  canWrite: boolean;
}

export interface DeskAsset {
  id: string;
  filename: string;
  source?: string | null;
  width: number;
  height: number;
  ownerId: string;
  version: string;
  url: string;
}

export interface DeskContext {
  brief: Brief;
  /** 本次请求解析出的方向卡（缓存或生成）。确认主视觉按这份核对模板，不再同步现算。 */
  directions: import('./visual.ts').Direction[];
  /** directions 这批内容的指纹；确认命令用它核对客户端预览的就是当前这批方向。 */
  directionsFingerprint?: string;
  state: Record<string, unknown>;
  project: ProjectRecord;
  access: DeskAccess;
  assets: DeskAsset[];
  measured?: import('./framing.ts').Frame;
  verifiedQuoteId?: string;
  sheetRows: (Pick<MaterialRow, 'id' | 'materialId' | 'quantity'> & {
    proposed?:boolean; rev?:number; sizeIndex?:number; customSize?:import('../materials.ts').MaterialSize;
  })[];
  now: number;
  asset(id: unknown, version: unknown): DeskAsset;
}

export type DeskCommands = Record<string, (ctx: DeskContext, payload: Record<string, unknown>) => void>;
