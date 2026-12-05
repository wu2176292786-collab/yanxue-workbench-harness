# study-agent-guard 部署报告（2026-12-05）

## 结论

第二层硬熔断（实例侧）已上线。三实例全部运行 `yx-harness:guard-20261205`，healthy。

## 部署前修复（Codex 交付物的三处缺口）

1. **未 commit**：插件整个 untracked，已入库（a29bdd0）
2. **dist/lib 错位**：Dockerfile 拷贝 `lib` 但 tsdown 默认输出 `dist`——补 `tsdown.config.ts`（对齐兄弟插件）
3. **命名不符家族规约**：`study-agent-guard` → `dsh-study-agent-guard`（package name/insert id+name/export name 三处）
4. **未注册**：Dockerfile 双循环（build+export）补入；`study-lite` profile 补 link 依赖+bundles 条目

## 验证证据

| 项 | 结果 |
|---|---|
| 镜像内插件文件 | ✅ `/opt/harness/plugins/study-agent-guard/lib/index.js` |
| 实例内 profile 注册 | ✅ `/data/.../study-lite/package.json` 含 agent-guard ×2（依赖+bundles），00:36 随启动重铸 |
| 运行时链接解析 | ✅ `node_modules/dsh-study-agent-guard/lib/index.js` 就位 |
| 启动日志 | ✅ 无插件加载错误 |
| 三实例滚动 | ✅ 平台 API stop→ensure，会话已销，无 docker rm |

## 运维教训（重要）

**`docker restart` 不重载 `.env`**——spawner 的环境变量在容器创建时烧入。改 `YX_INSTANCE_IMAGE` 后必须 `docker compose up -d spawner` 重建容器。本轮第一次滚动因此白滚（实例起来还是旧镜像），已纠正重滚。

## 生效范围与边界

- guard 配置：maxToolCalls 80 / maxFailures 5 / repeatThreshold 3 / taskTimeout 15min / 付费幂等（dsh-image-gen, image_generate, study_generate_manual）
- 硬熔断在 `tools/pre-execute` 钩子，dispatch 前拒绝——真实机制非虚构
- **不含** TASK-03 原子积分预留（需平台侧 reserve/settle/release API）、TASK-05 前端费用摘要、TASK-07 故障注入——三层防御的第三层（网关原子预算）仍待开工
