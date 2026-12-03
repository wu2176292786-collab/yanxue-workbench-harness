/**
 * TASK-3.3 真实 Docker 冒烟（opt-in，本机手动运行）：
 *
 *   node scripts/smoke-instance.mjs
 *
 * 用 M1 镜像（默认 yx-harness:m1）创建真实容器 + 数据卷，走 DockerRuntime
 * 的 create/start/readFile/inspect/stop/remove，再按契约 v0.2 做三层探针。
 * 不连接网关、不调用模型、不产生费用；结束后删除容器与数据卷。
 *
 * 需要本机 Docker 可用。Docker Desktop 无法直连容器 IP，本脚本固定用
 * published 模式（127.0.0.1 随机端口）。
 */

import { randomBytes } from "node:crypto";
import { DockerRuntime } from "../src/instances/docker-runtime.ts";
import { waitForReady } from "../src/instances/health.ts";
import { LAUNCH_TOKEN_PATH } from "../src/instances/runtime.ts";

const image = process.env.YX_INSTANCE_IMAGE?.trim() || "yx-harness:m1";
const timeoutMs = Number(process.env.YX_SMOKE_TIMEOUT_MS ?? 120_000);
const suffix = randomBytes(4).toString("hex");
const instanceId = `inst_smoke_${suffix}`;
const host = `i-${suffix}.instances.localhost`;
const volume = `yx-smoke-${suffix}-data`;
const containerName = `yx-smoke-${suffix}`;

const runtime = new DockerRuntime({
  endpointMode: "published",
  network: "",
  publishHost: "127.0.0.1",
  memoryMb: Number(process.env.YX_INSTANCE_MEMORY_MB ?? 768),
  pidsLimit: Number(process.env.YX_INSTANCE_PIDS_LIMIT ?? 256),
});

let containerId = null;

async function main() {
  const startedAt = Date.now();
  console.log(`[smoke] image=${image} host=${host}`);
  await runtime.ping();
  await runtime.ensureVolume(volume);
  console.log(`[smoke] volume ${volume} ready`);

  const created = await runtime.create({
    name: containerName,
    image,
    instanceId,
    tenantId: `t_smoke_${suffix}`,
    volumeName: volume,
    publicHost: host,
    env: {
      DSH_HOME: "/data/dsh-home",
      HOME: "/data/home",
      TMPDIR: "/tmp",
      NODE_ENV: "production",
      TZ: "Asia/Shanghai",
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
      YX_INSTANCE_ID: instanceId,
      YX_INSTANCE_HOST: host,
      YX_GATEWAY_BASE_URL: "http://gateway.invalid:4000",
      YX_IMAGE_GATEWAY_BASE_URL: "http://gateway.invalid:4000/v1",
      YX_STUDY_API_BASE: "http://study.invalid:8896",
      YX_GATEWAY_VIRTUAL_KEY: "sk-yx-mock-smoke-not-a-real-key",
      YX_TENANT_TOKEN: "smoke.tenant.token",
    },
  });
  containerId = created.id;
  console.log(`[smoke] container ${containerId} endpoint=${created.endpoint.host}:${created.endpoint.port}`);
  await runtime.start(containerId);
  const started = await runtime.inspect(containerId);
  const endpoint = started?.endpoint ?? created.endpoint;
  console.log(`[smoke] started, endpoint=${endpoint.host}:${endpoint.port}, waiting for health (timeout ${timeoutMs}ms)`);

  try {
    const session = await waitForReady({
      runtime,
      containerId,
      endpoint,
      host,
      timeoutMs,
      pollMs: 500,
      tokenPath: LAUNCH_TOKEN_PATH,
    });
    console.log(`[smoke] READY in ${Date.now() - startedAt}ms (token length ${session.launchToken.length})`);
  } catch (error) {
    console.error(`[smoke] HEALTH FAILED after ${Date.now() - startedAt}ms: ${error.code ?? "unknown"} ${error.message}`);
    const hostFile = await runtime.readFile(containerId, "/data/dsh-home/run/bind-host");
    const readyFile = await runtime.readFile(containerId, "/data/dsh-home/run/ready");
    console.error(`[smoke] bind-host=${hostFile || "(missing)"} ready=${readyFile || "(missing)"}`);
    process.exitCode = 1;
  } finally {
    await runtime.stop(containerId, 5).catch(() => undefined);
    await runtime.remove(containerId).catch(() => undefined);
    await runtime.removeVolume(volume).catch(() => undefined);
    console.log("[smoke] cleaned up");
  }
}

main().catch((error) => {
  console.error(`[smoke] failed: ${error.message}`);
  process.exitCode = 1;
});
