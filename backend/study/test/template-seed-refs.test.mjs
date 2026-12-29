/**
 * Official template reference curation — provenance and asset integrity.
 *
 * 13 个官方模板每个附带 3 张真实设计参考（2026-12-05 站酷采集）。本测试守住：
 * - 每个 seed 都有 3 条完整记录（src / sourceUrl / author / sourceName / note）；
 * - src 只能指向 /study/template-refs/<material>/<file>，且文件真实存在；
 * - 同一张图不会被两个模板重复引用；
 * - 平台 manifest 能列出这些文件（云上实例靠它兜底）。
 */
import './suite-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const { SEED_TEMPLATES } = await import('../src/templates/seed.ts');
const { listTemplateRefs } = await import('../src/templates/refs.ts');

/** harness-poc/template-refs/（仓库根，非 copy）。 */
const REFS_ROOT = fileURLToPath(new URL('../../../template-refs/', import.meta.url));
const SRC_RE = /^\/study\/template-refs\/([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9._-]*\.(?:jpe?g|png|webp))$/;

test('seed refs: every official template carries three complete, attributed references', () => {
  assert.equal(SEED_TEMPLATES.length, 13);
  const seen = new Set();
  for (const tpl of SEED_TEMPLATES) {
    const refs = tpl.referenceImages;
    assert.equal(refs.length, 3, `${tpl.id} should carry 3 refs`);
    for (const ref of refs) {
      const match = SRC_RE.exec(ref.src);
      assert.ok(match, `${tpl.id}: bad src ${ref.src}`);
      assert.equal(match[1], tpl.materialId, `${tpl.id}: ref material must match template material`);
      assert.match(ref.sourceUrl, /^https:\/\/www\.zcool\.com\.cn\/work\/\S+\.html$/, `${tpl.id}: sourceUrl`);
      assert.ok(ref.author.trim(), `${tpl.id}: author required`);
      assert.equal(ref.sourceName, '站酷', `${tpl.id}: sourceName`);
      assert.equal(ref.capturedAt, '2026-12-05', `${tpl.id}: capturedAt`);
      assert.ok(ref.note.trim(), `${tpl.id}: note required`);
      assert.ok(!seen.has(ref.src), `duplicate ref ${ref.src}`);
      seen.add(ref.src);
    }
  }
  assert.equal(seen.size, 39);
});

test('seed refs: every referenced image file exists in the repo and the manifest', () => {
  const manifest = listTemplateRefs(REFS_ROOT);
  assert.ok(manifest.total >= 39, `manifest total ${manifest.total}`);
  for (const tpl of SEED_TEMPLATES) {
    for (const ref of tpl.referenceImages) {
      const [, material, file] = SRC_RE.exec(ref.src);
      const diskPath = resolve(REFS_ROOT, material, file);
      assert.ok(existsSync(diskPath), `missing file ${diskPath}`);
      assert.ok(manifest.materials[material]?.includes(file), `manifest missing ${material}/${file}`);
    }
  }
});
