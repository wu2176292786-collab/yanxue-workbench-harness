import { HttpError } from '../../errors.ts';
import type { Actor, PlanningDoc } from '../model.ts';
import type { PlanningStore } from '../store.ts';
import { changedPages, draftFromSelection, DraftError, saveDraft, type StudentBookDraft, type StudentSelection } from './content.mjs';
import { checkStudentA5Draft, studentA5Source, type StudentA5Review } from './source.ts';

export interface StudentA5State {
  review: StudentA5Review;
  draft: StudentBookDraft;
  /** Stable origin for already rendered files after unrelated planning edits. */
  reviewedRevision?: number;
}

/** Persist one complete authoring change through the existing atomic write.
 * Caller must already have authenticated the operator and loaded a scoped project;
 * do not pass the browser's body as operator, project, tenant, or review identity. */
export async function writeStudentA5Selection(input: {
  store: Pick<PlanningStore, 'save'>;
  doc: PlanningDoc;
  actor: Actor;
  review: StudentA5Review;
  expectedPlanningRevision: number;
  expectedDraftRevision: number;
  selection: StudentSelection;
  now: number;
}) {
  const { doc, review, actor, expectedPlanningRevision, expectedDraftRevision } = input;
  if (actor !== 'user')
    throw new HttpError(403, 'student_a5_operator_only', '请由运营人员核对后保存手册版式和题目');
  const conflict = () => new HttpError(409, 'student_a5_revision', '项目或手册已有更新，请重新读取再保存');
  if (expectedPlanningRevision !== doc.revision || doc.revision >= Number.MAX_SAFE_INTEGER) throw conflict();
  const previous = doc.studentA5?.draft ?? null;
  if (expectedDraftRevision !== (previous?.draftRevision ?? 0)) throw conflict();
  const source = studentA5Source(doc, review);
  try {
    const draft = draftFromSelection({ source, expectedSourceRevision: expectedPlanningRevision, expectedRevision: expectedDraftRevision, selection: input.selection });
    const saved = saveDraft({ source, previous, expectedRevision: expectedDraftRevision, actor, draft });
    const assessment = checkStudentA5Draft(doc, review, saved);
    const pages = changedPages(previous, saved);
    if (saved.draftRevision === expectedDraftRevision && JSON.stringify(review) === JSON.stringify(doc.studentA5?.review))
      return { state: doc.studentA5!, assessment, pages, planningRevision: doc.revision };
    const revision = doc.revision + 1;
    const state = { review: { ...structuredClone(review), planningRevision: revision }, draft: { ...saved, sourceRevision: revision } };
    const next = { ...doc, revision, studentA5: state, updatedBy: actor, updatedAt: input.now };
    if (!(await input.store.save(next, expectedPlanningRevision))) throw conflict();
    return { state, assessment, pages, planningRevision: revision };
  } catch (error) {
    if (error instanceof DraftError) throw new HttpError(error.status, error.code, error.message);
    throw error;
  }
}
