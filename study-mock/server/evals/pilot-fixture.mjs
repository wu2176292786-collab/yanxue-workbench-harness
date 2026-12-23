/** 仅供合成样本使用。通过与生产相同的策略、企业与个人同意流程开通，不能绕过队列授权检查。 */
import { manageLearning } from '../src/learning/admin-routes.ts';
import { authorize } from '../src/learning/consent.ts';
import { withMember } from '../src/learning/identity.ts';
import { resolvePolicy } from '../src/learning/policy.ts';
export async function enrollFixture(ctx, deps, mode = 'auto') {
  const user = { ...ctx, principal: ctx.scope, actor: 'user', origin: 'user' };
  const current = await resolvePolicy(user, deps);
  // 是否入校与后台复盘开关无关：开关只控制后台任务，企业授权与手动学习不依赖它。
  if (!current.policy && current.settings.enabled) {
    await manageLearning(ctx.store, deps, {
      actor: 'fixture',
      action: 'policy',
      tenantId: ctx.scope.slice(7),
      maxMode: mode,
      reason: '合成评测样本',
      requestId: 'fixture-enroll',
      expectedRevision: 0,
    });
    for (const scope of ['org', 'personal'])
      await withMember(ctx.store, ctx.scope, async () => {
        const a = await resolvePolicy(user, deps);
        if ((scope === 'org' ? a.view.orgMode : a.view.memberMode) === mode) return;
        await authorize(user, a, {
          scope,
          mode,
          policyRevision: a.view.policyRevision,
          reviewToken: a.view.reviewToken,
          requestId: 'fixture-' + scope,
        });
      });
  }
  const { view } = await resolvePolicy(user, deps);
  return { settingsEpoch: view.epoch, reviewToken: view.reviewToken };
}
