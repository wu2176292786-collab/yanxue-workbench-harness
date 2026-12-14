# SPIKE-03 结题：gVisor（runsc）兼容性云上实测

日期：2026-12-04  
范围：DEPLOY-PLAN SPIKE-03（gVisor 兼容性）+ TASK-4.1（容器加固）云上复测  
环境：腾讯云 Rocky Linux 9.4 / 内核 `5.14.0-570.58.1.el9_6.x86_64` / 4 核 /
Docker 29.5.2 / gVisor `release-20261130.0`  
镜像：`yx-harness:cloud-amd64`（amd64 原生构建，见 `cloud-validation-report.md`）  
红线遵守：未调用真实付费 API；未触碰宿主机既有容器/端口；测试资源全部 `yx-` 前缀，
测完已清理（runsc 安装保留，清理步骤见 `deploy/security/container-hardening.md` §5.5）。

> ## R3 修正（2026-12-04，覆写 §3.4 与 §6 的结论）
>
> 本文 §3.4 / §6 的“bwrap 在容器内不可用，与运行时无关”“不可行：在 gVisor 内修好 bwrap”
> 已被 R3 云上复测推翻。根因不是 gVisor 不支持 user namespace，而是 **Docker 默认 seccomp
> 在 `--cap-drop ALL` 下拒绝了 `clone`/`clone3`/`unshare`/`mount`**。给容器换一份允许
> 命名空间相关 syscall 的自定义 seccomp 后，dsh 的精确 bwrap profile 在 runsc 下通过
> （`/etc` 写被拒、`/work` 可写、`Pid=2`）。Landlock 在 runsc 下仍不可用，但 bwrap 是
> 沙箱链第一级，bwrap 恢复后不再咨询 Landlock。
>
> 结论改为：**Path B（自定义 seccomp + 保留 bwrap + `workspace-write`）优先；
> `danger-full-access`（Path A）仅在安全否决 seccomp 放宽时兜底。**
> 证据、六组矩阵与复现命令见 [`docs/reports/R3-SANDBOX-REFS.md`](../../docs/reports/R3-SANDBOX-REFS.md)。
> 真实 `yx-harness` 镜像的复测结果见该报告 §5.8 / 本文 §3.4 的 R3 补记。

## 一、结论摘要

| 探测项 | runc | runsc (gVisor) | 结论 |
|---|---|---|---|
| `child_process.spawnSync` | PASS | PASS | **PASS** |
| node-pty（分配 PTY、读写、退出） | PASS | PASS | **PASS** |
| `fs.watch`（inotify，/tmp 与 /data 卷） | PASS | PASS | **PASS** |
| chokidar（/tmp 与 /data 卷） | PASS | PASS | **PASS** |
| bubblewrap 沙箱 | 默认 FAIL；自定义 seccomp + `systempaths=unconfined` PASS（R3 修正） | 默认 FAIL；**自定义 seccomp PASS**（R3 修正） | **可用性取决于容器 seccomp，不是 gVisor**；见文首 R3 修正 |
| Landlock（landlock-run） | PASS（full） | FAIL（unusable） | **runsc 下 FAIL** |
| `LocalSandboxProvider.confine()`（默认沙箱模式） | PASS（enforcement=full） | `SANDBOX_UNAVAILABLE` | **runsc 下 FAIL（fail closed）** |
| 非 root / 只读 rootfs / cap-drop ALL / OOM / pids | PASS | PASS | **PASS** |
| 完整加固组合下启动 + 三层健康探针 | PASS | PASS | **PASS** |
| 内存开销（同场景） | 基线 | +约 43–46 MiB | **可接受（几十 MB）** |

**最重要的结论**：gVisor 下 node-pty、子进程、文件监听全部正常，但 dsh 的应用层
沙箱链（bwrap → landlock）两级都不可用，默认 `workspace-write` 模式下所有受沙箱
约束的命令会 fail closed（`SANDBOX_UNAVAILABLE`）。**Agent 的 shell/终端工具在
gVisor 下默认不可用**。降级方案见第五节：实例设
`DSH_PERMISSION_MODE=danger-full-access`，把隔离边界交给 gVisor 容器本身。

## 二、环境与方法

```sh
# 1) 安装 runsc（官方 release，sha512 校验通过）
#    latest 只提供 gvisor.tar.bz2（不再有单文件 runsc）
curl -fsSL -O https://storage.googleapis.com/gvisor/releases/release/latest/x86_64/gvisor.tar.bz2
curl -fsSL -O .../gvisor.tar.bz2.sha512 && sha512sum -c gvisor.tar.bz2.sha512
tar xjf gvisor.tar.bz2
install -m0755 runsc containerd-shim-runsc-v1 /usr/local/bin/
cp -a gvisor-bin /usr/local/bin/
./runsc --version      # release-20261130.0, spec 1.2.1

# 2) 注册到 Docker —— 不重启 Docker
#    合并 daemon.json（保留原 registry-mirrors），systemctl reload docker（SIGHUP）
#    实测 13 个既有生产容器全程保持 Up，无需停机
```

gVisor 在容器内报告的 `uname` 是 `4.19.0-gvisor`（模拟内核版本），不要拿它做
内核特性判断。

探测分两层：

1. **通用运行时探针**：`docs/deploy/spike-03/{Dockerfile.probe,probe-runtime.mjs}`
   构建 `yx-spike03-probe`，同一镜像分别用 runc / runsc 跑，输出 JSON；
2. **harness 内实测**：在真实 `yx-harness:cloud-amd64` 容器（完全相同的加固参数）
   内运行 `docs/deploy/spike-03/harness-sandbox-probe.mjs` 与 `confine-probe.mjs`，
   直接调用 dsh 的 `LocalSandboxProvider`。

## 三、逐项结果

### 3.1 node-pty（PASS）

两个运行时下均能分配伪终端、写入、读到回显、正常退出：

```
node-pty shell spawn/write/exit — exitCode=0; output=pty-readyabc\r\npty-echo:abc
```

harness 镜像内（node-pty 1.2.0-beta.15）同样 PASS。终端类工具的系统调用面在
gVisor 下可用。

### 3.2 子进程 spawn（PASS）

`spawnSync('/bin/sh', '-c', 'printf spawn-ok')` 在 runc / runsc 均返回 `spawn-ok`。
在加固组合下（cap-drop ALL、非 root、只读 rootfs）也正常。

### 3.3 文件监听（PASS）

`fs.watch` 与 chokidar 在 `/tmp`（tmpfs）和 `/work`（绑定卷，等价 `/data`）都能
收到事件：

```
fs.watch /tmp  — rename:created.txt, change:created.txt
fs.watch /work — rename:created.txt, change:created.txt
chokidar /tmp  — add:created.txt
chokidar /work — add:created.txt
```

### 3.4 bubblewrap（原文 FAIL；R3 修正：默认 seccomp 下 FAIL，自定义 seccomp 下 PASS）

> **R3 修正（2026-12-04）**：下面的失败日志原文保留；结论已覆写。失败原因是
> Docker 默认 seccomp 在 `--cap-drop ALL` 下拒绝命名空间 syscall，不是 gVisor
> 不支持 user namespace。自定义 seccomp 后 runsc 下 bwrap 精确 profile PASS，
> 见文首 R3 修正与 `docs/reports/R3-SANDBOX-REFS.md` §5.4。

```
bwrap: Creating new namespace failed: Operation not permitted
```

容器内没有创建 user namespace 的权限（Docker 默认 seccomp/权限模型下如此，
与 gVisor 无关）。`unshare --user --pid` 同样返回 `Operation not permitted`。

~~结论：不能把 bwrap 作为容器内的沙箱实现，无论 runc 还是 runsc。~~

**R3 结论：bwrap 可以作为容器内沙箱实现；前提是容器 seccomp 允许命名空间
syscall（`clone`/`clone3`/`unshare`/`mount`/`umount2`/`pivot_root` 等）。**
真实 `yx-harness` 镜像的复测结果见 `docs/reports/R3-SANDBOX-REFS.md` §5.8（本节末尾补记）。

### 3.5 Landlock（runc PASS / runsc FAIL）

```
runc : landlock-run probe=full      → confined command 输出 landlock-ok
runsc: landlock-run probe=unusable  → launcher 存在但内核不提供 Landlock
```

gVisor 不实现 Landlock 系统调用，probe 判定不可用。

### 3.6 沙箱链 fail-closed（runsc 下命令不可用）

直接实例化 dsh 的 `LocalSandboxProvider` 并调用 `confine()`（`mode=read-only`）：

```json
// runc
{ "ok": true, "enforcement": "full",
  "argv0": ".../landlock-run", "status": 0, "stdout": "confined-ok" }

// runsc
{ "ok": false, "name": "SandboxUnavailableError", "code": "SANDBOX_UNAVAILABLE",
  "message": "sandbox mode \"read-only\" is requested but no sandbox backend is usable on this host; refusing to run the command unconfined. ... otherwise switch the consumer to danger-full-access." }
```

dsh 的 Linux 链是 `bwrap → landlock`（`dsh-sandbox-local` 的 `PLATFORM_CHAINS`），
两级都不可用时按设计拒绝执行，不会静默降级为无沙箱。默认
`DSH_PERMISSION_MODE=workspace-write`，因此 **gVisor 下 Agent 的 bash/终端工具
默认报错**；文件类工具同样走这个策略。

## 四、容器加固组合（PASS）

`yx-harness:cloud-amd64` + runsc + `--read-only` + `--tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m`
+ `--cap-drop ALL` + `--security-opt no-new-privileges:true` + `--memory 768m`
+ `--pids-limit 256`，非 root（uid 10001）：

- 实例启动成功，`docker inspect` 显示 `healthy`；
- 三层健康探针：`GET /connect` → 401；`GET /?token=` → 303 + Set-Cookie；
  带 Cookie `GET /` → 200 `text/html; charset=utf-8`；
- `/data` 卷可写（profile 复制、launch token、工作区均正常），`/` 只读；
- `/tmp` noexec 生效（复制 `/bin/true` 到 `/tmp` 执行 → Permission denied）；
- `id -u` = 10001，`CapEff` = 0；
- 768m 限额下 300MB 可分配、1GB 被 OOM kill（exit 137）；
- pids 256 下继续 fork 被拒绝。

`verify-container-limits.sh` 在两种运行时下均 6/6 PASS（脚本已按生产值 256 探测，
并兼容 gVisor 的 ENOMEM 报错）。gVisor 的 pids 下限另有发现：`--pids-limit` 16
和 24 时容器**根本起不来**（sandbox 自身需要几十个 pid），32 起正常；
生产值 256 安全。

## 五、资源开销（runc vs runsc，同镜像同加固）

### 5.1 空闲（实例启动完成、无会话）

| 指标 | runc | runsc | 差异 |
|---|---|---|---|
| `docker stats` 内存 | 149.4 MiB | 195.1 MiB | **+45.7 MiB** |
| cgroup `memory.current` | 197.9 MB | 244.1 MB | +46.2 MB |
| cgroup `memory.peak` | 269.8 MB | 310.8 MB | +41.0 MB |
| 容器内 pid 数 | 22 | 49 | +27（sandbox/gofer 进程） |

### 5.2 固定工作负载（120MB 缓冲 + 20 个子进程 + 300 个文件 + fs.watch，12s）

| 指标 | runc | runsc | 差异 |
|---|---|---|---|
| `docker stats` 峰值 | 285.4 MiB | 328.5 MiB | **+43.1 MiB** |
| cgroup `memory.peak` | 339.4 MB | 408.8 MB | +69.4 MB |

两种负载下 gVisor 的额外开销都在 **约 40–45 MiB**，与 DEPLOY-PLAN 预估的
“几十 MB”一致。768MB 限额下余量充足（空闲约占 25%，峰值约占 43%）。

### 5.3 启动时间（restart 到三层探针全部通过）

| 运行时 | 时间 |
|---|---|
| runc | 2.99 s |
| runsc | 4.47 s |

## 六、降级方案（需要产品决策）

> **R3 修正（2026-12-04）**：本节的推荐顺序已覆写。**Path B（自定义 seccomp +
> 保留 bwrap + `workspace-write`）优先**；下面的 `danger-full-access` 降级改为
> Path A 兜底。理由与实测见 [`docs/reports/R3-SANDBOX-REFS.md`](../../docs/reports/R3-SANDBOX-REFS.md)。

**~~推荐~~ 兜底（Path A）：gVisor + `DSH_PERMISSION_MODE=danger-full-access`**

- 应用层沙箱关闭，但隔离由以下已实测的边界提供：gVisor 用户态内核、非 root
  （uid 10001）、只读 rootfs、cap-drop ALL、no-new-privileges、无特权、不挂
  docker.sock、唯一可写卷 `/data`、内存/pids 限额。
- 已实测：该模式下 runsc 实例启动健康、三层探针通过。
- 代价：dsh 的 approval preset 在 `danger-full-access` 下变为 `never`，命令不再
  逐条询问；文件写仍受只读 rootfs 与 `/data` 卷约束。
- 落地位置：`services/spawner/src/instances/manager.ts` 的 `DSH_RUN_ENV`
  （约 150 行）。按 `config.instances.runtime` 注入：
  `runsc → DSH_PERMISSION_MODE=danger-full-access`，`runc → 保持默认
  workspace-write`。需要产品确认「关闭容器内二次沙箱」这一取舍。

**备选：生产改用 runc**

- 保留 landlock 全量约束（实测 full），应用层沙箱可用；但失去 gVisor 的系统
  调用隔离，与 DEPLOY-PLAN 的 L3 威胁模型冲突，不建议作为默认。

**~~不可行：在 gVisor 内修好 bwrap/landlock~~（R3 修正：bwrap 可行）**

> **R3 修正（2026-12-04）**：原结论已覆写。bwrap 不依赖 gVisor 的 Landlock；
> 它只需要容器 seccomp 放行 `clone`/`clone3`/`unshare`/`mount` 等命名空间
> syscall。自定义 seccomp 后，dsh 精确 bwrap profile 在 runsc 下 PASS。
> Landlock 在 gVisor 下仍不可用，但 bwrap 是沙箱链第一级，不再需要 Landlock。

- ~~bwrap 依赖 user namespace，gVisor 不支持；Landlock 在 gVisor 中未实现。
  没有配置开关能绕过。~~
- **R3 结论：Path B（自定义 seccomp + bwrap + `workspace-write`）可行且优先；
  Path A（`danger-full-access`）仅作安全否决时的兜底。**

## 七、遗留与后续

1. **产品决策（R3 修正）**：优先实施方案 B（自定义 seccomp + 保留 bwrap）；
   仅在安全否决 seccomp 放宽时接受 `danger-full-access`（Path A）；不改回 runc。
2. 若实施方案 B：在 spawner 的 `docker run` 加 `--security-opt seccomp=...`，
   保持默认 `workspace-write`，不注入 `DSH_PERMISSION_MODE`。
   若走 Path A：注入 `DSH_PERMISSION_MODE=danger-full-access`，并在 M7 部署清单
   写明「gVisor 实例不提供应用层沙箱」。
3. 若未来 gVisor 实现 Landlock（或 dsh 增加“显式信任外层容器”的沙箱模式），
   可重新评估；`harness-sandbox-probe.mjs` 可直接复跑。R3 的真实镜像复测命令
   见 `docs/reports/R3-SANDBOX-REFS.md` §5.8。
4. 原生模块：`koffi`、`node-pty` 在 runsc 下加载正常；`@node-rs/argon2` 不在
   harness 运行时依赖中，未涉及。

## 八、复现与证据

服务器保留（小体积）：`/root/yx-cloud-val/`

```
logs/build-amd64.log          # 构建输出与 /usr/bin/time 统计
logs/limits-runc-v2.log       # 加固检查（runc）
logs/limits-runsc-v2.log      # 加固检查（runsc）
logs/probe-runc-default.log   # 通用探针（runc）
logs/probe-runsc-default.log  # 通用探针（runsc）
out/spike03-probe-*.json      # 探针原始 JSON
daemon.json.orig.*            # 注册 runsc 前的 daemon.json 备份
harness-sandbox-probe.mjs     # 容器内探测脚本（副本）
confine-probe.mjs             # SandboxUnavailableError 证明脚本（副本）
```

仓库内脚本：`docs/deploy/spike-03/harness-sandbox-probe.mjs`、
`docs/deploy/spike-03/confine-probe.mjs`、`deploy/security/verify-container-limits.sh`。

R3 复测（2026-12-04）：`docs/reports/R3-SANDBOX-REFS.md`（六组矩阵、dsh 精确 profile、
真实 `yx-harness` 镜像结果）；云上证据在 `/root/yx-r3-harness-build/`
（构建日志、真实镜像探针输出），用完清理。
