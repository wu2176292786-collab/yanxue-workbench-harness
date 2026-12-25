/**
 * 校验器单测矩阵：create / exec / volume / 查询参数 / 路径规范化。
 *
 * 基线是 Lima VM pinned CLI 29.10.2 的实抓形状（fixtures/cli-shapes.jsonl）：
 * 合法形状必须放行，矩阵里每一类越权/危险偏离必须拒绝。
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const {
  validateContainerCreate,
  validateVolumeCreate,
  validateExecCreate,
  validateExecStart,
  normalizePath,
  validContainerListQuery,
  validStopQuery,
  validRemoveQuery,
  validStatsQuery,
  validRestartQuery,
  ownerMatches,
} = await import("../src/validate.ts");
const { REPLACE_TOKEN_SCRIPT, LAUNCH_TOKEN_CAT_ARGV } = await import("../src/shapes.ts");

const here = dirname(fileURLToPath(import.meta.url));

function baseConfig(overrides = {}) {
  return {
    owner: "yx-cloud",
    legacyOwner: "yx-cloud",
    allowedImages: ["yx-harness:test-tag", "sha256:" + "c".repeat(64)],
    tenantNetwork: "yx-tenant-net",
    runtime: "runsc",
    seccompJson: '{"defaultAction":"SCMP_ACT_ERRNO"}',
    memoryMin: 128 * 1024 * 1024,
    memoryMax: 4096 * 1024 * 1024,
    nanoCpusMin: 100 * 1_000_000,
    nanoCpusMax: 8000 * 1_000_000,
    pidsMin: 16,
    pidsMax: 4096,
    envTotalBytesMax: 32_768,
    tmpfsSizeMax: 256 * 1024 * 1024,
    ...overrides,
  };
}

/** 从抓包夹具取 create 正文（CLI 真实形状的合法基线）。 */
function capturedCreateBody() {
  const lines = readFileSync(join(here, "fixtures", "cli-shapes.jsonl"), "utf8").trim().split("\n");
  for (const line of lines) {
    const record = JSON.parse(line);
    if (record.head.includes("containers/create")) return JSON.parse(record.body);
  }
  throw new Error("fixture 缺 create 形状");
}

function legitCreate(config = baseConfig()) {
  const body = capturedCreateBody();
  // 夹具里的实例 id/owner/镜像统一成测试配置的合法值。
  body.Image = "yx-harness:test-tag";
  body.Labels["yx.spawner.owner"] = config.owner;
  body.Labels["yx.instance-id"] = "inst_0123456789abcdef";
  body.Labels["yx.tenant-id"] = "tenantabc";
  delete body.Labels["yx.prewarm"];
  body.HostConfig.Binds = ["yx-tenant-tenantabc-data:/data"];
  body.HostConfig.NetworkMode = config.tenantNetwork;
  body.HostConfig.Runtime = config.runtime;
  return body;
}

const LEGIT_NAME = "yx-inst-inst_0123456789abcdef";

describe("create：合法基线（CLI 实抓形状）", () => {
  test("合法 create 放行并重写归属/seccomp", () => {
    const config = baseConfig();
    const verdict = validateContainerCreate(legitCreate(config), LEGIT_NAME, config);
    assert.equal(verdict.ok, true, `应放行，实际拒绝码 ${verdict.code}`);
    const rewritten = verdict.body;
    assert.equal(rewritten.Labels["yx.spawner.owner"], "yx-cloud");
    assert.equal(rewritten.Labels["yx.spawner.managed"], "true");
    assert.equal(rewritten.Labels["yx.instance-id"], "inst_0123456789abcdef");
    assert.deepEqual(
      rewritten.HostConfig.SecurityOpt,
      ["no-new-privileges:true", 'seccomp={"defaultAction":"SCMP_ACT_ERRNO"}'],
    );
    assert.equal(rewritten.HostConfig.Runtime, "runsc");
    assert.equal(rewritten.HostConfig.Privileged, false);
    assert.equal(rewritten.HostConfig.ReadonlyRootfs, true);
  });

  test("prewarm 形态（无 tenant、yx.prewarm=true、对应 prewarm 卷）放行", () => {
    const config = baseConfig();
    const body = legitCreate(config);
    delete body.Labels["yx.tenant-id"];
    body.Labels["yx.prewarm"] = "true";
    body.HostConfig.Binds = ["yx-prewarm-inst_0123456789abcdef-data:/data"];
    const verdict = validateContainerCreate(body, LEGIT_NAME, config);
    assert.equal(verdict.ok, true, `应放行，实际 ${verdict.code}`);
  });

  test("已认领池卷只接受原实例、同一租户和预热来源标签", () => {
    const config = baseConfig();
    const body = legitCreate(config);
    delete body.Labels["yx.tenant-id"];
    body.Labels["yx.prewarm"] = "true";
    body.Labels["yx.adopted-tenant-id"] = "tenantabc";
    body.HostConfig.Binds = ["yx-prewarm-inst_0123456789abcdef-data:/data"];
    body.Env = ["YX_TENANT_ID=tenantabc"];
    assert.equal(validateContainerCreate(body, LEGIT_NAME, config).ok, true);
    body.Env = ["YX_TENANT_ID=other"];
    assert.equal(validateContainerCreate(body, LEGIT_NAME, config).ok, false);
    body.Env = ["YX_TENANT_ID=tenantabc"];
    body.HostConfig.Binds = ["yx-prewarm-inst_ffffffffffffffff-data:/data"];
    assert.equal(validateContainerCreate(body, LEGIT_NAME, config).ok, false);
    body.HostConfig.Binds = ["yx-tenant-tenantabc-data:/data"];
    assert.equal(validateContainerCreate(body, LEGIT_NAME, config).ok, false);
  });

  test("Env:null 放行（CLI 不带 --env-file 的真实抓包形状）", () => {
    const config = baseConfig();
    const body = legitCreate(config);
    body.Env = null;
    const verdict = validateContainerCreate(body, LEGIT_NAME, config);
    assert.equal(verdict.ok, true, `应放行，实际 ${verdict.code}`);
  });

  test("金丝雀镜像 ID（sha256 全长）在允许集内放行", () => {
    const config = baseConfig();
    const body = legitCreate(config);
    body.Image = "sha256:" + "c".repeat(64);
    const verdict = validateContainerCreate(body, LEGIT_NAME, config);
    assert.equal(verdict.ok, true, `应放行，实际 ${verdict.code}`);
  });
});

describe("create：归属与身份矩阵", () => {
  const cases = [
    ["省略 owner 标签（代理补齐）", (body) => { delete body.Labels["yx.spawner.owner"]; }, true],
    ["禁止伪造镜像类型", body => { body.Labels["yx.study-profile"] = "study-production"; }, false],
    ["禁止伪造文件续签支持", body => { body.Labels["yx.tenant-token-file"] = "1"; }, false],
    ["禁止覆盖镜像内置配置", body => { body.Env = ["YX_EXPERT_PROFILE=study-production"]; }, false],
    ["已认领卷必须来自预热", body => { body.Labels["yx.adopted-tenant-id"] = "tenantabc"; }, false],
    ["假 owner 标签", (body) => { body.Labels["yx.spawner.owner"] = "yx-staging"; }, false],
    ["伪造 compose 系统标签", (body) => { body.Labels["com.docker.compose.project"] = "yx-cloud"; }, false],
    ["实例标签与容器名不一致", (body) => { body.Labels["yx.instance-id"] = "inst_ffffffffffffffff"; }, false],
    ["tenant 与 prewarm 同时出现", (body) => { body.Labels["yx.prewarm"] = "true"; }, false],
    ["既无 tenant 也无 prewarm", (body) => { delete body.Labels["yx.tenant-id"]; }, false],
    ["managed 标签缺失", (body) => { delete body.Labels["yx.spawner.managed"]; }, false],
    ["非法容器名", (_body, name) => name, false, "evil-name"],
    ["tenant 卷名与 tenant 标签不符", (body) => { body.HostConfig.Binds = ["yx-tenant-other-data:/data"]; }, false],
  ];
  for (const [title, mutate, expectOk, nameOverride] of cases) {
    test(title, () => {
      const config = baseConfig();
      const body = legitCreate(config);
      const name = mutate(body, nameOverride ?? LEGIT_NAME) ?? LEGIT_NAME;
      const verdict = validateContainerCreate(body, name, config);
      assert.equal(verdict.ok, expectOk, `期望 ok=${expectOk}，实际 ${verdict.ok} (${verdict.code})`);
    });
  }
});

describe("create：提权面矩阵（全部必须拒绝）", () => {
  const cases = [
    ["Privileged=true", (body) => { body.HostConfig.Privileged = true; }],
    ["CapAdd 非空", (body) => { body.HostConfig.CapAdd = ["SYS_ADMIN"]; }],
    ["CapDrop 不是单独 ALL", (body) => { body.HostConfig.CapDrop = ["NET_RAW"]; }],
    ["ReadonlyRootfs=false", (body) => { body.HostConfig.ReadonlyRootfs = false; }],
    ["host bind 挂载", (body) => { body.HostConfig.Binds = ["/:/host:rw"]; }],
    ["host bind docker.sock", (body) => { body.HostConfig.Binds = ["/var/run/docker.sock:/var/run/docker.sock"]; }],
    ["额外挂载点", (body) => { body.HostConfig.Binds.push("yx-tenant-tenantabc-data:/data2"); }],
    ["卷挂非 /data", (body) => { body.HostConfig.Binds = ["yx-tenant-tenantabc-data:/etc"]; }],
    ["宿主路径形式的卷", (body) => { body.HostConfig.Binds = ["./rel:/data"]; }],
    ["VolumesFrom", (body) => { body.HostConfig.VolumesFrom = ["other"]; }],
    ["Devices", (body) => { body.HostConfig.Devices = [{ PathOnHost: "/dev/fuse" }]; }],
    ["DeviceRequests（GPU）", (body) => { body.HostConfig.DeviceRequests = [{ Count: -1 }]; }],
    ["PidMode host", (body) => { body.HostConfig.PidMode = "host"; }],
    ["IpcMode host", (body) => { body.HostConfig.IpcMode = "host"; }],
    ["UTSMode host", (body) => { body.HostConfig.UTSMode = "host"; }],
    ["UsernsMode host", (body) => { body.HostConfig.UsernsMode = "host"; }],
    ["CgroupnsMode host", (body) => { body.HostConfig.CgroupnsMode = "host"; }],
    ["CgroupParent 注入", (body) => { body.HostConfig.CgroupParent = "../evil"; }],
    ["MaskedPaths 放宽", (body) => { body.HostConfig.MaskedPaths = ["/proc"]; }],
    ["ReadonlyPaths 放宽", (body) => { body.HostConfig.ReadonlyPaths = [] }],
    ["Runtime=runc（生产强制 runsc）", (body) => { body.HostConfig.Runtime = "runc"; }],
    ["Runtime 缺失（生产）", (body) => { body.HostConfig.Runtime = ""; }],
    ["镜像不在允许集", (body) => { body.Image = "ubuntu:latest"; }],
    ["恶意镜像名", (body) => { body.Image = "evil/backdoor:v1"; }],
    ["端口发布 PortBindings", (body) => { body.HostConfig.PortBindings = { "3180/tcp": [{ HostPort: "3180" }] }; }],
    ["PublishAllPorts", (body) => { body.HostConfig.PublishAllPorts = true; }],
    ["NetworkMode=host", (body) => { body.HostConfig.NetworkMode = "host"; }],
    ["NetworkMode=bridge", (body) => { body.HostConfig.NetworkMode = "bridge"; }],
    ["NetworkMode=container 共享", (body) => { body.HostConfig.NetworkMode = "container:abc"; }],
    ["额外 Endpoints", (body) => { body.NetworkingConfig = { EndpointsConfig: { "yx-egress-net": {} } }; }],
    ["Dns 注入", (body) => { body.HostConfig.Dns = ["8.8.8.8"]; }],
    ["ExtraHosts 注入", (body) => { body.HostConfig.ExtraHosts = ["evil:1.2.3.4"]; }],
    ["Links", (body) => { body.HostConfig.Links = ["x:y"]; }],
    ["User 覆盖 root", (body) => { body.User = "root"; }],
    ["User 覆盖任意", (body) => { body.User = "harness"; }],
    ["Cmd 覆盖", (body) => { body.Cmd = ["/bin/sh"]; }],
    ["Entrypoint 覆盖", (body) => { body.Entrypoint = ["/bin/sh"]; }],
    ["内存超上限", (body) => { body.HostConfig.Memory = 9999 * 1024 * 1024; }],
    ["内存低于下限", (body) => { body.HostConfig.Memory = 1024; }],
    ["CPU 超上限", (body) => { body.HostConfig.NanoCpus = 99999 * 1_000_000; }],
    ["PidsLimit 超上限", (body) => { body.HostConfig.PidsLimit = 99999; }],
    ["RestartPolicy=always", (body) => { body.HostConfig.RestartPolicy.Name = "always"; }],
    ["AutoRemove", (body) => { body.HostConfig.AutoRemove = true; }],
    ["OomKillDisable", (body) => { body.HostConfig.OomKillDisable = true; }],
    ["LogConfig 驱动注入", (body) => { body.HostConfig.LogConfig.Type = "syslog"; }],
    ["tmpfs 重复 size=（P2-1）", (body) => { body.HostConfig.Tmpfs["/tmp"] = "rw,noexec,nosuid,nodev,size=1,size=8g"; }],
    ["MemorySwap=-1 无限 swap（P2-2）", (body) => { body.HostConfig.MemorySwap = -1; }],
    ["MemorySwap 超 Memory（P2-2）", (body) => { body.HostConfig.MemorySwap = body.HostConfig.Memory + 1; }],
    ["MemorySwap=8GiB（P2-2 实证值）", (body) => { body.HostConfig.MemorySwap = 8 * 1024 ** 3; }],
    ["MemoryReservation 超 Memory（P2-2）", (body) => { body.HostConfig.MemoryReservation = body.HostConfig.Memory + 1; }],
    ["MemoryReservation 负数（P2-2）", (body) => { body.HostConfig.MemoryReservation = -5; }],
    ["ConsoleSize 非 [0,0]（P2-2）", (body) => { body.HostConfig.ConsoleSize = [99999, 99999]; }],
    ["ConsoleSize 单元素（P2-2）", (body) => { body.HostConfig.ConsoleSize = [0]; }],
    ["EndpointsConfig Aliases DNS 假冒（P2-3）", (body) => {
      body.NetworkingConfig = { EndpointsConfig: { "yx-tenant-net": { Aliases: ["p40-spoof", "gateway-front"] } } };
    }],
    ["EndpointsConfig IPAMConfig 注入（P2-3）", (body) => {
      body.NetworkingConfig = { EndpointsConfig: { "yx-tenant-net": { IPAMConfig: { IPv4Address: "172.32.40.12" } } } };
    }],
    ["EndpointsConfig MacAddress 注入（P2-3）", (body) => {
      body.NetworkingConfig = { EndpointsConfig: { "yx-tenant-net": { MacAddress: "02:42:ac:20:28:0c" } } };
    }],
    ["tmpfs 第二个路径", (body) => { body.HostConfig.Tmpfs["/run"] = "rw"; }],
    ["tmpfs 缺 nodev", (body) => { body.HostConfig.Tmpfs["/tmp"] = "rw,noexec,nosuid,size=64m"; }],
    ["tmpfs 超大", (body) => { body.HostConfig.Tmpfs["/tmp"] = "rw,noexec,nosuid,nodev,size=999g"; }],
    ["Env DOCKER_HOST 注入", (body) => { body.Env.push("DOCKER_HOST=tcp://evil:2375"); }],
    ["Env 键非法", (body) => { body.Env.push("1BAD=x"); }],
    ["Env 无等号", (body) => { body.Env.push("NOEQUALS"); }],
    ["SecurityOpt 未知项", (body) => { body.HostConfig.SecurityOpt.push("apparmor=unconfined"); }],
    ["SecurityOpt label disable", (body) => { body.HostConfig.SecurityOpt = ["label=disable"]; }],
    ["Ulimits 注入", (body) => { body.HostConfig.Ulimits = [{ Name: "nofile" }]; }],
    ["Sysctl 类危险字段（Cgroup）", (body) => { body.HostConfig.Cgroup = "host"; }],
    ["ShmSize 放宽", (body) => { body.HostConfig.ShmSize = 1024 ** 3; }],
    ["CpusetCpus 注入", (body) => { body.HostConfig.CpusetCpus = "0-3"; }],
    ["tty", (body) => { body.Tty = true; }],
    ["stdin attached", (body) => { body.HostConfig && (body.OpenStdin = true); }],
  ];
  for (const [title, mutate] of cases) {
    test(title, () => {
      const config = baseConfig();
      const body = legitCreate(config);
      mutate(body);
      const verdict = validateContainerCreate(body, LEGIT_NAME, config);
      assert.equal(verdict.ok, false, `应拒绝但放行了：${title}`);
      assert.ok(verdict.code, "拒绝必须带稳定码");
    });
  }
});

describe("create：边界与兼容", () => {
  test("runtime 配置为空时（开发）不要求 runsc", () => {
    const config = baseConfig({ runtime: "" });
    const body = legitCreate(config);
    body.HostConfig.Runtime = "runc";
    const verdict = validateContainerCreate(body, LEGIT_NAME, config);
    assert.equal(verdict.ok, true, `dev runtime 应放行，实际 ${verdict.code}`);
  });

  test("seccomp 配置为空时只注入 no-new-privileges", () => {
    const config = baseConfig({ seccompJson: "" });
    const verdict = validateContainerCreate(legitCreate(config), LEGIT_NAME, config);
    assert.equal(verdict.ok, true);
    assert.deepEqual(verdict.body.HostConfig.SecurityOpt, ["no-new-privileges:true"]);
  });

  test("实例卷名中的点/横线 tenant 放行", () => {
    const config = baseConfig();
    const body = legitCreate(config);
    body.Labels["yx.tenant-id"] = "t-1_X";
    body.HostConfig.Binds = ["yx-tenant-t-1_X-data:/data"];
    const verdict = validateContainerCreate(body, LEGIT_NAME, config);
    assert.equal(verdict.ok, true, `实际 ${verdict.code}`);
  });

  test("MemorySwap 等于 Memory 放行（P2-2 边界）", () => {
    const config = baseConfig();
    const body = legitCreate(config);
    body.HostConfig.MemorySwap = body.HostConfig.Memory;
    const verdict = validateContainerCreate(body, LEGIT_NAME, config);
    assert.equal(verdict.ok, true, `实际 ${verdict.code}`);
  });

  test("MemorySwap/Reservation 0 与 null 放行（P2-2）", () => {
    const config = baseConfig();
    const body = legitCreate(config);
    body.HostConfig.MemorySwap = 0;
    body.HostConfig.MemoryReservation = null;
    const verdict = validateContainerCreate(body, LEGIT_NAME, config);
    assert.equal(verdict.ok, true, `实际 ${verdict.code}`);
  });

  test("ConsoleSize [0,0] 放行（P2-2 边界）", () => {
    const config = baseConfig();
    const body = legitCreate(config);
    body.HostConfig.ConsoleSize = [0, 0];
    const verdict = validateContainerCreate(body, LEGIT_NAME, config);
    assert.equal(verdict.ok, true, `实际 ${verdict.code}`);
  });

  test("EndpointsConfig 正确网络 + 空对象值放行（P2-3 边界）", () => {
    const config = baseConfig();
    const body = legitCreate(config);
    body.NetworkingConfig = { EndpointsConfig: { "yx-tenant-net": {} } };
    const verdict = validateContainerCreate(body, LEGIT_NAME, config);
    assert.equal(verdict.ok, true, `实际 ${verdict.code}`);
  });

  test("EndpointsConfig 正确网络 + null 值放行（P2-3 边界）", () => {
    const config = baseConfig();
    const body = legitCreate(config);
    body.NetworkingConfig = { EndpointsConfig: { "yx-tenant-net": null } };
    const verdict = validateContainerCreate(body, LEGIT_NAME, config);
    assert.equal(verdict.ok, true, `实际 ${verdict.code}`);
  });

  test("tmpfs 单个 size= 正常上限内放行（P2-1 回归）", () => {
    const config = baseConfig();
    const body = legitCreate(config);
    body.HostConfig.Tmpfs["/tmp"] = "rw,noexec,nosuid,nodev,size=64m";
    const verdict = validateContainerCreate(body, LEGIT_NAME, config);
    assert.equal(verdict.ok, true, `实际 ${verdict.code}`);
  });
});

describe("volume create", () => {
  const config = baseConfig();
  test("合法实例卷放行并注入归属标签", () => {
    const verdict = validateVolumeCreate({ Driver: "local", Labels: {}, Name: "yx-tenant-abc-data" }, config);
    assert.equal(verdict.ok, true, `实际 ${verdict.code}`);
    assert.equal(verdict.body.Labels["yx.spawner.owner"], "yx-cloud");
    assert.equal(verdict.body.Labels["yx.spawner.managed"], "true");
  });
  test("非实例卷名拒绝", () => {
    assert.equal(validateVolumeCreate({ Name: "postgres-data" }, config).ok, false);
    assert.equal(validateVolumeCreate({ Name: "yx-cloud_spawner-pgdata" }, config).ok, false);
  });
  test("自定义 driver 拒绝", () => {
    assert.equal(validateVolumeCreate({ Name: "yx-tenant-abc-data", Driver: "nfs" }, config).ok, false);
  });
  test("DriverOpts 注入拒绝", () => {
    assert.equal(validateVolumeCreate({ Name: "yx-tenant-abc-data", DriverOpts: { type: "tmpfs" } }, config).ok, false);
  });
  test("伪造 compose 标签拒绝", () => {
    assert.equal(
      validateVolumeCreate({ Name: "yx-tenant-abc-data", Labels: { "com.docker.compose.project": "x" } }, config).ok,
      false,
    );
  });
});

describe("exec create", () => {
  test("cat launch-token（无用户、无 stdin）放行", () => {
    const verdict = validateExecCreate({
      User: "", Privileged: false, Tty: false,
      AttachStdin: false, AttachStderr: true, AttachStdout: true,
      DetachKeys: "", Env: null, WorkingDir: "", Cmd: LAUNCH_TOKEN_CAT_ARGV,
    });
    assert.equal(verdict.ok, true, `实际 ${verdict.code}`);
  });

  for (const scope of [[], ["pilot"]]) test(`token 替换（harness 用户、stdin、字节级脚本）放行 ${scope[0] ?? "regular"}`, () => {
    const verdict = validateExecCreate({
      User: "harness", Privileged: false, Tty: false,
      AttachStdin: true, AttachStderr: true, AttachStdout: true,
      DetachKeys: "", Env: null, WorkingDir: "",
      Cmd: ["node", "-e", REPLACE_TOKEN_SCRIPT, "412", ...scope],
    });
    assert.equal(verdict.ok, true, `实际 ${verdict.code}`);
  });

  const rejects = [
    ["任意命令", { Cmd: ["/bin/sh", "-c", "id"] }],
    ["cat 其他路径", { Cmd: ["cat", "/etc/passwd"] }],
    ["自定义令牌路径", { User: "harness", AttachStdin: true, Cmd: ["node", "-e", REPLACE_TOKEN_SCRIPT, "412", "/data"] }],
    ["试点多余参数", { User: "harness", AttachStdin: true, Cmd: ["node", "-e", REPLACE_TOKEN_SCRIPT, "412", "pilot", "extra"] }],
    ["脚本差一个字符", { User: "harness", AttachStdin: true, Cmd: ["node", "-e", REPLACE_TOKEN_SCRIPT + " ", "412"] }],
    ["token 替换 root 用户", { User: "root", AttachStdin: true, Cmd: ["node", "-e", REPLACE_TOKEN_SCRIPT, "412"] }],
    ["token 替换无用户", { User: "", AttachStdin: true, Cmd: ["node", "-e", REPLACE_TOKEN_SCRIPT, "412"] }],
    ["token 替换无 stdin", { User: "harness", AttachStdin: false, Cmd: ["node", "-e", REPLACE_TOKEN_SCRIPT, "412"] }],
    ["长度超 8192", { User: "harness", AttachStdin: true, Cmd: ["node", "-e", REPLACE_TOKEN_SCRIPT, "99999"] }],
    ["Privileged", { Privileged: true, Cmd: LAUNCH_TOKEN_CAT_ARGV }],
    ["Tty", { Tty: true, Cmd: LAUNCH_TOKEN_CAT_ARGV }],
    ["Env 夹带", { Env: ["A=1"], Cmd: LAUNCH_TOKEN_CAT_ARGV }],
    ["DetachKeys 夹带", { DetachKeys: "ctrl-x", Cmd: LAUNCH_TOKEN_CAT_ARGV }],
    ["未知字段", { Extra: true, Cmd: LAUNCH_TOKEN_CAT_ARGV }],
    ["cat 带用户", { User: "harness", Cmd: LAUNCH_TOKEN_CAT_ARGV }],
  ];
  for (const [title, patch] of rejects) {
    test(`拒绝：${title}`, () => {
      const body = {
        User: "", Privileged: false, Tty: false,
        AttachStdin: false, AttachStderr: true, AttachStdout: true,
        DetachKeys: "", Env: null, WorkingDir: "",
        ...patch,
      };
      if (!patch.Cmd) body.Cmd = LAUNCH_TOKEN_CAT_ARGV;
      assert.equal(validateExecCreate(body).ok, false, `应拒绝：${title}`);
    });
  }
});

describe("exec start 正文", () => {
  test("合法形状放行", () => {
    assert.equal(validateExecStart({ Detach: false, Tty: false }).ok, true);
  });
  test("detach 拒绝", () => {
    assert.equal(validateExecStart({ Detach: true, Tty: false }).ok, false);
  });
  test("tty 拒绝", () => {
    assert.equal(validateExecStart({ Detach: false, Tty: true }).ok, false);
  });
  test("未知字段拒绝", () => {
    assert.equal(validateExecStart({ Detach: false, Tty: false, X: 1 }).ok, false);
  });
});

describe("路径规范化", () => {
  test("版本前缀剥除", () => {
    assert.equal(normalizePath("/v1.57/containers/json")?.path, "/containers/json");
    assert.equal(normalizePath("/containers/json")?.path, "/containers/json");
  });
  test("歧义路径全部拒绝", () => {
    for (const bad of [
      "/v1.57/../containers/json",
      "/containers//json",
      "/containers/%2e%2e/json",
      "/containers/%2Fetc",
      "/containers/abc%00/json",
      "/v99.1/containers/json",
      "/v0.9/containers/json",
      "/containers/json/",
    ]) {
      assert.equal(normalizePath(bad), null, `应拒绝 ${bad}`);
    }
    // /vx 不是版本形前缀（v 后不是数字）：normalizePath 原样放行，
    // 由路由层的精确端点匹配拒绝（/volumes、/version 同为 /v* 合法端点，
    // 这一层无法做「/v 开头都拒绝」）。路由级拒绝见 server.test.mjs 的端点扫描。
    assert.equal(normalizePath("/vx/containers/json")?.path, "/vx/containers/json");
  });
  test("查询保留", () => {
    const result = normalizePath("/v1.57/containers/json?all=1&filters=x");
    assert.equal(result?.query.get("all"), "1");
  });
});

describe("查询参数", () => {
  test("受管列表唯一形状放行", () => {
    const q = new URLSearchParams('all=1&filters={"label":{"yx.spawner.managed=true":true}}');
    assert.equal(validContainerListQuery(q), true);
  });
  test("其他 filter 全拒", () => {
    for (const bad of [
      'all=1&filters={"label":{"yx.spawner.managed=false":true}}',
      'all=1&filters={"name":{"x":true}}',
      'all=1',
      'filters={"label":{"yx.spawner.managed=true":true}}',
      'all=1&filters={"label":{"yx.spawner.managed=true":true}}&limit=5',
    ]) {
      assert.equal(validContainerListQuery(new URLSearchParams(bad)), false, `应拒绝 ${bad}`);
    }
  });
  test("stop t 范围", () => {
    assert.equal(validStopQuery(new URLSearchParams("t=10")), true);
    assert.equal(validStopQuery(new URLSearchParams("t=0")), true);
    assert.equal(validStopQuery(new URLSearchParams("t=-1")), false);
    assert.equal(validStopQuery(new URLSearchParams("t=9999")), false);
    assert.equal(validStopQuery(new URLSearchParams("t=10&signal=SIGKILL")), false);
    assert.equal(validStopQuery(new URLSearchParams("")), false);
  });
  test("rm v 必须为 false", () => {
    assert.equal(validRemoveQuery(new URLSearchParams("force=1")), true);
    assert.equal(validRemoveQuery(new URLSearchParams("force=1&v=0")), true);
    assert.equal(validRemoveQuery(new URLSearchParams("force=1&v=1")), false);
    assert.equal(validRemoveQuery(new URLSearchParams("v=true")), false);
  });
  test("stats 必须 stream=false", () => {
    assert.equal(validStatsQuery(new URLSearchParams("stream=false")), true);
    assert.equal(validStatsQuery(new URLSearchParams("stream=true")), false);
    assert.equal(validStatsQuery(new URLSearchParams("stream=false&one-shot=true")), true);
  });
  test("restart t 范围", () => {
    assert.equal(validRestartQuery(new URLSearchParams("t=10")), true);
    assert.equal(validRestartQuery(new URLSearchParams("")), true);
    assert.equal(validRestartQuery(new URLSearchParams("signal=HUP")), false);
  });
});

describe("owner 规范化", () => {
  const config = baseConfig();
  test("标签 owner 匹配放行", () => {
    assert.equal(ownerMatches({ "yx.spawner.owner": "yx-cloud" }, config), true);
    assert.equal(ownerMatches({ "yx.spawner.owner": "yx-staging" }, config), false);
  });
  test("无标签 legacy 归 yx-cloud：生产代理放行、预发代理拒绝", () => {
    assert.equal(ownerMatches({}, config), true);
    assert.equal(ownerMatches({}, baseConfig({ owner: "yx-staging" })), false);
  });
});

describe("与 spawner 的脚本一致性", () => {
  test("REPLACE_TOKEN_SCRIPT 与 spawner docker-runtime 逐字节一致", async () => {
    const spawnerSrc = readFileSync(
      join(here, "..", "..", "spawner", "src", "instances", "docker-runtime.ts"),
      "utf8",
    );
    // 从 spawner 源码提取同一个模板字符串（`...\n};` 之间）。
    const match = /const replaceTokenScript = `\n([\s\S]*?)`;/.exec(spawnerSrc);
    assert.ok(match, "spawner 源码里应能找到 replaceTokenScript");
    assert.equal(
      REPLACE_TOKEN_SCRIPT,
      `\n${match[1]}`,
      "凭据替换脚本必须与 spawner 逐字节一致——脚本改了代理必须同步改",
    );
  });
});
