/** 出稿自检：只对算得出来的下结论；读不了的如实说没核对。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkOutput } from '../src/studio/check.ts';

const base = { materialId: 'poster', size: { w: 60, h: 90, unit: 'cm' }, values: { title: '湿地观鸟', highlights: '零距离观鸟' }, requestedRatio: '2:3', now: 1 };
const level = (check, key) => check.items.find((i) => i.key === key)?.level;

test('画幅对、成品比例对、精度够：只剩文字要人看', () => {
  const check = checkOutput({ ...base, size: { w: 21, h: 31.5, unit: 'cm' }, asset: { id: 'a_1', width: 2000, height: 3000 } });
  assert.deepEqual(['ratio', 'trim', 'print', 'text'].map((k) => level(check, k)), ['ok', 'ok', 'ok', 'unknown']);
  assert.equal(check.level, 'unknown');
  assert.match(check.items.at(-1).text, /没有自动核对，请逐字核对：.*「湿地观鸟」/);
  assert.deepEqual(check.pixels, { width: 2000, height: 3000 });
});

test('和请求的画幅不一致：提示可能不是这一行生成的那张', () => {
  const check = checkOutput({ ...base, asset: { id: 'a_1', width: 1024, height: 1024 } });
  assert.equal(level(check, 'ratio'), 'warn');
  assert.match(check.items.find((i) => i.key === 'ratio').text, /和请求的 2:3 不一致/);
  assert.equal(check.level, 'warn');
});

test('模型给不了成品比例（条幅 80:7 按 7:1 出）：提示要裁切或补边', () => {
  const check = checkOutput({ ...base, materialId: 'banner', size: { w: 800, h: 70, unit: 'cm' }, requestedRatio: '7:1', values: { title: '湿地观鸟' }, asset: { id: 'a_1', width: 3584, height: 512 } });
  assert.deepEqual([level(check, 'ratio'), level(check, 'trim')], ['ok', 'warn']);
  assert.match(check.items.find((i) => i.key === 'trim').text, /送印前要裁切或补边/);
});

test('印刷精度：条幅 75 PPI，胸牌 300 PPI，像素图独立处理', () => {
  const banner = checkOutput({ ...base, materialId: 'banner', size: { w: 800, h: 70, unit: 'cm' }, requestedRatio: null, asset: { id: 'a', width: 3584, height: 512 } });
  assert.match(banner.items.find((i) => i.key === 'print').text, /11.38 PPI，建议至少 75 PPI/);
  const badge = checkOutput({ ...base, materialId: 'badge', size: { w: 90, h: 130, unit: 'mm' }, requestedRatio: null, values: {}, asset: { id: 'a', width: 1024, height: 1536 } });
  assert.equal(level(badge, 'print'), 'warn');
  // 像素规格的物料（朋友圈图）不折算印刷精度
  const social = checkOutput({ ...base, size: { w: 1080, h: 1920, unit: 'px' }, requestedRatio: null, asset: { id: 'a', width: 1080, height: 1920 } });
  assert.equal(level(social, 'print'), undefined);
});

test('读不到像素：不下结论；没有要画的字：提醒看有没有多出来的字', () => {
  const check = checkOutput({ ...base, values: {}, asset: { id: 'a', width: 0, height: 0 } });
  assert.deepEqual(check.items.map((i) => [i.key, i.level]), [['pixels', 'unknown'], ['text', 'unknown']]);
  assert.match(check.items[1].text, /不应出现任何文字/);
  assert.equal(check.pixels, null);
});

test('精度按物料与两轴落位核算，不允许把 299.96 当 300', () => {
  const print = (materialId,w,h,width,height) => checkOutput({ ...base, materialId, size:{w,h,unit:'mm'}, asset:{id:'sample',width,height} }).items.find(i=>i.key==='print')
  assert.equal(print('rollup',800,2000,1600,4000).level,'warn')
  assert.equal(print('certificate',297,210,3508,2480).level,'warn')
  assert.equal(print('certificate',297,210,3508,2481).level,'ok')
  assert.equal(print('banner',8000,700,2048,179).level,'warn')
})
