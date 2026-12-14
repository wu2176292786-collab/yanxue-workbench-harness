import { isDeepStrictEqual } from 'node:util';
import type { PlanningDoc } from '../model.ts';
import { checkStudentA5Draft } from './source.ts';

export interface StudentA5Summary {
  draftRevision: number;
  stationCount: number;
  stale: boolean;
  contentReady: boolean;
}

/** The caller has loaded an authorized project. Never return the review, draft,
 * hidden facts, image handles or download links on a general/agent endpoint. */
export function studentA5Summary(doc: PlanningDoc, project: { projectId: string; tenantId: string | null }, pilot?: string): StudentA5Summary | undefined {
  const state = doc.studentA5;
  if (!state || !pilot || project.tenantId !== pilot || doc.tenantId !== pilot ||
      project.projectId !== doc.projectId || state.review?.tenantId !== pilot ||
      state.review.projectId !== project.projectId || state.draft?.projectId !== project.projectId) return;
  const { draft, review } = state;
  if (!Number.isSafeInteger(draft.draftRevision) || draft.draftRevision < 1 ||
      !Array.isArray(draft.stations) || draft.stations.length > 5) return;
  const summary = { draftRevision: draft.draftRevision, stationCount: draft.stations.length };
  if (review.planningRevision === doc.revision && draft.sourceRevision === doc.revision) {
    try {
      const assessment = checkStudentA5Draft(doc, review, draft);
      return { ...summary, stale: false, contentReady: assessment.ready };
    } catch {
      // A malformed or newly private draft must not make the project unreadable.
    }
  }
  return { ...summary, stale: true, contentReady: false };
}

// The global revision is a write lock, not itself a change to the student's
// curriculum. Include the underlying itinerary even when a schedule label
// masks a title, and include the proposal used to choose tasks and safety text.
function basis(doc: PlanningDoc) {
  const fields = ['theme', 'grade', 'schoolStage', 'startDate', 'endDate', 'departure', 'destination', 'specialCare'];
  return [
    doc.tenantId, doc.projectId, fields.map(key => doc.requirements[key]),
    doc.itinerary, doc.proposal, doc.confirmations.curriculum, doc.confirmations.proposal,
  ];
}

/** Only inside the same CAS as a non-A5 edit. Never refresh a stale review
 * on read, on a revision gap, after changing source facts or across projects. */
export function carryStudentA5Review(before: PlanningDoc, next: PlanningDoc) {
  const previous = before.studentA5;
  if (!previous || next.revision !== before.revision + 1 ||
      previous.review?.planningRevision !== before.revision || previous.draft?.sourceRevision !== before.revision ||
      !isDeepStrictEqual(previous, next.studentA5) || !isDeepStrictEqual(basis(before), basis(next))) return;
  const review = { ...previous.review, planningRevision: next.revision };
  const draft = { ...previous.draft, sourceRevision: next.revision };
  try {
    // Re-run privacy checks against the *new* suppliers, contact and budget.
    const assessment = checkStudentA5Draft(next, review, draft);
    if (assessment.issues.some(i => ['source_mismatch', 'source_changed', 'unknown_station'].includes(i.code))) return;
  } catch { return; }
  next.studentA5 = { review, draft, reviewedRevision: previous.reviewedRevision ?? before.revision };
}
