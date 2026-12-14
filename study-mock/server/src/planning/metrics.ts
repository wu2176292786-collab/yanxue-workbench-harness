import type { Actor, PlanningDoc } from './model.ts';
import { STAGES } from './model.ts';

function items(doc: PlanningDoc) {
  const map = new Map<string, unknown>();
  for (const [key, field] of Object.entries(doc.requirements)) map.set('field.' + key, field.value);
  for (const row of doc.itinerary) map.set('trip.' + row.itemId, row);
  for (const row of doc.resources) map.set('resource.' + row.resourceId, row);
  for (const row of doc.budgetItems) map.set('cost.' + row.itemId, row);
  for (const [key, section] of Object.entries(doc.proposal)) map.set('section.' + key, section.content);
  for (const [audience, book] of Object.entries(doc.handbooks ?? {})) {
    for (const [key, chapter] of Object.entries(book.chapters)) map.set(audience + '.' + key, chapter.content);
  }
  return map;
}

// Keep lineage inside the project only. No keys, bodies or fingerprints are logged.
export function edits(before: PlanningDoc, after: PlanningDoc, actor: Actor) {
  const pending = new Set(before.agentItems ?? []);
  const prev = items(before);
  const next = items(after);
  let written = 0, revised = 0;
  for (const key of new Set([...prev.keys(), ...next.keys()])) {
    if (JSON.stringify(prev.get(key)) === JSON.stringify(next.get(key))) continue;
    if (pending.delete(key) && actor === 'user') revised++;
    if (actor === 'agent' && next.get(key) != null) {
      pending.add(key);
      written++;
    }
  }
  after.agentItems = [...pending];
  return { written, revised };
}

export function clientEvent(body: Record<string, unknown>) {
  const { event, stage, ms } = body;
  if (typeof stage !== 'string' || !STAGES.some(s => s === stage)) return null;
  if (event === 'confirm' && typeof ms === 'number' && Number.isFinite(ms) && ms >= 0)
    return { event, stage, ms: Math.min(86400000, Math.round(ms)) };
  if (event === 'stage' || event === 'draft' || event === 'sent' || event === 'discarded' || event === 'unknown')
    return { event, stage };
  return null;
}

export function metric(data: object) {
  if (process.env.YX_PLANNING_METRICS === '1') console.info(JSON.stringify({ kind: 'planning', at: Date.now(), ...data }));
}
