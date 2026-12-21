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
  ImportDataError,
} from '../scripts/import-jsonl-replay.mjs';
import { buildSnapshot, encode, T0 } from './import-jsonl-fixture.mjs';

const snapshot = buildSnapshot();

function parse(file, content, opts) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-replay-'));
  const path = join(dir, file);
  writeFileSync(path, content);
  try {
    return readJsonlLines(path, file, opts);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 直接对一段原文跑逐行读取（测试金额原始文本需要手写数字原文，不能经过 JS 数值）。 */
function parseRaw(file, content, opts) {
  return parse(file, content, opts);
}

test('projects：回放后存活项目与物料行符合独立预期（追加/单改/批改/删行/删除/重建）', () => {
  const parsed = parse('projects.jsonl', snapshot.files['projects.jsonl']);
  const { projects, noopCounts } = replayProjects(parsed);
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
  // 已删除项目的迟到补丁是幂等空操作（计数报告，不复活、不静默）
  assert.equal(noopCounts.get('patch_without_project'), 1);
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

test('严格形状：字符串 revision / 对象 materials / 空模板 record / 内外 id 不一致全部拒绝', () => {
  // 策划 revision 是字符串：不能静默不进版本表
  const strRev = parse('planning.jsonl', encode([{ kind: 'put', projectId: 'p_x', doc: { projectId: 'p_x', revision: '1', updatedAt: 1 } }]));
  assert.throws(() => replayPlanning(strRev), (err) => err.category === 'invalid_record');
  // 策划缺 updatedAt
  const noTime = parse('planning.jsonl', encode([{ kind: 'put', projectId: 'p_x', doc: { projectId: 'p_x', revision: 1 } }]));
  assert.throws(() => replayPlanning(noTime), (err) => err.category === 'invalid_record');
  // create.materials 是对象不是数组：不能静默当空数组
  const objMaterials = parse('projects.jsonl', encode([{ kind: 'create', projectId: 'p_x', record: { projectId: 'p_x', createdAt: 1, updatedAt: 1 }, materials: { id: 'm1' } }]));
  assert.throws(() => replayProjects(objMaterials), (err) => err.category === 'invalid_record');
  // 模板 record={}：内层 id 缺失/不一致，不能静默丢弃
  const emptyRecord = parse('templates.jsonl', encode([{ kind: 'put', id: 'tpl_x', at: 1, record: {} }]));
  assert.throws(() => replayTemplates(emptyRecord), (err) => err.category === 'invalid_record');
  // 模板内外 id 不一致
  const mismatch = parse('templates.jsonl', encode([{ kind: 'put', id: 'tpl_a', at: 1, record: { id: 'tpl_b', createdAt: 1, updatedAt: 1 } }]));
  assert.throws(() => replayTemplates(mismatch), (err) => err.category === 'invalid_record');
  // 项目内外 projectId 不一致
  const projMismatch = parse('projects.jsonl', encode([{ kind: 'create', projectId: 'p_a', record: { projectId: 'p_b', createdAt: 1, updatedAt: 1 } }]));
  assert.throws(() => replayProjects(projMismatch), (err) => err.category === 'invalid_record');
  // 策划内外 projectId 不一致
  const planMismatch = parse('planning.jsonl', encode([{ kind: 'put', projectId: 'p_a', doc: { projectId: 'p_b', revision: 1, updatedAt: 1 } }]));
  assert.throws(() => replayPlanning(planMismatch), (err) => err.category === 'invalid_record');
  // 上下文内外 id 不一致（supplier）
  const ctxMismatch = parse('context.jsonl', encode([{ op: 'put', scope: 'local', kind: 'supplier', id: 'sup_a', record: { supplierId: 'sup_b' } }]));
  assert.throws(() => replayContext(ctxMismatch), (err) => err.category === 'invalid_record');
  // deleteAsset 不是字符串
  const badDelete = parse('assets.jsonl', encode([{ deleteAsset: { id: 'a1' } }]));
  assert.throws(() => replayAssets(badDelete), (err) => err.category === 'invalid_record');
  // 同一项目物料行 id 重复
  const dupRows = parse('projects.jsonl', encode([
    { kind: 'create', projectId: 'p_x', record: { projectId: 'p_x', createdAt: 1, updatedAt: 1 }, materials: [
      { id: 'm1', materialId: 'poster', createdAt: 1, updatedAt: 1 },
      { id: 'm1', materialId: 'banner', createdAt: 1, updatedAt: 1 },
    ] },
  ]));
  assert.throws(() => replayProjects(dupRows), (err) => err.category === 'invalid_record');
});

test('金额原始文本校验：整数边界/浮点/精度溢出/小数点尾巴全部按原文判定', () => {
  // 合法：整数小数点形式的安全整数（含大额、0、1 分）
  const good = parseRaw('planning.jsonl', '{"kind":"put","projectId":"p","doc":{"projectId":"p","revision":1,"updatedAt":1,"budgetItems":[{"unitPriceMinor":999999999999,"quantityMilli":2500,"amountMinor":0}],"requirements":{"budgetPerHead":{"value":35000,"source":"user","status":"pending"}}}}', { moneyScan: true });
  assert.equal(good.lines.length, 1);
  // 浮点 33.5：原文含小数点即拒绝
  assert.throws(
    () => parseRaw('planning.jsonl', '{"kind":"put","projectId":"p","doc":{"revision":1,"updatedAt":1,"budgetItems":[{"unitPriceMinor":33.5}]}}', { moneyScan: true }),
    (err) => err.category === 'unsafe_number' && err.line === 1,
  );
  // 33.0000000000000001：JSON.parse 会舍成 33，但原文不是整数形式——必须在有损转换前拒绝
  assert.throws(
    () => parseRaw('context.jsonl', '{"op":"put","scope":"s","kind":"quote","id":"q","record":{"revisions":[{"amountMinor":33.0000000000000001}]}}', { moneyScan: true }),
    (err) => err.category === 'unsafe_number',
  );
  // 9007199254740993：超出安全整数，JSON.parse 静默变 …992——原文校验必须拒绝
  assert.throws(
    () => parseRaw('planning.jsonl', '{"kind":"put","projectId":"p","doc":{"revision":1,"updatedAt":1,"budgetItems":[{"unitPriceMinor":9007199254740993}]}}', { moneyScan: true }),
    (err) => err.category === 'unsafe_number',
  );
  // 嵌套人均预算 requirements.budgetPerHead.value 的浮点
  assert.throws(
    () => parseRaw('planning.jsonl', '{"kind":"put","projectId":"p","doc":{"revision":1,"updatedAt":1,"requirements":{"budgetPerHead":{"value":350.5,"source":"user","status":"pending"}}}}', { moneyScan: true }),
    (err) => err.category === 'unsafe_number',
  );
  // 科学计数法不是整数小数点形式
  assert.throws(
    () => parseRaw('planning.jsonl', '{"kind":"put","projectId":"p","doc":{"revision":1,"updatedAt":1,"budgetItems":[{"quantityMilli":2.5e3}]}}', { moneyScan: true }),
    (err) => err.category === 'unsafe_number',
  );
  // null 是合法业务状态（待询价/未核价）；字符串金额不是——"33"/"33.5" 落库成 JSONB string
  // 会让预算计算拿到类型错误的值，一律拒绝（评审第二轮 N2）
  const nullable = parseRaw('context.jsonl', '{"op":"put","scope":"s","kind":"quote","id":"q","record":{"revisions":[{"amountMinor":null},{"amountMinor":33}]}}', { moneyScan: true });
  assert.equal(nullable.lines.length, 1);
  assert.throws(
    () => parseRaw('planning.jsonl', '{"kind":"put","projectId":"p","doc":{"revision":1,"updatedAt":1,"budgetItems":[{"unitPriceMinor":"33.5"}]}}', { moneyScan: true }),
    (err) => err.category === 'unsafe_number',
  );
  assert.throws(
    () => parseRaw('context.jsonl', '{"op":"put","scope":"s","kind":"quote","id":"q","record":{"revisions":[{"amountMinor":"33"}]}}', { moneyScan: true }),
    (err) => err.category === 'unsafe_number',
  );
  // 金额键的数组/对象形状同样拒绝
  assert.throws(
    () => parseRaw('context.jsonl', '{"op":"put","scope":"s","kind":"quote","id":"q","record":{"revisions":[{"amountMinor":[33]}]}}', { moneyScan: true }),
    (err) => err.category === 'unsafe_number',
  );
  // 缺 status 的需求值形状不能绕过校验：value 按路径识别（requirements 直接子级）
  assert.throws(
    () => parseRaw('planning.jsonl', '{"kind":"put","projectId":"p","doc":{"revision":1,"updatedAt":1,"requirements":{"budgetPerHead":{"value":350.5,"source":"user"}}}}', { moneyScan: true }),
    (err) => err.category === 'unsafe_number',
  );
  // 需求值里的字符串内容（budgetBasis='students' 等）是多态合法内容，不误伤
  const stringReq = parseRaw('planning.jsonl', '{"kind":"put","projectId":"p","doc":{"revision":1,"updatedAt":1,"requirements":{"budgetBasis":{"value":"students","source":"user","status":"confirmed"}}}}', { moneyScan: true });
  assert.equal(stringReq.lines.length, 1);
  // 非 requirements 路径下的 value 浮点不受此规则约束
  const otherValue = parseRaw('planning.jsonl', '{"kind":"put","projectId":"p","doc":{"revision":1,"updatedAt":1,"progress":{"weight":{"value":0.5}}}}', { moneyScan: true });
  assert.equal(otherValue.lines.length, 1);
  // 非金额位置的浮点不受影响（金额校验不误伤其他数值字段）
  const otherFloat = parseRaw('planning.jsonl', '{"kind":"put","projectId":"p","doc":{"revision":1,"updatedAt":1,"ratio":0.5}}', { moneyScan: true });
  assert.equal(otherFloat.lines.length, 1);
  // 错误输出不含键名与值（脱敏）：message 只有通用类别描述
  try {
    parseRaw('planning.jsonl', '{"kind":"put","projectId":"p","doc":{"revision":1,"updatedAt":1,"budgetItems":[{"secretKeyName":{"amountMinor":1.5}}]}}', { moneyScan: true });
    assert.unreachable('应当抛错');
  } catch (err) {
    assert.equal(err.category, 'unsafe_number');
    assert.ok(!err.message.includes('secretKeyName'), '错误不得回显键名');
    assert.ok(!err.message.includes('1.5'), '错误不得回显数值');
    assert.ok(!err.message.includes('amountMinor'), '错误不得回显金额键名');
  }
});

test('无行号的整域错误不编造「第 null 行」（评审第二轮 N5）', () => {
  const dupRows = parse('projects.jsonl', encode([
    { kind: 'create', projectId: 'p_x', record: { projectId: 'p_x', createdAt: 1, updatedAt: 1 }, materials: [
      { id: 'm1', materialId: 'poster', createdAt: 1, updatedAt: 1 },
      { id: 'm1', materialId: 'banner', createdAt: 1, updatedAt: 1 },
    ] },
  ]));
  try {
    replayProjects(dupRows);
    assert.unreachable('应当抛错');
  } catch (err) {
    assert.equal(err.category, 'invalid_record');
    assert.ok(!err.message.includes('null'), '无行号时不得出现「第 null 行」');
    assert.ok(err.message.startsWith('projects.jsonl：'), '无行号时只报文件名');
  }
});

test('视觉 spec/hero 垃圾形状拒绝，null/缺失保留（评审第二轮 N1）', () => {
  // 字符串 spec：线上会原样保留，导入器不能静默清空——拒绝
  const badSpec = parse('visual.jsonl', encode([
    { kind: 'spec', projectId: 'p_x', spec: { projectId: 'p_x', revision: 1, updatedAt: 1 } },
    { kind: 'spec', projectId: 'p_x', spec: 'not-an-object' },
  ]));
  assert.throws(() => replayVisual(badSpec), (err) => err.category === 'invalid_record' && err.line === 2);
  // 字符串 hero
  const badHero = parse('visual.jsonl', encode([
    { kind: 'hero', projectId: 'p_x', hero: 'also-not-object' },
  ]));
  assert.throws(() => replayVisual(badHero), (err) => err.category === 'invalid_record');
  // null hero / 缺失 spec 是合法业务值
  const legit = parse('visual.jsonl', encode([
    { kind: 'put', projectId: 'p_x', spec: { projectId: 'p_x', revision: 1, updatedAt: 1 }, hero: null },
    { kind: 'hero', projectId: 'p_x', hero: null },
  ]));
  const { visuals } = replayVisual(legit);
  assert.equal(visuals[0].hero, null);
  assert.equal(visuals[0].spec.revision, 1);
});

test('context rev/at 形状：字符串/浮点拒绝，缺省计数（评审第二轮 N3）', () => {
  // 字符串 rev "7" 不能静默变 1
  const strRev = parse('context.jsonl', encode([{ op: 'put', scope: 'local', kind: 'profile', id: 'x', rev: '7', at: 1, record: {} }]));
  assert.throws(() => replayContext(strRev), (err) => err.category === 'invalid_record');
  // 浮点 at
  const floatAt = parse('context.jsonl', encode([{ op: 'put', scope: 'local', kind: 'profile', id: 'x', rev: 1, at: 1.5, record: {} }]));
  assert.throws(() => replayContext(floatAt), (err) => err.category === 'invalid_record');
  // 缺省 rev/at 合法但计数
  const defaulted = parse('context.jsonl', encode([{ op: 'put', scope: 'local', kind: 'profile', id: 'x', record: {} }]));
  const { rows, noopCounts } = replayContext(defaulted);
  assert.equal(rows[0].rev, 1);
  assert.equal(rows[0].at, 0);
  assert.equal(noopCounts.get('rev_defaulted'), 1);
  assert.equal(noopCounts.get('at_defaulted'), 1);
});

test('物料批改/删除指向不存在行与各域 delete 空操作进 noop 计数（评审第二轮 N4）', () => {
  // materialPatch / materialDelete 指向不存在行
  const orphanPatch = parse('projects.jsonl', encode([
    { kind: 'create', projectId: 'p_x', record: { projectId: 'p_x', createdAt: 1, updatedAt: 1 }, materials: [] },
    { kind: 'patch', projectId: 'p_x', materialPatch: { rowId: 'pm_gone', patch: { quantity: 2 } } },
    { kind: 'patch', projectId: 'p_x', materialDelete: { rowId: 'pm_gone' } },
    { kind: 'delete', projectId: 'p_x' },
    { kind: 'delete', projectId: 'p_x' },
  ]));
  const { noopCounts } = replayProjects(orphanPatch);
  assert.equal(noopCounts.get('materialPatch_without_row'), 1);
  assert.equal(noopCounts.get('materialDelete_without_row'), 1);
  assert.equal(noopCounts.get('delete_without_project'), 1);
  // 模板删除空操作
  const tplDel = parse('templates.jsonl', encode([{ kind: 'delete', id: 'tpl_never' }]));
  assert.equal(replayTemplates(tplDel).noopCounts.get('delete_without_template'), 1);
  // 策划/视觉/上下文删除空操作
  const planDel = parse('planning.jsonl', encode([{ kind: 'delete', projectId: 'p_never' }]));
  assert.equal(replayPlanning(planDel).noopCounts.get('delete_without_planning'), 1);
  const visDel = parse('visual.jsonl', encode([{ kind: 'delete', projectId: 'p_never' }]));
  assert.equal(replayVisual(visDel).noopCounts.get('delete_without_visual'), 1);
  const ctxDel = parse('context.jsonl', encode([{ op: 'del', scope: 'local', kind: 'profile', id: 'never' }]));
  assert.equal(replayContext(ctxDel).noopCounts.get('del_without_entity'), 1);
  // 工作区成员删除空操作
  const wsDel = parse('workspaces.jsonl', encode([
    { kind: 'memberDelete', workspaceId: 'ws_x', userId: 'u_never' },
    { kind: 'workspaceDelete', id: 'ws_never' },
  ]));
  const wsReplay = replayWorkspaces(wsDel);
  assert.equal(wsReplay.noopCounts.get('memberDelete_without_member'), 1);
  assert.equal(wsReplay.noopCounts.get('workspaceDelete_without_workspace'), 1);
});

test('空行计数：末尾换行不算空行，中间空行如实计数', () => {
  // 常规一行+末尾换行：1 行数据、0 空行（此前把末尾换行误算成空行）
  const normal = parse('templates.jsonl', encode([{ kind: 'delete', id: 'tpl_x', at: 1 }]));
  assert.equal(normal.lines.length, 1);
  assert.equal(normal.blankLines, 0);
  assert.equal(normal.parseErrors.length, 0);
  // 中间一个空行：如实计 1
  const withBlank = parse('templates.jsonl', '{"kind":"delete","id":"a"}\n\n{"kind":"delete","id":"b"}\n');
  assert.equal(withBlank.lines.length, 2);
  assert.equal(withBlank.blankLines, 1);
  // 无末尾换行的文件：最后一行照常读出
  const noTail = parse('templates.jsonl', '{"kind":"delete","id":"a"}');
  assert.equal(noTail.lines.length, 1);
  assert.equal(noTail.blankLines, 0);
});
