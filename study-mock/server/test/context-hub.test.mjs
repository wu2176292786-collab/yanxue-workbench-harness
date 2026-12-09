/**
 * 企业业务上下文中心：供应商 / 服务 / 报价版本、策划工作台快照联动、租户隔离、Agent 只读、参考库检索、企业档案、概览。
 * JSONL 临时目录，不连库、不调模型。导入相关见 context-import.test.mjs。
 */
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { A, B, AGENT, fresh, upload, buildDocx, createProject, seedSupplier } from './context-helpers.mjs';

const planningRev = async (call, projectId, headers = A) => {
  const res = await call('GET', `/api/projects/${projectId}/planning`, undefined, headers);
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
};

describe('供应商、服务与报价版本', () => {
  test('同一供应商多个服务、多条报价线；追加新版本不改旧版本', async () => {
    const { call } = fresh();
    const { supplierId, serviceId, quoteId } = await seedSupplier(call);
    const sv2 = await call('POST', `/api/context/suppliers/${supplierId}/services`, { name: '面包制作课', billingUnit: 'per_person', capacity: 100, capacityNote: '100 人/场' });
    assert.equal(sv2.statusCode, 201, sv2.body);
    const teacher = await call('POST', `/api/context/services/${serviceId}/quotes`, { audience: 'teacher', season: 'any', priceState: 'free', priceSource: 'quote' });
    assert.equal(teacher.statusCode, 201, teacher.body);
    const dupLine = await call('POST', `/api/context/services/${serviceId}/quotes`, { audience: 'student', season: 'any', amount: '99', priceSource: 'quote' });
    assert.equal(dupLine.statusCode, 409);

    const rev2 = await call('POST', `/api/context/quotes/${quoteId}/revisions`, { expectedRevision: 1, amount: '45', priceSource: 'quote', validUntil: '2099-12-31' });
    assert.equal(rev2.statusCode, 201, rev2.body);
    const q = rev2.json().quote;
    assert.equal(q.current.revision, 2);
    assert.equal(q.current.amountMinor, 4500);
    assert.equal(q.revisions[0].amountMinor, 12000, '旧版本原样保留');
    const stale = await call('POST', `/api/context/quotes/${quoteId}/revisions`, { expectedRevision: 1, amount: '50', priceSource: 'quote' });
    assert.equal(stale.statusCode, 409, '依据旧版本的修改被拒绝');

    const detail = (await call('GET', `/api/context/suppliers/${supplierId}`)).json();
    assert.equal(detail.services.length, 2);
    const course = detail.services.find((s) => s.serviceId === serviceId);
    assert.equal(course.quotes.length, 2);
  });

  test('重名供应商被拒绝；过期报价有明确标记；编辑要带版本号', async () => {
    const { call } = fresh();
    const { supplierId, quoteId } = await seedSupplier(call, A, { validUntil: '2020-01-01' });
    const dup = await call('POST', '/api/context/suppliers', { name: '阳光农场', category: 'base' });
    assert.equal(dup.statusCode, 409);
    const detail = (await call('GET', `/api/context/suppliers/${supplierId}`)).json();
    const quote = detail.services[0].quotes.find((x) => x.quoteId === quoteId);
    assert.equal(quote.expired, true);
    const noRev = await call('PATCH', `/api/context/suppliers/${supplierId}`, { region: '天津' });
    assert.ok(noRev.statusCode === 400 || noRev.statusCode === 409, noRev.body);
    const ok = await call('PATCH', `/api/context/suppliers/${supplierId}`, { expectedRevision: 1, region: '天津' });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().supplier.revision, 2);
  });

  test('检索覆盖电话、联系人、地址；所在地没填时从地址推出来（regionDisplay）', async () => {
    const { call } = fresh();
    await seedSupplier(call); // 阳光农场：region 北京市怀柔区，电话 13800000000，联系人王经理
    // 再建一个所在地留空、地址写着天津的供应商
    const bare = await call('POST', '/api/context/suppliers', { name: '滨海车队', category: 'transport', contact: { person: '李师傅', phone: '13911111111', address: '天津市滨海新区车队大院 3 号' } });
    assert.equal(bare.statusCode, 201, bare.body);

    const list = (await call('GET', '/api/context/suppliers')).json();
    const binhai = list.items.find((s) => s.name === '滨海车队');
    assert.equal(binhai.region ?? null, null, '原始字段保持为空，不替用户改数据');
    assert.equal(binhai.regionDisplay, '天津市', '直辖市从地址里推出来');
    const farm = list.items.find((s) => s.name === '阳光农场');
    assert.equal(farm.regionDisplay, '北京市怀柔区', '填了所在地就原样用');

    // 省+市的拼接
    const cz = await call('POST', '/api/context/suppliers', { name: '沧州大巴', category: 'transport', contact: { person: '赵', phone: '13722222222', address: '河北省沧州市运河区解放路 8 号' } });
    assert.equal(cz.statusCode, 201);
    const items2 = (await call('GET', '/api/context/suppliers')).json().items;
    assert.equal(items2.find((s) => s.name === '沧州大巴').regionDisplay, '河北省沧州市');

    // 搜索命中电话 / 联系人 / 地址
    for (const [needle, expectName] of [['1380000', '阳光农场'], ['王经理', '阳光农场'], ['车队大院', '滨海车队'], ['1391111', '滨海车队']]) {
      const hits = (await call('GET', `/api/context/suppliers?q=${encodeURIComponent(needle)}`)).json();
      assert.equal(hits.total, 1, `搜索「${needle}」`);
      assert.equal(hits.items[0].name, expectName);
    }
    // 地址派生的所在地也能搜到（滨海车队本身 region 为空）
    const byRegion = (await call('GET', `/api/context/suppliers?q=${encodeURIComponent('天津市')}`)).json();
    assert.deepEqual(byRegion.items.map((s) => s.name), ['滨海车队']);
    // region 过滤同样命中派生值
    const filtered = (await call('GET', `/api/context/suppliers?region=${encodeURIComponent('天津市')}`)).json();
    assert.deepEqual(filtered.items.map((s) => s.name), ['滨海车队']);
  });

  test('批量删除：每家独立结算，连带删掉服务和报价；版本不对的那家跳过并说明', async () => {
    const { call } = fresh();
    const a = await seedSupplier(call, A, { name: '阳光农场' });
    const b = await seedSupplier(call, A, { name: '月光牧场' });
    const c = await seedSupplier(call, A, { name: '星辰营地' });
    // b 的资料期间被人改过一次，手里拿的是旧版本号
    const list = (await call('GET', '/api/context/suppliers')).json();
    const revOf = (id) => list.items.find((s) => s.supplierId === id).revision;

    const res = await call('POST', '/api/context/suppliers/batch-delete', {
      items: [
        { supplierId: a.supplierId, expectedRevision: revOf(a.supplierId) },
        { supplierId: b.supplierId, expectedRevision: revOf(b.supplierId) + 5 },
        { supplierId: 'sp_0000000000000000', expectedRevision: 1 },
        { supplierId: c.supplierId, expectedRevision: revOf(c.supplierId) },
      ],
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().deleted, 2);
    assert.equal(res.json().skipped, 2);
    const outcomeOf = (id) => res.json().results.find((r) => r.supplierId === id);
    assert.equal(outcomeOf(a.supplierId).outcome, 'deleted');
    assert.equal(outcomeOf(c.supplierId).outcome, 'deleted');
    assert.equal(outcomeOf(b.supplierId).outcome, 'skipped');
    assert.match(outcomeOf(b.supplierId).reason, /刷新/);
    assert.equal(outcomeOf('sp_0000000000000000').outcome, 'skipped');

    // 删掉的供应商连带服务、报价都没了；跳过的那家原样保留
    assert.equal((await call('GET', `/api/context/suppliers/${a.supplierId}`)).statusCode, 404);
    assert.equal((await call('GET', `/api/context/services/${a.serviceId}`)).statusCode, 404);
    const remaining = (await call('GET', `/api/context/suppliers/${b.supplierId}`)).json();
    assert.equal(remaining.services.length, 1);
    const rest = (await call('GET', '/api/context/suppliers')).json();
    assert.equal(rest.total, 1, '只剩被跳过的月光牧场');
    assert.equal(rest.items[0].name, '月光牧场');

    // Agent 一律不能批量删
    const denied = await call('POST', '/api/context/suppliers/batch-delete', { items: [{ supplierId: b.supplierId, expectedRevision: 2 }] }, AGENT);
    assert.equal(denied.statusCode, 403);
  });
});

describe('Agent 只读与联系方式', () => {
  test('Agent 写企业库一律 403；Agent 读到的供应商没有电话和地址', async () => {
    const { call } = fresh();
    const { supplierId, serviceId, quoteId } = await seedSupplier(call);
    for (const [method, url, body] of [
      ['POST', '/api/context/suppliers', { name: 'X', category: 'base' }],
      ['PATCH', `/api/context/suppliers/${supplierId}`, { expectedRevision: 1, region: 'Y' }],
      ['POST', `/api/context/services/${serviceId}/quotes`, { audience: 'teacher', amount: '1', priceSource: 'quote' }],
      ['POST', `/api/context/quotes/${quoteId}/confirm`, { expectedRevision: 1 }],
      ['PUT', '/api/context/profile', { expectedRevision: 0, companyName: 'Z' }],
    ]) {
      const res = await call(method, url, body, AGENT);
      assert.equal(res.statusCode, 403, `${method} ${url}: ${res.body}`);
      assert.equal(res.json().error, 'user_only');
    }
    const asAgent = (await call('GET', `/api/context/suppliers/${supplierId}`, undefined, AGENT)).json();
    assert.equal(asAgent.supplier.contact.phone, null);
    assert.equal(asAgent.supplier.contact.address, null);
    assert.equal(asAgent.supplier.contactRedacted, true);
    assert.ok(!JSON.stringify(asAgent).includes('13800000000'));
    const list = (await call('GET', '/api/context/suppliers', undefined, AGENT)).json();
    assert.ok(!JSON.stringify(list).includes('13800000000'));
    const asUser = (await call('GET', `/api/context/suppliers/${supplierId}`)).json();
    assert.equal(asUser.supplier.contact.phone, '13800000000');
  });
});

describe('租户隔离', () => {
  test('企业 B 不能通过编号、列表、检索、原文下载、匹配访问企业 A 的资料', async () => {
    const { app, call } = fresh();
    const { supplierId, serviceId, quoteId } = await seedSupplier(call, A);
    const docx = await buildDocx(['天津五年级劳动教育一日研学方案', '农耕实践课程安排在上午。']);
    const up = await upload(app, '/api/context/references', { name: '劳动教育方案.docx', data: docx }, { tags: '劳动教育' }, A);
    assert.equal(up.statusCode, 201, up.body);
    const documentId = up.json().document.documentId;

    for (const url of [`/api/context/suppliers/${supplierId}`, `/api/context/quotes/${quoteId}/impact`, `/api/context/references/${documentId}`, `/api/context/references/${documentId}/file`]) {
      assert.equal((await call('GET', url, undefined, B)).statusCode, 404, url);
    }
    assert.equal((await call('POST', `/api/context/services/${serviceId}/quotes`, { audience: 'teacher', amount: '1', priceSource: 'quote' }, B)).statusCode, 404);
    assert.equal((await call('GET', '/api/context/suppliers', undefined, B)).json().total, 0);
    assert.equal((await call('GET', '/api/context/references', undefined, B)).json().total, 0);
    assert.equal((await call('GET', `/api/context/references/search?q=${encodeURIComponent('农耕')}`, undefined, B)).json().hits.length, 0);
    assert.equal((await call('GET', '/api/context/match?category=base', undefined, B)).json().items.length, 0);
    assert.equal((await call('GET', '/api/context/overview', undefined, B)).json().suppliers.count, 0);

    // 企业 B 的项目也不能选企业 A 的服务
    const projectB = await createProject(app, B);
    const docB = await planningRev(call, projectB, B);
    const sel = await call('POST', `/api/projects/${projectB}/planning/hub-select`, { expectedRevision: docB.revision, serviceId, quoteId, quantity: 10 }, B);
    assert.equal(sel.statusCode, 404, sel.body);
  });
});

describe('策划工作台联动', () => {
  test('选用企业库报价存快照；报价改了快照不变、状态显示变化；未锁定可采用新报价', async () => {
    const { app, call } = fresh();
    const { serviceId, quoteId } = await seedSupplier(call, A, { amount: '35' });
    const projectId = await createProject(app);
    const doc0 = await planningRev(call, projectId);
    const sel = await call('POST', `/api/projects/${projectId}/planning/hub-select`, { expectedRevision: doc0.revision, serviceId, quoteId, quantity: 200, idempotencyKey: 'select-0001' });
    assert.equal(sel.statusCode, 200, sel.body);
    const itemId = sel.json().itemId;
    assert.ok(itemId);

    // 幂等：同一个键重复提交只生效一次
    const replay = await call('POST', `/api/projects/${projectId}/planning/hub-select`, { expectedRevision: doc0.revision, serviceId, quoteId, quantity: 200, idempotencyKey: 'select-0001' });
    assert.equal(replay.statusCode, 200);
    assert.equal(replay.json().replayed, true);

    let doc = await planningRev(call, projectId);
    const items = doc.budgetItems ?? doc.doc?.budgetItems;
    assert.equal(items.length, 1);
    assert.equal(items[0].unitPriceMinor, 3500);
    assert.equal(items[0].hubRef.quoteRevision, 1);
    assert.equal(items[0].hubRef.snapshot.amountMinor, 3500);

    // 企业库改价：35 → 45
    const rev = await call('POST', `/api/context/quotes/${quoteId}/revisions`, { expectedRevision: 1, amount: '45', priceSource: 'quote', validUntil: '2099-12-31' });
    assert.equal(rev.statusCode, 201, rev.body);
    doc = await planningRev(call, projectId);
    assert.equal((doc.budgetItems ?? doc.doc.budgetItems)[0].unitPriceMinor, 3500, '项目快照不被企业库更新覆盖');

    const status = (await call('GET', `/api/projects/${projectId}/planning/hub-status`)).json();
    const st = status.items.find((x) => x.itemId === itemId);
    assert.equal(st.changed, true);
    assert.equal(st.snapshotAmountMinor, 3500);
    assert.equal(st.currentAmountMinor, 4500);

    const impact = (await call('GET', `/api/context/quotes/${quoteId}/impact`)).json();
    assert.equal(impact.projects.length, 1);
    assert.equal(impact.projects[0].deltaMinor, 1000);
    assert.equal(impact.projects[0].deltaTotalMinor, 200000, '200 人 × 10 元 = 2000 元');

    // Agent 不能采用新报价
    const agentRefresh = await call('POST', `/api/projects/${projectId}/planning/hub-refresh`, { expectedRevision: doc.revision, itemId }, AGENT);
    assert.equal(agentRefresh.statusCode, 403);
    const refresh = await call('POST', `/api/projects/${projectId}/planning/hub-refresh`, { expectedRevision: doc.revision, itemId });
    assert.equal(refresh.statusCode, 200, refresh.body);
    doc = await planningRev(call, projectId);
    const after = (doc.budgetItems ?? doc.doc.budgetItems)[0];
    assert.equal(after.unitPriceMinor, 4500);
    assert.equal(after.hubRef.quoteRevision, 2);
  });

  test('已确认价格的成本项锁定，不能自动改价', async () => {
    const { app, call } = fresh();
    const { serviceId, quoteId } = await seedSupplier(call, A, { amount: '35' });
    const projectId = await createProject(app);
    let doc = await planningRev(call, projectId);
    const sel = await call('POST', `/api/projects/${projectId}/planning/hub-select`, { expectedRevision: doc.revision, serviceId, quoteId, quantity: 200 });
    const itemId = sel.json().itemId;
    doc = await planningRev(call, projectId);
    const pin = await call('PATCH', `/api/projects/${projectId}/planning`, { expectedRevision: doc.revision, budget: { upsert: [{ itemId, priceSource: 'confirmed' }] } });
    assert.equal(pin.statusCode, 200, pin.body);
    await call('POST', `/api/context/quotes/${quoteId}/revisions`, { expectedRevision: 1, amount: '45', priceSource: 'quote' });
    doc = await planningRev(call, projectId);
    const st = (await call('GET', `/api/projects/${projectId}/planning/hub-status`)).json().items[0];
    assert.equal(st.locked, true);
    const refresh = await call('POST', `/api/projects/${projectId}/planning/hub-refresh`, { expectedRevision: doc.revision, itemId });
    assert.equal(refresh.statusCode, 409);
    assert.equal(refresh.json().error, 'snapshot_locked');
    assert.equal((await call('GET', `/api/context/quotes/${quoteId}/impact`)).json().projects[0].locked, true);
  });

  test('普通修改不能伪造企业库快照', async () => {
    const { app, call } = fresh();
    const projectId = await createProject(app);
    const doc = await planningRev(call, projectId);
    const res = await call('PATCH', `/api/projects/${projectId}/planning`, { expectedRevision: doc.revision, budget: { upsert: [{ category: 'base', name: '假报价', quantity: 1, unitPrice: '1', hubRef: { supplierId: 'sp_x', serviceId: 'sv_x', quoteId: 'qt_x', quoteRevision: 1, snapshot: { amountMinor: 1 } } }] } });
    assert.equal(res.statusCode, 200, res.body);
    const after = await planningRev(call, projectId);
    assert.equal((after.budgetItems ?? after.doc.budgetItems)[0].hubRef, undefined);
  });

  test('待询价报价进入预算是未核算，不当 0，预算不完整', async () => {
    const { app, call } = fresh();
    const { serviceId, quoteId } = await seedSupplier(call, A, { amount: undefined, priceState: 'pending_inquiry' });
    const projectId = await createProject(app);
    const doc = await planningRev(call, projectId);
    const sel = await call('POST', `/api/projects/${projectId}/planning/hub-select`, { expectedRevision: doc.revision, serviceId, quoteId, quantity: 200 });
    assert.equal(sel.statusCode, 200, sel.body);
    const after = await planningRev(call, projectId);
    assert.equal((after.budgetItems ?? after.doc.budgetItems)[0].unitPriceMinor, null);
    assert.equal(after.budget.complete, false);
    assert.equal(after.budget.unpricedCount, 1);
  });
});

describe('参考库', () => {
  test('上传 docx 建索引，检索带出处；不支持的格式只存档；删除后检索不到', async () => {
    const { app, call } = fresh();
    const docx = await buildDocx(['天津五年级劳动教育一日研学方案', '上午安排农耕实践课程，下午面包制作。', '安全预案：每 20 名学生配 1 名导师。']);
    const up = await upload(app, '/api/context/references', { name: '劳动教育方案.docx', data: docx }, { tags: '劳动教育,天津', docType: 'proposal' });
    assert.equal(up.statusCode, 201, up.body);
    const document = up.json().document;
    assert.equal(document.indexStatus, 'indexed');
    assert.deepEqual(document.tags, ['劳动教育', '天津']);

    const hits = (await call('GET', `/api/context/references/search?q=${encodeURIComponent('面包制作')}`)).json().hits;
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].documentId, document.documentId);
    assert.match(hits[0].locator, /^第 \d+(–\d+)? (段|页)$/);
    assert.ok(hits[0].snippet.includes('面包'));

    const ppt = await upload(app, '/api/context/references', { name: '宣讲.pptx', data: Buffer.from('not really a ppt') });
    assert.equal(ppt.statusCode, 201, ppt.body);
    assert.equal(ppt.json().document.indexStatus, 'unsupported');

    const file = await call('GET', `/api/context/references/${document.documentId}/file`);
    assert.equal(file.statusCode, 200);
    assert.equal(file.rawPayload.length, docx.length);

    const del = await call('DELETE', `/api/context/references/${document.documentId}?expectedRevision=1`);
    assert.equal(del.statusCode, 200, del.body);
    assert.equal((await call('GET', `/api/context/references/search?q=${encodeURIComponent('面包制作')}`)).json().hits.length, 0);
    assert.equal((await call('GET', `/api/context/references/${document.documentId}/file`)).statusCode, 404);
  });
});

describe('企业档案与概览', () => {
  test('档案带版本保存；利润目标越界被拒绝；概览数字真实', async () => {
    const { call } = fresh();
    const empty = (await call('GET', '/api/context/profile')).json();
    assert.equal(empty.profile.revision, 0);
    assert.ok(empty.notice.includes('不能覆盖安全'));
    const bad = await call('PUT', '/api/context/profile', { expectedRevision: 0, marginTargetPercent: 120 });
    assert.equal(bad.statusCode, 400);
    const ok = await call('PUT', '/api/context/profile', { expectedRevision: 0, companyName: '示例研学', marginTargetPercent: 25, policies: [{ title: '师生比', content: '每 20 名学生至少 1 名导师', kind: 'hard_rule' }] });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().profile.revision, 1);
    assert.equal((await call('PUT', '/api/context/profile', { expectedRevision: 0, companyName: '旧' })).statusCode, 409);

    await seedSupplier(call, A, { validUntil: '2020-01-01' });
    const ov = (await call('GET', '/api/context/overview')).json();
    assert.equal(ov.suppliers.count, 1);
    assert.equal(ov.suppliers.expiredQuotes, 1);
    assert.equal(ov.profile.revision, 1);
    assert.equal(ov.profile.filledFields, 3);
  });

  test('匹配：容量不足、未登记如实标出', async () => {
    const { call } = fresh();
    await seedSupplier(call, A);
    const res = (await call('GET', '/api/context/match?category=base&headcount=500&ageGroup=primary', undefined, AGENT)).json();
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].fit.capacity, 'insufficient');
    assert.equal(res.items[0].fit.ageGroup, 'ok');
    assert.ok(!JSON.stringify(res).includes('13800000000'));
  });
});
