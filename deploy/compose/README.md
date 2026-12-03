# 本地开发编排（TASK-1.3）

`docker-compose.dev.yml` 起三个容器：

| 服务 | 作用 | 端口 |
|---|---|---|
| `instance` | 用户 Harness 实例（`yx-harness:m1`，study-lite profile） | 宿主 `127.0.0.1:3181` → 容器 `3180` |
| `mock-llm` | Anthropic Messages 替身 + OpenAI 兼容生图替身 | 仅 compose 内网 `8899` |
| `mock-study` | 研学后端替身（物料 / 模板 / 项目） | 仅 compose 内网 `8896` |

实例通过服务名访问替身：`http://mock-llm:8899`、`http://mock-study:8896`。
不连接任何真实模型、生图或研学后端，不产生费用；mock 返回的图片是本地合成的 PNG。

## 启动

```sh
# 首次（或 profile / 插件改动后）构建实例镜像
docker buildx build --platform linux/arm64 \
  -f deploy/images/harness/Dockerfile -t yx-harness:m1 --load .

# 启动
docker compose -f deploy/compose/docker-compose.dev.yml up -d --wait

# 取入口 token（dsh 每进程随机生成，入口脚本写在 /data 下）
docker compose -f deploy/compose/docker-compose.dev.yml \
  exec -T instance cat /data/dsh-home/run/launch-token
```

浏览器打开 `http://127.0.0.1:3181/?token=<上一步的输出>`。

停止并清空数据卷：

```sh
docker compose -f deploy/compose/docker-compose.dev.yml down -v
```

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `YX_INSTANCE_PORT` | `3181` | 实例发布到宿主机的端口（避开真实环境的 3180） |
| `YX_HARNESS_IMAGE` | `yx-harness:m1` | 实例镜像 |
| `YX_GATEWAY_VIRTUAL_KEY` | `dev-virtual-key` | 实例用的虚拟密钥；mock 不校验 |
| `COMPOSE_PROJECT_NAME` | `yx-m1-dev` | compose 项目名（E2E 用 `yx-m1-e2e` 隔离） |

## 只读根文件系统的五个坑（不得回退）

TASK-1.2 在只读 rootfs 下踩过的五个坑，compose 沿用同一镜像与挂载，因此不会回头：

1. **profile 必须可写**：dsh 每次启动重写 `<profile>/cordis.yml`。入口脚本把 profile
   复制到 `/data/dsh-home/profiles/study-lite`；compose 只挂 `/data` 命名卷。
2. **node_modules 不能是符号链接**：dsh 按真实路径判定 profile 作用域。镜像内是实体复制，
   入口脚本只把 4 个 `link:` 插件改成指向 `/opt/harness/plugins/*` 的绝对链接。
3. **`/tmp` 必须 `noexec`**：compose 显式 `tmpfs /tmp:rw,noexec,nosuid,nodev`，镜像设置
   `NARB_DISABLE_NATIVE_CACHE=1`，native `.node` 直接从 `/opt` 加载。
4. **pnpm 状态文件权限**：镜像构建期已 `chmod -R a+rX node_modules`，非 root 用户可读。
5. **默认工作区**：profile 显式设置 `workspace-controller.documentsDirectory`，compose 注入
   `YX_WORKSPACE_DIR=/data/workspace`，新实例不会停在「选择工作区」。

另外，研学插件的「当前项目」状态文件默认写在插件安装目录，镜像里 `/opt` 只读。
`study-lite` 的 `cordis.patch.yml` 已把 `dsh-study-material-design.stateFile` 指到
`$DSH_HOME/study-workspace-state.json`（即 `/data/dsh-home/…`）。

## 与生产编排的区别

- 生产不 publish 实例端口，由 Spawner / 反向代理访问（见 TASK-7.2）。
- 生产接真实网关与研学后端，虚拟密钥由网关签发；本文件只用于本地开发与回归。
- mock 服务复用实例镜像的 Node 运行时，避免再拉一个 node 镜像；它们不挂 `/data`。

## 端到端回归

`loadtest/e2e/run-e2e.sh` 会用本编排（项目名 `yx-m1-e2e`、端口 `3182`）跑完整链路并验证
重启恢复，详见 `loadtest/e2e/README.md`。
