import { createHash } from 'node:crypto';
import { HttpError } from '../../errors.ts';
import type { PlanningDoc } from '../../planning/model.ts';
import type { StudentBookDraft } from '../../planning/student-a5/content.mjs';
import { checkStudentA5Draft, type StudentA5Review } from '../../planning/student-a5/source.ts';

const STYLE = '民用研学手册内页，无字科普绘本扁平插画，清楚的轮廓，适合 A5 印刷，低饱和自然配色，背景干净。禁止文字、数字、符号标注、标志、水印和二维码。不画题目、标准答案或实验结果，不重画纸张页面。';
export interface IllustrationPlan {
  slot: string;
  page: number;
  aspect: '2:3' | '3:2';
  prompt: string;
  /** Candidate compatibility only. Not a wallet key or a generation receipt. */
  visualBasis: string;
}

/** Takes a persisted draft only. Existing wallet and gateway own execution,
 * idempotency and receipt reconciliation. This pure function never calls them. */
export function planStudentA5Illustrations(input: {
  doc: PlanningDoc;
  review: StudentA5Review | null;
  draft: StudentBookDraft;
  expectedSourceRevision: number;
  expectedDraftRevision: number;
  slots: unknown;
}): IllustrationPlan[] {
  const { doc, review, draft, expectedSourceRevision, expectedDraftRevision, slots } = input;
  if (expectedSourceRevision !== doc.revision || expectedDraftRevision !== draft.draftRevision)
    throw new HttpError(409, 'student_a5_revision', '手册已更新，请刷新校样后再生成插画');
  const assessment = checkStudentA5Draft(doc, review, draft);
  if (!assessment.ready)
    throw new HttpError(409, 'student_a5_not_ready', assessment.issues[0]?.message ?? '请先完成手册内容核对');
  if (!Array.isArray(slots) || !slots.length || slots.length > 6 || new Set(slots).size !== slots.length)
    throw new HttpError(422, 'student_a5_slots', '请选择一至六个互不重复的插画位置');
  return slots.map(slot => {
    if (typeof slot !== 'string') throw new HttpError(422, 'student_a5_slot', '请选择手册中的插画位置');
    const index = draft.stations.findIndex(s => s.id === slot);
    const station = index >= 0 ? draft.stations[index] : undefined;
    if (slot !== 'cover' && !station) throw new HttpError(422, 'student_a5_slot', '请选择手册中的插画位置');
    const aspect = slot === 'cover' ? '2:3' : '3:2';
    const page = slot === 'cover' ? 1 : 6 + index * 2;
    const cover = '画一幅以项目主题为风格参考的封面主景，只画场景，不要画标题；上部留出浅色空区。主题：';
    const brief = station?.illustrationBrief?.trim();
    if (station && !brief) throw new HttpError(422, 'student_a5_brief_required', '请先为该站填写无字插画说明，或选择保留无图');
    const prompt = STYLE + (station ? ' 插画对象和构图：' + brief : ' ' + cover + draft.title);
    // Tied to the task meaning, not only the art brief. Changing another station
    // is not a reason to discard an already reviewed asset.
    const visualBasis = createHash('sha256').update(JSON.stringify({
      template: 'student-a5-v1', slot, aspect, prompt, grade: draft.grade, station: station ?? null,
    })).digest('hex');
    return { slot, page, aspect, prompt, visualBasis };
  });
}
