import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edits, clientEvent } from '../src/planning/metrics.ts';

test('agent content lineage survives confirmation, counts an edit only once and excludes metadata', () => {
  const empty = { requirements: {}, itinerary: [], budgetItems: [], resources: [], proposal: {} };
  const draft = { ...empty, requirements: { teachers: { value: 6, status: 'pending' } }, proposal: { m03: { content: 'A' } } };
  assert.deepEqual(edits(empty, draft, 'agent'), { written: 2, revised: 0 });
  const confirmed = structuredClone(draft);
  confirmed.requirements.teachers.status = 'confirmed';
  confirmed.proposal.m03.stale = true;
  assert.equal(edits(draft, confirmed, 'user').revised, 0);
  const changed = structuredClone(confirmed);
  changed.requirements.teachers.value = 7;
  delete changed.proposal.m03;
  assert.equal(edits(confirmed, changed, 'user').revised, 2);
  assert.equal(edits(changed, empty, 'user').revised, 0);
});
test('client telemetry only accepts known metadata', () => {
  assert.equal(clientEvent({ stage: 'private', event: 'stage' }), null);
  assert.deepEqual(clientEvent({ event: 'confirm', stage: 'proposal', ms: 15.5, note: 'private' }),
    { event: 'confirm', stage: 'proposal', ms: 16 });
});
