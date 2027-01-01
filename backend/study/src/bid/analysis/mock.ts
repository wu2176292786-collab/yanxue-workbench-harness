/**
 * Deterministic Mock outputs for the 18 bid analysis items (clean-room).
 * Produces schema-shaped sample JSON so that Mock runs exercise the same
 * normalization path as live runs, with zero external requests.
 */
import { BID_ITEM_BY_ID, type FieldSpec, type Schema } from './tasks.ts';

function sampleValue(spec: FieldSpec, key: string, label: string): unknown {
  const type = typeof spec === 'string' ? spec : spec.type;
  if (type === 'string') return `（Mock）${label}·${key}`;
  if (type === 'number') return 1;
  if (type === 'boolean') return true;
  // array
  const of = typeof spec === 'object' && spec.type === 'array' ? spec.of : 'string';
  if (of === 'string') return [`（Mock）${label}·${key} 要点一`, `（Mock）${label}·${key} 要点二`];
  return [sampleObject(of, `${label}·${key}`)];
}

function sampleObject(schema: Schema, label: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(schema)) out[key] = sampleValue(spec, key, label);
  return out;
}

/** Deterministic JSON result for one item id. Throws on unknown id. */
export function mockItemResult(itemId: string): Record<string, unknown> {
  const def = BID_ITEM_BY_ID.get(itemId);
  if (!def) throw new Error(`未知解析项：${itemId}`);
  return sampleObject(def.schema, def.label);
}

/** Extract the item id from a prompt whose first line is `任务标识：<itemId>`. */
export function parseMockItemId(system: string): string | null {
  const firstLine = system.split('\n', 1)[0] ?? '';
  const m = /^任务标识[：:]\s*(\S+)\s*$/.exec(firstLine.trim());
  return m?.[1] ?? null;
}
