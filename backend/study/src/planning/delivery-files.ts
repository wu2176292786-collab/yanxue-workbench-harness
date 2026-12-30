/**
 * 交付文件生成记录（M1 骨架）。
 *
 * 记录字段：项目、模板编码、模板版本、数据版本、格式、生成人、文件地址/摘要、校验状态。
 * 持久化（JSONL / PG 表）随 M5 落地；本迭代为进程内存储 + 接口留缝，与 M0 审计/任务骨架同口径。
 */
import { createHash } from 'node:crypto';
import { newId, type Actor } from './model.ts';

export type DeliveryFileFormat = 'docx' | 'zip';

export interface DeliveryFileRecordInput {
  projectId: string;
  tenantId: string | null;
  templateCode: string;
  templateVersion: number | null;
  dataRevision: number;
  format: DeliveryFileFormat;
  actor: Actor;
  /** 文件名 / ZIP 内条目名（文件二进制不落业务存储，这里只留引用）。 */
  fileRef: string;
  /** 文件内容 sha256 摘要（hex）；骨架阶段可算，便于后续核对文件是否被改动。 */
  digest: string | null;
  /** 本次生成仍缺失的字段标签（占位符对应内容）。 */
  placeholders: string[];
  /** 校验状态：valid = 已生成并计算内容摘要；placeholder = 文件可生成但仍含待补充占位。 */
  checkStatus: 'valid' | 'placeholder';
  exported: boolean;
  note?: string | null;
}

export interface DeliveryFileRecord extends DeliveryFileRecordInput {
  id: string;
  at: number;
}

export function digestOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export interface DeliveryFileStore {
  record(input: DeliveryFileRecordInput, now: number): DeliveryFileRecord;
  list(projectId: string): DeliveryFileRecord[];
}

export function createDeliveryFileStore(): DeliveryFileStore {
  const records: DeliveryFileRecord[] = [];
  return {
    record(input, now) {
      if (!input.projectId) throw new Error('delivery-files: projectId 必填');
      if (!Number.isSafeInteger(input.dataRevision)) throw new Error('delivery-files: dataRevision 必须是整数');
      const record: DeliveryFileRecord = {
        id: newId('df'),
        projectId: input.projectId,
        tenantId: input.tenantId ?? null,
        templateCode: input.templateCode,
        templateVersion: input.templateVersion,
        dataRevision: input.dataRevision,
        format: input.format,
        actor: input.actor,
        fileRef: input.fileRef,
        digest: input.digest,
        placeholders: [...input.placeholders],
        checkStatus: input.checkStatus,
        exported: input.exported,
        note: input.note ?? null,
        at: now,
      };
      records.push(record);
      return record;
    },
    list(projectId) {
      return records.filter((r) => r.projectId === projectId).sort((a, b) => b.at - a.at);
    },
  };
}
