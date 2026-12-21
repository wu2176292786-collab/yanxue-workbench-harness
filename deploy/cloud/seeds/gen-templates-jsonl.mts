/**
 * 模板种子生成器（工作包 1-1 返修，PR #30 P1-b 第四枚种子）。
 *
 * 生成 study-mock/data/templates.jsonl——study-backend 镜像构建输入
 *（Dockerfile `COPY data/templates.jsonl /seed/data/templates.jsonl`），
 * 供容器入口播种空数据卷。该文件不入 git（二进制体积/派生品），但它是镜像
 * 内容的一部分，必须由种子供应链覆盖：manifest.txt 钉哈希，provision.sh 生成。
 *
 * 权威性：事件形状（{kind:'put', id, at, record}）与记录规范化完全以
 * study-mock/server/src/templates/store.ts / seed.ts / model.ts 为准——
 * 本脚本直接 import 服务器真实模块，不复制任何业务逻辑。
 *
 * 确定性：seed.ts 的 SEED_TIMESTAMP 固定；at 字段用同一固定值（store 回放
 * 从不消费 at——它只参与事件追加顺序，而本文件是完整初始快照）。对象键序
 * 由构建函数的字段顺序决定，两次生成必须逐字节一致（provision.sh 会复核）。
 *
 *   tsx gen-templates-jsonl.mts <输出路径>
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// 仓库布局：deploy/cloud/seeds/ → 仓库根 → study-mock/server/src
const serverSrc = resolve(here, '../../../study-mock/server/src');

const { SEED_TEMPLATES } = await import(`${serverSrc}/templates/seed.ts`);
const { normalizeTemplateRecord } = await import(`${serverSrc}/templates/model.ts`);

// 与 seed.ts 的 SEED_TIMESTAMP 语义一致：种子必须跨次构建逐字节一致。
const SEED_TIMESTAMP = Date.UTC(2026, 0, 1, 0, 0, 0);

const out = process.argv[2];
if (!out) {
  console.error('用法: tsx gen-templates-jsonl.mts <输出路径>');
  process.exit(1);
}

const lines: string[] = [];
for (const seed of SEED_TEMPLATES) {
  // 经 store 回放时同一规范化函数走一遍，锚定的是「读到的就是写出的」。
  const record = normalizeTemplateRecord(seed);
  if (!record) throw new Error(`种子 ${seed.id} 规范化失败`);
  lines.push(JSON.stringify({ kind: 'put', id: record.id, at: SEED_TIMESTAMP, record }));
}

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, lines.join('\n') + '\n');
console.log(`已生成 ${out}（${lines.length} 个模板种子）`);
