/**
 * 回放语义测试（不连数据库）：回放结果必须等于按业务语义手写的独立预期，
 * 不能用原始日志行数替代落库预期。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  replayProjects,
  replayTemplates,
  replayAssets,
  replayWorkspaces,
  replayPlanning,
  replayContext,
  replayVisual,
  readJsonlLines,
  findUnsafeMoneyValues,
  ImportDataError,
} from '../scripts/import-jsonl-replay.mjs';
import { buildSnapshot, encode, T0 } from './import-jsonl-fixture.mjs';

const snapshot = buildSnapshot();

function parse(file, content) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-replay-'));
  const path = join(dir, file);
  writeFileSync(path, content);
  try {
    return readJsonlLines(path, file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('projects：回放后存活项目与物料行符合独立预期（追加/单改/批改/删行/删除/重建）', () => {
  const parsed = parse('projects.jsonl', snapshot.files['projects.jsonl']);
  const { projects, ignored } = replayProjects(parsed);
  const ids = projects.map((p) => p.record.projectId).sort();
  assert.deepEqual(ids, [...snapshot.expected.projectIds].sort());

  const main = projects.find((p) => p.record.projectId === 'p_imp_main');
  assert.deepEqual(main.materials.map((r) => r.id).sort(), [...snapshot.expected.materialIdsByProject.p_imp_main].sort());
  const row1 = main.materials.find((r) => r.id === 'pm_imp_1');
  assert.equal(row1.quantity, snapshot.expected.mainRows.pm_imp_1.quantity);
  assert.equal(row1.status, 'done');
  assert.equal(row1.assetId, 'a_imp_poster');
  assert.deepEqual(row1.specs, snapshot.expected.mainRows.pm_imp_1.specs);
  const row2 = main.materials.find((r) => r.id === 'pm_imp_2');
  assert.deepEqual(row2.specs, snapshot.expected.mainRows.pm_imp_2.specs);
  // 项目字段 patch 生效、时间保留
  assert.equal(main.record.headcount, 97);
  assert.equal(main.record.updatedAt, T0 + 50);
  assert.equal(main.record.createdAt, T0);
  // legacy 记录 tenantId 归为 null；null 归属原样保留
  const legacy = projects.find((p) => p.record.projectId === 'p_imp_legacy');
  assert.equal(legacy.record.tenantId, null);
  assert.equal(legacy.record.userId, 'u_imp_third');
  assert.equal(legacy.record.anonKey, 'anon-legacy-1');
  // 重建后的项目以第二次 create 为准
  const reborn = projects.find((p) => p.record.projectId === 'p_imp_reborn');
  assert.equal(reborn.record.name, '重建后的项目');
  // 已删除项目的迟到补丁被记为空操作（不复活）
  assert.equal(ignored.filter((i) => i.what === 'patch_without_project').length, 1);
});

test('templates：种子/用户/删除/legacy 规范化符合预期', () => {
  const parsed = parse('templates.jsonl', snapshot.files['templates.jsonl']);
  const { templates } = replayTemplates(parsed);
  assert.deepEqual(templates.map((t) => t.id).sort(), [...snapshot.expected.templateIds].sort());
  const seed = templates.find((t) => t.id === 'seed_poster_nature');
  assert.equal(seed.origin, 'seed');
  assert.equal(seed.referenceImages.length, 1);
  assert.equal(seed.referenceImages[0].author, '原作者');
  const user = templates.find((t) => t.id === 'tpl_imp_user1');
  assert.equal(user.title, '用户自定义条幅·改');
  assert.equal(user.workspaceId, 'ws_imp_team');
  assert.equal(user.tenantId, 't_alpha');
  const legacy = templates.find((t) => t.id === 'tpl_imp_legacy');
  assert.equal(legacy.materialId, snapshot.expected.legacyTemplateMaterialId);
  assert.equal(legacy.compositionNotes, snapshot.expected.legacyTemplateCompositionNotes);
  assert.equal(legacy.schemaVersion, 1);
});

test('assets：父子文件夹排序正确，回收站/purging/彻底删除符合预期', () => {
  const parsed = parse('assets.jsonl', snapshot.files['assets.jsonl']);
  const { folders, assets } = replayAssets(parsed);
  assert.deepEqual(folders.map((f) => f.id).sort(), [...snapshot.expected.folderIds].sort());
  // 父文件夹必须排在子文件夹前面（外键插入顺序）
  assert.ok(folders.findIndex((f) => f.id === 'af_imp_root') < folders.findIndex((f) => f.id === 'af_imp_child'));
  assert.deepEqual(assets.map((a) => a.id).sort(), [...snapshot.expected.assetIds].sort());
  for (const id of snapshot.expected.trashedAssetIds) {
    const asset = assets.find((a) => a.id === id);
    assert.ok(asset.trashedAt, `${id} 应在回收站`);
  }
  assert.equal(assets.find((a) => a.id === 'a_imp_purging').purging, true);
  assert.equal(assets.find((a) => a.id === 'a_imp_beta').tenantId, 't_beta');
});

test('workspaces：成员/邀请/已接受/过期/删空间连带清除符合预期', () => {
  const parsed = parse('workspaces.jsonl', snapshot.files['workspaces.jsonl']);
  const { workspaces, members, invites } = replayWorkspaces(parsed);
  assert.deepEqual(workspaces.map((w) => w.id).sort(), [...snapshot.expected.workspaceIds].sort());
  // patch 生效
  assert.equal(workspaces.find((w) => w.id === 'ws_imp_team').name, '验收团队空间·改');
  const memberKeys = members.map((m) => [m.workspaceId, m.userId]).sort();
  assert.deepEqual(memberKeys, [...snapshot.expected.memberKeys].sort());
  const invited = members.find((m) => m.userId === 'u_imp_third' && m.workspaceId === 'ws_imp_team');
  assert.equal(invited.status, 'invited');
  assert.equal(invited.joinedAt, null);
  assert.deepEqual(invites.map((i) => i.id).sort(), [...snapshot.expected.inviteIds].sort());
  const accepted = invites.find((i) => i.id === 'wsi_imp_accepted');
  assert.equal(accepted.acceptedAt, T0 + 86_400_000);
  assert.equal(accepted.acceptedBy, 'u_imp_member');
  const expired = invites.find((i) => i.id === 'wsi_imp_expired');
  assert.equal(expired.acceptedAt, null);
  assert.ok(expired.expiresAt < T0);
  // 被删空间的成员与邀请连带消失
  assert.ok(!members.some((m) => m.workspaceId === 'ws_imp_dead'));
  assert.ok(!invites.some((i) => i.workspaceId === 'ws_imp_dead'));
});

test('planning：多版本历史与删除重建符合预期', () => {
  const parsed = parse('planning.jsonl', snapshot.files['planning.jsonl']);
  const { plannings } = replayPlanning(parsed);
  const byProject = new Map(plannings.map((p) => [p.projectId, p]));
  assert.equal(byProject.size, 2);
  assert.equal(byProject.get('p_imp_main').doc.revision, snapshot.expected.planningCurrent.p_imp_main);
  assert.equal(byProject.get('p_imp_main').history.length, snapshot.expected.planningHistoryCounts.p_imp_main);
  assert.deepEqual(byProject.get('p_imp_main').history.map((h) => h.revision), [1, 2, 3]);
  // 删除后重建：只有重建后的两版
  const reborn = byProject.get('p_imp_reborn');
  assert.equal(reborn.history.length, 2);
  assert.equal(reborn.doc.note, '重建');
  assert.equal(reborn.history[0].doc.note, '重建');
  // 彻底删除不留存
  assert.ok(!byProject.has('p_imp_deleted'));
});

test('context：相同 id 不同 scope 独立存活，rev/at 按原行保留', () => {
  const parsed = parse('context.jsonl', snapshot.files['context.jsonl']);
  const { rows } = replayContext(parsed);
  const keys = rows.map((r) => [r.scope, r.kind, r.id]).sort();
  assert.deepEqual(keys, [...snapshot.expected.contextKeys].sort());
  const alpha = rows.find((r) => r.scope === 'tenant:t_alpha' && r.kind === 'supplier');
  assert.equal(alpha.rev, 2);
  assert.equal(alpha.record.revision, 2);
  const beta = rows.find((r) => r.scope === 'tenant:t_beta' && r.kind === 'supplier');
  assert.equal(beta.rev, 1);
  assert.equal(beta.record.name, '乙租户同名供应商');
  const quote = rows.find((r) => r.kind === 'quote');
  assert.equal(quote.rev, 2);
  assert.equal(quote.record.revisions.length, 6);
});

test('visual：增量/清空/hero-only/删除符合预期', () => {
  const parsed = parse('visual.jsonl', snapshot.files['visual.jsonl']);
  const { visuals } = replayVisual(parsed);
  assert.deepEqual(visuals.map((v) => v.projectId).sort(), [...snapshot.expected.visualProjectIds].sort());
  const main = visuals.find((v) => v.projectId === 'p_imp_main');
  assert.equal(main.spec.revision, 2);
  // hero 清空后又设置：最终是后设的那张
  assert.equal(main.hero.assetId, 'a_imp_poster');
  assert.equal(main.hero.url, '/api/files/y');
  const beta = visuals.find((v) => v.projectId === 'p_imp_beta');
  assert.equal(beta.spec, null);
  assert.ok(beta.hero);
});

test('无法解析的操作与坏行：零容忍抛错', () => {
  // 未知操作 kind
  const badOp = parse('context.jsonl', encode([{ op: 'upsert', scope: 'local', kind: 'profile', id: 'x', record: {} }]));
  assert.throws(() => replayContext(badOp), (err) => err instanceof ImportDataError && err.category === 'unparseable_op');
  // 缺 record 的 put
  const noRecord = parse('templates.jsonl', encode([{ kind: 'put', id: 'tpl_x', at: 1 }]));
  assert.throws(() => replayTemplates(noRecord), (err) => err instanceof ImportDataError && err.category === 'invalid_record');
  // 坏行（截断）
  const torn = parse('projects.jsonl', '{"kind":"create","projectId":"p_x","record":{"projectId":"p_x","name":"ok","createdAt":1,"updatedAt":1}}\n{"kind":"patch","project');
  assert.equal(torn.parseErrors.length, 1);
  assert.equal(torn.parseErrors[0].line, 2);
  // assets 行形状不合法
  const badAssetLine = parse('assets.jsonl', encode([{ asset: { id: 'a1' }, folder: { id: 'f1' } }]));
  assert.throws(() => replayAssets(badAssetLine), (err) => err instanceof ImportDataError && err.category === 'unparseable_op');
});

test('金额扫描：浮点与不安全的整数被发现，安全值放行', () => {
  assert.deepEqual(findUnsafeMoneyValues({ a: { amountMinor: 33 }, b: [{ quantityMilli: 2500 }] }), []);
  assert.deepEqual(findUnsafeMoneyValues({ amountMinor: 999999999999, budgetPerHead: 0, unitPriceMinor: null }), []);
  const bad = findUnsafeMoneyValues({ revisions: [{ amountMinor: 33.5 }], x: { quantityMilli: 9007199254740993 } });
  assert.equal(bad.length, 2);
  assert.ok(bad.some((p) => p.includes('amountMinor')));
  assert.ok(bad.some((p) => p.includes('quantityMilli')));
  // null / free / zero_unverified 状态不受影响（null 不是 number）
  assert.deepEqual(findUnsafeMoneyValues({ amountMinor: null, priceState: 'pending_inquiry' }), []);
});

test('空行只计数：尾部换行不算异常', () => {
  const parsed = parse('templates.jsonl', encode([{ kind: 'delete', id: 'tpl_x', at: 1 }]));
  assert.equal(parsed.blankLines, 1);
  assert.equal(parsed.parseErrors.length, 0);
});
