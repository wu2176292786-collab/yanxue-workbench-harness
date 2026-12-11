/**
 * 生图能力表与模板中心的画幅建议（2026-12-11 比例修复）。
 *
 * 回归的是这条链路曾经的毛病：模板侧把比例写死成 1:1 / 3:2 / 2:3，工作台早已
 * 扩到 12 个比例，模板却仍然把 4:3、16:9、2:1 悄悄改成 3:2 / 2:3。现在两边读
 * 同一份能力表；这里同时盯着「实例入口那份实现」和「研学后端这份实现」算出
 * 同一个结果，避免两份算法各自漂移。
 *
 * 不连库、不起服务：只 import 纯函数（app.ts 需要 fastify，不在这里拉起来）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const sharedFile = join(repoRoot, 'study-mock', 'server', 'src', 'image-model-capabilities.json');

const {
  acceptsOf,
  caveatsFor,
  channelAspects,
  loadImageCapabilities,
  ratioOf,
} = await import('../src/templates/image-capabilities.ts');
const { channelAspectFor, channelAspectList, imageGenAspectFor } = await import('../src/templates/model.ts');
const { MATERIALS } = await import('../src/materials.ts');

const caps = loadImageCapabilities(sharedFile);
const ALL = caps.aspects.map((aspect) => aspect.label);
const H3 = 'minimax-H3';
const FLARE = 'gpt-image-2.6-flare';
const SUNBURST = 'gpt-image-2.6-sunburst';
const WITHOUT_7_1 = ALL.filter((label) => label !== '7:1');

describe('能力表：12 个比例各自映射到自己的 size', () => {
  test('标签 ↔ 像素一一对应，标签与像素自洽', () => {
    assert.equal(caps.aspects.length, 12);
    assert.equal(new Set(ALL).size, 12);
    assert.equal(new Set(caps.aspects.map((a) => a.size)).size, 12);
    assert.deepEqual(
      Object.fromEntries(caps.aspects.map((a) => [a.label, a.size])),
      {
        '1:1': '1024x1024',
        '3:2': '1536x1024',
        '7:5': '1584x1120',
        '4:3': '1152x864',
        '3:4': '864x1152',
        '2:3': '1024x1536',
        '16:9': '1536x864',
        '9:16': '864x1536',
        '2:1': '2048x1024',
        '3:1': '3072x1024',
        '7:1': '3584x512',
        '4:9': '1024x2304',
      },
    );
    for (const aspect of caps.aspects) {
      const [w, h] = aspect.size.split('x').map(Number);
      const label = ratioOf(aspect.label);
      // 7:5 用的是 A4 横版的 √2（1584x1120 ≈ 1.414），标签是约数，放宽到 2%。
      assert.ok(Math.abs(w / h - label) / label < 0.02, `${aspect.label} 与 ${aspect.size} 比例不一致`);
    }
  });

  test('minimax-H3 拒绝 7:1（宽高比超出 1:3–3:1），其余 11 个都接受', () => {
    assert.deepEqual(acceptsOf(caps, H3), WITHOUT_7_1);
    assert.deepEqual(caps.models[H3].rejects, { '7:1': '宽高比 7:1 超出上游要求的 1:3–3:1' });
    assert.deepEqual(caveatsFor(caps, H3), [{ label: '7:1', kind: 'rejects', reason: '宽高比 7:1 超出上游要求的 1:3–3:1' }]);
  });

  test('flare 不拒绝任何比例，但 3:1 / 7:1 会被上游改比例（提示用）', () => {
    assert.deepEqual(acceptsOf(caps, FLARE), ALL);
    const distorted = caveatsFor(caps, FLARE).filter((c) => c.kind === 'distorts').map((c) => c.label);
    assert.deepEqual(distorted, ['3:1', '7:1', '7:5']);
  });

  test('能力表里没有的模型只给 1:1 / 3:2 / 2:3', () => {
    assert.deepEqual(acceptsOf(caps, 'brand-new-model'), ['1:1', '3:2', '2:3']);
    assert.deepEqual(channelAspects(caps, ['brand-new-model']).map((a) => a.label), ['1:1', '3:2', '2:3']);
    assert.deepEqual(channelAspects(caps, [H3, 'brand-new-model']).map((a) => a.label), ['1:1', '3:2', '2:3']);
  });
});

describe('模板中心：不再只认 1:1 / 3:2 / 2:3', () => {
  test('通道比例 = 所有已知模型的交集：11 个，没有 7:1', () => {
    const list = channelAspectList();
    assert.deepEqual(list.map((a) => a.label), WITHOUT_7_1);
    assert.ok(!list.some((a) => a.label === '7:1'));
    for (const aspect of list) {
      assert.equal(aspect.size, caps.aspects.find((a) => a.label === aspect.label).size);
      assert.ok(aspect.ratio > 0);
    }
  });

  test('每种物料都拿到自己的最接近比例，而不是塌成三比例', () => {
    const labels = new Set();
    for (const id of Object.keys(MATERIALS)) {
      const aspect = channelAspectFor(id);
      assert.ok(WITHOUT_7_1.includes(aspect.label), `${id} 拿到了通道不提供的 ${aspect.label}`);
      assert.equal(imageGenAspectFor(id), aspect.label);
      labels.add(aspect.label);
    }
    // 写死三比例时这里只有 2–3 个值。
    assert.ok(labels.size >= 8, `只用到了 ${[...labels].join('、')}`);
    assert.ok(!labels.has('7:1'), '没有物料落到 H3 必然 400 的 7:1');
  });

  test('关键物料的比例：条幅 4:1 → 3:1，背景板 2:1 → 2:1，海报 2:3 → 2:3，手册 A5 → 2:3，手举牌 4:3 → 4:3', () => {
    assert.equal(channelAspectFor('banner').label, '3:1');
    assert.equal(channelAspectFor('banner').size, '3072x1024');
    assert.equal(channelAspectFor('backdrop').label, '2:1');
    assert.equal(channelAspectFor('poster').label, '2:3');
    // A5 竖版 148:210 ≈ 0.705：对数距离上 2:3（0.056）比 3:4（0.062）略近。
    assert.equal(channelAspectFor('handbook').label, '2:3');
    // 手举牌 400:300 = 4:3：以前只能拿 3:2，现在能拿自己的比例。
    assert.equal(channelAspectFor('sign').label, '4:3');
  });

  test('未知物料退回第一个比例而不是抛错', () => {
    assert.equal(channelAspectFor('not-a-material').label, '1:1');
  });
});

describe('与实例入口的实现交叉校验', () => {
  const entrypointModule = join(repoRoot, 'deploy', 'images', 'harness', 'image-capabilities.mjs');
  const describeIfPresent = existsSync(entrypointModule) ? describe : describe.skip;

  describeIfPresent('两边算出同一个结果（研学后端镜像里没有 deploy/，那里整组跳过）', () => {
    test('同一份数据、同样的模型组合 → 同样的比例表', async () => {
      const entry = await import(pathToFileURL(entrypointModule).href);
      assert.deepEqual(entry.loadImageCapabilities(sharedFile), caps);
      for (const ids of [undefined, [], [FLARE, SUNBURST, H3], [H3], [FLARE], ['brand-new-model'], [H3, 'brand-new-model']]) {
        assert.deepEqual(
          entry.channelAspects(entry.loadImageCapabilities(sharedFile), ids),
          channelAspects(caps, ids),
          `模型组合 ${JSON.stringify(ids)} 两边结果不一致`,
        );
      }
      assert.deepEqual(entry.ratioOf('7:5'), ratioOf('7:5'));
      assert.deepEqual(entry.acceptsOf(caps, H3), acceptsOf(caps, H3));
    });
  });
});
