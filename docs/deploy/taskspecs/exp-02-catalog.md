# EXP-02 官方专家包与统一目录

基于 EXP-01 的 db4852b，依次合并 ENV-01、EXP-01、EXP-02。依据[专家系统设计](../../plans/研学实践宝专家系统产品与技术架构设计文档.md)第 4 节及本轮确认，先将七个官方岗位接入同一目录。仅限可信管理员提供的原生包。

## 验收行为

- 工作台、发送校验和模型角色使用同一份包。浏览时只展示公开资料，召唤保留原会话、附件和用户草稿。
- 单包损坏只隔离该包，管理端可定位原因。运行中增删包可发现，无需重新编译或重启。
- 在途和重试任务不换角色，新消息使用当前可用版本。工具仅作依赖声明。

## 本地验证

| 验证 | 结果 |
| --- | --- |
| `npm --prefix plugins/study-experts test` 和 `npm --prefix plugins/study-experts run typecheck` | 14 项测试及类型检查通过，覆盖七个包、坏包隔离、告警恢复、卡片刷新及草稿保护 |
| `node --test deploy/images/harness/experts.test.mjs services/spawner/test/plugin-inventory.test.mjs` | 18 项 Harness 和 4 项清单测试通过。运行中添加第八个包、升级、隔离、移除，旧任务继续使用原指令 |
| `node scripts/check.mjs --install` | 首次运行发现镜像清单缺包，修正文件筛选后全仓 62 项通过，失败和跳过均为 0 |
| 断网打包和独立解压检查 | 7 份清单和头像均能读取，头像实际解码通过。用解压后的 Host 重跑 18 项接入测试通过。客户端模拟插槽执行七次召唤、标签展示和移除，复核搜索、示例、手写草稿及附件 |
| `node scripts/review-scope.mjs db4852b`、`git diff --cached --check`、`gitleaks git --staged --no-banner --redact` | 已核对 38 条变动路径，未跟踪 0，未检出密钥 |

使用本地测试身份和模拟模型，未做浏览器实机验收、真实模型交付评价、完整容器构建或生产部署。运维通过日志和检查命令查看错误。版本快照限当前插件实例。工具授权接入、企业包发布、独立经验及收藏、@ 交互另行处理。维护方式见[插件说明](../../../plugins/study-experts/README.md)。
