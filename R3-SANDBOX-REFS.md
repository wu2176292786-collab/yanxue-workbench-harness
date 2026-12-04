# R3 调研：容器内 Agent 命令执行沙箱的业界方案

> 日期：2026-12-03～04｜分支：`task/r3-sandbox-research`｜任务：`task_b0e55160d8ec` / `ctx_0b43027a5b6b`（收尾：`task_c15fe52905f3` / `ctx_8ffa71cf54cf`）
> 性质：纯调研 + 本机/云上小验证，**不改产品代码**。
> 云主机：`root@211.159.186.39`（腾讯云 Rocky Linux 9.4，4 核，内核 `5.14.0-570.58.1.el9_6.x86_64`，Docker 29.5.2，gVisor `release-20261130.0`）。
> 红线：未调用真实付费模型/生图；测试资源全部 `yx-r3-*` 前缀、端口 9500–9599，**用完已清理**并复核生产容器全部 Up；Coder 为 AGPL-3.0，**只读其文档与行为，未复制代码**。

---

## 0. TL;DR（五问五答）

| # | 问题 | 结论 |
|---|---|---|
| 1 | 业界主流是“修嵌套沙箱”还是“接受容器边界即沙箱”？比例？ | **取决于谁拥有外层边界，而不是取决于是否容器化。** 托管多租户平台（OpenHands、E2B、Modal、Fly、Coder、Gitpod/OpenVSCode）**6/6 不修**：每个租户一个容器/VM，外层就是沙箱，容器内不再套。本地 Agent harness（Codex、Claude Code/srt、dsh）**3/3 默认修**：本机没有外层边界，必须在 OS 层套一层。我们的形态是“托管平台里跑本地 harness”，业界的共同答案是：**要么明确接受外层边界并降级，要么把容器的 seccomp 放宽到让现有 bwrap 能跑**；没有人在 gVisor 里重新实现一套完整的内层沙箱。 |
| 2 | 如果要修，runsc 容器里哪条路真的可行？ | **修好的 bwrap 可行，且已云上实测。** 根因不是 gVisor 不支持 user namespace，而是 **Docker 默认 seccomp 在 `--cap-drop ALL` 下拒绝了 `clone`/`clone3`/`unshare`/`mount`**。给容器换一份“Docker 默认 profile + 允许命名空间相关 syscall”的自定义 seccomp 后，dsh 的**精确** bwrap profile（`--ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent`）在 runsc 下通过：`/etc/nope` 写被拒、`/work/ok` 写成功、`Pid: 2`。**不改 dsh 一行代码。** 生产 `yx-harness` 真实镜像也已复跑，`LocalSandboxProvider.confine()` 返回 `enforcement: full` / `argv0: bwrap`（§5.8）。 |
| 3 | 不修的话，业界用什么补偿控制？覆盖如何？ | 外层容器/VM + 非 root + `cap-drop ALL` + `no-new-privileges` + 只读 rootfs + 唯一可写卷 + 内存/pids 限额 + 出站白名单 + 环境变量白名单/虚拟密钥。覆盖：**容器逃逸、提权、资源耗尽、出站访问、真实密钥泄露**都覆盖得不错；**文件读隔离**和**同容器内进程互操作**覆盖较弱——bwrap 本身也不做读隔离（`--ro-bind / /` 仍可读全盘），它真正加的是**写收敛到工作区**和**PID 命名空间**。 |
| 4 | `danger-full-access` 是业界常态吗？OpenHands 真实选择是什么？ | **托管平台里是常态，本地 harness 里不是。** OpenHands 开源自托管的真实选择是：**Docker 容器即沙箱，容器内不再套沙箱，agent 用户有 `NOPASSWD:ALL` sudo**；`docker run` 只有 `--rm`、`--ulimit nofile`、127.0.0.1 端口绑定，没有 `--read-only`/`--cap-drop`/`--security-opt`/内存/pids 限制。也就是说，它比我们现在的加固松得多。我们的 `danger-full-access`（如果选 A）仍然是在 gVisor + 非 root + cap-drop + 只读 rootfs + 出站白名单之内，安全姿态高于 OpenHands 自托管。 |
| 5 | 决策矩阵与推荐？ | **推荐 B：保留 gVisor，给容器加自定义 seccomp，恢复 bwrap，继续 `workspace-write`。** 成本是一个 JSON + 一个 `--security-opt`，对 harness 零侵入，隔离强度最高。**兜底 A：** 如果安全不接受放宽 seccomp，再设 `DSH_PERMISSION_MODE=danger-full-access`，并把“容器边界是唯一边界”写进部署清单。**不推荐：** 生产改 runc（丢 gVisor）、容器内换 nsjail（重复且要改 provider）、firejail（容器内直接拒绝嵌套）。 |

---

## 1. 问题与 SPIKE-03 结论的更正

### 1.1 原始问题

dsh 的 Linux 沙箱链是 `bwrap → landlock`（`PLATFORM_CHAINS.linux = ["bwrap", "landlock"]`）。容器化部署后：

- bwrap 报 `Creating new namespace failed: Operation not permitted`；
- Landlock 在 gVisor 下不可用（gVisor 未实现 Landlock）；
- `LocalSandboxProvider.confine()` 在 runsc 下返回 `SANDBOX_UNAVAILABLE`，默认 `workspace-write` 下所有受沙箱约束的命令 fail closed。

SPIKE-03 的结论是“gVisor 下应用层沙箱不可用，建议 `danger-full-access`”，并写了“**不可行：在 gVisor 内修好 bwrap/landlock**”。

### 1.2 更正：bwrap 的阻塞点是 Docker 默认 seccomp，不是 gVisor

本次用同一镜像、同一加固参数，只改变容器运行时和 seccomp profile，做了 6 组对照：

| 运行时 | seccomp | `unshare -Ur` | `bwrap --bind /proc` | `bwrap --proc /proc` | dsh 精确 profile |
|---|---|---|---|---|---|
| runc | Docker 默认 | ❌ EPERM | ❌ EPERM | ❌ EPERM | ❌ |
| runc | `seccomp=unconfined` | ✅ | ✅ | ❌ `Can't mount proc` | ❌ |
| runc | 自定义（默认 + 命名空间允许） | ✅ | ✅ | ❌ `Can't mount proc` | ✅（加 `systempaths=unconfined`） |
| runsc | Docker 默认 | ❌ EPERM | ❌ EPERM | ❌ EPERM | ❌ |
| runsc | `seccomp=unconfined` | ✅ | ✅ | ✅ | ✅ |
| runsc | 自定义（默认 + 命名空间允许） | ✅ | ✅ | ✅ | ✅ |

关键点：

- Docker 默认 profile 的 `clone`/`clone3`/`unshare`/`mount`/`setns`/`umount2` **只在拥有 `CAP_SYS_ADMIN` 时允许**；`clone3` 还有一条**显式拒绝**（无 `CAP_SYS_ADMIN` 时 `SCMP_ACT_ERRNO`）。我们生产是 `--cap-drop ALL`，所以这些 syscall 全被 seccomp 拒掉，bwrap 在创建 user namespace 的第一步就失败。
- gVisor 的 Sentry 实现了 `clone`/`unshare`/`mount` 以及 bwrap 所需的 user namespace 子集。把 seccomp 放开后，`unshare -Ur` 和 bwrap 在 runsc 下都正常。
- SPIKE-03 把 bwrap 的通用错误信息（“kernel does not allow non-privileged user namespaces”）当成了 gVisor 的限制；实际是容器 seccomp 的限制。**这是方法论教训：容器内沙箱失败时，先隔离“运行时 / seccomp / capabilities / AppArmor-SELinux”四个变量，再下结论。**

### 1.3 哪些结论仍然成立

- **Landlock 在 runsc 下仍不可用**：gVisor 未实现 Landlock，这部分 SPIKE-03 是对的。
- 但 dsh 的链是 `bwrap → landlock`，**bwrap 是第一级**；bwrap 恢复后不会再走到 Landlock。所以“Landlock 在 gVisor 下不可用”不再构成阻塞。
- 如果 bwrap 也失败，dsh 仍然会 fail closed，不会静默降级；这个安全设计是对的，应保留。

### 1.4 需要更正的既有文档（2026-12-04 已回写，均带“R3 修正”标注）

四份文档已按本报告结论就地修改，并在每处修正处标注了覆写的原章节：

| 文档 | 原来的说法 | 已改为 |
|---|---|---|
| `docs/deploy/spike-03-report.md` §3.4、§6 | “bwrap 在容器内不可用，与运行时无关”“不可行：在 gVisor 内修好 bwrap” | “bwrap 在**默认 seccomp + cap-drop ALL** 下不可用；放宽命名空间相关 seccomp 后，runsc 下可用，已用 dsh 精确 profile 实测” |
| `docs/deploy/cloud-validation-report.md` §4、§8 | 推荐 `danger-full-access` | 先评估 Path B；Path B 通过则保持 `workspace-write` |
| `docs/deploy/security-review.md` 云上补记 | “gVisor 下应用层沙箱不可用” | 同上，加“默认 seccomp 下不可用；自定义 profile 下可用” |
| `deploy/security/container-hardening.md` §5.4 | 降级方案 | 改为“Path B 优先，Path A 兜底”，并写入自定义 seccomp 的维护责任 |

---

## 2. 调研方法与样本

### 2.1 方法

- **读真实代码/issue/文档**，不凭印象。GitHub 拉取失败时用 GitHub API tree + `raw.githubusercontent.com` 逐文件取，记录 commit/日期。
- 每个样本至少回答：隔离边界在哪、容器内有没有第二层沙箱、agent 在边界内是不是“全权限”、有没有为非特权容器做降级开关。
- 星数/许可证/活跃度通过 GitHub API 读取（2026-12-03～04）；星数是时点值，只用于判断项目体量，不作为选型依据。
- Coder 是 AGPL-3.0：**只读文档与行为，不复制代码**；本报告推荐的方案不引入任何 Coder 代码。

### 2.2 样本表

| 项目 | 角色 | Stars | License | 最近 push | 读了什么 |
|---|---|---:|---|---|---|
| [OpenHands/OpenHands](https://github.com/OpenHands/OpenHands) / [software-agent-sdk](https://github.com/OpenHands/software-agent-sdk) | 托管/自托管 Agent 平台 | 94,835（主仓） | MIT | 2026-12-04 | `openhands-workspace/openhands/workspace/docker/workspace.py`、`openhands-agent-server/openhands/agent_server/docker/Dockerfile`、`bash_service.py`、legacy docker sandbox、sandbox-server README |
| [e2b-dev/runtime](https://github.com/e2b-dev/runtime)（原 `e2b-dev/infra` 301 重定向） | 托管沙箱基础设施 | 1,904 | Apache-2.0 | 2026-12-04 | `docs/ARCHITECTURE.md`、`packages/envd/internal/services/process/handler/spawn_unix.go`、`user_unix.go`、`auth.go` |
| [modal-labs/modal-client](https://github.com/modal-labs/modal-client) | 托管 Sandbox（控制面闭源） | 543 | Apache-2.0 | 2026-12-03 | 仅公开文档 `modal.com/docs/guide/sandbox`；运行时闭源，**不作为代码级证据** |
| [superfly/flyctl](https://github.com/superfly/flyctl) | Fly Machines CLI（运行时闭源） | 1,727 | Apache-2.0 | 2026-12-04 | 仅公开文档 `docs.fly.io/machines`；页面只说 VM，未写 Firecracker，**不替它下结论** |
| [coder/coder](https://github.com/coder/coder) | 托管开发环境 + Agent Firewall | 17,539 | **AGPL-3.0** | 2026-12-04 | `docs/ai-coder/agent-isolation`、`agent-firewall/nsjail-docker`、`landjail`、安全最佳实践（只读） |
| [gitpod-io/openvscode-server](https://github.com/gitpod-io/openvscode-server) | 容器内 IDE/终端 | 6,211 | MIT | 2026-09-24 | README 的 Docker 运行方式；容器内普通 shell |
| [openai/codex](https://github.com/openai/codex) | 本地 Agent harness | 137,256 | Apache-2.0 | 2026-12-04 | `codex-rs/linux-sandbox/README.md`、`seccomp.rs`、`bwrap.rs`、`sandbox_selection.rs`、`danger.md` |
| [anthropics/sandbox-runtime](https://github.com/anthropics/sandbox-runtime) | Claude Code 的 OS 级沙箱 | 7,394 | Apache-2.0 | 2026-12-02 | `README.md`、`test/docker-weak-sandbox.test.ts`、`src/linux/utils.ts`；另读 Claude Code 官方 sandbox 文档 |
| [containers/bubblewrap](https://github.com/containers/bubblewrap) | 内层沙箱实现 | 9,728 | LGPL-2.1（COPYING） | 2026-11-25 | README、issue #505/#284；本机/云上实测 0.12.0 |
| [google/nsjail](https://github.com/google/nsjail) | 内层沙箱实现 | 4,225 | Apache-2.0 | 2026-11-20 | README 的 Docker/namespace 说明；云上实测 |
| [netblue30/firejail](https://github.com/netblue30/firejail) | SUID 沙箱 | 7,764 | GPL-2.0 | 2026-12-03 | README；云上实测 |
| [gvisor/gvisor](https://github.com/gvisor/gvisor) | 容器运行时 | 20,212 | Apache-2.0 | 2026-12-04 | 兼容性文档、issue #18152、`runsc` feature flags（`landlock: disabled`、`oci-seccomp: true`） |

> 说明：Modal/Fly 的运行时闭源，本文只把它们算作“托管平台路线”的旁证，不用它们证明任何实现细节。OpenHands/E2B/Codex/srt/bwrap/nsjail 的结论都有代码或实测支撑。

---

## 3. 业界现状：两条路线

### 3.1 路线一：托管多租户——容器/VM 就是沙箱，容器内不再套

**OpenHands（最有信息量）**

`DockerWorkspace._start_container()` 的真实 `docker run`（`openhands-workspace/openhands/workspace/docker/workspace.py:241`，仓库 `OpenHands/software-agent-sdk`）：

```python
run_cmd = [
    "docker", "run", "-d",
    "--platform", self.platform,
    "--rm",
    "--ulimit", "nofile=65536:65536",
    "--name", f"agent-server-{uuid.uuid4()}",
    *flags,   # 只有 -e、-v、-p 127.0.0.1:...，以及可选 --gpus/--network
    image, "--host", "0.0.0.0", "--port", "8000",
]
```

没有 `--read-only`、`--cap-drop`、`--security-opt`、`--memory`、`--pids-limit`、`--user`。`bash` 服务的执行路径是：

```python
process = await asyncio.create_subprocess_shell(
    command.command, cwd=command.cwd,
    stdout=PIPE, stderr=PIPE, shell=True,
    env=sanitized_env(), start_new_session=True,
)
```

没有任何 namespace/seccomp/landlock 包装。更直接的是 agent-server 镜像：

```dockerfile
echo "${USERNAME} ALL=(ALL) NOPASSWD:ALL" >> /etc/sudoers
```

**OpenHands 的答案很清楚：容器是唯一边界，agent 在容器内是“全权限”，连 sudo 都给了；它不会在容器里再跑 bwrap。**

**E2B**

`docs/ARCHITECTURE.md`：每个 sandbox 是一个 **Firecracker microVM**，`envd` 在 VM 内。进程启动（`spawn_unix.go:49`）只是：

```go
cmd.SysProcAttr = &syscall.SysProcAttr{
    Credential: &syscall.Credential{Uid: uid, Gid: gid, Groups: groups},
}
applyCgroupFD(cmd.SysProcAttr, cgroupFD, ok)
```

按请求 setuid/setgid 到指定用户、放进 cgroup；**没有 namespace/seccomp/landlock**。隔离完全由 microVM 提供。（是否允许命令以 root 运行取决于模板/认证配置，本次未逐一验证。）

**Modal**

公开文档：Sandbox 是“secure containers for executing untrusted code”，运行时二选一：**gVisor**（“strong isolation and is suitable for most workloads”）或 **VM**（“its own Linux kernel”）。文档没有描述 sandbox 内还有第二层沙箱；VM 运行时反而明确支持“running Docker inside the Sandbox”，即把嵌套能力留给用户，而不是自己再套一层。

**Fly.io**

公开的 Machines 页面只说“fast-launching VM”，没有写 Firecracker，也没有写容器内沙箱。能负责任的结论只有：**边界是 VM，不是进程级沙箱**。

**Coder**

- 工作区是容器/Pod；`agent-isolation` 文档把 AI agent 放在**独立 Pod**，非 root、NetworkPolicy、共享 PVC，明确说“sandboxing 还在早期”。
- 它另有一个 **Agent Firewall** 产品，可选 nsjail 或 landjail 做网络隔离；但这层是“可选的网络防火墙”，不是工作区容器内默认的第二层命令沙箱。
- 最有价值的是它的 Docker 文档：**在容器里跑 nsjail，需要 `CAP_NET_ADMIN`，并且 Docker 默认 seccomp 可能挡住 `clone`，需要自定义 profile 显式允许。** 这等于官方承认“容器内嵌套沙箱的阻塞点是 seccomp，不是运行时”。

**Gitpod / OpenVSCode Server**

README 的典型运行方式是 `docker run ... -v "$(pwd):/home/workspace:cached" gitpod/openvscode-server`，以 `openvscode-server` 用户跑，终端就是容器里的普通 shell；没有内层沙箱。边界是容器 + 卷。

### 3.2 路线二：本地 harness——OS 级内层沙箱是默认

**Codex**

`codex-rs/linux-sandbox/README.md` 的关键事实：

- 默认 **bubblewrap** 做文件系统和 namespace 隔离，`seccomp.rs` 装 `PR_SET_NO_NEW_PRIVS` + seccomp filter；legacy Landlock 仍保留，但“filesystem-restricted execution requires bubblewrap”。
- bwrap 参数：`--ro-bind / /` 默认只读；可写根用 `--bind <root> <root>`；受保护子路径再 `--ro-bind` 盖回只读；`--unshare-user` 显式隔离 user namespace，默认 `--unshare-pid`，网络受限时 `--unshare-net`。
- 网络受限策略会在 bwrap 建立文件系统视图后，在进程内装 seccomp，拦网络 syscall；`AF_VSOCK` 也拦。
- `danger-full-access` 的定义是“No filesystem sandboxing - all commands are permitted”，是显式模式，不是默认。

**Claude Code / sandbox-runtime（srt）**

- README 第一句：“enforcing filesystem and network restrictions on arbitrary processes at the OS level, **without requiring a container**.”
- Linux 用 bwrap；macOS 用 `sandbox-exec`；Windows 用受限账户 + WFP。
- Docker 里有一个专门的降级开关：`enableWeakerNestedSandbox`，默认 `false`；文档说“Enable weaker sandbox mode for Docker environments”。
- 官方文档的故障排查直接写：非特权容器里 bwrap 无法挂载新的 `/proc`，把 `enableWeakerNestedSandbox: true` 打开后改为 bind 现有 `/proc`；“Only use this setting when the outer container already provides the isolation boundary you need”。
- Claude Code 的默认行为是 **fail-open**：官方文档明确“沙箱不可用或启动依赖检查失败时，命令不加沙箱运行”；只有 `sandbox.failIfUnavailable: true` 才会拒绝启动。srt 是底层库，最终由调用方决定。
- 它的 CI 在 Docker 里跑测试时用 `--security-opt seccomp=unconfined --security-opt apparmor=unconfined`，这和我们的 Path B 是同一个思路。

**dsh**

- Linux 链 `bwrap → landlock`；bwrap 探测就是 `bwrapProfileArgs({mode:'read-only', workspaceRoot:'/'}) + -- true`。
- bwrap 失败就 fail closed（`SANDBOX_UNAVAILABLE`），不会静默降级。
- 默认 `workspace-write`，审批 `ask`；`danger-full-access` 需要显式设置。

### 3.3 比例与解读

本次是**任务点名的定向样本**，不是随机抽样；给出“6:3”会被误读成行业占比。能负责任的表述是：

- **托管多租户平台：6/6 不修。** OpenHands、E2B、Modal、Fly、Coder、Gitpod/OpenVSCode 都把容器/VM 当边界，容器内不再套命令沙箱。Coder 的 Agent Firewall 是可选网络层，不是默认内层沙箱。
- **本地 Agent harness：3/3 默认修。** Codex、Claude Code/srt、dsh 都有 OS 级沙箱；`danger-full-access` 是显式 opt-in。
- **“本地 harness 装进容器”这个交叉形态：0/3 在容器里重新实现完整内层沙箱。** Claude Code 的做法是“更弱的嵌套模式 + 明确说明外层容器才是边界”；Codex 没有容器特判（bwrap 失败会警告/拒绝受沙箱约束的命令，用户只能改用 `danger-full-access`）；dsh 是 fail-closed。**唯一被业界文档化的“修”法，是放宽容器 seccomp 让现有 bwrap 能跑（Coder 的 nsjail 文档、srt 的 Docker CI），也就是本报告的 Path B。**

所以，“修 vs 不修”的真正分界线是：**谁拥有外层边界**。托管平台拥有容器/VM，就不修；本地 harness 没有外层边界，就修；本地 harness 被托管平台包进容器后，正确做法是“把外层边界做硬，再决定内层是恢复还是显式放弃”，而不是在 gVisor 里从零写一个新沙箱。

---

## 4. 五问逐项回答

### Q1：业界主流是修还是不修？比例如何？

**按部署形态分，不按“是否容器化”分。**

- 托管多租户：**不修**，外层容器/VM 即沙箱。样本 6/6。
- 本地单机 harness：**修**，OS 级沙箱是默认。样本 3/3。
- 本地 harness 放进容器：**不重新实现**；要么降级（Claude Code 的 weaker nested / OpenHands 的容器即边界），要么放宽容器 seccomp 让现有 bwrap 工作（Coder/srt 的 Docker 路径）。样本 0/3 选择“在容器里写一套新的完整沙箱”。

如果一定要给一个数字：本次 9 个产品样本里，6 个不修、3 个修；但这是按任务点名构造的样本，**不能外推为行业占比**。更准确的结论是：**路线与“谁拥有边界”强相关，两类各自接近 100%。**

### Q2：如果要修，runsc 容器里哪条路真的可行？

已云上实测的可行路径，按推荐顺序：

1. **Path B（推荐）：自定义容器 seccomp，恢复 bwrap。**
   - 做法：以 Docker 当前版本的默认 profile 为底，在**最前面**插入一条允许规则：
     ```json
     {"names":["clone","clone3","unshare","mount","umount2","pivot_root","setns","chroot"],"action":"SCMP_ACT_ALLOW"}
     ```
     然后 `docker run --security-opt seccomp=/etc/yx/seccomp-bwrap.json ...`。
   - 为什么必须放最前面：Docker 默认 profile 在后面有一条 `clone3` 的显式拒绝（无 `CAP_SYS_ADMIN` 时 `SCMP_ACT_ERRNO`），seccomp 按顺序匹配，后面的 allow 不会生效。
   - 实测：runsc + 自定义 profile，dsh 精确 read-only probe `bwrap --ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent -- /bin/true` → **rc=0**；workspace-write 精确 profile → `/etc/nope` 写被拒（`etc=1`）、`/work/ok` 写成功（`work=0`）、`Pid: 2`。
   - 不需要 `--cap-add SYS_ADMIN`，不需要 `--privileged`，不需要改 dsh 代码。

2. **Path C（备选）：应用层 seccomp launcher，不依赖 bwrap。**
   - 在 agent 的 shell 启动前装一个 seccomp filter，拦 `socket`/`connect`/`ptrace` 等。
   - 实测：runc/runsc 都能装，`socket`/`connect` 被 `EPERM`；但 `open("/etc/passwd")` 仍然成功——**seccomp 不能过滤路径**，所以它替代不了 bwrap 的写收敛。
   - 适合作为“网络 syscall 兜底”，不适合单独作为命令沙箱。

3. **Path D（不推荐）：容器内 nsjail。**
   - 默认参数在 runsc 下 `clone(...CLONE_NEWCGROUP|CLONE_NEWUTS|CLONE_NEWIPC...)` 报 `Invalid argument`；必须 `--disable_clone_newcgroup --disable_clone_newipc --disable_clone_newuts` 才能跑。
   - 即使跑通，也要自定义 seccomp、镜像里多一个 nsjail、替换 dsh 的 sandbox provider；和 bwrap 功能重复，侵入度高。
   - 结论：能跑，但不值得。

4. **Path E（不推荐）：生产改 runc + Landlock。**
   - Landlock 在 runc 下确实可用（SPIKE-03 实测 full），但失去 gVisor 的系统调用隔离，和 DEPLOY-PLAN 的 L3 威胁模型冲突。

5. **Path F（长期）：Firecracker/microVM per tenant。**
   - 隔离最强（E2B 路线），但要重做编排、镜像、网络、快照，成本远超本次范围。

**不可行/不成立的做法：**

- `firejail`：在非特权容器里直接报“an existing sandbox was detected. /bin/true will run without any additional sandboxing features”，加 `--force` 也一样。**不能作为容器内沙箱。**
- 给容器 `--cap-add SYS_ADMIN` 来绕过 seccomp：能跑，但把最危险的能力给了容器，等于用隔离换功能，不推荐。
- `--security-opt seccomp=unconfined`：能跑，但把默认 profile 的所有保护（`bpf`、`perf_event_open`、`kexec` 等）一起关掉；自定义 profile 严格优于它。
- 在 gVisor 里等 Landlock：gVisor 没有实现，等不到。

### Q3：不修的话，业界用什么补偿控制？覆盖如何？

补偿控制不是“一个开关”，是一组叠加。按威胁逐项看：

| 威胁 | 控制 | 覆盖 | 说明 |
|---|---|---|---|
| 写系统文件/容器内其他文件 | `--read-only` rootfs + `/tmp` tmpfs | 高 | 系统路径不可写；`/tmp` 可写但 `noexec,nosuid,nodev`、有大小上限 |
| 写同租户其他数据（harness 配置、凭据、会话日志） | 唯一可写卷 `/data` + 卷内目录权限 | **中** | 如果 harness 与 agent 同 uid、`DSH_HOME` 又在 `/data`，agent 可以改 harness 文件；这正是 bwrap 的写收敛能补的洞 |
| 跨租户数据 | 每租户独立卷/容器 | 高 | 卷不共享；网络互访被 nftables 拒绝 |
| 读真实模型密钥 | 容器 env 白名单 + 虚拟密钥 | 高 | 实例里没有真实上游 key；只有按用户签发、可限额/吊销的虚拟 key |
| 读同容器敏感文件 | 非 root + 文件权限 | **低-中** | 同 uid 可读 harness 能读的文件；`--ro-bind / /` 也不做读隔离。真正的控制是“不要把秘密放进容器” |
| 访问公网/云元数据/其他实例 | nftables 出站白名单 | 高 | 已云上 6/6 实测；默认拒绝 |
| 看到/信号 harness 进程 | PID namespace（bwrap `--unshare-pid`） | **无（仅容器加固时）** | 同容器同 uid，agent 可以看到并 signal harness；bwrap 的 PID namespace 能补 |
| 提权（sudo/setuid/caps） | 非 root + `cap-drop ALL` + `no-new-privileges` | 高 | `CapEff=0`；setuid 不生效；容器内没有 sudo |
| 资源耗尽 | `--memory` + `--pids-limit` + tmpfs size | 高 | 已实测 OOM exit 137、pids 限额生效 |
| 容器逃逸 | gVisor + 非 root + 无特权 + 不挂 docker.sock | 高（配置层） | 未做红队；gVisor 的 Sentry 是主要边界 |
| 网络 syscall 兜底 | 应用层 seccomp | 中 | 能拦 `socket`/`connect`/`ptrace`；不能拦路径；需要 launcher |

**覆盖矩阵的结论：**

- 外层容器加固已经把“逃逸、提权、资源、出站、真实密钥”覆盖得不错。
- 两个明显的洞是：**同容器内写 harness 文件**、**同容器内看/信号 harness 进程**。bwrap 的 `workspace-write` + `--unshare-pid` 正好补这两个洞，而且成本很低。
- **bwrap 不提供读隔离**：`--ro-bind / /` 仍然能读 `/etc/passwd`、env、`/data` 里 agent 有权读的文件。不要把“恢复 bwrap”当成“防 prompt injection 偷数据”的银弹；防偷数据靠的是“容器里没有真密钥 + 虚拟 key + 出站白名单 + 租户隔离”。
- **bwrap 不提供网络隔离**：dsh 的 profile 没有 `--unshare-net`；网络边界仍然是 nftables。Codex 在受限网络时会加 `--unshare-net`，dsh 没有，这是 dsh 的设计选择，不是本次要改的。

### Q4：`danger-full-access` 是业界常态吗？OpenHands 的真实选择？

**分两类：**

- **托管多租户平台：是常态。** 每个租户一个容器/VM，agent 在边界内就是全权限。OpenHands 连 sudo 都给；E2B 的 envd 按请求以指定 uid/gid 运行子进程（是否允许 root 取决于模板/认证配置，未逐一验证）；Modal 的 Sandbox 是“执行不可信代码的安全容器”；Fly 的边界是 VM。它们不追求“容器内再套一层”，因为外层边界已经是产品级隔离。
- **本地 harness：不是常态。** Codex 默认 `workspace-write` + 审批；Claude Code 默认沙箱 + 权限；dsh 默认 `workspace-write` + `ask`。`danger-full-access` 是显式 opt-in。

**OpenHands 的真实选择（开源代码可证）：**

- `DockerWorkspace`：容器即沙箱，`docker run` 没有安全加固参数，端口只绑 127.0.0.1。
- `bash_service`：`create_subprocess_shell(shell=True)`，没有内层沙箱。
- agent-server Dockerfile：agent 用户 `NOPASSWD:ALL` sudo。
- 所以，**OpenHands 不会在容器里跑 bwrap；它的答案是“容器边界 + 容器内全权限”。**

**对我们意味着什么：**

- 如果只看“业界常态”，我们的 Path A（`danger-full-access`）是有先例的，而且我们的外层（gVisor + 非 root + cap-drop + 只读 rootfs + 出站白名单）比 OpenHands 自托管严得多。
- 但“有先例”不等于“最优”。Path B 只多一个 seccomp 文件和一个 docker flag，就能把“写 harness 文件”和“signal harness 进程”两个洞补上，同时保留 `ask` 审批。**没有理由默认放弃它。**
- OpenHands Cloud 的底层隔离未在开源仓库中完整公开；不能把自托管代码当成 Cloud 的证据。上面关于 OpenHands 的结论只适用于其开源运行时。

### Q5：决策矩阵与推荐

评分说明（1–5，均为工程判断，不是测量值）：

- **隔离强度**：5 = 外层 + 内层文件/进程 + 网络/资源；3 = 仅外层；1 = 基本没有。
- **实现成本**：5 = 一天内可上线；3 = 1–2 周；1 = 要重构编排。
- **对 harness 侵入**：5 = 零代码改动；3 = 包装/配置；1 = 替换 provider/编排。

| 方案 | 隔离强度 | 实现成本 | 对 harness 侵入 | runc/runsc | 结论 |
|---|---:|---:|---:|---|---|
| **A. 现状：runsc + `danger-full-access`** | 3 | 5 | 5 | 两者 | **兜底**：安全不接受放宽 seccomp 时用；必须写明“容器是唯一边界” |
| **B. runsc + 自定义 seccomp + 保留 bwrap + `workspace-write`** | **5** | **4** | **5** | 两者（runc 需 `systempaths` 或 `--proc` 变通） | **推荐** |
| C. runsc + 应用层 seccomp launcher（无 bwrap） | 3 | 2 | 3 | 两者 | 备选：只在不能放宽容器 seccomp 时做网络 syscall 兜底 |
| D. runsc + nsjail | 5 | 2 | 1 | runsc 自定义 / runc 自定义+systempaths | 不推荐：重复、要改 provider、默认 flags 在 gVisor 下 EINVAL |
| E. 生产改 runc + Landlock | 2 | 4 | 5 | runc | 不推荐：丢 gVisor，和 L3 威胁模型冲突 |
| F. Firecracker/microVM per tenant | 5 | 1 | 2 | — | 长期：隔离最强，但重做编排，当前不值得 |

**推荐 B 的理由（按重要性）：**

1. **恢复的是真实的安全增益，不是纸面配置。** 没有 bwrap 时，agent 与 harness 同 uid、同 PID namespace、同可写卷，可以改 `DSH_HOME` 里的配置/凭据/会话日志，也可以 signal harness。bwrap 的 `workspace-write` 只让工作区 + `/tmp` 可写，`--unshare-pid` 让 harness 进程不可见；这两个洞是外层容器加固补不了的。
2. **零 dsh 代码改动。** dsh 的探测和 profile 都是现成的；只要容器 seccomp 放行，`PLATFORM_CHAINS.linux` 的第一级 bwrap 就会通过，Landlock 不会被咨询。
3. **保留 gVisor 和 `ask` 审批。** 不牺牲 L3 的系统调用隔离，也不把审批降成 `never`。
4. **成本可审计。** 一个 JSON 文件 + 一个 `docker run` 参数；不需要新二进制、新 capability、新镜像层。
5. **有业界先例。** Coder 的 nsjail Docker 文档明确要求自定义 seccomp 放行 `clone`；srt 的 Docker CI 用 `seccomp=unconfined`；bubblewrap issue #505 也是同一结论。我们只是用更窄的自定义 profile，而不是 `unconfined`。

**Path B 的代价/风险（必须一起写进部署清单）：**

- 自定义 profile 比默认 profile 多放行了命名空间相关 syscall。安全性依赖 **非 root + `cap-drop ALL` + user namespace 的隔离语义**，不是依赖 seccomp 本身。实测：在容器里直接 `mount -t tmpfs` 仍然 “must be superuser”，说明放宽 seccomp 没有给容器额外 capability。
- 在 **runsc** 下，这些 syscall 由 gVisor Sentry 实现，风险面是 Sentry；在 **runc** 下，风险面是宿主内核的 userns 代码。因此这个方案**与 gVisor 绑定**；如果生产改回 runc，要重新评估。
- profile 要跟随 Docker 版本维护：以当前版本的 `default.json` 为底，升级 Docker 后重新生成并 diff，避免默认规则漂移。
- AppArmor/SELinux 未在本次环境验证（云主机 SELinux disabled；AppArmor 未在本次环境启用）。如果生产宿主机启用，需要确认 `docker-default` 是否允许 userns/mount；必要时写自定义 AppArmor profile，**不要直接 `apparmor=unconfined`**。
- bwrap 版本：本次实测 0.12.0；生产镜像的 `bwrap --version` 要确认，并在生产镜像内复跑一次精确 profile。

---

## 5. 云上实测：方法、矩阵与原始输出

### 5.1 环境与约束

- 云主机：腾讯云 Rocky Linux 9.4，4 核，Docker 29.5.2，runsc `release-20261130.0`（已注册到 Docker，未重启 Docker）。
- 测试镜像：Alpine 3.24 + bubblewrap 0.12.0 + nsjail 3.6 + Python 3.14 + util-linux；**非生产镜像**，目的是隔离变量。生产镜像的 bwrap 版本需另确认。
- 容器参数（除 seccomp 外全程一致）：
  ```sh
  --user 10001:10001 \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  --memory 512m --pids-limit 256
  ```
- 资源命名：容器/镜像 `yx-r3-*`；端口未使用（测试不走网络服务）；测试后已删除容器、镜像、`/root/yx-r3-sandbox`，复核生产容器 14 个全部 Up，无 `yx-r3` 网络/卷残留。

### 5.2 自定义 seccomp profile

以 Docker v25.0.13 默认 profile 为底（`defaultAction: SCMP_ACT_ERRNO`，31 组规则；本次跑在 Docker 29.5.2 上，实测兼容），在**索引 0** 插入：

```json
{
  "names": ["clone", "clone3", "unshare", "mount", "umount2", "pivot_root", "setns", "chroot"],
  "action": "SCMP_ACT_ALLOW"
}
```

插入后 32 组规则。Docker 默认 profile 中相关规则（实测读取）：

- 第 15 组：`clone`/`clone3`/`unshare`/`mount`/`umount2`/`setns` 等，`SCMP_ACT_ALLOW`，但 **`includes: {"caps":["CAP_SYS_ADMIN"]}`**；
- 第 18 组：`clone3`，`SCMP_ACT_ERRNO`，**`excludes: {"caps":["CAP_SYS_ADMIN"]}`**——即没有 `CAP_SYS_ADMIN` 时显式拒绝；
- 第 20 组：`chroot`，需要 `CAP_SYS_CHROOT`。

我们 `--cap-drop ALL`，所以这些规则全部落到“拒绝”。把 allow 放最前面，才能覆盖后面的显式拒绝。

> 生产建议：先沿用本次实测的 8 项规则；后续可收窄为 `clone/clone3/unshare/mount/umount2/pivot_root`（`setns`/`chroot` 在 cap-drop ALL 下本来也无效，没必要放行），收窄版需在预发复跑精确 profile。

### 5.3 六组矩阵结果

容器内 `probe.sh` 依次测：`unshare -Ur`、`bwrap --bind /proc`、`bwrap --proc /proc`、bwrap 写隔离、Python 应用层 seccomp、nsjail 默认参数。结果：

| 运行时 | seccomp | unshare | bwrap bind proc | bwrap proc | bwrap 写隔离 | 应用 seccomp | nsjail 默认 |
|---|---|---|---|---|---|---|---|
| runc | 默认 | ❌ EPERM | ❌ EPERM | ❌ EPERM | ❌ | ✅ | ❌ `clone EPERM` |
| runc | unconfined | ✅ | ✅ | ❌ `Can't mount proc` | ✅ | ✅ | ❌ 挂 `/proc` 失败 |
| runc | 自定义 | ✅ | ✅ | ❌ `Can't mount proc` | ✅ | ✅ | ❌ 挂 `/proc` 失败 |
| runsc | 默认 | ❌ EPERM | ❌ EPERM | ❌ EPERM | ❌ | ✅ | ❌ `clone EPERM` |
| runsc | unconfined | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ `clone EINVAL` |
| runsc | 自定义 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ `clone EINVAL` |

原始输出（节选）：

```
# runc 默认
unshare: unshare failed: Operation not permitted
bwrap: No permissions to create a new namespace, likely because the kernel does not allow
non-privileged user namespaces. ...
nsjail: clone(flags=CLONE_NEWNS|CLONE_NEWCGROUP|CLONE_NEWUTS|CLONE_NEWIPC|CLONE_NEWUSER|
CLONE_NEWPID|CLONE_NEWNET) failed: Operation not permitted

# runc unconfined / 自定义
unshare_user_rc=0
bwrap_bindproc_rc=0
bwrap: Can't mount proc on /proc: Operation not permitted
write_root_rc=1   # /root/nope: Permission denied
write_tmp_rc=0

# runsc unconfined / 自定义
unshare_user_rc=0
bwrap_bindproc_rc=0
bwrap_proc_rc=0
write_root_rc=1
write_tmp_rc=0

# runsc 默认
unshare: unshare failed: Operation not permitted
bwrap: No permissions to create a new namespace ...
```

两个关键差异：

- **runc 下 `--proc /proc` 失败**：Docker 默认的 masked paths 让容器内无法挂载新的 proc。加 `--security-opt systempaths=unconfined` 可以解决（实测），或者把 bwrap 的 `--proc /proc` 换成 `--bind /proc /proc`。**runsc 下没有这个问题**。
- **nsjail 在 runsc 下不是“跑不起来”，而是默认 namespace flags 组合不被接受**：`CLONE_NEWCGROUP|CLONE_NEWUTS|CLONE_NEWIPC` 报 `EINVAL`；去掉这三个（`--disable_clone_newcgroup --disable_clone_newipc --disable_clone_newuts`）后，runsc 自定义 seccomp 和 runc 自定义+systempaths 都能跑 `/bin/true`（rc=0）。但它仍然不推荐，见 Q2。

### 5.4 dsh 精确 profile 实测（决定性证据）

dsh 源码（`runtime/node_modules/@deepseek-ai/dsh-sandbox-local/src/profiles.ts`）：

```ts
export function bwrapProfileArgs(policy: SandboxPolicy): string[] {
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']
  if (policy.mode === 'workspace-write') {
    args.push('--tmpfs', '/tmp')
    for (const root of workspaceWritableRoots(policy)) args.push('--bind', root, root)
  }
  return args
}
```

**read-only 探测**（dsh 选择 bwrap 时真正跑的命令）：

```
bwrap --ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent -- /bin/true
```

| 运行时 + seccomp | rc |
|---|---|
| runc 默认 | 1 |
| runc unconfined | 1（`--proc /proc` 失败） |
| runc 自定义 + `systempaths=unconfined` | 0（同一参数集的 workspace-write 精确测试通过；read-only 探测未单独跑） |
| runsc 默认 | 1 |
| runsc unconfined | 0 |
| runsc 自定义 | **0** |

> 决定性的是最后两行：dsh 真正用来选择 bwrap 的探测，在 runsc + 自定义 seccomp 下返回 0。

**workspace-write 精确 profile**（`--tmpfs /tmp --bind /work /work`）：

```
===== runsc custom exact =====
touch: /etc/nope: Permission denied
etc=1
work=0
Pid:	2
rc=0

===== runc custom+systempaths exact =====
etc=1
touch: /etc/nope: Read-only file system
work=0
Pid:	2
rc=0
```

解释：

- `etc=1`：写 `/etc/nope` 被拒（bwrap 的 `--ro-bind / /` 生效）。
- `work=0`：写 `/work/ok` 成功（workspace-write 的 `--bind` 生效）。
- `Pid: 2`：PID namespace 生效，agent 看不到容器里的其他进程。
- `rc=0`：整个 bwrap 命令正常退出。

**结论：dsh 的 bwrap 在 runsc + 自定义 seccomp 下是“真能用”，不是“探测通过但实际不能用”。**

### 5.5 nsjail / firejail 实测

**nsjail（默认参数）**：

- runc 默认：`clone(...) failed: Operation not permitted`
- runc unconfined/自定义：挂 `/proc` 失败（`Failed to mount mandatory point: '/proc'`）
- runsc 默认：`clone(...) failed: Operation not permitted`
- runsc unconfined/自定义：`clone(...) failed: Invalid argument`（`CLONE_NEWCGROUP|CLONE_NEWUTS|CLONE_NEWIPC`）
- 去掉三个 namespace flag 后：runsc 自定义、runc 自定义+systempaths 都能跑 `/bin/true`（rc=0）

**firejail（0.9.72，非 root）**：

```
Warning: an existing sandbox was detected. /bin/true will run without any additional sandboxing features
rc=0
```

加 `--force` 也一样。**firejail 在容器内不可用。**

### 5.6 应用层 seccomp 的能力边界

`seccomp_probe.py` 用 ctypes 装 BPF filter，拦 `socket`/`connect`，然后测试：

```
pre-socket ok
FILTER_INSTALLED
post-socket=blocked errno=1(Operation not permitted)
post-connect=blocked errno=1(Operation not permitted)
open-passwd=ok (seccomp cannot filter paths)
```

结论：seccomp 能拦 syscall（本次实测 `socket`/`connect`；`ptrace` 等同理，但未逐项测），**不能拦文件路径**。所以 Path C 只能做网络兜底，不能替代 bwrap 的文件写收敛。

### 5.7 实测结论

1. **bwrap 可以在 runsc 容器里工作**，前提是容器 seccomp 允许命名空间相关 syscall；根因是 Docker 默认 profile，不是 gVisor。
2. **dsh 的精确 profile 在 runsc + 自定义 seccomp 下通过**：写隔离、PID namespace、退出码都正确。
3. **不需要 `CAP_SYS_ADMIN`、不需要 `--privileged`、不需要改 dsh 代码。**
4. runc 下 `--proc /proc` 需要 `systempaths=unconfined` 或改成 `--bind /proc /proc`；生产是 runsc，不受影响。
5. nsjail 能跑但要缩 flags、换 provider，不划算；firejail 直接不可用；应用层 seccomp 不能替代文件隔离。

### 5.8 真实 `yx-harness` 镜像终证（2026-12-04）

§5.1–5.7 用的是 Alpine 测试镜像（bubblewrap 0.12.0）。为避免“Alpine 环境变量”被当成终证，本节用生产 Dockerfile 构建的真实镜像复跑。**这是本任务最关键的一组证据。**

**镜像**：`deploy/images/harness/Dockerfile` 云上原生构建（amd64），tag `yx-r3-harness:real`，1.7 GB / 内容 387 MB，image ID `d4644dc95790`。运行时为 Debian bookworm 的 **bubblewrap 0.8.0**（与 Alpine 的 0.12.0 不同，结论不依赖具体版本），Node v24.23.0，uid 10001。

**容器参数**（生产加固 + Path B）：

```sh
docker run -d --name yx-r3-real \
  --runtime=runsc \
  --user 10001:10001 \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --security-opt seccomp=/root/yx-r3-seccomp/seccomp-userns.json \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  --memory 768m --memory-swap 768m --pids-limit 256 \
  -v yx-r3-real-data:/data \
  yx-r3-harness:real
```

#### （1）默认 seccomp 对照：仍然 FAIL

同一真实镜像、同样 `--cap-drop ALL`，只去掉自定义 seccomp：

```
bwrap: No permissions to create new namespace, likely because the kernel does not
allow non-privileged user namespaces.
unshare: unshare failed: Operation not permitted
```

这证明 Alpine 上看到的“默认 FAIL”不是 Alpine 的变量，生产镜像同样如此；也再次说明根因是 seccomp 而不是 gVisor。

#### （2）自定义 seccomp 下，dsh 精确 profile 通过

read-only（`bwrap --ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent`）：

```
bwrap-ro-ok
etc-write-denied
container-pid-ns=pid:[5]
bwrap-pid=2
bwrap-pid-ns=pid:[18]
```

workspace-write（追加 `--tmpfs /tmp --bind /data/workspace /data/workspace`）：

```
bwrap-ww-ok
workspace-writable
tmp-writable
etc-write-denied
```

写入面正确：`/etc` 拒绝、工作区与 `/tmp` 可写；PID namespace 确实新建（`pid:[18]` ≠ 容器 `pid:[5]`），bwrap 内第一个用户进程是 PID 2（bwrap 自身为 1）。

#### （3）dsh 自己的探测与 `confine()`：bwrap 被选中

`harness-sandbox-probe.mjs`（真实镜像、真实容器内）：

```json
{
  "bwrap": { "status": 0, "stderr": "" },
  "landlock": { "probe": "unusable" },
  "nodePty": { "exitCode": 0, "output": "pty-ok" },
  "fsWatch": ["rename:a.txt", "change:a.txt"],
  "spawn": "spawn-ok",
  "uid": 10001,
  "node": "v24.23.0"
}
```

`LocalSandboxProvider.confine()`（read-only 与生产默认的 workspace-write 各一次）：

```json
// read-only
{ "ok": true, "enforcement": "full", "argv0": "bwrap", "status": 0, "stdout": "confined-ok" }

// workspace-write
{ "ok": true, "enforcement": "full", "argv0": "bwrap", "status": 0,
  "stdout": "ww-ok;ws=write;tmp=write;etc=deny" }
```

`enforcement: full` + `argv0: bwrap` 是决定性证据：dsh 的沙箱链第一级选中 bwrap 并真正生效，不是“探测能跑、实际降级”。Landlock 在 runsc 下仍 `unusable`，但 bwrap 已在第一级接管，不再咨询 Landlock。

#### （4）真实启动链路与三层健康探针

容器用镜像自带 entrypoint 启动 `dsh study-lite --host <容器IP> --port 3180 --no-open`，`docker inspect` 为 `healthy`，entrypoint 日志：

```
dsh web: listening on 172.30.0.3 over plain HTTP
[study] attachments.readImageRequest: legacy maxBytes target shim installed
dsh web: http://172.30.0.3:3180/?token=[redacted]
[entrypoint] instance ready
```

三层探针（容器内发起）：

| 探测 | 结果 |
|---|---|
| `GET /connect`（无 token） | 401 |
| `GET /?token=<launch token>` | 303 + Set-Cookie |
| 带 Cookie `GET /` | 200 `text/html; charset=utf-8` |

#### （5）研学流程冒烟（mock，不真付费）

另起一个 `study-mock/server`（Node 24 + Fastify）容器在同一私有网络，`YX_DATA_DIR` 指向容器内临时目录（**未使用任何真实业务数据**），harness 的 `YX_STUDY_API_BASE` 指向它。经 harness 的 `/study/api/*` 反代访问：

```json
{
  "studyMaterials": {
    "status": 200,
    "count": 25,
    "firstId": "banner",
    "firstAspect": "4:1"
  },
  "studyHealth": { "status": 200, "service": "yanxue-data-server" }
}
```

说明：dsh 启动、study-lite 插件加载、`study-material-design` 的 `/study/api` 反代、后端连接全部打通。`POST /agui/run` 无令牌返回 401（桥已加载且鉴权生效）。**未覆盖**：真实模型 turn / 工具调用 / 生图；本次 `YX_GATEWAY_BASE_URL` 是占位地址，按红线没有调用任何付费模型或生图接口。

#### （6）新发现：runsc 下 Docker 内嵌 DNS 不可用（部署必须知道）

第一次冒烟时 `/study/api/*` 返回 `{"error":"internal","message":"fetch failed"}`。定位结果：

| 测试 | runc（同镜像同加固） | runsc（同镜像同加固） |
|---|---|---|
| `dns.lookup("yx-r3-study")` | `172.30.0.2` | `EAI_AGAIN` |
| `resolve4` via `127.0.0.11` | — | `ECONNREFUSED` |
| `resolve4` via `8.8.8.8` | — | 正常 |
| `--add-host yx-r3-study:172.30.0.2` 后 | — | 正常，fetch 成功 |

结论：**gVisor（runsc）下 Docker 的嵌入式 DNS（127.0.0.11:53）不可用，容器名无法解析；外网 DNS 正常。**这不是 seccomp 造成的（同一 profile 在 runc 下正常），是 runsc 与 Docker embedded DNS 的交互问题。

部署含义：Path B 上线时，Spawner 注入的 `YX_GATEWAY_BASE_URL` / `YX_IMAGE_GATEWAY_BASE_URL` / `YX_STUDY_API_BASE` 如果写服务名，在 runsc 实例里会解析失败。**必须用容器 IP，或给实例加 `--add-host <name>:<ip>`**（实测 `--add-host` 后解析与 fetch 均正常）。这条应写进 M7 部署清单，并加一个启动自检。

#### （7）本节结论

- 真实 `yx-harness` 镜像 + runsc + 自定义 seccomp + 全套加固下，bwrap 被 dsh 选中并 `enforcement: full`；Alpine 结论成立，不是环境巧合。
- 启动链路与三层健康探针通过；study 插件的数据路径用 mock 后端冒烟通过。
- 新增一条部署约束：runsc 下用 `--add-host` 或容器 IP，不能依赖 Docker 内嵌 DNS。
- 未验证：真实模型 turn、真实网关、生图（红线）；容器逃逸红队（不变）。

---

## 6. 对“我们的四层模型”的建议

> 仓库里没有名为“四层模型”的定义。为了不猜错，下面按部署实际存在的四层对齐；如果你指的是 dsh 的三档权限 + 审批，那只是第 3/4 层内部的策略，结论不变。

| 层 | 我们的现状 | 建议 |
|---|---|---|
| **L1 入口** | Caddy：TLS、限流、静态缓存 | 不变 |
| **L2 调度/认证** | Spawner：每租户实例、代理、生命周期 | 不变；在 `docker-runtime.ts` 加一个 seccomp 参数 |
| **L3 用户实例** | gVisor + 非 root + 只读 rootfs + cap-drop ALL + no-new-privileges + `/data` 唯一可写 + 内存/pids 限额 + nftables 出站 | **加自定义 seccomp，恢复 bwrap，保留 `workspace-write`** |
| **L4 模型网关** | LiteLLM：虚拟 key、预算、RPM、生图张数 | 不变 |

如果“四层”指的是 **外层运行时 / 容器加固 / 内层沙箱 / 权限与审批**：

1. **外层运行时**：保留 gVisor。不要为了 Landlock 改回 runc。
2. **容器加固**：保留全部现有参数；新增 `--security-opt seccomp=/etc/yx/seccomp-bwrap.json`。不要加 `--cap-add SYS_ADMIN`，不要用 `seccomp=unconfined`。
3. **内层沙箱**：恢复 bwrap，保持 `workspace-write`；不要注入 `danger-full-access`。
4. **权限与审批**：保持 `ask`。`danger-full-access` 会把审批变成 `never`，这是独立的产品取舍，不要和运行时选择绑在一起。

### 6.1 Path B 的落地改动（建议，未在本任务实施）

1. 新增 `deploy/security/seccomp-bwrap.json`：
   - 以 Docker 当前版本的 `default.json` 为底（记录来源版本，例如 v25.0.13）；
   - 在索引 0 插入允许规则（先用本次实测的 8 项）；
   - 文件 root:root 0644，放在宿主机固定路径。
2. `services/spawner/src/instances/docker-runtime.ts` 的 `docker run` 参数里加：
   ```ts
   "--security-opt", `seccomp=${config.instances.seccompProfile}`,
   ```
   默认值 `/etc/yx/seccomp-bwrap.json`；runc 和 runsc 都加。
3. **删除/不要合并** SPIKE-03 里“runsc → `DSH_PERMISSION_MODE=danger-full-access`”的注入逻辑；runsc 与 runc 都保持默认 `workspace-write`。
4. 预发验证：
   - 生产镜像内 `bwrap --version`；
   - 在 runsc 实例内跑 `docs/deploy/spike-03/harness-sandbox-probe.mjs`，确认 bwrap 被选中且 `confine()` 返回 `enforcement: full`；
   - 跑一条会写 `/etc` 的命令，确认被拒；跑一条写工作区的命令，确认成功；
   - 确认 `DSH_PERMISSION_MODE` 未被设为 `danger-full-access`。
5. 运维文档：
   - 记录 seccomp profile 的来源 Docker 版本与重新生成步骤；
   - 记录“放宽的是命名空间 syscall，安全性依赖非 root + cap-drop ALL + gVisor”；
   - 记录 runc 开发环境的 `systempaths=unconfined` 或 `--bind /proc` 变通。

### 6.2 如果 Path B 被安全否决：Path A 的写法

- 设 `DSH_PERMISSION_MODE=danger-full-access`，**只对 runsc 实例**；runc 保持 `workspace-write`（Landlock 可用）。
- 部署清单明确写：
  - 容器边界是唯一边界；
  - 实例内不提供应用层命令沙箱；
  - 保留 gVisor、非 root、只读 rootfs、cap-drop ALL、no-new-privileges、`/data` 唯一可写、内存/pids 限额、nftables 出站白名单；
  - 审批 preset 为 `never`，命令不逐条询问；
  - 安全评审的补偿控制表以本报告 Q3 为准。
- 这不是“摆烂”：OpenHands 自托管就是容器内全权限 + sudo，而我们的外层比它严。只是我们失去了“写 harness 文件”和“signal harness 进程”两个洞的补丁。

### 6.3 不要做的事

- **不要**为了 bwrap 给容器 `--cap-add SYS_ADMIN` 或 `--privileged`。
- **不要**用 `seccomp=unconfined` 代替自定义 profile（除非只是本地调试）。
- **不要**把生产改回 runc 来换 Landlock。
- **不要**在容器内换 nsjail 或 firejail。
- **不要**把 bwrap 当成“防 prompt injection 偷数据”的方案；它不做读隔离，也不做网络隔离。
- **不要**在没跑生产镜像精确 profile 的情况下，直接把本次 Alpine 的结论当成生产已验证。

---

## 7. 风险与未验证项

| # | 项 | 状态 | 影响/下一步 |
|---|---|---|---|
| 1 | 生产镜像内 bwrap 版本与精确 profile | **已验证**（2026-12-04，§5.8） | 真实 `yx-harness:real`（Debian，bwrap 0.8.0）+ runsc + 自定义 seccomp：精确 profile PASS、`confine()` = full、启动与冒烟通过 |
| 1b | runsc 下 Docker 内嵌 DNS | **已验证不可用**（§5.8-6） | 容器名 `EAI_AGAIN`，`127.0.0.11:53` 拒绝；用容器 IP 或 `--add-host`。M7 清单必须写 |
| 2 | AppArmor / SELinux | **未验证** | 云主机 SELinux disabled；AppArmor 未在本次环境启用。若生产启用，需自定义 profile，不能直接 unconfined |
| 3 | rootless Docker / userns-remap / Kubernetes | **未验证** | uid 映射可能变化；K8s 下用 `securityContext.seccompProfile: Localhost` 加载同一 profile |
| 4 | gVisor 的 userns 攻击面 | **未红队** | 放宽 seccomp 后，容器内可创建 userns；runsc 下由 Sentry 承担，runc 下是宿主内核。方案与 gVisor 绑定 |
| 5 | 容器逃逸 | **未红队** | 本次只验证“配置层 + 功能层”；没有做 escape 测试 |
| 6 | `workspace-write` 下 `HOME` 写失败 | **未验证** | bwrap 只让工作区 + `/tmp` 可写；如果 `HOME` 在只读 rootfs，`npm/pip` 等会失败。需确认 harness 把 `HOME` 指向工作区，或在文档里说明 |
| 7 | 自定义 profile 的维护 | **已知成本** | Docker 升级后默认 profile 会变；需重新生成 + diff，建议加 CI 检查 |
| 8 | Modal/Fly 运行时细节 | **只有公开文档** | 不作为代码级证据；不影响主结论 |
| 9 | OpenHands Cloud | **未验证** | 只对开源自托管运行时下结论 |
| 10 | 真实付费链路 | **未触碰** | 按红线，全程未调用真实模型/生图 |

---

## 8. 复现命令与证据

### 8.1 本机证据

- 参考文件：`/tmp/r3-refs/files/`（OpenHands、E2B、Codex、srt、Coder、nsjail、firejail、bwrap、gVisor 的原始代码/文档副本）。
- 云上测试脚本：`/tmp/r3-refs/cloud/`（`Dockerfile`、`probe.sh`、`seccomp_probe.py`、`seccomp_test.c`）。
- 原始日志：`/tmp/r3-refs/evidence/out-*.log`（六组矩阵 + extra/extra2 精确 profile）。
- seccomp profile：`/tmp/r3-refs/seccomp-default.json`、`/tmp/r3-refs/seccomp-userns.json`。

### 8.2 关键复现步骤

```sh
# 0) 把本机 /tmp/r3-refs/cloud/* 传到服务器（Dockerfile、probe.sh、seccomp_probe.py）
#    scp /tmp/r3-refs/cloud/* root@<host>:/root/yx-r3-sandbox/

# 1) 构建测试镜像（Alpine + bwrap + nsjail + python）
docker build -t yx-r3-sandbox:test /root/yx-r3-sandbox

# 2) 六组矩阵（示例：runsc + 自定义 seccomp）
docker run --rm --name yx-r3-runsc-custom \
  --runtime=runsc \
  --user 10001:10001 \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  --memory 512m --pids-limit 256 \
  --security-opt seccomp=/root/yx-r3-sandbox/seccomp-userns.json \
  yx-r3-sandbox:test /bin/sh /probe.sh

# 3) dsh 精确 read-only 探测
bwrap --ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent -- /bin/true
echo $?

# 4) dsh 精确 workspace-write 探测
bwrap --ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent \
  --tmpfs /tmp --bind /work /work -- /bin/sh -c '
    touch /etc/nope; echo etc=$?
    touch /work/ok;  echo work=$?
    echo Pid: $$'

# 5) 真实 yx-harness 镜像（§5.8）
#    构建上下文 = runtime/ + plugins/ + deploy/（排除 node_modules）
docker build -f deploy/images/harness/Dockerfile -t yx-r3-harness:real .

#    默认 seccomp 对照（应 FAIL）
docker run --rm --runtime=runsc --user 10001:10001 --cap-drop ALL --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  --entrypoint /usr/bin/bwrap yx-r3-harness:real \
  --ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent -- /bin/true

#    自定义 seccomp（应 PASS）
docker run --rm --runtime=runsc --user 10001:10001 --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --security-opt seccomp=/root/yx-r3-seccomp/seccomp-userns.json \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  -v yx-r3-real-data:/data \
  --entrypoint /usr/bin/bwrap yx-r3-harness:real \
  --ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent \
  --tmpfs /tmp --bind /data/workspace /data/workspace -- /bin/sh -c '
    touch /data/workspace/ok && echo workspace-writable
    touch /tmp/t && echo tmp-writable
    touch /etc/nope 2>/dev/null || echo etc-write-denied'

#    dsh 自己的探测（脚本用 docker cp 放进 /data，因 rootfs 只读）
docker cp docs/deploy/spike-03/harness-sandbox-probe.mjs yx-r3-real:/data/
docker cp docs/deploy/spike-03/confine-probe.mjs yx-r3-real:/data/
docker exec -w /data yx-r3-real node /data/harness-sandbox-probe.mjs
docker exec -w /data yx-r3-real node /data/confine-probe.mjs

#    启动真实 entrypoint（需三个 URL + 虚拟密钥）
docker run -d --name yx-r3-real --runtime=runsc --network yx-r3-net \
  --add-host yx-r3-study:<mock-ip> \
  --user 10001:10001 --cap-drop ALL --security-opt no-new-privileges:true \
  --security-opt seccomp=/root/yx-r3-seccomp/seccomp-userns.json \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  --memory 768m --pids-limit 256 \
  -e YX_GATEWAY_BASE_URL=http://127.0.0.1:1 \
  -e YX_IMAGE_GATEWAY_BASE_URL=http://127.0.0.1:1 \
  -e YX_STUDY_API_BASE=http://yx-r3-study:9586 \
  -e YX_GATEWAY_VIRTUAL_KEY=<placeholder> \
  -v yx-r3-real-data:/data \
  yx-r3-harness:real
```

### 8.3 清理复核

```sh
docker rm -f $(docker ps -aq --filter "name=yx-r3") 2>/dev/null || true
docker rmi -f yx-r3-sandbox:test yx-r3-firejail:test 2>/dev/null || true
rm -rf /root/yx-r3-sandbox
docker ps -a --format '{{.Names}}' | grep '^yx-r3' || echo 'no yx-r3 containers'
docker network ls --format '{{.Name}}' | grep yx-r3 || echo 'no yx-r3 networks'
docker volume ls --format '{{.Name}}' | grep yx-r3 || echo 'no yx-r3 volumes'
docker ps --format '{{.Names}}' | wc -l   # 清理后 14 个生产容器全部 Up
```

---

## 9. 参考来源

### 代码/仓库

- OpenHands：<https://github.com/OpenHands/OpenHands>（主仓，MIT）与 <https://github.com/OpenHands/software-agent-sdk>（运行时代码，MIT）；关键文件 `openhands-workspace/openhands/workspace/docker/workspace.py`、`openhands-agent-server/openhands/agent_server/docker/Dockerfile`、`openhands-agent-server/openhands/agent_server/bash_service.py`；legacy docker sandbox 仅作旁证。
- E2B：<https://github.com/e2b-dev/runtime>（Apache-2.0；原 `e2b-dev/infra` 重定向）；`docs/ARCHITECTURE.md`、`packages/envd/internal/services/process/handler/spawn_unix.go`。
- Codex：<https://github.com/openai/codex>（Apache-2.0）；`codex-rs/linux-sandbox/README.md`、`codex-rs/linux-sandbox/src/seccomp.rs`、`bwrap.rs`、`sandbox_selection.rs`。
- sandbox-runtime：<https://github.com/anthropics/sandbox-runtime>（Apache-2.0）；`README.md`、`test/docker-weak-sandbox.test.ts`、`src/linux/utils.ts`。
- bubblewrap：<https://github.com/containers/bubblewrap>（LGPL-2.1）；README、issue #505、#284。
- nsjail：<https://github.com/google/nsjail>（Apache-2.0）；README。
- firejail：<https://github.com/netblue30/firejail>（GPL-2.0）；README。
- gVisor：<https://github.com/gvisor/gvisor>（Apache-2.0）；兼容性文档、issue #18152。
- Coder：<https://github.com/coder/coder>（**AGPL-3.0，只读**）；`docs/ai-coder/agent-isolation`、`docs/ai-coder/agent-firewall/nsjail-docker`、`landjail`。
- OpenVSCode Server：<https://github.com/gitpod-io/openvscode-server>（MIT）；README。
- Modal：<https://modal.com/docs/guide/sandbox>（运行时闭源，公开文档）。
- Fly.io：<https://docs.fly.io/machines>（运行时闭源，公开文档）。

### 文档/issue

- Docker 默认 seccomp profile（v25.0.13）：<https://github.com/moby/moby/blob/v25.0.13/profiles/seccomp/default.json>
- bubblewrap #505（Docker 默认 seccomp 挡 clone/unshare）：<https://github.com/containers/bubblewrap/issues/505>
- bubblewrap #284（非特权容器里 `--proc /proc` 失败，`--bind /proc` 变通）：<https://github.com/containers/bubblewrap/issues/284>
- gVisor 兼容性（无 Landlock）：<https://gvisor.dev/docs/user_guide/compatibility/>
- gVisor #18152（`runsc exec` 不支持调用方自带 seccomp）：<https://github.com/gvisor/gvisor/issues/18152>
- Claude Code sandbox 文档（容器内 `enableWeakerNestedSandbox`、`failIfUnavailable`）：<https://code.claude.com/docs/en/sandboxing>

---

## 10. 一句话给决策者

**我们之前以为“gVisor 里修不好 bwrap”，实际是“Docker 默认 seccomp 不让 bwrap 建命名空间”。换一份自定义 seccomp（一个 JSON + 一个 docker 参数），bwrap 就在 runsc 里正常工作，dsh 一行代码不用改；这比默认接受 `danger-full-access` 更安全，成本也更低。**
