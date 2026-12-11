/**
 * 生图模型能力表（比例 ↔ 像素 ↔ 哪些模型真的接受）的读取与求交集。
 *
 * 数据只有一份：`src/image-model-capabilities.json`。实例入口
 * （deploy/images/harness/entrypoint.mjs）读的是同一个文件，物料模式经
 * `GET /api/image-capabilities` 读的也是它——不要再在任何地方另抄一份比例表。
 *
 * 背景（2026-12-11）：模板链路曾经把比例写死成 1:1 / 3:2 / 2:3（当时生图通道
 * 确实只有这三个尺寸），工作台后来扩到 12 个比例，两边脱节：用户选 21:9、模板
 * 要 4:3，最后都被悄悄改成 3:2。现在两边都从这张表算。
 */
import { readFileSync } from 'node:fs';

export interface CapabilityAspect {
  label: string;
  size: string;
}

export type ModelStatus = 'ok' | 'degraded' | 'unknown';
/** 图生图（/v1/images/edits）能不能用：yes=已配置且用过；no=确认不行；unverified=没验证过。 */
export type EditSupport = 'yes' | 'no' | 'unverified';

export interface ModelCapability {
  status: ModelStatus;
  /** 不会被上游因尺寸/比例明确拒绝（400）的比例。 */
  accepts: string[];
  /** 会被上游 400 拒绝的比例 → 给人看的原因。 */
  rejects: Record<string, string>;
  /** 不报错但出图比例不对的比例 → 给人看的原因。 */
  distorts: Record<string, string>;
  edit: EditSupport;
  evidence: string;
}

export interface ImageCapabilities {
  version: number;
  updatedAt: string;
  about: string;
  aspects: CapabilityAspect[];
  models: Record<string, ModelCapability>;
  unknownModel: { accepts: string[]; why: string };
}

export interface ChannelAspect extends CapabilityAspect {
  ratio: number;
}

/** 12 个比例里最保守的三个：dsh-image-gen 的 LEGACY_OPENAI_TABLE。 */
const LEGACY_LABELS = ['1:1', '3:2', '2:3'] as const;

function assertCapabilities(value: unknown): asserts value is ImageCapabilities {
  const caps = value as Partial<ImageCapabilities> | null;
  if (!caps || typeof caps !== 'object') throw new Error('生图能力表不是对象');
  if (!Array.isArray(caps.aspects) || caps.aspects.length === 0) throw new Error('生图能力表缺少 aspects');
  for (const aspect of caps.aspects) {
    if (!aspect || typeof aspect.label !== 'string' || typeof aspect.size !== 'string') {
      throw new Error('生图能力表的 aspects 条目格式不对');
    }
  }
  if (!caps.models || typeof caps.models !== 'object') throw new Error('生图能力表缺少 models');
  for (const [id, model] of Object.entries(caps.models)) {
    if (!model || !Array.isArray(model.accepts)) throw new Error(`生图能力表的模型 ${id} 缺少 accepts`);
  }
  if (!caps.unknownModel || !Array.isArray(caps.unknownModel.accepts)) {
    throw new Error('生图能力表缺少 unknownModel.accepts');
  }
}

/**
 * 能力表文件的位置。源码运行时（tsx）与 `node dist/index.js` 两种布局都试：
 * tsc 不会把 JSON 拷进 dist，所以 dist 下回落到 src 里的那一份——仍然是同一份
 * 文件，不存在第二份数据。
 */
function capabilityCandidates(): URL[] {
  return [
    new URL('../image-model-capabilities.json', import.meta.url),
    new URL('../../src/image-model-capabilities.json', import.meta.url),
  ];
}

export function loadImageCapabilities(file?: string | URL): ImageCapabilities {
  const candidates = file === undefined ? capabilityCandidates() : [file instanceof URL ? file : new URL(`file:${file}`)];
  let lastError: unknown = null;
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(candidate, 'utf8'));
      assertCapabilities(parsed);
      return parsed;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`读不到生图能力表（${candidates.map(String).join(' / ')}）：${String((lastError as Error)?.message ?? lastError)}`);
}

/** 「7:5」→ 1.4；解析不了返回 null。 */
export function ratioOf(label: string): number | null {
  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(label);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!(width > 0) || !(height > 0)) return null;
  return width / height;
}

/** 某个模型接受的比例；表里没有的模型只给三个通用尺寸。 */
export function acceptsOf(caps: ImageCapabilities, modelId: string): string[] {
  return caps.models[modelId]?.accepts ?? caps.unknownModel.accepts;
}

/**
 * 通道能诚实提供的比例：所列模型都接受的比例（按主表顺序）。
 * 不传模型时取表里所有已知模型的交集——模板中心不知道实例装了哪些模型，
 * 只能给「任何已知模型都不会拒绝」的那一组。
 */
function intersect(left: Set<string>, right: Set<string>): Set<string> {
  return new Set([...left].filter((label) => right.has(label)));
}

export function channelAspects(caps: ImageCapabilities, modelIds?: readonly string[]): ChannelAspect[] {
  const ids = modelIds && modelIds.length > 0 ? modelIds : Object.keys(caps.models);
  let allowed: Set<string> | null = null;
  for (const id of ids) {
    const accepts = new Set(acceptsOf(caps, id));
    allowed = allowed === null ? accepts : intersect(allowed, accepts);
  }
  const keep: Set<string> = allowed ?? new Set<string>(LEGACY_LABELS);
  return caps.aspects
    .filter((aspect) => keep.has(aspect.label))
    .map((aspect) => ({ ...aspect, ratio: ratioOf(aspect.label) ?? 1 }));
}

/** 某个模型会拒绝或会改比例的比例及原因，供界面提示用。 */
export function caveatsFor(caps: ImageCapabilities, modelId: string): { label: string; kind: 'rejects' | 'distorts'; reason: string }[] {
  const model = caps.models[modelId];
  if (!model) return [];
  return [
    ...Object.entries(model.rejects).map(([label, reason]) => ({ label, kind: 'rejects' as const, reason })),
    ...Object.entries(model.distorts).map(([label, reason]) => ({ label, kind: 'distorts' as const, reason })),
  ];
}
