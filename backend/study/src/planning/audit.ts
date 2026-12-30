/**
 * 外发文件生成审计日志（M0 骨架）。
 *
 * 记录字段：生成人、项目、租户、成果类型、依据的数据版本、模板版本、时间、是否导出。
 * 持久化方式（JSONL / PG 表）随后续迭代落地；本迭代先用进程内存储 + 接口留缝，
 * 由 Feature Flag `exportAudit` 控制是否记录。
 */
import { newId, type Actor, type ArtifactType } from './model.ts';

export interface AuditRecordInput {
  projectId: string;
  tenantId: string | null;
  actor: Actor;
  artifactType: ArtifactType | string;
  /** 生成时依据的策划数据版本。 */
  dataRevision: number;
  /** 模板版本；未绑定模板时为 null。 */
  templateVersion: number | null;
  /** 是否已经实际导出（下载/交付）。 */
  exported: boolean;
  note?: string | null;
}

export interface AuditRecord extends AuditRecordInput {
  id: string;
  at: number;
}

export interface AuditStore {
  record(input: AuditRecordInput, now: number): AuditRecord;
  list(): AuditRecord[];
  byProject(projectId: string): AuditRecord[];
}

/** 组装一条审计记录；不做权限判断，调用方先完成鉴权。 */
export function buildAuditRecord(input: AuditRecordInput, now: number): AuditRecord {
  if (!input.projectId) throw new Error('audit: projectId 必填');
  if (!Number.isSafeInteger(input.dataRevision)) throw new Error('audit: dataRevision 必须是整数');
  return {
    id: newId('audit'),
    projectId: input.projectId,
    tenantId: input.tenantId ?? null,
    actor: input.actor,
    artifactType: input.artifactType,
    dataRevision: input.dataRevision,
    templateVersion: input.templateVersion ?? null,
    exported: input.exported,
    note: input.note ?? null,
    at: now,
  };
}

export class InMemoryAuditStore implements AuditStore {
  private readonly records: AuditRecord[] = [];

  record(input: AuditRecordInput, now: number): AuditRecord {
    const record = buildAuditRecord(input, now);
    this.records.push(record);
    return record;
  }

  list(): AuditRecord[] {
    return [...this.records];
  }

  byProject(projectId: string): AuditRecord[] {
    return this.records.filter((r) => r.projectId === projectId);
  }
}
