import type { MaterialRow, ProjectStore } from '../projects/store.ts';
import { HttpError } from '../errors.ts';
import { studioSpecOf, backgroundOf, contentKey, type StudioRowSpec } from './sheet.ts';
import type { VisualDoc } from '../visual/model.ts';

type Run = NonNullable<StudioRowSpec['run']>;
type Background = NonNullable<Run['background']>;
const conflict = () => new HttpError(409, 'background_conflict', '后台批次或派单状态已变化，请刷新清单');
function group(rows: MaterialRow[], id: string) {
  return rows
    .flatMap((row) => {
      const spec = studioSpecOf(row)?.spec;
      const run = spec?.run;
      const bg = backgroundOf(run);
      return spec && run?.id === id && bg ? [{ row, spec, run, bg }] : [];
    })
    .sort((a, b) => a.bg.order - b.bg.order);
}

// Only expose the first outstanding row. An in-flight predecessor blocks the run even across restarts.
export function pendingJobs(projectId: string, rows: MaterialRow[]) {
  const ids = new Set(
    rows
      .map((r) => studioSpecOf(r)?.spec.run)
      .filter((r) => r?.background?.state === 'queued')
      .map((r) => r!.id)
  );
  return [...ids].flatMap((runId) => {
    const members = group(rows, runId);
    const first = members.find((m) => m.bg.state === 'queued');
    if (!first || members.some((m) => m.bg.state === 'running')) return [];
    return [
      {
        projectId,
        runId,
        rowId: first.row.id,
        approvedAt: first.run.approvedAt,
        price: first.bg.price,
        model: first.run.inputs?.model,
      },
    ];
  });
}

export function verifyBackground(
  rows: MaterialRow[],
  rowId: string,
  run: Run,
  doc: VisualDoc | null,
  body: Record<string, unknown>
) {
  const bg = run.background;
  if (!bg || body.runId !== run.id || bg.state !== 'queued') throw conflict();
  if (body.unitPrice !== bg.price) throw new HttpError(409, 'price_changed', '积分单价有变化，请重新批准');
  const members = group(rows, run.id);
  if (
    members.length !== bg.count ||
    members.find((m) => m.bg.state === 'queued')?.row.id !== rowId ||
    members.some(
      (m) =>
        !['queued', 'candidate'].includes(m.bg.state) ||
        contentKey(m.spec) !== m.run.approvedKey ||
        (m.bg.state === 'queued' && (!m.spec.confirmed || m.row.assetId || m.run.claimedAt !== null))
    ) ||
    !visualMatches(run, doc)
  )
    throw new HttpError(409, 'approval_outdated', '本批内容、进度或主视觉已变化，请核对后重新批准');
}

export function visualMatches(run: Run, doc: VisualDoc | null) {
  return (
    (doc?.spec?.revision ?? null) === run.inputs?.visualSpecRevision &&
    (!run.inputs?.useHero ||
      (run.inputs.heroAssetId === doc?.hero?.assetId && doc?.hero?.setAt === run.background?.heroSetAt))
  );
}

const reasons: Record<string, string> = {
  price: '单价变化或暂时无法核价，已停止本批',
  outdated: '清单、主视觉或批准信息变化，已停止本批',
  preflight: '工具、参数或参考图预检未通过，已停止本批',
  unknown: '已派发但结果未知，请核对素材中心和积分记录',
  save: '已生成，保存或合成未完成，请核对素材中心',
  credits_insufficient: '积分余额不足，请核对扣费记录',
  budget_exhausted: '达到成本上限，请核对扣费记录',
};

// The worker may report a pre-claim failure only while this row is still queued.
// A losing claimant can never overwrite the winner's result or stop its siblings.
export async function finishBackground(
  store: ProjectStore,
  projectId: string,
  rows: MaterialRow[],
  rowId: string,
  body: Record<string, unknown>,
  doc: VisualDoc | null,
  asset: (id: string, raw: boolean) => Promise<string>
) {
  if (typeof body.runId !== 'string') throw conflict();
  const members = group(rows, body.runId);
  const current = members.find((m) => m.row.id === rowId);
  if (!current) throw conflict();
  const { run, spec, bg } = current;
  const claimed = run.claimedAt !== null;
  if (
    claimed
      ? bg.state !== 'running' || !run.generationKey || body.generationKey !== run.generationKey
      : bg.state !== 'queued' || body.generationKey !== undefined
  )
    throw conflict();
  let result: Background;
  const rawUrl = claimed && typeof body.rawAssetId === 'string' ? await asset(body.rawAssetId, true) : undefined;
  if (body.state === 'candidate') {
    if (
      !claimed ||
      !rawUrl ||
      typeof body.candidateAssetId !== 'string' ||
      spec.rev !== body.revision ||
      current.row.assetId ||
      contentKey(spec) !== run.approvedKey ||
      !visualMatches(run, doc)
    )
      throw conflict();
    await asset(body.candidateAssetId, false);
    result = { ...bg, state: 'candidate', rawUrl, candidateAssetId: body.candidateAssetId };
  } else {
    const code = String(body.reason);
    if (
      !(
        claimed
          ? ['unknown', 'save', 'credits_insufficient', 'budget_exhausted']
          : ['price', 'outdated', 'preflight']
      ).includes(code)
    )
      throw conflict();
    result = {
      ...bg,
      state: claimed && (code === 'unknown' || code === 'save') ? 'unknown' : 'failed',
      reason: reasons[code],
      ...(rawUrl ? { rawUrl } : {}),
    };
  }
  const patches = members.flatMap((m) => {
    if (m !== current && (result.state === 'candidate' || m.bg.state !== 'queued')) return [];
    const background =
      m === current ? result : { ...m.bg, state: 'stopped', reason: '本批已停止，未发起此行。请核对后重新批准' };
    return [
      {
        rowId: m.row.id,
        expectedRow: m.row,
        patch: {
          specs: { ...m.row.specs, studio: { ...m.spec, rev: m.spec.rev + 1, run: { ...m.run, background } } },
        },
      },
    ];
  });
  await store.patchMaterials(projectId, patches);
  return { state: result.state };
}
