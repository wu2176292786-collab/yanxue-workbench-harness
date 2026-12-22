# 发布日志

由 deploy/cloud/release.sh 追加（工作包 1-2）。每行是一次发布执行：UTC 时间、操作人、提交号、批次镜像标签、备份与冒烟结果、成败。不成功的原因在「备注」。格式说明见 deploy/cloud/README.md「发布流程」。

## 语义与维护约定

- **服务器本地 append-only 产物**：发布脚本在云服务器仓库副本里追加，服务器上的条目比仓库里这份多。仓库里这份是格式锚点与格式文档，不追求与服务器逐行同步（服务器的树是部署副本不是真相源；要汇聚时由集成负责人定期把服务器条目拷回合入）。
- **为什么豁免脏检查**：发布一次就会弄脏服务器工作树，而 build-provenance 门禁要求树干净——不对这条路径（和 `.release-lock`）豁免就是「发布一次后永远无法再发布」的死锁。豁免是**精确路径等值**（子串匹配曾把 `release-log.md.bak` / `.release-lock-notes` 之类路径也放行，已收紧，见 `deploy/cloud/build-provenance.sh` 头注与 selftest 情形 6e-6h）。这两个路径不参与任何镜像构建（Docker COPY 不含它们），豁免不影响「镜像可追溯到提交」。
- **绝不写密钥**：每条记录只有提交号、镜像标签、操作人、时间、备份目录名、冒烟结果。操作人取值 `YX_OPERATOR` > `SUDO_USER` > 系统登录用户，净化掉空白/路径分隔/竖线；**操作人为 root/unknown 时发布被直接拒绝**——共享 root 登录下「操作人 root」等于没有审计。
- **一次执行恰好一条记录**：前置检查通过后先落「结果 in_progress」，发布结束时原位改写为终态（success/failed/aborted）。in_progress 行的两个运维含义：行龄很短 = 发布正在跑；**行龄过长且进程已死 = 发布被 SIGKILL 杀死（墓碑）**——备注里的 pid 可对照 `lsof`/`fuser` 排查锁的实际持有者，且孤儿部署可能已把栈改了一半、无人冒烟，栈状态必须人工核实。前置检查失败或锁被拒的执行不写日志（没有构成一次发布）。

## 格式

```
- <UTC 时间> | 操作人 <操作人>@<主机> | 提交 <完整提交号> | 镜像 yx-*:<批次标签> | 备份 <结果> | 冒烟 <结果> | 结果 <success|failed|aborted|in_progress>[ | 备注 <原因>]
```

备份结果取值：`ok(<目录名>)` / `ok-no-offsite(<目录名>)`（无异地副本）/ `partial-warnings(<目录名>)` / `not_run`；
冒烟结果取值：`pass(quick|full[+llm-chain])` / `FAIL(...)` / `skipped(deploy-failed)` / `skipped(--no-smoke)` / `not_run`。带 `+llm-chain` 后缀表示操作人显式加了真实上游探针（真实计费）。
镜像字段是**批次通配标签** `yx-*:<批次标签>`（一方服务镜像同批同签）；A5 镜像钉/替换 litellm 镜像等例外取值以 `.env` 与当次 `release-manifest.env` 为准，不在日志逐枚展开。

## 记录
