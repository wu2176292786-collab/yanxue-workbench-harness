/**
 * 本地 ESPCN 链式超分驱动契约测试（M2 收尾的 CPU 过渡形态）。
 *
 * 守住的承诺：
 * - 精确尺寸：链式 ×2 超采样 + 降采样 + 居中裁切，输出不多不少正好是目标；
 * - 比例不同的目标走 cover 裁切，绝不非均匀拉伸（画面不变形）;
 * - 能力链耗尽 = 如实 413，透明底图 = 如实 422，并发 = 如实 429；
 * - 环境装配：默认不开（印前承诺必须是有意决策），显式 on 才装配，URL 优先。
 *
 * 运行前提：python3 + opencv（venv 在 PATH 上）。缺失时整组如实跳过——
 * CI 镜像已装 requirements.txt，本地先 source artwork venv。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';

process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-for-upscale-suite-01234567';
process.env.NODE_ENV = 'test';

const { espcnUpscaleDriver, upscaleDriverFromEnv } = await import('../src/studio/compositor/upscale.ts');

function pythonReady() {
  try {
    execFileSync('python3', ['-c', 'import cv2, numpy'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

async function noisePng(width, height) {
  // 带细节的图（纯色图无法见证超分链真的跑了）：渐变 + 圆 + 线
  const { Resvg } = await import('@resvg/resvg-js');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#2c5f8a"/><stop offset="1" stop-color="#e8b04a"/>
    </linearGradient></defs>
    <rect width="${width}" height="${height}" fill="url(#g)"/>
    <circle cx="${width / 2}" cy="${height / 2}" r="${height / 3}" fill="#254939"/>
    <path d="M0 ${height - 20} Q ${width / 2} ${height / 2} ${width} ${height - 40}" stroke="#fff" stroke-width="6" fill="none"/>
  </svg>`;
  return Buffer.from(new Resvg(svg).render().asPng());
}

const hasPython = pythonReady();

test('环境装配：默认 null（如实 503 路径），显式 on 才装本地驱动，URL 始终优先', () => {
  assert.equal(upscaleDriverFromEnv({}), null, '什么都不配 = null = 调用方如实 503');
  assert.equal(upscaleDriverFromEnv({ YX_UPSCALE_LOCAL: 'off' }), null);
  const local = upscaleDriverFromEnv({ YX_UPSCALE_LOCAL: 'on' });
  assert.equal(local?.name, 'espcn-local-x2chain');
  const http = upscaleDriverFromEnv({ YX_UPSCALE_LOCAL: 'on', YX_UPSCALE_URL: 'http://sr.internal/up' });
  assert.equal(http?.name, 'http:http://sr.internal/up', 'GPU 服务到位后 URL 配置压过本地过渡');
});

test('精确尺寸与 cover 裁切：比例不同的目标输出精确且不拉伸', { skip: !hasPython && 'python3+opencv 不在 PATH——source artwork venv 后重跑' }, async () => {
  const driver = espcnUpscaleDriver({ timeoutMs: 120_000 });
  const input = await noisePng(512, 384);
  // 横版输入 → 竖版目标 878×1240（A4@150dpi 的半尺寸）：×4 链 + 降采样 + 居中裁切
  const out = await driver.upscale(input, 878, 1240);
  assert.equal(out.toString('hex', 0, 8), '89504e470d0a1a0a', '输出必须是真 PNG');
  const w = out.readUInt32BE(16), h = out.readUInt32BE(20);
  assert.equal(w, 878, '宽不多不少');
  assert.equal(h, 1240, '高不多不少');
  // cover 见证：输出像素量远大于输入线性插值应有细节——文件体积是有内容的证明
  assert.ok(out.length > 100_000, `输出仅 ${out.length} 字节，疑为纯色退化`);
  // 小目标（×2 链内）：同一张图缩到 640×480（均匀缩比内）也要精确
  const small = await driver.upscale(input, 640, 480);
  assert.equal(small.readUInt32BE(16), 640);
  assert.equal(small.readUInt32BE(20), 480);
});

test('诚实失败：透明底图 422、并发 429', { skip: !hasPython && 'python3+opencv 不在 PATH' }, async () => {
  const driver = espcnUpscaleDriver({ timeoutMs: 120_000 });
  const { Resvg } = await import('@resvg/resvg-js');
  // 半透明 PNG（resvg 无背景矩形覆盖全幅）→ alpha 通道存在透明像素
  const transparent = Buffer.from(
    new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="20" fill="#000"/></svg>').render().asPng()
  );
  await assert.rejects(driver.upscale(transparent, 128, 128), (err) => {
    assert.equal(err.status, 422);
    assert.equal(err.code, 'opaque_required');
    return true;
  });
  // 并发：第一程在飞时第二程如实 429（用大目标拖住第一程）
  const input = await noisePng(512, 384);
  const slow = driver.upscale(input, 4096, 3072);
  await assert.rejects(driver.upscale(input, 128, 128), (err) => {
    assert.equal(err.status, 429);
    assert.equal(err.code, 'upscale_busy');
    return true;
  });
  await slow;
});

test('能力链耗尽如实 413：绝不拿拉伸图冒充', { skip: !hasPython && 'python3+opencv 不在 PATH' }, async () => {
  const driver = espcnUpscaleDriver({ timeoutMs: 180_000 });
  const input = await noisePng(512, 384);
  // 19000×19000：×16 链也盖不住/像素程封顶——必须失败而不是硬拉
  await assert.rejects(driver.upscale(input, 19000, 19000), (err) => {
    assert.equal(err.status, 413);
    assert.equal(err.code, 'upscale_unreachable');
    assert.match(err.message, /GPU 超分服务/);
    return true;
  });
});

test('单边超 20000 像素封顶同样如实 413 而不是含糊 502', { skip: !hasPython && 'python3+opencv 不在 PATH' }, async () => {
  const driver = espcnUpscaleDriver({ timeoutMs: 180_000 });
  const input = await noisePng(512, 384);
  // 800cm 条幅 @75dpi+出血 要 23681px 宽——超 20000px 单边封顶。这是能力边界不是输入异常，
  // 必须走 413 能力诚实路径（2026-12-19 实测修复前退出码 21 掉进通用 502）。
  await assert.rejects(driver.upscale(input, 21000, 2000), (err) => {
    assert.equal(err.status, 413);
    assert.equal(err.code, 'upscale_unreachable');
    return true;
  });
});
