/**
 * 对拍内存侧 boot 包装器。
 *
 * 与 src/index.ts 的内存分支（无 DATABASE_URL）完全同构：JsonlProjectStore /
 * JsonlTemplateStore / JsonlAssetStore / JsonlWorkspaceStore / JsonlPlanningStore /
 * JsonlContextStore / JsonlVisualStore + MemoryAuthStore + JsonlTelemetry(off 时除外)。
 * 唯一的、也是必需的分歧：在 buildApp 之前把对拍确定性用户种进 MemoryAuthStore。
 *
 * 为什么必须这样（写进 README 的裁决记录）：内存模式的 auth 无 JSONL 来源、
 * 进程重启即全失，生产里没有也不可能有「auth 播种路径」；而服务级对拍要求
 * 两侧业务状态逐字节一致，业务行引用的用户（工作区成员/项目归属）又必须
 * 在 auth 侧存在，否则 PG 侧（SQL 预插）与内存侧产生非存储语义的差异——
 * 比如成员视图的 maskPhone 富化。播种接口是 MemoryAuthStore.createUser，
 * 与运行时登录创建用户走的是同一个方法，不引入任何新代码路径。
 * PG 侧（被测的生产路径）使用原封不动的 src/index.ts。
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp } from '../../src/app.ts';
import { JsonlProjectStore } from '../../src/projects/store.ts';
import { JsonlTemplateStore } from '../../src/templates/store.ts';
import { JsonlAssetStore } from '../../src/assets/store.ts';
import { JsonlWorkspaceStore } from '../../src/workspaces/store.ts';
import { JsonlPlanningStore } from '../../src/planning/store.ts';
import { JsonlContextStore } from '../../src/context/store.ts';
import { JsonlVisualStore } from '../../src/visual/store.ts';
import { MemoryAuthStore } from '../../src/auth/store.ts';
import { selectSmsSender } from '../../src/auth/sms.ts';
import { selectStorageDriver } from '../../src/storage/index.ts';

const DATA_DIR = process.env.YX_DATA_DIR;
if (!DATA_DIR) {
  console.error('[pgparity-boot-memory] YX_DATA_DIR required');
  process.exit(2);
}
mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(join(DATA_DIR, 'files'), { recursive: true });

// 用户清单由 harness 经文件传入（内存播种无法走环境变量携带结构化数据）。
const usersFile = process.env.PGPARITY_USERS_FILE;
const users = usersFile ? JSON.parse(readFileSync(usersFile, 'utf8')) : [];

const authStore = new MemoryAuthStore();
for (const u of users) {
  await authStore.createUser({ id: u.id, phone: u.phone, name: u.name, org: u.org ?? '', createdAt: u.createdAt });
}

const templateStore = new JsonlTemplateStore(join(DATA_DIR, 'templates.jsonl'));
const assetStore = new JsonlAssetStore(join(DATA_DIR, 'assets.jsonl'));

// init()（模板种子/素材种子注入）与 src/index.ts 同序执行——漏了它两侧
// 种子模板数量必然分叉（PG 后端走原封 index.ts 会执行 init）。
if (templateStore.init) await templateStore.init();
if (assetStore.init) await assetStore.init();

// storage id 与 src/index.ts 同源（评审 P2-3）：drivers.storage 必须报告
// 驱动真实 id（selectStorageDriver().id——本地驱动返回 'local'，COS 配置时
// 返回 'cos'），不能硬编码 'local'——硬编码会在驱动分叉时静默说谎。
const storage = selectStorageDriver();
const app = buildApp({
  storage,
  authStore,
  smsSender: selectSmsSender(),
  drivers: { storage: storage.id, authStore: 'memory' },
  projectStore: new JsonlProjectStore(join(DATA_DIR, 'projects.jsonl')),
  templateStore,
  assetStore,
  workspaceStore: new JsonlWorkspaceStore(join(DATA_DIR, 'workspaces.jsonl')),
  planningStore: new JsonlPlanningStore(join(DATA_DIR, 'planning.jsonl')),
  contextStore: new JsonlContextStore(join(DATA_DIR, 'context.jsonl')),
  visualStore: new JsonlVisualStore(join(DATA_DIR, 'visual.jsonl')),
});

const port = Number(process.env.PORT || 8790);
const host = process.env.HOST || '127.0.0.1';
await app.listen({ port, host });
console.log(`[pgparity-boot-memory] listening on http://${host}:${port} users=${users.length}`);

const shutdown = async () => {
  try {
    await app.close();
  } finally {
    process.exit(0);
  }
};
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
