# TASK-4.1 容器加固：参数、落地位置与验证状态

> 日期：2026-12-03｜范围：用户 Harness 实例容器（`yx-harness` 镜像）
> 红线：本文严格区分「本机已实测」与「待云上验证」。runsc 是 Linux 专属，
> macOS 本机 Docker Desktop 无法安装/运行 gVisor，因此 runsc 相关项一律标注待验证。

## 1. 参数一览

参数集中在 `services/spawner/src/instances/docker-runtime.ts` 的 `create()`；
配置项在 `services/spawner/src/config.ts` 的 `instances`。镜像本身（非 root 用户）
在 `deploy/images/harness/Dockerfile`。

| 加固项 | 实现 | 状态 |
|---|---|---|
| 非 root 运行 | 镜像 `USER harness`（uid 10001），spawner 不传 `--user` | ✅ 本机实测（`id -u` = 10001） |
| 只读根文件系统 | `--read-only` | ✅ 本机实测（`touch /nope` → READONLY） |
| `/tmp` 受限 tmpfs | `--tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m` | ✅ 本机实测（参数在 create 命令行） |
| 去掉全部 capabilities | `--cap-drop ALL` | ✅ 本机实测（`CapEff: 0000000000000000`） |
| 禁止提权 | `--security-opt no-new-privileges:true` | ✅ 参数单测覆盖 |
| 内存上限 768 MB | `--memory 768m`（`YX_INSTANCE_MEMORY_MB`，默认 768） | ✅ 本机实测（300 MB 成功 / 1 GB 被 OOM 杀，exit 137） |
| pids 上限 256 | `--pids-limit 256`（`YX_INSTANCE_PIDS_LIMIT`） | ✅ 本机实测（`--pids-limit 16` 时 fork 失败） |
| gVisor 运行时 | `--runtime runsc`（`YX_INSTANCE_RUNTIME`，生产默认/强制 runsc） | ✅ 云上实测（2026-12-04，见 §5） |
| 无特权 / 不挂 docker.sock | 未传 `--privileged`、未挂 socket；仅挂 `/data` 数据卷 | ✅ 参数单测覆盖 |
| 出站白名单 | 独立任务 TASK-4.2，见 `tenant-egress.md` | ✅ 云上实测（修订模板，见 tenant-egress.md §5） |

## 2. runsc 行为差异（必须云上复测）

SPIKE-03 / M3 遗留问题 R2 要求复测：

1. `bubblewrap` 在 gVisor 下是否仍能建立用户命名空间（Harness 沙箱降级路径）——**R3 已答：默认 seccomp 下不能；自定义 seccomp 下能，见 §5.4**；
2. `node-pty` 是否仍能分配伪终端（终端类工具）；
3. 只读 rootfs + `/data` 卷在 runsc 下是否行为一致；
4. 容器内 `id -u`、`CapEff`、OOM 行为是否与 runc 一致。

复测脚本见 `verify-container-limits.sh`，云上执行时 `RUNTIME=runsc IMAGE=... ./verify-container-limits.sh`。

## 3. 本机实测记录（2026-12-03，Docker 29.4.3，macOS arm64）

```sh
# 非 root
docker run --rm --entrypoint /usr/bin/id yx-harness:m1 -u
# → 10001

# 只读 rootfs
docker run --rm --read-only --entrypoint /bin/sh yx-harness:m1 -c \
  'touch /nope 2>/dev/null && echo WRITABLE || echo READONLY'
# → READONLY

# capabilities
docker run --rm --cap-drop ALL --entrypoint /bin/sh yx-harness:m1 -c \
  'grep CapEff /proc/self/status'
# → CapEff: 0000000000000000

# 内存上限（触碰每一页，避免惰性分配）
docker run --rm --memory=768m --memory-swap=768m --entrypoint /usr/local/bin/node \
  yx-harness:m1 -e 'const b=Buffer.alloc(300*1024*1024); b.fill(7)'
# → exit 0

docker run --rm --memory=768m --memory-swap=768m --entrypoint /usr/local/bin/node \
  yx-harness:m1 -e 'const b=Buffer.alloc(1024*1024*1024); b.fill(7)'
# → exit 137（cgroup OOM kill）

# pids 上限
docker run --rm --pids-limit 16 --entrypoint /bin/sh yx-harness:m1 -c \
  'i=0; while [ $i -lt 40 ]; do sleep 5 & i=$((i+1)); done; wait'
# → /bin/sh: 0: Cannot fork
```

## 4. 生产配置

```sh
YX_INSTANCE_RUNTIME=runsc          # 生产默认且强制；runc 会拒绝启动
YX_INSTANCE_MEMORY_MB=768
YX_INSTANCE_PIDS_LIMIT=256
YX_INSTANCE_ENDPOINT_MODE=container-ip
YX_INSTANCE_NETWORK=tenant-net
```

`YX_INSTANCE_RUNTIME=runc` 仅在 `NODE_ENV != production` 时允许（本机开发/测试）。

### 4.1 云上注册 gVisor（待执行）

Docker 需要先认识 `runsc`，否则 `--runtime runsc` 会创建失败：

```sh
# 1) 安装 runsc（版本以 gVisor 官方 release 为准）
curl -fsSL https://storage.googleapis.com/gvisor/releases/release/latest/$(uname -m)/runsc \
  -o /usr/local/bin/runsc && chmod +x /usr/local/bin/runsc

# 2) 注册到 Docker
cat >/etc/docker/daemon.json <<'EOF'
{
  "runtimes": {
    "runsc": { "path": "/usr/local/bin/runsc" }
  }
}
EOF
systemctl restart docker

# 3) 冒烟
docker run --rm --runtime=runsc yx-harness:m1 /usr/bin/id -u
```

注册后把 `RUNTIME=runsc` 传给 `verify-container-limits.sh` 复测全部六项。
若 `runsc` 未注册，Spawner 启动不会失败（配置层只做取值校验），但创建实例会
在 `docker create` 阶段报错；M7 部署检查清单应包含这一步。

## 5. 云上实测结论（2026-12-04）

环境：腾讯云 Rocky Linux 9.4 / 内核 5.14.0-570.58.1.el9_6.x86_64 / Docker 29.5.2 /
gVisor `release-20261130.0`（官方 `gvisor.tar.bz2`，sha512 已校验）。宿主机上还运行着
用户的其他生产容器；注册 runsc 时**没有重启 Docker**，而是合并 `/etc/docker/daemon.json`
后 `systemctl reload docker`（SIGHUP 支持 runtimes 热加载），全部既有容器保持 Up。

### 5.1 六项加固检查：runc 6/6、runsc 6/6

镜像 `yx-harness:cloud-amd64`（amd64 原生构建）。同一份脚本、同一镜像：

| 检查 | runc | runsc |
|---|---|---|
| 非 root（id -u = 10001） | PASS | PASS |
| 只读 rootfs（touch / → READONLY） | PASS | PASS |
| cap-drop ALL（CapEff = 0） | PASS | PASS |
| 768m 下 300MB 可分配 | PASS | PASS |
| 768m 下 1GB 被 OOM kill（137） | PASS | PASS |
| pids 256 下继续 fork 被拒绝 | PASS | PASS |

> 脚本已改为按生产值 `PIDS_LIMIT=256` 探测，并同时接受 runc 的 `Cannot fork` 与
> gVisor 的 `Cannot allocate memory`（或在耗尽时 shell 直接非 0 退出）。

### 5.2 gVisor 的 pids 下限（新发现）

runsc 的 sandbox 自身需要几十个 pid。实测 `--pids-limit`：

| 限额 | 结果 |
|---|---|
| 16 | 容器起不来（sandbox 在 SetNetworkArgs 阶段退出） |
| 24 | 容器起不来（`creating process: out of memory`） |
| 32 / 48 / 64 / 128 / 192 / 256 | 正常启动 |

生产默认 256 有充足余量；**不要**照搬早期脚本里的 16。gVisor 下 pid 耗尽的报错
是 fork 返回 ENOMEM（`sleep: Cannot allocate memory`），与 runc 的 `Cannot fork` 不同。

### 5.3 只读 rootfs + `/data` 卷在 runsc 下行为一致

- `/` 与 `/opt` 不可写；`/data` 卷可写（profile 复制、launch token、工作区均正常）。
- `--tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m` 生效：把 `/bin/true` 复制到 `/tmp`
  执行得到 `Permission denied`。
- 完整加固组合（runsc + read-only + tmpfs + cap-drop ALL + no-new-privileges +
  768m + pids 256 + 非 root）下实例启动成功，三层健康探针全部通过
  （liveness 401 / readiness 303+Set-Cookie / 页面 200 text/html）。

### 5.4 ~~重要降级：gVisor 下应用层沙箱不可用~~（R3 修正：默认 seccomp 下不可用；自定义 seccomp 下 bwrap 可用）

> **R3 修正（2026-12-04，覆写本节原结论）**：下表 bwrap 的 FAIL 只对
> **Docker 默认 seccomp + `--cap-drop ALL`** 成立。根因是默认 seccomp 拒绝
> `clone`/`clone3`/`unshare`/`mount`，不是 gVisor 不支持 user namespace。
> 给容器加自定义 seccomp（允许上述 syscall）后，dsh 精确 bwrap profile 在
> runsc 下通过：`/etc` 写被拒、`/work` 可写、`Pid=2`。Landlock 在 runsc 下
> 仍不可用，但 bwrap 是沙箱链第一级，不再需要它。
>
> **优先 Path B**：`--security-opt seccomp=/etc/yx/seccomp-bwrap.json` +
> 保留 `workspace-write`；**Path A**（`danger-full-access`）仅在安全否决
> seccomp 放宽时兜底。详见 [`docs/reports/R3-SANDBOX-REFS.md`](../../docs/reports/R3-SANDBOX-REFS.md)。
>
> **真实镜像已复测（R3 §5.8，2026-12-04）**：用生产 Dockerfile 构建的
> `yx-harness:real`（Debian，bubblewrap 0.8.0）在 runsc + 自定义 seccomp +
> 本节全部加固参数下，dsh 精确 bwrap profile 通过，`LocalSandboxProvider.confine()`
> 返回 `enforcement: full` / `argv0: bwrap`；启动链路与三层健康探针通过。
> 另发现一条部署约束：**runsc 下 Docker 内嵌 DNS（127.0.0.11:53）不可用**，
> spawner 注入的网关/研学后端地址必须用容器 IP 或 `--add-host`，不能依赖
> 容器名解析。

容器内实测（同一镜像、同一加固参数，仅运行时不同）：

| 探测 | runc | runsc |
|---|---|---|
| bwrap read-only profile | 默认 FAIL；自定义 seccomp + `systempaths=unconfined` PASS（R3 修正） | 默认 FAIL；**自定义 seccomp PASS**（R3 修正） |
| landlock-run probe | **PASS（full）** | **FAIL（unusable）** |
| `LocalSandboxProvider.confine()` | 成功，enforcement=full | 抛 `SandboxUnavailableError` / `SANDBOX_UNAVAILABLE` |
| node-pty | PASS | PASS |
| fs.watch（/tmp、/data 卷） | PASS | PASS |
| child_process.spawnSync | PASS | PASS |

原因（R3 修正）：内核未加载 `br_netfilter` 与本项无关；这里是两件事——
1. ~~bwrap 需要 user namespace，容器内默认不允许（runc/runsc 都一样）~~ →
   **默认 seccomp 在 `--cap-drop ALL` 下拒绝命名空间 syscall；放行后 runc/runsc
   都能建 user namespace（runsc 需自定义 seccomp；runc 另需 `systempaths=unconfined`
   或把 `--proc /proc` 换成 `--bind /proc /proc`）**；
2. gVisor 不实现 Landlock，`landlock-run` 的 probe 返回 `unusable`（这条仍成立）。

dsh 的 Linux 沙箱链是 `bwrap → landlock`，两者都不可用时按设计 **fail closed**：
`workspace-write`（默认）或 `read-only` 模式下，bash/终端等受沙箱约束的操作会直接
报错，不会退化成无沙箱执行。也就是说：**gVisor 下 Agent 的 shell 工具默认不可用**。

**降级方案（R3 修正：Path B 优先，Path A 兜底）**：

- **Path B（推荐）**：在 spawner 的 `docker run` 加
  `--security-opt seccomp=/etc/yx/seccomp-bwrap.json`，保留 dsh 默认
  `workspace-write`，不注入 `DSH_PERMISSION_MODE`。bwrap 恢复后，写收敛到
  工作区 + `/tmp`，PID namespace 隐藏 harness 进程。零 dsh 代码改动。
  同时给实例加 `--add-host <网关/研学后端名>:<ip>`（或直接用 IP）——runsc 下
  Docker 内嵌 DNS 不可用，实测 `--add-host` 可恢复解析（R3 §5.8-6）。
- **Path A（兜底，需产品确认）**：若安全评审否决 seccomp 放宽，才把实例的
  `DSH_PERMISSION_MODE` 设为 `danger-full-access`，让 dsh 跳过应用层沙箱；此时
  隔离仍由 gVisor + 非 root + 只读 rootfs + cap-drop ALL + no-new-privileges 提供，
  可写面只剩 `/data` 卷。已实测该模式启动健康（runsc，`DSH_PERMISSION_MODE=danger-full-access`，
  三层探针通过）。代价是该模式下 approval preset 变为 `never`（命令不再逐条询问）。

落地位置：Path B 改 `services/spawner/src/instances/docker-runtime.ts` 的
`docker run` 参数；Path A 改 `services/spawner/src/instances/manager.ts` 的
`DSH_RUN_ENV`（约 150 行）。若两条都不接受，备选是生产改用 runc（保留 landlock
全量约束），但会失去 gVisor 的系统调用隔离——与 DEPLOY-PLAN 的 L3 威胁模型冲突，
需要显式决策。

### 5.5 清理 runsc（如需回滚）

```sh
# 1) 还原 daemon.json（保留原 registry-mirrors，去掉 runtimes.runsc）
cp /root/yx-cloud-val/daemon.json.orig.<ts> /etc/docker/daemon.json   # 或手工删除 runtimes.runsc
systemctl reload docker
# 2) 删除二进制（安装时只动了 /usr/local/bin，未改内核模块）
rm -f /usr/local/bin/runsc /usr/local/bin/containerd-shim-runsc-v1
rm -rf /usr/local/bin/gvisor-bin
```

本次验证保留了 runsc 安装（M7 部署需要），并保留了 `/root/yx-cloud-val/` 下的
小体积证据（日志/输出/原始 daemon.json 备份）；测试容器、镜像、网络、卷与 nft
规则均已删除。Docker build cache 未清理（全局共享，避免影响其他构建）。
