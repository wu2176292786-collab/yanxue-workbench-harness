# DEPLOY-PLAN 续作指南（2026-12-03 深夜更新）

> 状态：**M0-M5 全部完成**（本机可做的开发已清零），剩余全部依赖云服务器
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

## 剩余工作（全部或部分依赖云服务器）

1. **TBD-3 服务器选址 ← 一切的总开关**：国内云（ICP 备案）vs 海外云
2. 云上清单：SPIKE-03 gVisor、runsc/nftables 实测（备稿在 deploy/security/）、M6 容量实测、M7 上线（TASK-7.1 云资源开通指引可提前做）
3. 本机还可做（非阻塞）：TASK-5.3 生图队列（原计划就标注可选，视 M6）、TASK-7.6 运维手册草稿、M2 真实 provider 联调（需模型 ID+单价表）
4. 产品决策待定：tenant 实例内团队空间是否绑定 tenant_id（m5-tenant-report 遗留）；M2 货币预算的每日 cron 清零运维安装

## 用户侧待办

- 服务器选址（TBD-3）
- 模型 ID+单价表（M2 真实联调输入）
- 固定汇率口径（D8，运营值即可）

## 关键索引

- 决议权威文件：docs/deploy/contracts/DECISIONS-v0.2.md
- 各里程碑报告：docs/deploy/m1-* 到 m5-*-report.md
- worktree 已清理；分支 task/* 全部已合 main
