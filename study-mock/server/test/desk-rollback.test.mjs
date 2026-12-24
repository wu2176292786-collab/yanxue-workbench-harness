import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshDesk } from './desk-fixture.mjs';
import { exerciseRollback } from './desk-rollback.mjs';

test('关闭新入口保留历史，恢复后跨入口重试不重派，迟到结果只属于原版本', async t => {
  const {app, open, A, B, url} = await freshDesk(t, {owner:true});
  const {before, restored, settled} = await exerciseRollback({app, open, A, B, url});
  assert.deepEqual(restored, before);
  assert.equal(settled.testDispatches.length, 2);
  assert.deepEqual(settled.testLedger.map(row => row.amount), [1, 2]);
  assert.equal(settled.testHeld, 0);
});

test('已入队任务跨关闭和恢复仍按原编号处理一次', async t => {
  const previous = process.env.YX_DESK_TEST_STEP_MS;
  // 将首次处理推迟到恢复后，避免依赖关停与定时器的先后顺序。
  process.env.YX_DESK_TEST_STEP_MS = '60000';
  const api = await freshDesk(t, {owner:true}).finally(() => {
    if (previous === undefined) delete process.env.YX_DESK_TEST_STEP_MS;
    else process.env.YX_DESK_TEST_STEP_MS = previous;
  });
  const {app, open, post, A, url} = api;
  let revision = 0;
  async function send(command, payload) {
    const res = await post(revision, command, payload);
    assert.equal(res.statusCode, 200, res.body.slice(0, 150));
    const doc = res.json();
    revision = doc.revision;
    return doc;
  }
  const itemId = (await send('createItem', {sizeIndex:3})).state.items[0].id;
  const draft = await send('saveDraft', {itemId, version:0, design:{title:'河流', background:null}});
  await send('confirmVisual', {template:'ridge', briefVersion:draft.brief.version, previousVersion:0, reference:null, logo:null});
  const line = {itemId, version:1, model:'ink', quantity:1, useReference:false};
  const quote = (await send('quoteGeneration', {mode:'batch', lines:[line], visualVersion:1})).state.quotes[0];
  await send('approveGeneration', {quoteId:quote.id, cap:2});
  const payload = {quoteId:quote.id, lineIds:[quote.lines[0].id], entry:'studio'};
  const first = (await send('submitBatch', payload)).state.jobs[0];
  assert.equal(first.status, 'queued');
  await app.close();
  const off = open(false);
  assert.equal((await off.inject({url, headers:A})).statusCode, 404);
  await off.close();
  const resumed = open(true);
  const retry = await resumed.inject({url, headers:A, method:'POST',
    payload:{revision, command:'submitBatch', payload:{...payload, entry:'desk'}}});
  assert.equal(retry.statusCode, 200);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const {state} = (await resumed.inject({url, headers:A})).json();
    if (state.jobs[0].status === 'succeeded') {
      assert.deepEqual(state.jobs.map(j => j.id), [first.id]);
      assert.deepEqual(state.jobs[0].timeline.map(e => e.status), ['queued','dispatched','processing','succeeded']);
      assert.deepEqual(state.testDispatches.map(d => d.jobId), [first.id]);
      assert.deepEqual(state.testLedger.map(d => [d.jobId,d.amount]), [[first.id,2]]);
      assert.equal(state.testHeld, 0);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  assert.fail('恢复后原排队任务未完成');
});
