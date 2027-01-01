/**
 * 研学实践宝 data backend — entry point.
 *
 * P3 change (2026-12-02): generation is delegated to dsh-image-gen, so this
 * process now boots only the data domains:
 *   auth · projects · templates · assets · plan parsing · file serving.
 *
 * Drivers:
 *   projects/templates/assets — Postgres when DATABASE_URL is set, else JSONL
 *   auth                      — Postgres when a database exists, else in-memory
 *   files                     — COS when configured, else local disk
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { config, DATA_DIR, FILES_DIR, MIGRATIONS_DIR, cosConfigured } from './config.ts';
import { buildApp } from './app.ts';
import { createPool, runMigrations, type PgPool } from './db/pool.ts';
import { JsonlProjectStore, PostgresProjectStore, type ProjectStore } from './projects/store.ts';
import { JsonlTemplateStore, PostgresTemplateStore, type TemplateStore } from './templates/store.ts';
import { JsonlAssetStore, PostgresAssetStore, type AssetStore } from './assets/store.ts';
import { JsonlWorkspaceStore, PostgresWorkspaceStore, type WorkspaceStore } from './workspaces/store.ts';
import { JsonlPlanningStore, PostgresPlanningStore, type PlanningStore } from './planning/store.ts';
import { JsonlContextStore, PostgresContextStore, type ContextStore } from './context/store.ts';
import { JsonlVisualStore, PostgresVisualStore, type VisualStore } from './visual/store.ts';
import { JsonlTelemetry } from './telemetry/index.ts';
import { PgAuthStore, MemoryAuthStore, type AuthStore } from './auth/store.ts';
import { selectSmsSender } from './auth/sms.ts';
import { selectStorageDriver } from './storage/index.ts';
import { JsonlBidStore, PostgresBidStore, type BidStore } from './bid/store.ts';
import { JsonlTaskStore, type TaskStore } from './bid/tasks/task-store.ts';
import { PostgresTaskStore } from './bid/tasks/pg-task-store.ts';
import { createBidTaskStrategy } from './bid/tasks/strategy.ts';
import { InProcessBidExecutor } from './bid/tasks/executor.ts';

mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(FILES_DIR, { recursive: true });

async function main(): Promise<void> {
  let pool: PgPool | null = null;
  let authStore: AuthStore;
  let projectStore: ProjectStore;
  let templateStore: TemplateStore;
  let assetStore: AssetStore;
  let workspaceStore: WorkspaceStore;
  let planningStore: PlanningStore;
  let contextStore: ContextStore;
  let visualStore: VisualStore;
  let bidStore: BidStore;
  let bidTaskStore: TaskStore;
  let authDriverName: string;

  if (config.databaseUrl) {
    pool = createPool(config.databaseUrl);
    const { applied, alreadyApplied } = await runMigrations(pool, MIGRATIONS_DIR);
    if (applied.length) {
      console.log(`[db] migrations applied: ${applied.join(', ')}`);
    } else {
      console.log(`[db] schema up to date (${alreadyApplied} migration${alreadyApplied === 1 ? '' : 's'} applied previously)`);
    }
    authStore = new PgAuthStore(pool);
    projectStore = new PostgresProjectStore(pool);
    templateStore = new PostgresTemplateStore(pool);
    assetStore = new PostgresAssetStore(pool);
    workspaceStore = new PostgresWorkspaceStore(pool);
    planningStore = new PostgresPlanningStore(pool);
    contextStore = new PostgresContextStore(pool);
    visualStore = new PostgresVisualStore(pool);
    bidStore = new PostgresBidStore(pool);
    bidTaskStore = new PostgresTaskStore(pool);
    authDriverName = 'postgres';
  } else {
    console.warn('[db] DATABASE_URL not set — JSONL stores + in-memory auth (dev mode; auth data lost on restart)');
    authStore = new MemoryAuthStore();
    projectStore = new JsonlProjectStore(join(DATA_DIR, 'projects.jsonl'));
    templateStore = new JsonlTemplateStore(join(DATA_DIR, 'templates.jsonl'));
    assetStore = new JsonlAssetStore(join(DATA_DIR, 'assets.jsonl'));
    workspaceStore = new JsonlWorkspaceStore(join(DATA_DIR, 'workspaces.jsonl'));
    planningStore = new JsonlPlanningStore(join(DATA_DIR, 'planning.jsonl'));
    contextStore = new JsonlContextStore(join(DATA_DIR, 'context.jsonl'));
    visualStore = new JsonlVisualStore(join(DATA_DIR, 'visual.jsonl'));
    bidStore = new JsonlBidStore(join(DATA_DIR, 'bid.jsonl'));
    bidTaskStore = new JsonlTaskStore(join(DATA_DIR, 'bid-tasks.jsonl'));
    authDriverName = 'memory';
  }
  if (templateStore.init) await templateStore.init();
  if (assetStore.init) await assetStore.init();

  const storage = selectStorageDriver();
  const smsSender = selectSmsSender();

  // 研学标书后台任务：先恢复上次进程未落定的任务，再开始接收新请求。
  const bidExecutor = new InProcessBidExecutor({ store: bidTaskStore, storage, strategy: createBidTaskStrategy({ bidStore }) });
  await bidExecutor.sweep();

  const app = buildApp({
    storage,
    authStore,
    smsSender,
    drivers: { storage: storage.id, authStore: authDriverName },
    projectStore,
    templateStore,
    assetStore,
    workspaceStore,
    planningStore,
    contextStore,
    visualStore,
    bidStore,
    bidTaskStore,
    bidTaskExecutor: bidExecutor,
    // 使用埋点：只记元数据，落在数据目录里；YX_TELEMETRY=off 时不记。
    ...(process.env.YX_TELEMETRY === 'off' ? {} : { telemetry: new JsonlTelemetry(join(DATA_DIR, 'telemetry.jsonl')) }),
  });

  await app.listen({ port: config.port, host: config.host });

  console.log(`yanxue-data-server listening on http://${config.host}:${config.port}`);
  console.log(
    `storage=${storage.id}${cosConfigured() ? '' : ' (COS not configured)'} · auth=${authDriverName} · authRequired=${config.auth.required} · authDevMode=${config.auth.devMode} · tenantAuth=${config.tenantAuth.mode} · imageGen=external:dsh-image-gen`,
  );
  if (config.tenantAuth.mode === 'optional' && !config.tenantAuth.secret) {
    console.warn('[tenant] TENANT_AUTH_MODE=optional 但未配置 TENANT_TOKEN_SECRET——携带租户 JWT 的请求会返回 503');
  }

  const shutdown = async (): Promise<void> => {
    try {
      await bidExecutor.close();
      await app.close();
      await templateStore.close?.();
      await assetStore.close?.();
      await bidTaskStore.close().catch(() => undefined);
      if (pool) await pool.end();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

main().catch((err) => {
  console.error('[server] fatal boot error:', err);
  process.exit(1);
});
