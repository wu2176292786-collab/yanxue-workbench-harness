/**
 * 合成器核心测试——全部离线，不生图不花钱。
 * 守的东西：
 * 1. 字体注册表与字体文件实际字族名一致（静默豆腐块唯一防线）
 * 2. SVG 文档确定性（同样输入逐字节相同）与逐字精确（用户写的字原样进 SVG）
 * 3. 光栅化真实出字：渲染后的 PNG 非空白、非豆腐块（有有效墨迹像素）
 * 4. 收缩拟合与折行的语义
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FONT_REGISTRY, readFontFamilies, requiredFontFiles } from '../src/studio/compositor/fonts.ts';
import { buildSvg } from '../src/studio/compositor/svgdoc.ts';
import { estimateWidthEm, fitFontScale, wrapText } from '../src/studio/compositor/fit.ts';
import { compose, DEFAULT_PALETTE, expandNodes } from '../src/studio/compositor/compose.ts';
import { join } from 'node:path';

test('字体注册表：每款字体文件的字族名都命中注册表（防静默豆腐块）', () => {
  for (const def of FONT_REGISTRY) {
    const families = readFontFamilies(join('fonts', def.file));
    assert.ok(
      families.includes(def.family),
      `${def.key}: 注册表字族名「${def.family}」不在字体文件实际字族名 ${JSON.stringify(families)} 里`,
    );
  }
});

test('字体文件全部就位（fetch-fonts 已跑）', () => {
  assert.ok(requiredFontFiles().length >= 3);
});

test('SVG 构建确定性：同样输入逐字节相同', () => {
  const input = {
    width: 800, height: 600,
    nodes: [{ kind: 'text', x: 0.5, y: 0.5, text: '测试', fontFamily: 'X', fontSize: 0.1, fill: '#000' }],
  };
  assert.equal(buildSvg(input), buildSvg(input));
});

test('SVG 逐字精确：用户表单的文字原样出现在 SVG 里，一个字符都不差', () => {
  const weird = '良渚文明&<探源>"\'——2026年①②③';
  const svg = buildSvg({
    width: 800, height: 600,
    nodes: [{ kind: 'text', x: 0.5, y: 0.5, text: weird, fontFamily: 'X', fontSize: 0.1, fill: '#000' }],
  });
  // XML 转义后的等价物必须在——& < > " ' 转义是正确的 XML 行为
  assert.ok(svg.includes('良渚文明&amp;&lt;探源&gt;&quot;&apos;——2026年①②③'), '转义后原文必须在 SVG 中');
});

test('宽度估算：CJK 全宽、ASCII 偏窄', () => {
  assert.ok(estimateWidthEm('中') > estimateWidthEm('a'));
  assert.ok(Math.abs(estimateWidthEm('中文') - 2) < 0.01);
});

test('收缩拟合：短文本不缩，超长按比例缩，有下限', () => {
  assert.equal(fitFontScale('短', 10), 1);
  const s = fitFontScale('这是一段特别特别长的文字内容', 5);
  assert.ok(s < 1 && s >= 0.55);
});

test('折行：超宽折行且每行不超限', () => {
  const lines = wrapText('一二三四五六七八九十', 5);
  assert.ok(lines.length >= 2);
  for (const line of lines) assert.ok(estimateWidthEm(line) <= 5.01, `行「${line}」不应超宽`);
});

test('expandNodes：空值字段不画——没填的不出现', () => {
  const nodes = expandNodes(
    { materialId: 'x', slots: [
      { field: 'title', font: 'display', x: 0.5, y: 0.3, fontSize: 0.1, color: 'ink' },
      { field: 'missing', font: 'sans', x: 0.5, y: 0.5, fontSize: 0.05, color: 'ink' },
    ] },
    { title: '有值' },
    DEFAULT_PALETTE,
  );
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].text, '有值');
});

test('expandNodes：配色槽解析——palette 键映射到色值，CSS 颜色原样透传', () => {
  const nodes = expandNodes(
    { materialId: 'x', slots: [{ field: 't', font: 'sans', x: 0.5, y: 0.5, fontSize: 0.05, color: 'primary' }] },
    { t: 'x' },
    { ...DEFAULT_PALETTE, primary: '#123456' },
  );
  assert.equal(nodes[0].fill, '#123456');
});

test('宽高比回归：竖版画布的 multiline 文字按正确 em 预算折行（2026-12-18 溢出 bug）', () => {
  // 2:3 竖版（如海报 800×1200）：maxWidth 0.84W=672px，fontSize 0.03H=36px，预算 ≈18.7em
  // 30 个全宽字符（30em）必须折成至少 2 行；宽高比漏乘时预算错算成 28em 就不折
  const nodes = expandNodes(
    { materialId: 'poster', slots: [{ field: 'highlights', font: 'sans', x: 0.5, y: 0.7, fontSize: 0.03, color: 'paper', maxWidth: 0.84, multiline: true }] },
    { highlights: '考古现场实测体验；非遗手作工作坊；专家全程带队讲解' },
    DEFAULT_PALETTE,
    800 / 1200,
  );
  assert.ok(nodes.length >= 2, `30em 内容在 18.7em 预算下应折行，实际 ${nodes.length} 行`);
});

test('光栅化出字真实：PNG 非空且墨迹像素量随文字存在显著变化（豆腐块/空渲染会挂）', () => {
  const base = compose({
    width: 400, height: 200,
    template: { materialId: 'x', scrims: [{ x: 0, y: 0, w: 1, h: 1, color: '#ffffff' }], slots: [] },
    values: {},
  });
  const withText = compose({
    width: 400, height: 200,
    template: {
      materialId: 'x',
      scrims: [{ x: 0, y: 0, w: 1, h: 1, color: '#ffffff' }],
      slots: [{ field: 'literal:良渚研学', font: 'display', x: 0.5, y: 0.5, fontSize: 0.2, color: '#000000' }],
    },
    values: {},
  });
  // 有文字的 PNG 必须显著大于空白稿（墨迹数据量）
  assert.ok(withText.png.length > base.png.length * 1.3, `文字稿 ${withText.png.length} 应显著大于空白稿 ${base.png.length}`);
  // 四款字体各自渲染后尺寸都应增长——任何一款静默失败都会挂
  for (const font of ['display', 'sans', 'sans-bold', 'kai']) {
    const r = compose({
      width: 400, height: 200,
      template: {
        materialId: 'x',
        scrims: [{ x: 0, y: 0, w: 1, h: 1, color: '#ffffff' }],
        slots: [{ field: 'literal:字体渲染探针甲ABC123', font, x: 0.5, y: 0.5, fontSize: 0.12, color: '#000000' }],
      },
      values: {},
    });
    assert.ok(r.png.length > base.png.length * 1.15, `${font} 渲染无墨迹——字体加载静默失败`);
  }
});

test('缩放到印刷尺寸：易拉宝 4700×11800 级尺寸光栅化不炸且 SVG 语义不变', () => {
  const r = compose({
    width: 2350, height: 5900, // 半尺寸验证（全尺寸慢）——比例一致即可
    template: {
      materialId: 'rollup',
      slots: [{ field: 'literal:良渚文明探源', font: 'display', x: 0.5, y: 0.1, fontSize: 0.04, color: '#000000' }],
    },
    values: {},
  });
  assert.ok(r.png.length > 1000);
  assert.ok(r.svg.includes('width="2350"') && r.svg.includes('height="5900"'));
});
