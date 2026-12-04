# DEPLOY-PLAN 续作指南（2026-12-04 更新）

> 状态：**M0-M5 + 云端上线 + 运营控制台 v1 全部完成**
> 本文件替代旧版暂停存档；旧 spike 细节见各报告

## 里程碑终态

| 里程碑 | 状态 | 关键证据 |
|---|---|---|
| M0 契约与验证 | ✅ | contracts v0.2 + DECISIONS-v0.2.md（15 项拍板） |
| M1 容器化 | ✅ | 镜像 1.71GB、只读 rootfs、容器 e2e 全链+重启恢复（m1-e2e-report） |
| M2 网关与额度 | ✅ | LiteLLM+gateway-front+image-quota；13/13 E2E；D4 结论：薄适配器路线 |
| M3 Spawner | ✅ | 六任务全清；WS 31 分钟实测；84 测试 82 pass；m3-summary.md |
| M4 安全 | ✅（本机可及） | 脱敏三服务落地；加固本机实测；runsc/nftables 备稿待云（m4-wave1-report） |
| M5 租户隔离 | ✅ 5.1/5.2 | 38 端点覆盖表；108 测试 0 fail；双模式兼容（m5-tenant-report） |
| 云端上线 | ✅ | app.anxinban.art:9500（Caddy TLS 真证书）+ i-\*.i.anxinban.art 实例域 |
| 运营控制台 v1 | ✅ | commit a4b6405 + bca7bc0 + 34b0132；云上全功能实测通过 |

## 运营控制台 v1（2026-12-04 上线）

四板块全部在 `/admin` 之下，云上实测通过：

| 板块 | 路径 | 功能 |
|---|---|---|
| 用户管理 | `/admin` | 列表（用户名/租户/角色/注册时间/实例状态/当日用量）、禁用（立即踢下线+停实例）、启用、删除（审计） |
| 邀请码 | `/admin/invites` | 生成（次数/天数/备注）、列表（使用状态）、撤销（已撤销不能注册）、审计 |
| 实例监控 | `/admin/instances` | 运行实例（用户/创建时间/闲置时长/内存占用）、强制回收（停实例保数据卷）、预热池重建 |
| 用量面板 | `/admin/usage` | 每用户当日+累计：花费（¥）、文本 token（排除生图模型）、生图张数；全局合计 |

账号页（`/`）新增「我的工作台」入口：实例状态 + 创建/启动按钮 + 「进入工作台」
跳转 `https://i-<hex>.i.anxinban.art:9500`；无 JS 表单兜底可用；账号页 CSP 按需
放宽（script-src 'unsafe-inline' + connect-src 'self'），登录页与实例代理页 CSP 不变。

### 用量数据口径（重要）

- 文本 token/花费：LiteLLM `LiteLLM_SpendLogs` 只读查询，按 `api_key`（key token）归因；
  key 轮换后旧 key 通过 `user_key_hashes` 表归并（migration 003）。
- 生图张数：image-quota Redis 计数，按 `sha256(明文 key)` 指纹归因；
  当日键有过期时间，累计键 `yx:imgq:total:<hash>` 永久（v1 新增，存量环境累计只少不多）。
- LiteLLM 账本的 model 带 provider 前缀（`openai/gpt-image-2.6-flare`），排除生图模型
  用「精确相等或以 `/模型名` 结尾」，不能只写精确匹配（bca7bc0 修过的实测 bug）。

### 已修的关键 bug：实例重启 EACCES（34b0132）

`deploy/images/harness/entrypoint.mjs` 用 `writeFileSync(target, token, { mode: 0o400 })`
写只读 token——mode 只在新建时生效，重启时卷上已存在 0400 文件，覆盖写必然 EACCES，
entrypoint 退出、实例永远无法重启（强制回收后用户回不了工作台）。
修复：临时文件 + rename 原子覆盖（`writeReadOnlyFile`）。云上实测：回收后重启 4.5s 成功。

⚠️ **实例镜像是 `yx-harness:cloud-amd64`，改 entrypoint 必须在云上重新构建该镜像**
（`docker build -f deploy/images/harness/Dockerfile -t yx-harness:cloud-amd64 .`，amd64 约 7 分钟，
多数层有缓存时更快）。compose 栈不含它，光跑 deploy.sh 不会重建（除非 BUILD_HARNESS=1）。

## 云端现状

- 云服务器 211.159.186.39；仓库副本 `/root/yx-workbench-cloud/`（rsync 自本机 harness-poc）
- 容器：`yx-cloud-*`（caddy/spawner/spawner-pg/gateway-front/litellm/litellm-pg/redis/study-backend）
  + `yx-inst-*` 用户实例（runsc + 自定义 seccomp）
- 管理凭据在 `/etc/yx/admin-test-creds.env`（0400 root，**不得进 git/报告**）
- 实例子域通配证书走 DNS-01；caddy 配置在 deploy/cloud/caddy/

## 剩余工作

1. **TBD-3 已解**（国内云已上线）；M6 容量实测、M7 运维手册草稿待排期
2. 产品决策待定：tenant 实例内团队空间是否绑定 tenant_id；M2 货币预算每日 cron 清零的安装
3. R4 计费（credits/钱包）是独立任务，不在控制台 v1 范围
4. 知识层手册质量门等待办见主体仓库 AGENT-V2.md（与本仓库独立）

## 关键索引

- 决议权威文件：docs/deploy/contracts/DECISIONS-v0.2.md
- 各里程碑报告：docs/deploy/m1-* 到 m5-*-report.md
- 云端部署操作手册：deploy/cloud/README.md
