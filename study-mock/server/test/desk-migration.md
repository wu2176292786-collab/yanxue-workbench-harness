# 物料设计台从单账号试点迁入独立租户库

仅适用于 JSONL 项目存储与既有 SQLite 设计台。每个租户只可访问本租户、无团队和无旧账户归属的项目。项目号不变，设计稿按租户和项目联合定位，重建实例后沿用同一租户的稿件。浏览器证明仍须绑定当前实例。

在维护窗口停止写入后取得一致的离线快照，含 `projects.jsonl` 和试点 SQLite 备份。不能只复制活跃 SQLite 的主文件。原数据保持只读，另备一个空的私有输出目录，须归运行服务的用户所有且不在资源文件目录内。以此用户在服务根目录执行，关闭数据库连接变量。原试点租户编号来自调度器绑定。

```sh
YX_DATA_DIR=/snapshot/projects YX_DESK_PILOT_TENANT="$verified_tenant" \
node src/studio/desk/migrate.mjs /snapshot/desk.sqlite /private/tenant-desks.sqlite
```

工具先核对项目归属，保留修订号、修改时间及状态原文，在临时库校验后无覆盖发布。输出行数和迁移后按联合键排序的记录摘要，不展示项目或稿件。旧库归属不符、项目删除、JSONL 破损、来源变化或目标已存在时不能发布。若生产写入已恢复，切换前需重新取得一致快照。

EXP-12 的付费试点须使用 `YX_DESK_TENANT_MODE=pilot`，保留原租户、实例和完整的付费配置，禁止按下段开放全员模式。离线快照必须不含 SQLite 旁路日志。付费库同时迁移任务、回执和复核历史，报告增加 paid、reviews、paidSha256。详见[试点迁移与回退约束](../../../docs/ops/2026-12-25-exp-12-desk-compat.md)。

仅在另行批准无付费历史的全员模式时，指定 `NODE_ENV=production`、`TENANT_AUTH_MODE=required`、`YX_DESK_TENANT_MODE=on` 和新库的绝对路径 `YX_DESK_DB`，移除单账号试点变量，使用独立租户密钥及浏览器证明密钥。核对原租户的设计稿、版次及另一账号不可读写。全员模式不会解锁模拟生成或代替付费审批。回退前重新停止写入并保留新库，旧服务使用原试点配置及原库，迁移后的编辑不自动写回旧库。
