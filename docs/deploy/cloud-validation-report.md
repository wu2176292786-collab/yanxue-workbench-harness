# 云上验证 Wave 1：amd64 构建 / gVisor / 加固 / 出站白名单

日期：2026-12-04  
目标机：`root@211.159.186.39`（腾讯云 Rocky Linux 9.4，4 核，15GB，Docker 29.5.2）  
分支：`task/cloud-val-1`  
详细结题：SPIKE-03 见 `docs/deploy/spike-03-report.md`；加固参数见
`deploy/security/container-hardening.md`；出站规则见 `deploy/security/tenant-egress.md`。

> 该机器同时运行用户的其他生产服务。本次验证未重启 Docker、未触碰任何既有
> 容器/端口/配置；测试全部使用 `yx-` 前缀资源与 172.31.24x/24 独立网络，
> 完成后已清理（runsc 安装保留）。

> ## R3 修正（2026-12-04，覆写 §一第 2 行、§四降级方案、§八待办 1）
>
> 本文“gVisor 下应用层沙箱（bwrap/landlock）两级均不可用”的结论只对
> **Docker 默认 seccomp + `--cap-drop ALL`** 成立。R3 复测确认：根因是默认
> seccomp 拒绝 `clone`/`clone3`/`unshare`/`mount`，不是 gVisor 不支持 user
> namespace；给容器加自定义 seccomp 后，dsh 精确 bwrap profile 在 runsc 下
> 通过。Landlock 在 runsc 下仍不可用，但 bwrap 是沙箱链第一级，不再需要它。
>
> 降级方案改为：**Path B（自定义 seccomp + 保留 bwrap + `workspace-write`）
> 优先；Path A（`danger-full-access`）仅在安全否决 seccomp 放宽时兜底。**
> 详见 [`docs/reports/R3-SANDBOX-REFS.md`](../../docs/reports/R3-SANDBOX-REFS.md)。

## 一、结论

| # | 项目 | 结果 |
|---|---|---|
| 1 | linux/amd64 原生构建 | ✅ 成功，1.7GB，6 分 53 秒 |
| 1 | amd64 容器三层健康探针 | ✅ 401 / 303+Cookie / 200 |
| 2 | gVisor runsc 运行 harness | ✅ node-pty / spawn / fs.watch 全 PASS |
| 2 | gVisor 下应用层沙箱（bwrap/landlock） | ❌ 默认 seccomp 下两级均不可用；**R3 修正：自定义 seccomp 下 bwrap 可用**（见文首 R3 修正与 `docs/reports/R3-SANDBOX-REFS.md`） |
| 2 | 内存开销 runsc vs runc | ✅ 约 +43–46 MiB |
| 3 | runsc + 全套加固组合 | ✅ 实例健康，6/6 加固检查通过 |
| 4 | nftables 出站/互访白名单 | ✅ 修订后 6/6 通过（初版 inet 模板实测无效，已修） |
| 5 | 清理 | ✅ 测试容器/镜像/网络/卷/规则全部删除；runsc 保留并附回滚步骤 |

## 二、amd64 镜像构建

构建上下文只同步了 `runtime/`、`plugins/`、`deploy/`（排除 `node_modules`，
约 5MB），在目标机上原生构建，无 QEMU：

```sh
cd /root/yx-cloud-val/build
/usr/bin/time -v docker build -f deploy/images/harness/Dockerfile \
  -t yx-harness:cloud-amd64 .
```

| 指标 | amd64（本次，云上原生） | arm64（M1 报告，buildx） |
|---|---|---|
| 结果 | exit 0 | exit 0 |
| 构建耗时 | **6 分 53 秒**（4 核） | 首次约 8 分钟 |
| `docker images` 大小 | **1.7 GB** | 1.71 GB |
| 镜像内容大小（inspect .Size） | 387,446,302 B | — |
| 架构 | `amd64/linux` | `arm64/linux` |
| 基础镜像 | `node:24-bookworm-slim` | 同 |
| apt 源 | 阿里云镜像（脚本内置重试） | 同 |
| npm 源 | 默认 registry（目标机直连正常） | 本机经代理 |

差异：两者体积基本一致（1.7 GB），amd64 原生构建比 arm64 的 buildx/QEMU
路径略快。四个研学插件与 profile 依赖在 amd64 上均构建成功，原生模块
（`koffi`、`node-pty`）可加载。

## 三、容器健康检查（M1 三层探针）

amd64 镜像分别用 runc 与 runsc 启动（加固参数见下），`docker inspect` 均进入
`healthy`；容器内手动复核三层探针：

| 探测 | runc | runsc |
|---|---|---|
| `GET /connect`（无 token） | 401 | 401 |
| `GET /?token=<launch token>` | 303 + Set-Cookie | 303 + Set-Cookie |
| `GET /`（带 Cookie） | 200 `text/html` | 200 `text/html` |
| 启动到探针全通 | 2.99 s | 4.47 s |

## 四、gVisor（SPIKE-03）

安装与注册：

- 官方 release `release-20261130.0`，sha512 校验通过；`latest` 只提供
  `gvisor.tar.bz2`（不再有单文件 `runsc`）。
- 合并 `/etc/docker/daemon.json`（保留原 registry-mirrors）后
  `systemctl reload docker`（SIGHUP 热加载 runtimes），**未重启 Docker**，
  13 个既有生产容器全程 Up。

逐项结果（详见 `spike-03-report.md`）：

| 项 | runc | runsc |
|---|---|---|
| node-pty | PASS | PASS |
| 子进程 spawn | PASS | PASS |
| fs.watch / chokidar | PASS | PASS |
| bwrap | FAIL（无 user namespace） | FAIL（同上） |
| landlock | PASS（full） | FAIL（unusable） |
| 默认沙箱模式下的 `confine()` | PASS（full） | `SANDBOX_UNAVAILABLE` |

内存（空闲 / 固定负载，`docker stats`）：

| | runc | runsc |
|---|---|---|
| 空闲 | 149.4 MiB | 195.1 MiB（+45.7） |
| 负载峰值 | 285.4 MiB | 328.5 MiB（+43.1） |

**降级方案（R3 修正：优先 Path B，Path A 兜底）**：默认 seccomp 下 bwrap →
landlock 两级都不可用，`workspace-write` 会让受沙箱约束的命令 fail closed；
但这不是 gVisor 的限制。给容器加自定义 seccomp（允许 `clone`/`clone3`/
`unshare`/`mount` 等命名空间 syscall）后，dsh 精确 bwrap profile 在 runsc 下
通过，因此**优先保留 `workspace-write`，不注入 `danger-full-access`**。
只有在安全评审否决 seccomp 放宽时，才退回 Path A：设
`DSH_PERMISSION_MODE=danger-full-access`，由 gVisor 容器（非 root、只读 rootfs、
cap-drop ALL、no-new-privileges、/data 唯一可写）承担边界；该模式已实测启动健康。
落地位置与取舍见 `container-hardening.md` §5.4，详见 `docs/reports/R3-SANDBOX-REFS.md`。

另有发现：gVisor 的 sandbox 自身需要几十个 pid，`--pids-limit` 16/24 时容器
根本起不来，32 起正常；生产值 256 安全。加固脚本已改为按 256 探测。

## 五、容器加固组合

runsc + `--read-only` + `--tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m` +
`--cap-drop ALL` + `--security-opt no-new-privileges:true` + `--memory 768m` +
`--pids-limit 256`，非 root：

- `verify-container-limits.sh`：runc **6/6**、runsc **6/6** PASS；
- 只读 rootfs、`/data` 可写、`/tmp` noexec、`CapEff=0`、OOM exit 137、
  pids 限额生效；
- 完整组合下实例健康（见第三节）。

**真实 `yx-harness` 镜像复测（R3 §5.8，2026-12-04）**：本节上面的镜像为
`yx-harness:cloud-amd64`；R3 又用当前 Dockerfile 重建了 `yx-r3-harness:real`
（Debian，bubblewrap 0.8.0），在 runsc + 自定义 seccomp + 本节全部加固参数下：

- dsh 精确 bwrap profile PASS（`/etc` 拒绝、`/data/workspace` 与 `/tmp` 可写、
  PID namespace 生效）；
- `LocalSandboxProvider.confine()` 返回 `enforcement: full` / `argv0: bwrap`
  （read-only 与 workspace-write 各一次）；
- entrypoint 启动 `dsh study-lite`，三层健康探针 401 / 303+Cookie / 200；
- 研学数据路径用 study-mock 后端冒烟：`/study/api/materials` 200、25 个物料；
- **新约束**：runsc 下 Docker 内嵌 DNS（127.0.0.11:53）不可用，容器名解析
  返回 `EAI_AGAIN`（同镜像同参数在 runc 下正常）；用容器 IP 或
  `--add-host` 后恢复。spawner 注入的网关/后端地址必须按此处理。

详见 `docs/reports/R3-SANDBOX-REFS.md` §5.8。

## 六、nftables 出站白名单

测试拓扑：`yx-tenant-net`（internal，172.31.242.0/24）+ 网关（tenant+egress 双网卡）
+ 研学后端 + Spawner + 两个实例，全部独立命名，测完删除。

**初版备稿（inet forward）实测无效**：宿主机未加载 `br_netfilter`，同网桥容器
互访是二层转发，不经过 inet forward；规则计数器为 0，实例仍可互访。另有
多网卡取址缺陷（把网关 egress IP 写进白名单）。

**修订后（bridge family + 按网络取址）**：

```
PASS  internet 1.1.1.1:443          不可连通
PASS  cloud-metadata 169.254.169.254:80  不可连通
PASS  gateway <tenant-ip>:4000      可连通
PASS  study <tenant-ip>:8896        可连通
PASS  other-instance <ip>:3180      不可连通
PASS  host <宿主机内网IP>:22         不可连通
```

补充：Spawner → 实例 3180 放行；实例 → Spawner 非 3180 端口拒绝；网关出站保留；
其他网桥上的生产容器不受影响。规则与脚本已更新并提交。

## 七、清理与保留

已删除：全部 `yx-` 容器、网络（含 `yx-net-harness`）、卷、测试镜像
（`yx-harness:cloud-amd64`、`yx-spike03-probe`）、`table bridge yx_tenant`、
构建上下文与 gVisor 下载包。

保留：

- **runsc 安装**（`/usr/local/bin/runsc`、`gvisor-bin`、`containerd-shim-runsc-v1`，
  daemon.json 已注册）——M7 部署需要；回滚步骤见 `container-hardening.md` §5.5。
- `/root/yx-cloud-val/` 小体积证据（日志、探针 JSON、原始 daemon.json 备份）。
- Docker 全局 build cache（约 4GB reclaimable）未清理，避免影响宿主机其他构建；
  如需释放：`docker builder prune --filter until=3h`（请先确认无其他构建在进行）。

清理后复核：生产容器全部 Up，nft 规则集中无 `yx_tenant`，`docker ps -a` /
network / volume / image 中无 `yx-` 残留。

## 八、待办

1. **产品决策（R3 修正）**：优先实施方案 B（自定义 seccomp + 保留 bwrap +
   `workspace-write`）；仅在安全否决 seccomp 放宽时接受 `danger-full-access`
   （Path A）；不改回 runc。
2. 若实施 B：spawner 的 `docker run` 加 `--security-opt seccomp=...`，保持
   默认 `workspace-write`；实例同时加 `--add-host`（或用容器 IP）解决 runsc
   下 Docker 内嵌 DNS 不可用。若走 A：spawner 注入 `DSH_PERMISSION_MODE`；
   M7 部署清单写明 gVisor 实例不提供应用层沙箱。
3. study-lite profile 若含 web 搜索/浏览器类插件，按 `tenant-egress.md` §4
   在出站白名单下显式关闭。
4. 真实网关（LiteLLM）与真实生图仍未验证——按红线不在本 wave 范围。
