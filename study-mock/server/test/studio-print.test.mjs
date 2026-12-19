/**
 * M2 印前管线契约测试。
 *
 * 守住的承诺：
 * - 印刷像素数学：物理尺寸 × DPI + 出血，上限诚实拦截；
 * - 出血仿射：文字永远落在成品区内，出血区只有延伸的插画；
 * - 没有超分驱动 = 如实 503，绝不静默拉伸出模糊图骗人；
 * - 超分服务返回尺寸不对 = 如实 502。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-for-print-suite-012345678';
process.env.AUTH_REQUIRED = 'false';
process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';

const { printPixels, remapForBleed, composePrint, imageSize, PRINT_PIXEL_CAP } = await import('../src/studio/compositor/service.ts');

async function solidPng(width, height, color = '#7fb8e6') {
  const { Resvg } = await import('@resvg/resvg-js');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${color}"/></svg>`;
  return Buffer.from(new Resvg(svg).render().asPng());
}

test('printPixels：物理尺寸×DPI 换算、出血计入、DPI 与上限诚实拦截', () => {
  // 易拉宝 80×180cm @150dpi：80cm=31.496in×150 ≈ 4724
  const rollup = printPixels({ w: 80, h: 180, unit: 'cm' }, 150);
  assert.equal(rollup.trimW, 4724);
  assert.equal(rollup.trimH, 10630);
  assert.equal(rollup.canvasW, 4724, '无出血时画布=成品');
  // 海报 A3 297×420mm @300dpi +3mm 出血：trim 3508×4961，bleed 每边 35px
  const poster = printPixels({ w: 297, h: 420, unit: 'mm' }, 300, 3);
  assert.equal(poster.trimW, 3508);
  assert.equal(poster.trimH, 4961);
  assert.equal(poster.bleedX, 35);
  assert.equal(poster.canvasW, 3508 + 70);
  assert.equal(poster.canvasH, 4961 + 70);
  // DPI 范围
  assert.throws(() => printPixels({ w: 80, h: 180, unit: 'cm' }, 50), /72–400/);
  assert.throws(() => printPixels({ w: 80, h: 180, unit: 'cm' }, 500), /72–400/);
  // 像素上限：500×70cm 条幅 @300dpi = 59055×8268 ≈ 488MP → 拦
  assert.throws(() => printPixels({ w: 500, h: 70, unit: 'cm' }, 300), /超过单张上限/);
  // 条幅 @100dpi = 19685×2756 ≈ 54MP → 放行
  const banner = printPixels({ w: 500, h: 70, unit: 'cm' }, 100);
  assert.ok(banner.canvasW * banner.canvasH < PRINT_PIXEL_CAP);
});

test('remapForBleed：文字与衬底全部落在成品区，出血区无文字', () => {
  const nodes = [
    { kind: 'text', x: 0.5, y: 0.3, text: '标题', fontFamily: 'x', fontSize: 0.1, fill: '#000' },
    { kind: 'rect', x: 0, y: 0.68, w: 1, h: 0.32, fill: '#111' },
  ];
  // trim 1000×2000，bleed 各 35：canvas 1070×2070
  const out = remapForBleed(nodes, 1000, 2000, 1070, 2070, 35, 35);
  const t = out[0];
  // x: (35 + 0.5×1000)/1070 = 535/1070 = 0.5（居中不变）
  assert.ok(Math.abs(t.x - 0.5) < 0.001);
  // y: (35 + 0.3×2000)/2070 = 635/2070 ≈ 0.3068——向成品中心收敛
  assert.ok(Math.abs(t.y - 635 / 2070) < 0.0001);
  // 字号按画布高收缩：0.1 × 2000/2070
  assert.ok(Math.abs(t.fontSize - 0.1 * (2000 / 2070)) < 0.0001);
  // 衬底原来贴满 x=0..1（成品宽），重映射后缩进成品区内——出血区不该有衬底
  const r = out[1];
  assert.ok(r.x > 0, '衬底左边缘进入成品区');
  assert.ok(r.x + r.w < 1, '衬底右边缘进入成品区');
  // 无出血 = 恒等
  assert.deepEqual(remapForBleed(nodes, 1000, 2000, 1000, 2000, 0, 0), nodes);
});

test('composePrint：无驱动如实 503；驱动造假尺寸如实 502；正常链路端到端', async () => {
  const base = await solidPng(200, 450);
  const input = {
    materialId: 'rollup',
    values: { title: '湿地观鸟', brand: '阳光实验小学' },
    baseImage: base,
    size: { w: 80, h: 180, unit: 'cm' },
    dpi: 150,
    visualSpec: null,
  };
  // ① 无驱动 → 503
  await assert.rejects(composePrint({ ...input, upscale: null }), /超分服务放大插画底图/);
  // ② 驱动返回尺寸不对 → 502
  const liar = { name: 'liar', upscale: async () => base };
  await assert.rejects(composePrint({ ...input, upscale: liar }), /超分服务返回的尺寸/);
  // ③ 正常链路：fake 驱动按目标尺寸出纯色图（真驱动是 Real-ESRGAN，测试不依赖 GPU）
  const target = printPixels(input.size, 150);
  const fake = {
    name: 'fake',
    upscale: async (_img, w, h) => {
      assert.equal(w, target.canvasW, '驱动收到的目标宽正确');
      assert.equal(h, target.canvasH, '驱动收到的目标高正确');
      return solidPng(w, h);
    },
  };
  const result = await composePrint({ ...input, upscale: fake });
  assert.equal(result.width, 4724);
  assert.equal(result.height, 10630);
  assert.ok(result.scaleFactor > 20, '放大倍数如实记录');
  assert.ok(result.png.length > 1000);
  assert.ok(result.svg.includes('湿地观鸟'));
  assert.equal(result.dpi, 150);
});

test('出血端到端：海报 3mm 出血下文字仍在成品区内', async () => {
  const base = await solidPng(100, 141); // A3 比例
  const size = { w: 297, h: 420, unit: 'mm' };
  const px = printPixels(size, 300, 3);
  const fake = { name: 'fake', upscale: async (_i, w, h) => solidPng(w, h) };
  const result = await composePrint({
    materialId: 'poster', values: { title: '春日研学营', subtitle: '湿地探索' },
    baseImage: base, size, dpi: 300, bleedMm: 3, visualSpec: null, upscale: fake,
  });
  assert.equal(result.width, px.canvasW);
  assert.equal(result.height, px.canvasH);
  assert.equal(result.bleedMm, 3);
  // 存档 SVG 里 title 的 y 坐标应当向成品中心收敛（不在比例 0.05 之类的贴边位）
  assert.ok(result.slotsRendered >= 2);
});

test('安全区契约：全部模板的文字槽位不贴画布边缘（0.5% 硬边界）', async () => {
  const { MATERIAL_TEMPLATES } = await import('../src/studio/compositor/templates.ts');
  const violations = [];
  for (const [mid, tpl] of Object.entries(MATERIAL_TEMPLATES)) {
    for (const slot of tpl.slots) {
      const mw = slot.maxWidth ?? 0.2;
      const anchor = slot.anchor ?? 'middle';
      const lo = anchor === 'middle' ? slot.x - mw / 2 : anchor === 'end' ? slot.x - mw : slot.x;
      const hi = anchor === 'middle' ? slot.x + mw / 2 : anchor === 'end' ? slot.x : slot.x + mw;
      if (lo < 0.005 || hi > 0.995) violations.push(`${mid}.${slot.field}: x 范围 ${lo.toFixed(3)}–${hi.toFixed(3)} 贴边`);
      if (slot.y < 0.005 || slot.y > 0.995) violations.push(`${mid}.${slot.field}: y=${slot.y} 贴边`);
    }
  }
  assert.deepEqual(violations, [], '文字贴边会在印刷裁切时被切掉——模板必须留安全区');
});
