# M4 第一波报告：日志脱敏 + 容器加固/出站白名单备稿 + 安全评审可移植部分

> 日期：2026-12-03｜分支：`task/m4-security`｜工作树：`m4-security/`｜提交：本波提交（`git log --grep 'M4 wave1'`）
> 任务：TASK-4.3（完整）、TASK-4.1 / 4.2（配置备稿 + 本机可验部分）、
> TASK-4.4（平台无关项真实测试）
> 红线遵守：未调用真实付费模型 / 生图接口；未触碰 3180/8896；所有改动提交；
> **本文严格区分「本机已验证」与「待云上验证」。**

---

## 1. 一句话结论

- **TASK-4.3 完成**：Spawner、gateway-front、image-quota 三服务接入统一脱敏层，
  构造含密钥 / Cookie / token / 手机号 / 身份证号的请求，日志中无原文，有单测与实测证据。
- **TASK-4.1 完成本机可验部分**：非 root、只读 rootfs、cap-drop ALL、
  no-new-privileges、内存 768MB OOM、pids 上限均本机实测通过；`--runtime runsc`
  已接线并在生产配置强制，但 **gVisor 本身无法在 macOS 验证**。
- **TASK-4.2 完成配置备稿**：Docker `internal` 网络 + nftables 白名单规则、
  应用脚本、验证脚本齐备；**规则未在 macOS 加载过**，六项探测待云上执行。
- **TASK-4.4 完成可移植项**：实例 env 爆炸半径（提示词注入）与越权访问矩阵
  真实测试通过；高危项在可测范围内为零；runsc/nftables/HTTPS 相关项明确待云上。

> **云上补记（2026-12-04）**：4.1 的 runsc 与 4.2 的 nftables 已在 Linux 云上实测。
> 加固脚本 runc/runsc 均 6/6 PASS；出站白名单初版 inet 模板因宿主机未加载
> `br_netfilter` 实测无效，已改为 bridge family 并 6/6 通过。gVisor 下应用层
> 沙箱（bwrap/landlock）不可用，需产品决策 `DSH_PERMISSION_MODE` 降级。
> 详见 `docs/deploy/cloud-validation-report.md`、`docs/deploy/spike-03-report.md`。

---

## 2. 交付与状态

| 任务 | 交付 | 状态 | 关键证据 |
|---|---|---|---|
| **4.3** 日志脱敏 | `services/shared/log-redact.ts`；三服务接入 | ✅ 完成 | 10 个脱敏用例全过（gateway 7 / spawner 2 / image-quota 1），请求日志与配额错误日志均无原文 |
| **4.1** 容器加固 | `docker-runtime.ts` 增加 `--runtime`；config 生产强制 runsc；`deploy/security/` | ✅ 云上验证完成（2026-12-04） | `verify-container-limits.sh` runc 6/6、runsc 6/6；gVisor 沙箱降级待产品决策 |
| **4.2** 出站白名单 | `deploy/security/tenant-egress.md`、nft 模板、apply/verify 脚本、compose 示例 | ✅ 云上验证完成（2026-12-04，模板已修订） | 6/6 探测通过；初版 inet 模板实测无效，改 bridge family |
| **4.4** 安全评审 | `docs/deploy/security-review.md`；`security-review.test.mjs` | 🟡 可移植部分完成 | 3 个用例全过：env 白名单、越权矩阵、跨用户销毁 |

---

## 3. 改动清单

### 3.1 日志脱敏（TASK-4.3）

新增：

- `services/shared/log-redact.ts`：结构层 `redactValue` + 文本层 `redactText` +
  `redactUrl` + `fingerprint` + `createSafeLogger`；纯函数、无第三方依赖。
- `services/shared/package.json`（`type: module`，消除 Node 的类型警告）。

接入：

- `services/gateway-front/src/app.ts`：`createGatewayFront(config, { logger })`；
  每个请求写一行 `gateway_request`（方法、脱敏路径、状态、耗时、密钥指纹）；
  所有配额错误事件改走脱敏 logger；`ImageQuota` 注入同一 logger。
- `services/spawner/src/http/app.ts`：`AppDeps.logger`；`spawner_request` 访问日志；
  未处理异常日志走脱敏。
- `services/spawner/src/proxy/instance-proxy.ts`、`instances/manager.ts`、`audit.ts`、
  `index.ts`：默认日志出口统一过脱敏。
- `services/image-quota/src/quota.ts`：`ImageQuotaOptions.logger`；reserve / settle /
  release / markUnknown 四个生命周期事件（只含日、张数、结果，不含密钥/幂等键原文）。

测试：

- `services/gateway-front/test/log-redact.test.mjs`（7）
- `services/spawner/test/log-redact.test.mjs`（2，无数据库）
- `services/image-quota/test/quota.test.mjs` 追加 1 个生命周期日志用例
- `services/gateway-front/Dockerfile`：`COPY shared ./shared`（镜像内也能解析新模块）；
  已实际构建镜像并冒烟：白名单 403 正常，日志只出现密钥指纹。

### 3.2 容器加固（TASK-4.1）

- `services/spawner/src/config.ts`：新增 `instances.runtime`；`YX_INSTANCE_RUNTIME`
  仅允许 `runc|runsc`；**生产默认且强制 runsc**（显式 runc 会被拒绝启动）。
  另新增：生产必须设置 `YX_INSTANCE_NETWORK`（对应 TASK-4.2）。
- `services/spawner/src/instances/docker-runtime.ts`：`--runtime <runtime>`；
  既有 `--read-only`、tmpfs、`--cap-drop ALL`、`no-new-privileges`、`--memory`、
  `--pids-limit` 保持不变。
- `deploy/security/container-hardening.md`：参数表 + 本机实测记录 + runsc 待测项。
- `deploy/security/verify-container-limits.sh`：可重复的本机/云上验证脚本。
- `services/spawner/test/docker-runtime.test.mjs`（2）：用替身 docker 脚本断言完整
  create 参数、env-file 0600 且只含传入变量。
- 证据：`docs/deploy/evidence/m4-wave1-container-hardening-2026-12-03.txt`。

> 附注：`services/spawner/tsconfig.json` 的 `rootDir` 由 `src` 调整为 `..`，以便
> 引用 `services/shared`。`npm run build` 产物路径变为 `dist/spawner/src/**`；
> 仓库内没有任何部署脚本消费 `spawner/dist`（启动用 `tsx src/index.ts`），
> 不影响运行。

### 3.3 出站白名单（TASK-4.2）

- `deploy/security/tenant-egress.md`：两层防线（`internal: true` + nftables）、
  威胁覆盖、web 搜索工具处置、待云上清单。
- `deploy/security/nftables/tenant-egress.nft.template`：forward 链规则——
  Spawner→实例 3180 放行、容器互访拒绝、仅 gateway:4000 / study:8896 白名单、
  169.254.0.0/16 显式拒绝。
- `deploy/security/scripts/apply-tenant-egress.sh`：解析网桥与容器 IP 后渲染并
  `nft -f`；非 Linux / 非 root / 缺 nft 时拒绝执行。
- `deploy/security/scripts/verify-tenant-egress.sh`：临时容器逐项探测
  （公网、元数据、其他实例应失败；gateway/study 应成功）。
- `deploy/security/compose/tenant-net.example.yml`：网络拓扑与静态 IP 示例。

### 3.4 安全评审（TASK-4.4）

- `docs/deploy/security-review.md`：§2.3 威胁表逐项状态、提示词注入爆炸半径、
  越权矩阵、日志脱敏结论、待云上清单。
- `services/spawner/test/security-review.test.mjs`（3）：
  1. 实例 env 只含本人虚拟密钥与租户 token；
  2. 未登录 401 / 非管理员 403 / A 伪造 `userId` 无效 / A 访问 B 子域名 403；
  3. A 的 destroy 请求体伪造 `userId` 不能删除 B 的实例。
- 证据：`docs/deploy/evidence/m4-wave1-security-review-2026-12-03.txt`。

---

## 4. 验证结果

### 4.1 测试

| 服务 | 命令 | 结果 |
|---|---|---|
| spawner | `YX_TEST_DATABASE_URL=… npm test` | **93 tests / 91 pass / 0 fail / 2 skipped**（2 个真实 Docker 用例默认跳过） |
| gateway-front | `npm test` | **29 pass / 0 fail** |
| image-quota | `npm test` | **13 pass / 0 fail** |
| 类型检查 | `tsc --noEmit` ×3 | 全部无输出 |
| spawner 构建 | `npm run build` | 成功（产物 `dist/spawner/src/**`） |

### 4.2 容器加固实测（macOS arm64，Docker 29.4.3）

```
PASS  非 root：id -u = 10001
PASS  只读 rootfs
PASS  cap-drop ALL：CapEff = 0
PASS  内存上限：300MB 在 768m 内可分配
PASS  内存上限：1GB 被 OOM kill（exit 137）
PASS  pids 上限：16 时 fork 被拒绝
失败项：0
```

### 4.3 日志脱敏实测

- 请求携带 `Authorization: Bearer sk-…`、`Cookie: yx_session=…`、
  `?token=…&phone=…&id=…`、请求体含手机号/身份证号；
- gateway-front 与 Spawner 的访问日志、错误日志中均无原文，仅出现
  `[REDACTED]`、`138****5678`、`[REDACTED_ID]` 与密钥指纹；
- image-quota 生命周期日志不含幂等键原文与 PII；
- 构建并运行 `yx-gateway-front:m4` 容器，`POST /v1/chat/completions` 未白名单模型
  返回 403，容器日志只有 `key_fingerprint`，无 Bearer 原文。

---

## 5. 明确未验证（不得当成已完成）

1. **gVisor / runsc**：✅ 2026-12-04 已云上复测（只读 rootfs / node-pty / OOM 全部通过；
   bwrap 与 landlock 不可用，降级方案见 `spike-03-report.md`）。
2. **nftables 出站白名单**：✅ 2026-12-04 已云上实测并修订模板（初版 inet 无效；
   bridge family 6/6 通过，见 `tenant-egress.md` §3）。
3. **真实网关联调**（M3 R1）：仍无预算/审批环境，虚拟密钥签发→调用→超额→吊销闭环未做。
4. **浏览器 E2E / HTTPS / 泛解析**（M3 R3/R4）：未在本轮范围。
5. **M5 租户隔离**：本轮只验证了实例 env 中租户 token 存在且与虚拟密钥分离，
   study-backend 是否拒绝跨租户 token 属 TASK-5.1。

---

## 6. 复现

```sh
cd services/spawner
npm install
YX_TEST_DATABASE_URL='postgres://yx:<密码>@127.0.0.1:55432/yx_spawner' npm test

cd ../gateway-front && npm install && npm test
cd ../image-quota && npm install && npm test

# 容器加固（需要本地 yx-harness:m1 镜像）
cd ../..
./deploy/security/verify-container-limits.sh

# 云上（Linux + gVisor + nftables）
RUNTIME=runsc ./deploy/security/verify-container-limits.sh
sudo ./deploy/security/scripts/apply-tenant-egress.sh \
  --network tenant-net --spawner spawner --gateway gateway --study study-backend
./deploy/security/scripts/verify-tenant-egress.sh \
  --network tenant-net --gateway gateway --study study-backend --other-instance <实例B IP>
```

---

## 7. 风险与建议

| # | 风险 | 建议 |
|---|---|---|
| 1 | 访问日志现在是每请求一行，量大时日志体积上升 | 上线前配置日志轮转/采样；错误与配额事件不采样 |
| 2 | 脱敏规则是启发式，可能漏掉未知格式的凭据 | 新增密钥形态时同步补 `log-redact.ts` 与用例；审计字段继续保持枚举化 |
| 3 | `spawner/dist` 路径变化 | 若未来有流水线消费 dist，需同步调整；当前无消费者 |
| 4 | 生产强制 runsc / tenant-net 会让未加固的旧部署直接启动失败 | 这是有意为之的安全门；M7 部署文档需提前写明这两个变量 |
| 5 | nftables 白名单按 IP 匹配，容器重建后需重跑 | compose 固定静态 IP；启停/扩容后自动重跑 apply 脚本（M7 待办） |
