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
| gVisor 运行时 | `--runtime runsc`（`YX_INSTANCE_RUNTIME`，生产默认/强制 runsc） | ⏳ 待云上验证（macOS 无 runsc） |
| 无特权 / 不挂 docker.sock | 未传 `--privileged`、未挂 socket；仅挂 `/data` 数据卷 | ✅ 参数单测覆盖 |
| 出站白名单 | 独立任务 TASK-4.2，见 `tenant-egress.md` | ⏳ 待云上验证 |

## 2. runsc 行为差异（必须云上复测）

SPIKE-03 / M3 遗留问题 R2 要求复测：

1. `bubblewrap` 在 gVisor 下是否仍能建立用户命名空间（Harness 沙箱降级路径）；
2. `node-pty` 是否仍能分配伪终端（终端类工具）；
3. 只读 rootfs + `/data` 卷在 runsc 下是否行为一致；
4. 容器内 `id -u`、`CapEff`、OOM 行为是否与 runc 一致。

复测脚本见 `verify-container-limits.sh`，云上执行时 `YX_INSTANCE_RUNTIME=runsc`。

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
