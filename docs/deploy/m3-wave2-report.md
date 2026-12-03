# M3 第二波报告：实例生命周期（TASK-3.3）

> 日期：2026-12-03｜分支：`task/m3-spawner`（基于 `main`）｜工作目录：`services/spawner/`
> 范围：只做 TASK-3.3；TASK-3.4（反向代理）/3.5（管理页）/3.6（数据删除）未实现。
> 约束遵守：未改 `upstream/`；未调用任何真实付费 API；未占用/触碰宿主机 3180、8896；未改 M2 的 `src/gateway/`。
> 提交：`08149b8`（实现）、本报告随后单独提交。
> 验证：`tsc --noEmit` 通过；含数据库全量测试 69 个（68 通过、1 个真实 Docker 用例默认跳过）；真实 Docker 用例在本机 opt-in 跑通。

---

## 1. 交付清单

| 交付物 | 位置 | 说明 |
|---|---|---|
| 容器运行时抽象 | `src/instances/runtime.ts` | `ContainerRuntime` 接口；测试替身实现同一接口 |
| Docker 编排 | `src/instances/docker-runtime.ts` | Docker CLI（不引入 dockerode）；数据卷、只读根、tmpfs、非 root、资源限制、env-file 注入 |
| 地址解析（D12） | `docker-runtime.ts` 的 `EndpointResolver` | 生产 Linux 用容器 IP；macOS 用 `127.0.0.1` 随机映射端口；可整体替换 |
| 生命周期管理器 | `src/instances/manager.ts` | 创建/复用/停止/销毁/闲置回收/预热/全局上限排队/启动对账；每用户串行锁 |
| 健康检查 | `src/instances/health.ts` | 契约 v0.2：secret 文件读 token → `GET /` 401 → token 交换 303 → 页面 200 text/html |
| 虚拟密钥签发 | `src/instances/key-issuer.ts` | `MockVirtualKeyIssuer`（默认）+ `GatewayVirtualKeyIssuer`（包 M2 客户端） |
| 租户凭据 | `src/tenant-token.ts` | HS256 JWT：`iss/aud/sub/iat/nbf/exp/jti/inst/scope`；只进实例环境变量/文件 |
| 表结构补充 | `migrations/002_instance_lifecycle.sql` | 预热行允许 `user_id/tenant_id` 为空；新增 `host_port`；统计索引 |
| HTTP 路由 | `src/http/app.ts` | `GET /api/instances/me`、`POST /ensure|stop|destroy`、`GET /stats`（管理员） |
| 装配 | `src/index.ts` | DockerRuntime + 密钥签发器 + Manager；启动对账、优雅关闭 |
| 测试替身 | `test/helpers/fake-runtime.mjs` | 每个「容器」是真实 HTTP 服务，实现 401/303/200 与 Host 校验 |
| 集成测试 | `test/instances-manager.test.mjs` | 冷启动/复用/闲置回收/上限排队/预热/失败/销毁/对账 + opt-in 真实 Docker |
| 真机冒烟脚本 | `scripts/smoke-instance.mjs` | 用 `yx-harness:m1` 创建真实容器，探活后清理；不连网关 |
| M1 入口修正 | `deploy/images/harness/entrypoint.mjs` | 把 `YX_INSTANCE_HOST` 作为 `--trusted-host` 传给 dsh（原因见 §5.1） |

---

## 2. 契约落实对照

| 契约要求 | 实现 | 证据 |
|---|---|---|
| 按需创建实例 | `ensureInstance`：无行则建行→建卷→取密钥→签租户 JWT→`docker create/start`→探活 | 集成测试「cold start…」；真实 Docker 冒烟 |
| 挂载用户数据卷 | 卷名 `yx-tenant-<tenantId>-data`，挂到 `/data`；停机保留、销毁删除 | 「idle sweep…」「destroy…」 |
| 注入虚拟密钥 | 环境变量 `YX_GATEWAY_VIRTUAL_KEY`（同时兼容两个模型变量名）；DB 只存 `keyId` | 测试断言 `sk-yx-mock-*`、`gateway_key_id` 非空 |
| 注入租户凭据 | 环境变量 `YX_TENANT_TOKEN`；entrypoint 另写 `/data/tenant/token`（0400） | 测试用共享密钥验签 `sub/inst/scope` |
| 健康检查 401 | `waitForReady` 先 `GET /`（Host=公开子域名）断言 401 | 替身与真实容器均通过 |
| token 用 secret 文件（D3） | 轮询 `docker exec cat /data/dsh-home/run/launch-token`，不读日志 | 替身按启动延迟生成文件；真实镜像 1.9s 读到 |
| 每实例随机子域名（D2） | `i-<10 hex>.<YX_INSTANCE_DOMAIN>`，启动对账保证稳定；预热用 `p-` 前缀 | 测试匹配 `^i-[0-9a-f]{10}\.` |
| IP 获取可替换（D12） | `EndpointResolver(details, context)`，默认实现两种模式 | `docker-runtime.ts` 导出类型与默认实现 |
| 调用 M2 网关客户端 | `GatewayVirtualKeyIssuer` 包装 `GatewayAdminClient`；生产禁止 mock | 生产配置校验测试；真实网关未联调（见 §5） |
| 闲置停机默认 30 分钟 | `YX_IDLE_STOP_SECONDS=1800`，定时扫描 ready/idle | 配置测试 + 回收测试（注入 now） |
| 预热池默认 2 | `YX_PREWARM_SIZE=2`，启动异步补池；上限告急时回收最旧预热 | 预热测试：补到 2，租户到来销毁 1 个 |
| 全局实例上限 | `maxInstances` + 内存 reserved + DB `countHolding()`；FIFO 等待队列 | 上限测试、排队超时测试、预热测试断言活跃容器数 |
| 集成测试四场景 | 冷启动 / 复用 / 闲置回收 / 上限排队 | `test/instances-manager.test.mjs` |

---

## 3. 哪些是真容器，哪些是 mock

| 部分 | 本波验证方式 | 真实性 |
|---|---|---|
| 容器创建/启动/停止/删除、数据卷、端口映射 | 真实 Docker + `yx-harness:m1` | **真实**（本机 Docker Desktop，linux/arm64） |
| 实例内 HTTP 401/303/200、Host 校验、launch token 文件 | 真实 M1 镜像 + `waitForReady`；另用替身覆盖轮询与失败路径 | **真实**（M1 镜像本次重新构建） |
| 生命周期状态机、复用、回收、排队、预热、对账 | 真实 PostgreSQL + 替身运行时 | 数据库真实；容器为替身 |
| 网关虚拟密钥 | `MockVirtualKeyIssuer` | **mock**，格式 `sk-yx-mock-*`，明确不是真钥 |
| M2 真实签发/轮换/吊销 | 只做代码接线与类型检查 | **未联调**（不能触发真实付费/真实网关） |
| 租户 JWT | 本地 HS256 签发 + 测试侧验签 | 真实算法；研学后端尚未接入 |
| 反向代理 / 浏览器访问 | 未实现（TASK-3.4） | — |

真实容器冒烟实测（2026-12-03，本机）：

```text
$ node services/spawner/scripts/smoke-instance.mjs
[smoke] image=yx-harness:m1 host=i-0afb2945.instances.localhost
[smoke] container 7167287a179a… endpoint=127.0.0.1:0
[smoke] started, endpoint=127.0.0.1:50947, waiting for health (timeout 120000ms)
[smoke] READY in 1913ms (token length 43)
[smoke] cleaned up
```

Manager 级真实 Docker 用例（opt-in，含 create→ready→stop→destroy）：

```text
$ YX_TEST_DATABASE_URL=… YX_SPAWNER_DOCKER_TESTS=1 \
  node --test --test-name-pattern 'real Docker' test/instances-manager.test.mjs
# real docker cold start: 1776ms
✔ real Docker: M1 image reaches ready and cleans up (opt-in) (12071ms)
```

> 宿主机 3180/8896 未被占用：真实容器只把 3180 暴露到 `127.0.0.1` 的随机端口，
> 测试数据库用 compose 的 55432。

---

## 4. 测试与验证记录

环境：Node v24.15.0、Docker 29.x、PostgreSQL 17（`yx-spawner-dev-postgres-1`，127.0.0.1:55432）。

```sh
cd services/spawner
npx tsc -p tsconfig.json --noEmit
YX_TEST_DATABASE_URL='postgres://…/yx_spawner' \
  node --test --test-concurrency=1 test/*.test.mjs
```

结果：

```text
tests 69
pass 68
fail 0
skipped 1   # real Docker（需 YX_SPAWNER_DOCKER_TESTS=1）
```

TASK-3.3 新增/覆盖的用例：

- 冷启动：卷名、虚拟密钥、租户 JWT claims、行状态、内存 token/Cookie。
- 复用：同用户第二次 ensure 不新建容器，实例 ID / host 不变。
- 并发：同用户两个并发 ensure 只创建一个容器。
- 闲置回收：停容器、**保留卷**、内存会话清除；再次访问复用同一行与同一 host。
- 全局上限：`maxInstances=1` 时第二个用户排队，前一个停止后自动获得槽位。
- 排队超时：如实返回 `service_unavailable`，不假装成功。
- 预热池：补到 2；租户到来时销毁 1 个预热实例腾槽位，活跃容器数始终 ≤ 上限。
- 健康检查失败：行标记 `failed`，接口 503，失败容器保留排障并计入上限。
- 销毁：删容器、删卷、吊销虚拟密钥、审计保留、状态 `destroyed`。
- 重启对账：新 Manager 重新读取容器与 secret 文件、重建内存会话，复用不重建。
- 未登录访问实例 API 一律 401，不泄露 token/endpoint。

---

## 5. 偏差、发现与已知限制（如实记录）

### 5.1 发现并修复：M1 镜像缺 `--trusted-host`，健康检查会 403

用真实 M1 镜像首跑时，`GET /`（Host=`i-….instances.localhost`）返回 **403**，
不是契约要求的 401。原因：dsh 的 Host/Origin 栅栏只信任回环、绑定 IP 和
`--trusted-host` 声明的 authority；M1 入口只传了 `--host/--port/--no-open`。

修复：`deploy/images/harness/entrypoint.mjs` 在设置 `YX_INSTANCE_HOST` 时追加
`--trusted-host <host>`（未设置时行为不变）。已本机重建 `yx-harness:m1` 并复测
通过。**这改动了 M1 镜像产物，需要同步给镜像上游/其他消费者**；M1 README 已注明。

### 5.2 预热池语义：不是「进程级热复用」

Docker 容器创建后无法改环境变量或换挂载卷，已启动的预热容器不能安全改绑租户。
当前实现：分配租户时**销毁一个预热容器、用同一镜像新建租户容器**。收益是镜像层
与页面缓存已热、创建路径已预演；冷启动仍是新进程（实测约 1.8s）。想要真正的
进程级复用，需要上游支持「停止态改 env/卷后重启」或预留多租户容器，属后续议题。

### 5.3 状态机对契约 §9.2 的两处补充

- `booting → prewarmed`：预热实例探活通过后的落点；契约未单列。
- `starting → failed`：建卷/取密钥阶段也可能失败，否则状态无法收敛。
- `failed` 计入全局上限：失败容器按契约保留排障，若不计数会无限堆积。

这些已在 `status.ts` 注释与本节标明；若契约维护者否定，需要同步改迁移/回收逻辑。

### 5.4 单实例进程内的上限

`reserved`、等待队列、每用户锁都是**进程内**状态。数据库唯一索引能防同一用户
重复实例，但**多 Spawner 副本时全局上限不严格**（各副本各自计数）。上多副本前
需要 DB 级配额/租约或单写调度器。本波按单副本部署验收。

### 5.5 其他限制

- **租户 JWT 不会续签**：默认 24h；实例长时间运行后 token 过期。3.4/后端接入时
  需要刷新机制（重启实例或后端接受短期凭据）。
- **虚拟密钥轮换**：Spawner 重启后内存明文丢失，下次启动实例会签发新钥并吊销旧钥；
  旧容器若仍在跑会拿到已吊销的钥，实际影响由「重启即重建容器」覆盖。
- **ensure 无独立限流**：只有每用户锁与队列上限；公网入口需要 3.4/网关层限流。
- **`docker create` 的随机端口在 `start` 后才分配**：Manager 在 start 后重新
  inspect 取地址；`published` 模式 create 阶段允许返回占位端口 0。
- **失败审计动作**：启动失败当前写 `instance.created`（枚举里没有 failed），
  语义偏弱；建议 3.5 增加 `instance.failed`。
- **生产配置耦合**：`NODE_ENV=production` 时 `YX_GATEWAY_MODE=mock` 直接拒绝启动，
  迁移命令共用 `loadConfig`，生产跑迁移也必须带上真实网关配置。
- **未实现**：TASK-3.4 反向代理（子域名 → 实例、Cookie 注入、WebSocket）、
  3.5 管理页、3.6 用户删除全链路。

---

## 6. 建议的下一步

1. **TASK-3.4**：按 `instances.host` 反查实例，复用
   `InstanceManager.getRuntimeSession()` 的 endpoint/页面 Cookie；补 ensure 限流。
2. 把 M1 的 `--trusted-host` 改动同步到镜像源仓库/构建流水线，避免下次重建丢修复。
3. 与契约维护者确认 §5.3 的状态机补充；确认预热语义是否可接受。
4. 真实网关联调放在有预算与审批的环境（本波按红线未触发）。
5. 多副本前补 DB 级全局配额。
