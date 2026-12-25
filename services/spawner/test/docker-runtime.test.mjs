/**
 * TASK-4.1 容器加固参数单测：不启动真实容器，用替身 docker 脚本记录 create 参数。
 *
 * 验收点：runsc 运行时、只读 rootfs、tmpfs、cap-drop ALL、
 * no-new-privileges、内存与 pids 上限都出现在 `docker create` 命令行；
 * env-file 权限 0600 且只包含调用方传入的变量。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { DockerRuntime } = await import("../src/instances/docker-runtime.ts");

const SCRIPT = `#!/bin/sh
echo "$@" >> "$YX_ARGS_LOG"
prev=""
for a in "$@"; do
  if [ "$prev" = "--env-file" ]; then cp "$a" "$YX_ENV_COPY"; fi
  prev="$a"
done
case "$1" in
  create) echo "cid_test_123" ;;
  inspect)
    if [ "$2" = "--format" ]; then echo "harness"; else echo '[{"Id":"cid_test_123","Image":"sha256:${"a".repeat(64)}","State":{"Running":true},"Config":{"Labels":{"yx.spawner.managed":"true"}},"NetworkSettings":{"Ports":{"3180/tcp":[{"HostIp":"127.0.0.1","HostPort":"49153"}]},"Networks":{}}}]'
    fi ;;
  *) : ;;
esac
`;

describe("container hardening args", () => {
  let dir;
  let argsLog;
  let envCopy;
  let runtime;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "yx-docker-args-"));
    const bin = join(dir, "docker");
    writeFileSync(bin, SCRIPT, { mode: 0o755 });
    chmodSync(bin, 0o755);
    argsLog = join(dir, "args.log");
    envCopy = join(dir, "env.copy");
    process.env.YX_ARGS_LOG = argsLog;
    process.env.YX_ENV_COPY = envCopy;
    runtime = new DockerRuntime({
      dockerBin: bin,
      runtime: "runsc",
      endpointMode: "published",
      network: "tenant-net",
      publishHost: "127.0.0.1",
      memoryMb: 768,
      pidsLimit: 256,
    });
  });

  after(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env.YX_ARGS_LOG;
    delete process.env.YX_ENV_COPY;
  });

  test("create uses gVisor and every hardening flag", async () => {
    const created = await runtime.create({
      name: "yx-tenant-test",
      image: "yx-harness:m1",
      instanceId: "inst-1",
      tenantId: "tenant-1",
      volumeName: "yx-tenant-vol-1",
      publicHost: "tenant-1.instances.localhost",
      env: {
        YX_TENANT_ID: "tenant-1",
        YX_GATEWAY_VIRTUAL_KEY: "sk-yx-mock-test",
      },
    });

    assert.equal(created.id, "cid_test_123");
    assert.deepEqual(created.endpoint, { host: "127.0.0.1", port: 49153 });

    const args = readFileSync(argsLog, "utf8").split("\n")[0];
    const expectPairs = [
      "--runtime runsc",
      "--read-only",
      "--tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m",
      "--cap-drop ALL",
      "--security-opt no-new-privileges:true",
      "--memory 768m",
      "--pids-limit 256",
      "--network tenant-net",
    ];
    for (const pair of expectPairs) {
      assert.ok(args.includes(pair), `create 参数缺少 ${pair}\n${args}`);
    }

    const env = readFileSync(envCopy, "utf8");
    assert.match(env, /^YX_TENANT_ID=tenant-1$/m);
    assert.match(env, /^YX_GATEWAY_VIRTUAL_KEY=sk-yx-mock-test$/m);
    assert.equal(env.trim().split("\n").length, 2, `env 里多出变量：\n${env}`);
    assert.equal(statSync(envCopy).mode & 0o777, 0o600, "env-file 必须是 0600");
  });

  test("canary uses the local image ID only and checks the created container before start", async () => {
    const spec = {
      name: "yx-tenant-canary", image: "sha256:" + "a".repeat(64),
      instanceId: "inst-3", tenantId: "tenant-3", volumeName: "yx-tenant-vol-3",
      publicHost: "tenant-3.instances.localhost", env: {},
    };
    writeFileSync(argsLog, "");
    await runtime.create(spec);
    const args = readFileSync(argsLog, "utf8").split("\n")[0];
    assert.match(args, /--pull=never/);
    assert.ok(args.endsWith(" " + spec.image));

    writeFileSync(argsLog, "");
    await assert.rejects(runtime.create({ ...spec, image: "sha256:" + "b".repeat(64) }), /镜像与固定版本不一致/);
    const failed = readFileSync(argsLog, "utf8");
    assert.match(failed, /^rm -f cid_test_123$/m);
    assert.doesNotMatch(failed, /^(start|volume rm|pull) /m);
  });

  test("a runtime without runsc can still create (local development)", async () => {
    writeFileSync(argsLog, "");
    const local = new DockerRuntime({
      dockerBin: join(dir, "docker"),
      endpointMode: "published",
      network: "",
      publishHost: "127.0.0.1",
      memoryMb: 768,
      pidsLimit: 256,
    });
    await local.create({
      name: "yx-tenant-local",
      image: "yx-harness:m1",
      instanceId: "inst-2",
      tenantId: null,
      volumeName: "yx-tenant-vol-2",
      publicHost: "prewarm.instances.localhost",
      env: { YX_INSTANCE_ID: "inst-2" },
    });
    const args = readFileSync(argsLog, "utf8");
    assert.equal(args.includes("--runtime"), false, "未配置 runtime 时不应传 --runtime");
    assert.match(args, /--read-only/);
    assert.match(args, /--cap-drop ALL/);
  });

  test("replaceTenantToken execs as the container user, never root", async () => {
    writeFileSync(argsLog, "");
    const cid = "a".repeat(64);
    const token = "h" + "e".repeat(10) + "." + "f".repeat(10) + "." + "0".repeat(10);
    await runtime.replaceTenantToken(cid, token);
    const lines = readFileSync(argsLog, "utf8").trim().split("\n");
    const execLine = lines.find((l) => l.startsWith("exec "));
    assert.ok(execLine, `缺少 exec 调用：\n${lines.join("\n")}`);
    assert.match(execLine, /^exec -i -u harness /, `必须以容器用户（非 root）执行：${execLine}`);
    assert.ok(execLine.includes(cid), `exec 未指向目标容器：${execLine}`);
    assert.ok(lines.at(-1).endsWith(` ${token.length}`));
    await runtime.replaceTenantToken(cid, token, "pilot");
    const pilotArgs = readFileSync(argsLog, "utf8").trim();
    assert.ok(pilotArgs.endsWith(`${token.length} pilot`));
    assert.ok(!pilotArgs.includes(token));
    // 不接受伪造容器 ID / 非 JWT 输入
    await assert.rejects(runtime.replaceTenantToken("not-a-cid", token));
    await assert.rejects(runtime.replaceTenantToken(cid, "not-a-jwt"));
  });
});

test("volume probes only treat explicit missing-volume errors as absence", async () => {
  const runtime = new DockerRuntime({});
  for (const message of ["Error response from daemon: volume_not_found", "no such volume: test"]) {
    runtime.run = async () => { throw new Error(message); };
    assert.equal(await runtime.volumeExists("test"), false);
  }
  for (const message of ["permission denied", "socket: no such file or directory", "host not found"]) {
    runtime.run = async () => { throw new Error(message); };
    await assert.rejects(runtime.volumeExists("test"), /检查数据卷/);
    await assert.rejects(runtime.ensureVolume("test"), /检查数据卷/);
  }
});
