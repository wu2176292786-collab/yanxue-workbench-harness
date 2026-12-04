#!/usr/bin/env tsx
/**
 * 冒烟用户清理 —— 在 spawner 容器内执行：
 *   docker exec -v $PWD:/work yx-cloud-spawner-1 \
 *     node_modules/.bin/tsx /work/cleanup-smoke.mjs
 * 或（deploy/cloud 目录已挂载时直接）：
 *   ./cleanup-smoke.sh（见下，推荐，自动处理挂载）
 *
 * 删除所有用户名以 smk/smoke/debug/pub 开头的测试用户：走 AdminService 正式
 * 删除路径（销毁实例 → 删卷 → 吊销虚拟密钥 → 删用户 + 审计），不留垃圾。
 * admin 角色与不在名单内的用户不动。
 */
import { loadConfig } from "/app/spawner/src/config.ts";
import { createPool } from "/app/spawner/src/db.ts";
import { InstanceManager } from "/app/spawner/src/instances/manager.ts";
import { DockerRuntime } from "/app/spawner/src/instances/docker-runtime.ts";
import { AdminService } from "/app/spawner/src/admin/service.ts";
import { GatewayAdminClient } from "/app/spawner/src/gateway/client.ts";
import { GatewayVirtualKeyIssuer } from "/app/spawner/src/instances/key-issuer.ts";
import { loadGatewayConfig } from "/app/spawner/src/gateway/config.ts";

const config = loadConfig();
const pool = createPool(config);
const gatewayConfig = loadGatewayConfig();
// manager 需要 VirtualKeyIssuer（issue/rotate/revoke），不是裸 admin client
const keys = new GatewayVirtualKeyIssuer(new GatewayAdminClient(gatewayConfig));

const manager = new InstanceManager({
  config,
  pool,
  runtime: new DockerRuntime({
    runtime: config.instances.runtime,
    seccompProfile: config.instances.seccompProfile,
    endpointMode: config.instances.endpointMode,
    network: config.instances.network,
    publishHost: config.instances.publishHost,
    memoryMb: config.instances.memoryMb,
    pidsLimit: config.instances.pidsLimit,
  }),
  keys,
  // 清理脚本不需要 reconcile/回收循环；删完即退出。
  autoReaper: false,
});
// 不调用 manager.start()：避免与容器内主进程争抢 reconcile；
// deleteUserData 只用 runtime/keys/repo，不依赖 started 状态。

const admin = new AdminService({ pool, manager, usage: null });
// 伪装的系统操作者：admin 角色以满足 deleteUser 的 assertAdmin；审计里
// targetId 指向被删用户，actorUserId 不存在于 users 表（无外键约束）。
const SYSTEM_ACTOR = { userId: "system-cleanup", tenantId: "system", username: "system-cleanup", displayName: null, role: "admin" };

const { rows } = await pool.query(
  "SELECT id, username, role FROM users WHERE username ~ '^(smk|smoke|debug|pub)' AND role != 'admin' ORDER BY created_at",
);
console.log(`found ${rows.length} smoke users`);
let okCount = 0, failCount = 0;
for (const row of rows) {
  try {
    await admin.deleteUser(SYSTEM_ACTOR, row.id, "admin", "127.0.0.1");
    console.log(`deleted ${row.username}`);
    okCount++;
  } catch (error) {
    console.log(`FAILED ${row.username}: ${String(error?.message ?? error).slice(0, 150)}`);
    failCount++;
  }
}
console.log(`done: ${okCount} deleted, ${failCount} failed`);
await pool.end();
process.exit(failCount > 0 ? 1 : 0);
