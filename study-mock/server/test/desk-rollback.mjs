import assert from 'node:assert/strict';
import JSZip from 'jszip';

// 供隔离浏览器演练复用。open 必须重用同一目录和账号，不能从备份重新播种。
export async function exerciseRollback({app, open, A, B, url, observe = async () => {}}) {
  const request = async (path, headers = A, payload, expected = 200) => {
    const res = await app.inject({url:path, headers, method:payload ? 'POST' : 'GET', payload});
    assert.equal(res.statusCode, expected, path + ' ' + res.body.slice(0, 180));
    return res;
  };
  const read = async () => (await request(url)).json();
  const flag = async enabled => assert.equal((await request('/api/studio/desk')).json().enabled, enabled);
  await flag(true);
  let doc = await read();
  async function send(command, payload) {
    doc = (await request(url, A, {revision:doc.revision, command, payload})).json();
  }

  await send('createItem', {materialId:'poster'});
  const itemId = doc.state.items[0].id;
  const design = title => ({title, background:null});
  await send('saveDraft', {itemId, version:0, design:design('湿地初稿')});
  const requests = [];
  for (const [mode, model, cap] of [['text','copy',1], ['single','ink',2]]) {
    const line = {itemId, version:1, model, quantity:1, useReference:false};
    await send('quoteGeneration', {mode, visualVersion:0, lines:[line]});
    const quote = doc.state.quotes.at(-1);
    await send('approveGeneration', {quoteId:quote.id, cap});
    const payload = {quoteId:quote.id, lineId:quote.lines[0].id, entry:'desk'};
    requests.push({revision:doc.revision, command:'submitGeneration', payload:{...payload, entry:'studio'}});
    const previous = process.env.YX_DESK_TEST_OUTCOME;
    try {
      process.env.YX_DESK_TEST_OUTCOME = mode === 'text' ? 'success' : 'unknown';
      await send('submitGeneration', payload);
    } finally {
      if (previous === undefined) delete process.env.YX_DESK_TEST_OUTCOME;
      else process.env.YX_DESK_TEST_OUTCOME = previous;
    }
  }
  const conflict = {itemId, version:1, expectedActorId:doc.access.actorId, design:design('湖边观察')};
  const revision = doc.revision;
  await send('saveDraft', {itemId, version:1, design:design('山谷观察')});
  await request(url, A, {revision, command:'saveDraft', payload:conflict}, 409);
  await send('copyDraft', conflict);
  const review = {itemId, version:2};
  await send('submitReview', review);
  await send('commentReview', {...review, level:'suggestion', text:'内部意见待核对'});
  const before = (await read()).state;
  assert.deepEqual(before.items.map(i => i.versions.at(-1).design.title), ['山谷观察','湖边观察']);
  assert.deepEqual(before.jobs.map(j => j.status), ['succeeded','unknown']);
  assert.deepEqual(before.quotes.map(q => [q.approvedBy, q.cap]), [[doc.access.actorId,1],[doc.access.actorId,2]]);
  assert.deepEqual([before.testSpent, before.testHeld], [1,2]);
  const result = url + '/results/' + before.jobs[0].results[0];
  const text = (await request(result)).body;
  const delivery = {actorId:doc.access.actorId, revision:doc.revision, mode:'review', lines:[{...review, status:'review'}]};
  async function download() {
    const bytes = (await request(url+'/bundle', A, delivery)).rawPayload;
    const zip = await JSZip.loadAsync(bytes, {checkCRC32:true});
    const name = '001-宣传海报-第2版-审稿.png';
    assert.deepEqual(Object.keys(zip.files), [name,'审稿清单.csv']);
    const csv = await zip.file('审稿清单.csv').async('string');
    assert.doesNotMatch(csv, /湖边观察|内部意见|湿地初稿/);
    return {bytes, csv, png:await zip.file(name).async('nodebuffer')};
  }
  const archive = await download();
  await request(url, B, undefined, 404);
  await observe('enabled', app, before, archive);

  await app.close();
  app = open(false);
  await flag(false);
  await request(url, A, undefined, 404);
  await request(url, A, requests[1], 404);
  await request(result, A, undefined, 404);
  await request(url+'/bundle', A, delivery, 404);
  assert.equal((await request(url.replace(/desk$/, 'sheet'))).json().items.length, 0);
  await observe('off', app);

  await app.close();
  app = open(true);
  await flag(true);
  await request(url, B, undefined, 404);
  await request(result, B, undefined, 404);
  await request(url+'/bundle', B, delivery, 404);
  for (const retry of requests) await request(url, A, retry);
  const restored = (await read()).state;
  assert.deepEqual(restored, before);
  assert.equal((await request(result)).body, text);
  const second = await download();
  assert.deepEqual(second.png, archive.png);
  assert.equal(second.csv, archive.csv);
  await observe('restored', app, restored, second);

  const jobId = restored.jobs[1].id;
  await send('reconcileGeneration', {jobId});
  await send('reconcileGeneration', {jobId});
  const settled = (await read()).state;
  assert.deepEqual(settled.items, before.items);
  assert.deepEqual(settled.reviews, before.reviews);
  assert.deepEqual(settled.testDispatches, before.testDispatches);
  assert.deepEqual(settled.jobs.map(j => j.id), before.jobs.map(j => j.id));
  assert.match(settled.jobs[1].candidateReason, /第 2 版/);
  assert.deepEqual(settled.testLedger.map(row => row.jobId), before.jobs.map(j => j.id));
  assert.deepEqual([settled.testSpent, settled.testHeld], [3,0]);
  await observe('settled', app, settled);
  return {before, restored, settled};
}
