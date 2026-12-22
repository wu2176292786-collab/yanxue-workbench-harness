# 范围外问题登记（架构硬化批次）

各工作包执行中发现的、明确不属于该包范围的问题。规则：实现者只记录不修复；集成负责人统一登记在此，后续批次或独立增补包处理。每条注明来源 PR、首次发现日期、当前状态。

状态图例：📥 已登记 / 🔧 已派工 / ✅ 已解决 / ⏸ 暂缓 / ❌ 决定不修（需注明理由）

## 测试与 CI 基础设施

| # | 问题 | 来源 | 状态 |
|---|---|---|---|
| OOS-1 | `services/spawner` platform.test.mjs 三用例在 macOS 稳定失败（bsdtar/GNU tar 清单格式解析不兼容） | PR #32、PR #33 二审 | 🔧 已派工（wp-bsdtar-platform，task_e5b9eb6cf976） |
| OOS-2 | `scripts/check.mjs` 的 tail 过滤器漏小写 `error:` 行，CI 日志看不到断言详情 | PR #32 | 📥 |
| OOS-3 | spawner 测试对 services/shared、image-quota、deploy/profiles、plugins 目录布局有隐含依赖，移植性差 | PR #32 | 📥 |
| OOS-4 | release-selftest 未接入 scripts/check.mjs/CI——发布脚本回归只能靠手工跑 | PR #31 各轮评审 | 📥 建议批次四收尾时接入 |
| OOS-5 | secrets CI 存在悬空 before-commit 缺陷（1-2 实现者自查发现属实，细节见 PR #31 讨论） | PR #31 | 📥 |

## 部署与运行时

| # | 问题 | 来源 | 状态 |
|---|---|---|---|
| OOS-6 | docker-runtime 超时只发 SIGTERM 不升级 SIGKILL，顽固容器可能不死 | PR #32 评审 P3 | 📥 |
| OOS-7 | nftables 表名全局唯一（deploy/security），预发不能配二层白名单——需要表名/链名按项目参数化 | PR #33 | 📥 与批次四 2-2 协同考虑 |
| OOS-8 | 实例命名池跨项目共享（services/spawner），staging-down 按网络归属+managed 标签规避 | PR #33 | 📥 2-2 代理落地后重估 |
| OOS-9 | 卷生命周期：owner 标签只写不读、对账不回收孤儿卷、removeVolume 无 owner 校验、存量卷不补标签 | PR #33 二审 P2 | 🔧 随 PR #33 第二轮返修处理中 |
| OOS-10 | 备份为暖备份、产物明文未加密、监控告警未接（1-6 交付时如实声明的边界） | PR #27 | 📥 异地目标用户安排后一并考虑加密 |
| OOS-11 | python mock 本体 URL 形态偏差（docs/deploy/mock-openai-upstream.py，compose 栈已不用它，独立脚本仍消费） | PR #33 | 📥 低优先 |

## 数据与迁移

| # | 问题 | 来源 | 状态 |
|---|---|---|---|
| OOS-12 | 升级前已存在的 staging legacy 实例（无 owner 标签）会被升级后 yx-cloud spawner 收养并回收——部署操作注记：升级前 staging 实例视为可丢弃 | PR #33 返修披露 | 📥 写进 0-3 手册注意事项，非代码问题 |
| OOS-13 | 逐接口对比读工具不存在（批次一明确排除）——2-1 PG 切换的前置依赖 | 2-1 手册骨架分析 | 📥 批次四首批派工 |

## 已解决销账

| # | 问题 | 解决 |
|---|---|---|
| ~~flaky replaceTenantToken~~ | stdin EPIPE 竞态 | ✅ PR #32 |
| ~~smoke 默认付费/计量闸各层缺陷~~ | 六轮评审修复 | ✅ PR #31 |
| ~~`--llm-chain` 孤儿 virtual key~~ | finally 吊销 | ✅ PR #31 返修 |

---
维护说明：每条解决后移入「已解决销账」保留追溯；决定不修的注明理由后关闭。本文件随批次四开工时提交入库。
