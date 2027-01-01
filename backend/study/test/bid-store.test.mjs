/**
 * T2: JsonlBidStore 语义测试（离线）。写回保护、人工编辑优先、按文件归属、
 * 租户隔离、归档幂等、JSONL 重放持久化。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { JsonlBidStore } = await import('../src/bid/store.ts');

function tmpStorePath() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-bid-store-'));
  return { dir, file: join(dir, 'bid.jsonl'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function mkProject(id, tenantId = 't1', over = {}) {
  const now = 1_700_000_000_000;
  return {
    id, tenantId, userId: 'u1', name: `项目${id}`, schoolName: null, stage: 'created', config: {},
    activeFileId: null, outlineRevision: 0, revision: 0, archivedAt: null, createdAt: now, updatedAt: now, ...over,
  };
}
function mkFile(id, projectId, over = {}) {
  return {
    id, projectId, tenantId: 't1', role: 'tender', filename: `${id}.pdf`, mimeType: 'application/pdf',
    byteSize: 100, sha256: `sha-${id}`, storageKey: `bid/${projectId}/${id}/source.pdf`, parseStatus: 'ready',
    parser: 'pdf', markdownKey: `bid/${projectId}/${id}/parsed.md`, lineCount: 3, parseError: null, parseTaskId: null,
    createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, ...over,
  };
}
function mkItem(id, projectId, fileId, itemId, over = {}) {
  return {
    id, projectId, fileId, tenantId: 't1', sectionId: '', taskId: null, itemId, label: itemId, outputMode: 'json',
    resultJson: null, resultMarkdown: null, inputSignature: '', status: 'missing', error: null, editedBy: null,
    revision: 0, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, ...over,
  };
}

test('项目：创建/读取返回克隆；按租户隔离、更新时间倒序、归档过滤、stage 过滤、分页与 total', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createProject(mkProject('p1', 't1', { updatedAt: 100 }));
    await s.createProject(mkProject('p2', 't1', { updatedAt: 300, stage: 'parsed' }));
    await s.createProject(mkProject('p3', 't1', { updatedAt: 200 }));
    await s.createProject(mkProject('p4', 't2', { updatedAt: 999 }));
    await s.createProject(mkProject('p5', 't1', { updatedAt: 400, archivedAt: 50 }));

    const got = await s.getProject('p1');
    got.name = '被篡改';
    assert.equal((await s.getProject('p1')).name, '项目p1');

    const all = await s.listProjects({ tenantId: 't1' });
    assert.deepEqual(all.items.map((p) => p.id), ['p2', 'p3', 'p1']);
    assert.equal(all.total, 3);

    const withArchived = await s.listProjects({ tenantId: 't1', includeArchived: true });
    assert.deepEqual(withArchived.items.map((p) => p.id), ['p5', 'p2', 'p3', 'p1']);
    assert.equal(withArchived.total, 4);

    const parsed = await s.listProjects({ tenantId: 't1', stage: 'parsed' });
    assert.deepEqual(parsed.items.map((p) => p.id), ['p2']);
    assert.equal(parsed.total, 1);

    const page = await s.listProjects({ tenantId: 't1', limit: 2, offset: 1 });
    assert.deepEqual(page.items.map((p) => p.id), ['p3', 'p1']);
    assert.equal(page.total, 3);

    const other = await s.listProjects({ tenantId: 't2' });
    assert.deepEqual(other.items.map((p) => p.id), ['p4']);
  } finally { cleanup(); }
});

test('项目：patchProject 乐观锁（错 revision 返回 null；成功 revision+1）', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createProject(mkProject('p1'));
    assert.equal(await s.patchProject('p1', 5, { name: 'x' }), null);
    assert.equal((await s.getProject('p1')).name, '项目p1');
    const updated = await s.patchProject('p1', 0, { name: '新名字', schoolName: '一中' });
    assert.equal(updated.revision, 1);
    assert.equal(updated.name, '新名字');
    assert.equal(updated.schoolName, '一中');
    assert.equal(await s.patchProject('p1', 0, { name: 'stale' }), null);
    assert.equal(await s.patchProject('missing', 0, { name: 'x' }), null);
    const again = await s.patchProject('p1', 1, { stage: 'parsed' });
    assert.equal(again.revision, 2);
    assert.equal(again.stage, 'parsed');
    assert.equal(again.name, '新名字');
  } finally { cleanup(); }
});

test('项目：archiveProject 幂等（二次调用不再增加 revision）', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createProject(mkProject('p1'));
    const a1 = await s.archiveProject('p1');
    assert.ok(a1.archivedAt > 0);
    const rev = a1.revision;
    const later = await s.archiveProject('p1');
    assert.equal(later.archivedAt, a1.archivedAt);
    assert.equal(later.revision, rev);
    assert.equal(await s.archiveProject('nope'), null);
  } finally { cleanup(); }
});

test('文件：按项目升序列表、patchFile、deleteFile', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createFile(mkFile('f2', 'p1', { createdAt: 20 }));
    await s.createFile(mkFile('f1', 'p1', { createdAt: 10 }));
    await s.createFile(mkFile('f3', 'p2', { createdAt: 5 }));
    assert.deepEqual((await s.listFiles('p1')).map((f) => f.id), ['f1', 'f2']);
    const patched = await s.patchFile('f1', { parseStatus: 'parsing', lineCount: null, parseError: { code: 'x' } });
    assert.equal(patched.parseStatus, 'parsing');
    assert.equal(patched.lineCount, null);
    assert.equal((await s.getFile('f1')).parseStatus, 'parsing');
    assert.equal(await s.patchFile('missing', { lineCount: 1 }), null);
    assert.equal(await s.deleteFile('f1'), true);
    assert.equal(await s.deleteFile('f1'), false);
    assert.equal(await s.getFile('f1'), null);
    assert.deepEqual((await s.listFiles('p1')).map((f) => f.id), ['f2']);
  } finally { cleanup(); }
});

test('解析项：按 (project,file,section,item) 唯一；同项目不同文件相互独立', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createFile(mkFile('f1', 'p1'));
    await s.createItem(mkItem('i1', 'p1', 'f1', 'projectOverview'));
    assert.equal(await s.createItem(mkItem('i2', 'p1', 'f1', 'projectOverview')), false);
    assert.equal(await s.createItem(mkItem('i3', 'p1', 'f2', 'projectOverview')), true);
    assert.equal(await s.createItem(mkItem('i4', 'p1', 'f1', 'projectInfo')), true);
    assert.equal(await s.createItem(mkItem('i5', 'p1', 'f1', 'projectOverview', { sectionId: 'sec1' })), true);

    const f1 = await s.listItems('p1', 'f1', '');
    assert.deepEqual(f1.map((i) => i.id).sort(), ['i1', 'i4']);
    const f2 = await s.listItems('p1', 'f2', '');
    assert.deepEqual(f2.map((i) => i.id), ['i3']);
    const sec1 = await s.listItems('p1', 'f1', 'sec1');
    assert.deepEqual(sec1.map((i) => i.id), ['i5']);

    const got = await s.getItem({ projectId: 'p1', fileId: 'f2', sectionId: '', itemId: 'projectOverview' });
    assert.equal(got.id, 'i3');
    assert.equal(await s.getItem({ projectId: 'p1', fileId: 'f9', sectionId: '', itemId: 'projectOverview' }), null);
  } finally { cleanup(); }
});

test('写回保护：成功写回、OCC、迟到 revision、错误不覆盖成功、错误可被成功恢复', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createFile(mkFile('f1', 'p1'));
    await s.createItem(mkItem('i1', 'p1', 'f1', 'projectOverview'));

    // 首次写回：missing rev0 → success
    assert.equal(await s.writeModelResult('i1', { fileSha256: 'sha-f1', signature: 'sigA', observedRevision: 0 }, { status: 'success', resultJson: { a: 1 }, resultMarkdown: '# ok', taskId: 'tk1' }), true);
    let it = await s.getItem({ projectId: 'p1', fileId: 'f1', sectionId: '', itemId: 'projectOverview' });
    assert.equal(it.status, 'success');
    assert.equal(it.revision, 1);
    assert.equal(it.inputSignature, 'sigA');
    assert.deepEqual(it.resultJson, { a: 1 });
    assert.equal(it.resultMarkdown, '# ok');
    assert.equal(it.taskId, 'tk1');
    assert.equal(it.error, null);

    // 迟到 revision 写入失败
    assert.equal(await s.writeModelResult('i1', { fileSha256: 'sha-f1', signature: 'sigA', observedRevision: 0 }, { status: 'success', resultJson: { a: 2 } }), false);
    // 错误不覆盖成功
    assert.equal(await s.writeModelResult('i1', { fileSha256: 'sha-f1', signature: 'sigA', observedRevision: 1 }, { status: 'error', error: 'boom' }), false);
    // 签名不同的成功结果不覆盖成功（必须先 stale）
    assert.equal(await s.writeModelResult('i1', { fileSha256: 'sha-f1', signature: 'sigB', observedRevision: 1 }, { status: 'success', resultJson: { b: 1 } }), false);
    it = await s.getItem({ projectId: 'p1', fileId: 'f1', sectionId: '', itemId: 'projectOverview' });
    assert.equal(it.revision, 1);
    assert.deepEqual(it.resultJson, { a: 1 });
    // 不存在的 id
    assert.equal(await s.writeModelResult('nope', { fileSha256: 'sha-f1', signature: 'sigA', observedRevision: 0 }, { status: 'success' }), false);

    // 新项：先 error，再 success 恢复
    await s.createItem(mkItem('i2', 'p1', 'f1', 'projectInfo'));
    assert.equal(await s.writeModelResult('i2', { fileSha256: 'sha-f1', signature: 'sigA', observedRevision: 0 }, { status: 'error', error: '模型超时' }), true);
    it = await s.getItem({ projectId: 'p1', fileId: 'f1', sectionId: '', itemId: 'projectInfo' });
    assert.equal(it.status, 'error');
    assert.equal(it.error, '模型超时');
    assert.equal(it.revision, 1);
    assert.equal(await s.writeModelResult('i2', { fileSha256: 'sha-f1', signature: 'sigB', observedRevision: 1 }, { status: 'success', resultJson: { ok: true } }), true);
    it = await s.getItem({ projectId: 'p1', fileId: 'f1', sectionId: '', itemId: 'projectInfo' });
    assert.equal(it.status, 'success');
    assert.equal(it.inputSignature, 'sigB');
    assert.equal(it.error, null);
    assert.equal(it.revision, 2);
  } finally { cleanup(); }
});

test('写回保护：stale 行可被新签名成功恢复（重签 input_signature）', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createFile(mkFile('f1', 'p1'));
    await s.createItem(mkItem('i1', 'p1', 'f1', 'buyerInfo', { status: 'success', inputSignature: 'sigOld', resultJson: { old: true } }));
    const changed = await s.markStale('p1', 'f1', '', { buyerInfo: 'sigNew' });
    assert.equal(changed, 1);
    let it = await s.getItem({ projectId: 'p1', fileId: 'f1', sectionId: '', itemId: 'buyerInfo' });
    assert.equal(it.status, 'stale');
    assert.equal(it.revision, 0);
    // stale 状态本身允许写回（SQL: input_signature=$sig OR status IN ('stale','missing','error')），
    // 迟到任务由执行器「写回前核对 file.sha256 === exec.fileSha256」拦住，不在存储层。
    // 新签名成功：
    assert.equal(await s.writeModelResult('i1', { fileSha256: 'sha-f1', signature: 'sigNew', observedRevision: 0 }, { status: 'success', resultJson: { fresh: true } }), true);
    it = await s.getItem({ projectId: 'p1', fileId: 'f1', sectionId: '', itemId: 'buyerInfo' });
    assert.equal(it.status, 'success');
    assert.equal(it.inputSignature, 'sigNew');
    assert.deepEqual(it.resultJson, { fresh: true });
    assert.equal(it.revision, 1);
  } finally { cleanup(); }
});

test('人工优先：editItem 后模型写回永远失败；edited 被标 stale 后 editedBy 保留且仍拒绝模型覆盖', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createFile(mkFile('f1', 'p1'));
    await s.createItem(mkItem('i1', 'p1', 'f1', 'keyInfo'));
    // 人工编辑需要 expectedRevision 匹配
    assert.equal(await s.editItem('i1', 9, { resultJson: { x: 1 }, editedBy: 'u1', inputSignature: 'sigA' }), null);
    const edited = await s.editItem('i1', 0, { resultJson: { x: 1 }, resultMarkdown: '人工', editedBy: 'u1', inputSignature: 'sigA' });
    assert.equal(edited.status, 'edited');
    assert.equal(edited.editedBy, 'u1');
    assert.equal(edited.revision, 1);
    assert.deepEqual(edited.resultJson, { x: 1 });
    assert.equal(edited.resultMarkdown, '人工');
    // 模型写回失败
    assert.equal(await s.writeModelResult('i1', { fileSha256: 'sha-f1', signature: 'sigA', observedRevision: 1 }, { status: 'success', resultJson: { model: true } }), false);
    assert.equal(await s.writeModelResult('i1', { fileSha256: 'sha-f1', signature: 'sigB', observedRevision: 1 }, { status: 'success', resultJson: { model: true } }), false);
    assert.equal(await s.writeModelResult('i1', { fileSha256: 'sha-f1', signature: 'sigA', observedRevision: 1 }, { status: 'error', error: 'x' }), false);

    // 文件内容变化 → 人工编辑过的项被标 stale，但 editedBy 保留
    assert.equal(await s.markStale('p1', 'f1', '', { keyInfo: 'sigB' }), 1);
    const stale = await s.getItem({ projectId: 'p1', fileId: 'f1', sectionId: '', itemId: 'keyInfo' });
    assert.equal(stale.status, 'stale');
    assert.equal(stale.editedBy, 'u1');
    assert.deepEqual(stale.resultJson, { x: 1 });
    // 模型仍不得覆盖
    assert.equal(await s.writeModelResult('i1', { fileSha256: 'sha-f1', signature: 'sigB', observedRevision: 1 }, { status: 'success', resultJson: { model: true } }), false);
    assert.equal(await s.writeModelResult('i1', { fileSha256: 'sha-f1', signature: 'sigA', observedRevision: 1 }, { status: 'success', resultJson: { model: true } }), false);
    const after = await s.getItem({ projectId: 'p1', fileId: 'f1', sectionId: '', itemId: 'keyInfo' });
    assert.equal(after.revision, 1);
    assert.equal(after.editedBy, 'u1');

    // 人工再次编辑（基于当前 revision）可恢复为 edited
    const reEdited = await s.editItem('i1', 1, { resultJson: { x: 2 }, editedBy: 'u1', inputSignature: 'sigB' });
    assert.equal(reEdited.status, 'edited');
    assert.equal(reEdited.revision, 2);
    assert.equal(reEdited.inputSignature, 'sigB');
  } finally { cleanup(); }
});

test('markStale：仅当前文件/小节；签名一致不动；幂等不重复计数', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createItem(mkItem('f1a', 'p1', 'f1', 'itemA', { status: 'success', inputSignature: 'sigA' }));
    await s.createItem(mkItem('f1b', 'p1', 'f1', 'itemB', { status: 'success', inputSignature: 'sigB' }));
    await s.createItem(mkItem('f2a', 'p1', 'f2', 'itemA', { status: 'success', inputSignature: 'sigA' }));
    const n = await s.markStale('p1', 'f1', '', { itemA: 'sigNew', itemB: 'sigB' });
    assert.equal(n, 1);
    assert.equal((await s.listItems('p1', 'f1', '')).find((i) => i.itemId === 'itemA').status, 'stale');
    assert.equal((await s.listItems('p1', 'f1', '')).find((i) => i.itemId === 'itemB').status, 'success');
    assert.equal((await s.listItems('p1', 'f2', '')).find((i) => i.itemId === 'itemA').status, 'success');
    assert.equal(await s.markStale('p1', 'f1', '', { itemA: 'sigNew', itemB: 'sigB' }), 0);
    // 删除文件的强制标记：传不可能的签名即全部标 stale
    assert.equal(await s.markStale('p1', 'f2', '', { itemA: '__deleted__' }), 1);
  } finally { cleanup(); }
});

test('JSONL 重放：重新打开后项目/文件/解析项状态（含 edited/stale/revision）完整保留', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createProject(mkProject('p1'));
    await s.patchProject('p1', 0, { name: '改名' });
    await s.createFile(mkFile('f1', 'p1'));
    await s.createItem(mkItem('i1', 'p1', 'f1', 'itemA', { status: 'success', inputSignature: 'sigA', resultJson: { v: 1 } }));
    await s.editItem('i1', 0, { resultJson: { v: 'human' }, editedBy: 'u9', inputSignature: 'sigA' });
    await s.createItem(mkItem('i2', 'p1', 'f1', 'itemB', { status: 'success', inputSignature: 'sigB' }));
    await s.markStale('p1', 'f1', '', { itemB: 'sigNew' });

    const re = new JsonlBidStore(file);
    const p = await re.getProject('p1');
    assert.equal(p.name, '改名');
    assert.equal(p.revision, 1);
    assert.equal((await re.getFile('f1')).id, 'f1');
    const items = await re.listItems('p1', 'f1', '');
    const a = items.find((i) => i.itemId === 'itemA');
    const b = items.find((i) => i.itemId === 'itemB');
    assert.equal(a.status, 'edited');
    assert.equal(a.editedBy, 'u9');
    assert.deepEqual(a.resultJson, { v: 'human' });
    assert.equal(a.revision, 1);
    assert.equal(b.status, 'stale');
    // 重放后写回保护仍生效
    assert.equal(await re.writeModelResult('i2', { fileSha256: 'sha-f1', signature: 'sigNew', observedRevision: 0 }, { status: 'success', resultJson: { ok: 1 } }), true);
    assert.equal(await re.writeModelResult('i1', { fileSha256: 'sha-f1', signature: 'sigA', observedRevision: 1 }, { status: 'success', resultJson: { x: 1 } }), false);
  } finally { cleanup(); }
});

test('JSONL：损坏的尾行（写入中断）被容忍，之前的记录仍可读取', async () => {
  const { dir, file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createProject(mkProject('p1'));
    const { appendFileSync } = await import('node:fs');
    appendFileSync(file, '{"op":"createProject","record":{"id":"cut');
    const re = new JsonlBidStore(join(dir, 'bid.jsonl'));
    assert.equal((await re.getProject('p1')).id, 'p1');
  } finally { cleanup(); }
});

test('文件版本守卫：sha 不符或文件不存在时 writeModelResult/createItem(guard) 拒绝写入', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createFile(mkFile('f1', 'p1'));
    await s.createItem(mkItem('i1', 'p1', 'f1', 'itemA'));
    // 文件 sha 不符 → 不写入
    assert.equal(await s.writeModelResult('i1', { fileSha256: 'sha-other', signature: 'sigA', observedRevision: 0 }, { status: 'success', resultJson: { a: 1 } }), false);
    let it = await s.getItem({ projectId: 'p1', fileId: 'f1', sectionId: '', itemId: 'itemA' });
    assert.equal(it.status, 'missing');
    assert.equal(it.revision, 0);
    // 正确 sha → 写入
    assert.equal(await s.writeModelResult('i1', { fileSha256: 'sha-f1', signature: 'sigA', observedRevision: 0 }, { status: 'success', resultJson: { a: 1 } }), true);

    // 首次写入（行不存在）：guard sha 不符/文件不存在 → false；正确 → true 且落定
    const fresh = mkItem('i2', 'p1', 'f1', 'itemB', { inputSignature: 'sigA', status: 'success', resultJson: { b: 1 } });
    assert.equal(await s.createItem(fresh, { fileSha256: 'sha-other' }), false);
    assert.equal(await s.createItem(mkItem('i3', 'p1', 'fX', 'itemB'), { fileSha256: 'sha-fX' }), false);
    assert.equal(await s.getItem({ projectId: 'p1', fileId: 'f1', sectionId: '', itemId: 'itemB' }), null);
    assert.equal(await s.createItem(fresh, { fileSha256: 'sha-f1' }), true);
    assert.equal(await s.createItem(fresh, { fileSha256: 'sha-f1' }), false); // 同键冲突不覆盖
  } finally { cleanup(); }
});

test('删除文件同事件标旧：deleteFile 后解析项 stale（editedBy 保留），此后模型写入/首次插入均失败', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createFile(mkFile('f1', 'p1'));
    await s.createItem(mkItem('m1', 'p1', 'f1', 'itemA', { status: 'success', inputSignature: 'sigA', resultJson: { v: 1 } }));
    await s.createItem(mkItem('h1', 'p1', 'f1', 'itemB', { status: 'edited', editedBy: 'u1', inputSignature: 'sigA', resultJson: { human: true } }));
    assert.equal(await s.deleteFile('f1'), true);
    assert.equal(await s.deleteFile('f1'), false);
    const items = await s.listItems('p1', 'f1', '');
    const m = items.find((i) => i.itemId === 'itemA');
    const h = items.find((i) => i.itemId === 'itemB');
    assert.equal(m.status, 'stale');
    assert.deepEqual(m.resultJson, { v: 1 });
    assert.equal(h.status, 'stale');
    assert.equal(h.editedBy, 'u1');
    assert.equal(await s.writeModelResult('m1', { fileSha256: 'sha-f1', signature: 'sigA', observedRevision: 0 }, { status: 'success', resultJson: { v: 2 } }), false);
    assert.equal(await s.writeModelResult('h1', { fileSha256: 'sha-f1', signature: 'sigB', observedRevision: 0 }, { status: 'success', resultJson: { v: 2 } }), false);
    assert.equal(await s.createItem(mkItem('n1', 'p1', 'f1', 'itemC', { inputSignature: 'sigA', status: 'success' }), { fileSha256: 'sha-f1' }), false);
    // 重放后删除与标旧仍生效
    const re = new JsonlBidStore(file);
    assert.equal(await re.getFile('f1'), null);
    assert.equal((await re.listItems('p1', 'f1', '')).find((i) => i.itemId === 'itemA').status, 'stale');
    assert.equal(await re.createItem(mkItem('n1', 'p1', 'f1', 'itemC'), { fileSha256: 'sha-f1' }), false);
  } finally { cleanup(); }
});


test('P1-10：JSONL 撕裂尾行在重开时截断，随后追加新事件不拼接残片，再次重开仍保留', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createProject(mkProject('p1'));
    // 模拟写入中断：追加半条记录且不带换行
    appendFileSync(file, '{"op":"createFile","record":{"id":"torn');
    const reopened = new JsonlBidStore(file);
    await reopened.createFile(mkFile('f2', 'p1'));
    // 文件每一行都必须是完整合法 JSON（没有把新事件接在残片后面）
    const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
    for (const l of lines) assert.doesNotThrow(() => JSON.parse(l));
    const again = new JsonlBidStore(file);
    assert.ok(await again.getProject('p1'));
    assert.ok(await again.getFile('f2'));
    assert.equal(await again.getFile('torn'), null);
  } finally { cleanup(); }
});

test('N-P1-04：内容完整但缺少末尾换行的合法 JSONL 事件必须保留并在重开后仍可读', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createProject(mkProject('p_tail'));
    const raw = readFileSync(file, 'utf8');
    assert.ok(raw.endsWith('\n'));
    // 仅移除最后一个换行字节：最后一条事件本身仍是完整合法 JSON
    writeFileSync(file, raw.slice(0, -1));
    assert.doesNotThrow(() => JSON.parse(readFileSync(file, 'utf8').slice(readFileSync(file, 'utf8').lastIndexOf('\n') + 1)));
    const reopened = new JsonlBidStore(file);
    assert.ok(await reopened.getProject('p_tail'), '完整未换行事件不得被截断丢失');
    await reopened.createFile(mkFile('f_after_tail', 'p_tail'));
    const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
    for (const l of lines) assert.doesNotThrow(() => JSON.parse(l));
    const again = new JsonlBidStore(file);
    assert.ok(await again.getProject('p_tail'));
    assert.ok(await again.getFile('f_after_tail'));
  } finally { cleanup(); }
});

test('P1-03：patchFile 的 parseTaskId 守卫拒绝过期解析任务写回；删除后 editItem 不得复活 edited', async () => {
  const { file, cleanup } = tmpStorePath();
  try {
    const s = new JsonlBidStore(file);
    await s.createFile(mkFile('f1', 'p1', { parseStatus: 'pending', parseTaskId: 't_current' }));
    assert.equal(await s.patchFile('f1', { parseStatus: 'ready' }, { parseTaskId: 't_stale' }), null);
    assert.equal((await s.getFile('f1')).parseStatus, 'pending');
    const ok = await s.patchFile('f1', { parseStatus: 'ready' }, { parseTaskId: 't_current' });
    assert.equal(ok.parseStatus, 'ready');
    await s.createItem(mkItem('m1', 'p1', 'f1', 'itemA', { status: 'success', inputSignature: 'sigA', resultJson: { v: 1 } }));
    assert.equal(await s.deleteFile('f1'), true);
    assert.equal(await s.editItem('m1', 0, { editedBy: 'u1', inputSignature: 'sigA', resultJson: { human: true } }), null);
    const row = await s.getItem({ projectId: 'p1', fileId: 'f1', sectionId: '', itemId: 'itemA' });
    assert.equal(row.status, 'stale');
    assert.equal(row.revision, 0);
  } finally { cleanup(); }
});
