# deploy/cloud/ops — 备份与恢复校验

对应架构加固计划（docs/plans/2026-12-21-architecture-hardening.md）工作包 1-6：
把原先只在服务器上的手工备份收进仓库，补上租户卷与 `/etc/yx` 密钥目录、
可选异地上传、以及恢复校验。

## 备份什么

| 对象 | 方式 | 产物 |
|---|---|---|
| spawner PostgreSQL（`yx_spawner`） | `docker exec pg_dump -Fc` + 备份时刻逐表行数清单 | `pg-spawner.dump` / `pg-spawner.counts.txt` |
| litellm PostgreSQL（密钥账本） | 同上 | `pg-litellm.dump` / `pg-litellm.counts.txt` |
| compose 命名卷（真实 docker 卷名带 `yx-cloud_` 项目前缀） | 声明清单 + `com.docker.compose.project` label 自动发现，tar+gzip | `vol-yx-cloud_*.tar.gz` |
| 租户/预热实例卷（label `yx.spawner.managed=true`） | 自动发现，同上 | `vol-yx-tenant-*.tar.gz` 等 |
| `/etc/yx` 密钥目录 | tar+gzip | `etc-yx.tar.gz` |

卷的三层来源（合并去重）：

1. **声明的预期卷**（`YX_BACKUP_VOLUMES`，默认是生产真实卷名）——缺失按
   **失败**处理（exit 1）。「默认安装静默漏备」比「响亮失败」危险：
   2026-12-21 评审实证，若清单写错名字，12 个卷全部不存在时旧版只记
   `partial_warnings`、退出 0，等于没有备份还绿灯。
   `?` 后缀的条目是可选卷（pilot/overlay），缺席如实记录但不判失败。
2. **compose 项目 label 自动发现**（`com.docker.compose.project=yx-cloud`）——
   覆盖 compose 声明的一切卷，包括未来新增、pilot overlay 启用的卷
   （`a5-paid-receipts`、`handbook-keys` 等）。
3. **实例卷 label 自动发现**（`yx.spawner.managed=true`）——`yx-tenant-*` /
   `yx-prewarm-*`。

产物目录 `<output-root>/<UTC 时间戳>/` 内含 `manifest.json`（逐项状态、
文件大小、异地状态、失败明细）和 `SHA256SUMS`（**覆盖 manifest.json 本身**）。
**产物含密钥**：目录 0700、文件 0600，日志只出现计数/大小/状态，绝不出现密钥内容。

不在备份范围内的：`/etc/yx/seccomp-bwrap.json` 之外的主机配置、docker 镜像本身
（按 1-1 可由 git 提交重建）。

## 异地副本是完整产物

`manifest.json` 和 `SHA256SUMS` 在 rsync **之前**写好（上传前 manifest 的
`offsite.status` 为 `pending`），上传完成后本地改写为终态并补传——异地副本
里的 manifest 同样是终态，**`restore-verify.sh` 可以直接对异地副本运行**。
这是灾难恢复的主路径：整机丢失时你只能依赖异地副本，它必须是完整可校验的。

## 恢复校验的语义闸（不信 exit 0 的表面）

`restore-verify.sh` 在做任何恢复之前先审 manifest：

- `overallStatus=failed` → 拒绝（这份备份本身就是失败产物）；
- `volumesMissing` / `failedItems` 非空 → 拒绝；
- `databases` 为空 → 拒绝（没有数据库导出可校验，备份不成立）；
- `etcYx` 声明 archived 但归档缺失 → 拒绝；
- 校验和清单与产物文件集合互相覆盖（有文件不在清单里 = 不受检 = 拒绝）。

**每周恢复演练是备份有效性的唯一自动证据——失败或不完整的备份绝不给绿灯。**

完整性威胁模型（如实说明）：SHA256SUMS 防的是**意外损坏**（磁盘坏块、传输截断），
不防**主动篡改**——同目录可写者可以重算校验和。真正的防线是行数比对：
伪造 counts 文件 + 伪造校验和，仍会被「恢复后逐表 count(*) 与清单比对」拦下
（selftest 有这个回归）。要防主动篡改需要离线签名，属后续加固项。

## 退出码与监控接线

`backup.sh`：

| 退出码 | 含义 | systemd 表现 |
|---|---|---|
| 0 | 全部成功（含异地上传） | 唯一的"没事"信号 |
| 1 | 备份有失败项（库失败/声明卷缺失/打包失败） | unit failed |
| 2 | 异地上传失败/参数错误 | unit failed |
| 3 | 备份成功但未配置异地目标 | unit failed（有意） |
| 4 | 备份不完整（partial_warnings） | unit failed |

**有意的设计**：`SuccessExitStatus` 不包含 3——没有异地副本的"成功备份"
不值得安静。监控按「unit failed 或 `ExecMainStatus != 0`」告警即可。

`restore-verify.sh`：0 通过；1 校验失败；2 用法/环境问题。

## 一致性口径（如实说明，不夸大）

这是**暖备份**：备份时服务在运行，数据库与卷不在同一时刻冻结。
`pg_dump` 单库内部是一致的快照，但两个库之间、库与卷之间不保证原子。
对本系统的实际影响有限：租户业务数据在 JSONL/卷文件里，逐表行数核对
针对的是恢复可用性而非某一全局时刻。要真正一致的冻结窗口，需要先停写
（维护窗口内 stop 实例与后端再备份）——这是发布流程（1-2）决策事项，
本脚本不替它做选择。

打包中卷正在写入时，tar 会跳过中途变更的文件：受影响卷记入 manifest 的
`volumesReadWarnings`（逐卷明细），`overallStatus=partial_warnings`，退出码 4。

## 文件

- `backup.sh` — 备份主脚本。
- `restore-verify.sh <产物目录>` — 恢复校验（语义闸 + 校验和 + 临时容器恢复 +
  行数比对 + 归档完整解包测试 + 成员计数精确比对）。全程离线（`--pull=never`），
  临时容器随机口令、无端口发布，**销毁时连匿名卷一起删**（`docker rm -f -v`）——
  恢复出来的数据库副本绝不留存磁盘。
- `selftest.sh` — 全闭环演示与回归测试（合成数据）。覆盖：compose 真实命名形态、
  租户 label 自动发现、异地副本可被 verify、失败/缺卷/空库/坏 manifest 全部被
  verify 拒绝、单字节翻转、行数比对独立性、SHA256SUMS 集合一致性、匿名卷零残留、
  权限断言、日志零密钥泄露、保留清理。
- `yx-backup.service` / `yx-backup.timer` — 每日备份（UTC 03:00，抖动 15 分钟）。
- `yx-backup-verify.service` / `yx-backup-verify.timer` — 每周日恢复演练，
  自动校验最新一份产物。
- `yx-backup.conf.example` — 配置文件示例（安装为 `/etc/yx-backup.conf`，0600）。

## 安装（由发布流程执行，不在本仓库自动化）

```sh
cd /root/yx-workbench-cloud/deploy/cloud/ops
install -m 0644 yx-backup.service yx-backup.timer yx-backup-verify.service yx-backup-verify.timer /etc/systemd/system/
install -m 0600 yx-backup.conf.example /etc/yx-backup.conf   # 按需编辑
systemctl daemon-reload
systemctl enable --now yx-backup.timer yx-backup-verify.timer
```

第一次启用后手工跑一次并当场验证，才算备份系统上线：

```sh
systemctl start yx-backup.service
journalctl -u yx-backup.service --since today
ls /root/yx-backups/daily/
systemctl start yx-backup-verify.service   # 恢复演练，退出 0 才算数
```

## 异地上传

`YX_BACKUP_REMOTE` 两种形态：`user@host:/path`（rsync 经 ssh，生产用法）；
`/path`（无冒号，本地 rsync，仅演练用）。建议：

1. 异地机建专用账号 + 只写备份目录的受限密钥（`authorized_keys` 里
   `command="rrsync /srv/yx-backups"` 或同等包装），备份机 root 的私钥放
   `/root/.ssh/`（0400）——无人值守场景用无口令专用私钥、远端配合 rrsync
   限定路径。
2. **没配异地目标时脚本退出码 3、unit failed**。这不是装饰：整机丢失
   （腾讯云故障、误删实例）时本机副本什么都救不了。
3. 异地副本的保留清理由远端自行安排（本脚本只清理本地，默认留 8 份）。
4. 产物是明文 tar/dump（密钥在内）——异地机的磁盘与账号安全等级必须
   不低于生产机。加密落盘（如 LUKS）或对备份再做一层 age/gpg 加密属于
   后续加固项，不在本工作包范围。

## 恢复操作（灾难时）

`restore-verify.sh` 只验证「能恢复、对得上」，不负责把数据灌回生产。
真正恢复时的顺序要点（详细 runbook 属 OPS-HANDOVER 范畴）：

1. 先把 `/etc/yx` 解开到新机器（`tar -xzf etc-yx.tar.gz -C /`）——
   里面的浏览器证明密钥、上游密钥决定平台能不能签发凭据。
2. 卷恢复：`docker volume create` 后 `docker run --rm -v <卷>:/vol -v <产物目录>:/b:ro postgres:17-bookworm sh -c 'cd /vol && tar -xzf /b/vol-<名>.tar.gz'`。
   租户卷按 manifest 里的原始卷名一一对应。
3. 数据库：建库后 `pg_restore`（同恢复校验里的命令），恢复完用
   `pg-*.counts.txt` 核对行数。
4. 起栈、跑冒烟。实例容器本身不备份——它们是镜像的可抛弃实例，
   数据都在卷里。

## 本地验证

```sh
bash deploy/cloud/ops/selftest.sh          # 全闭环演示，约 3-5 分钟（含拉镜像时间）
bash deploy/cloud/ops/selftest.sh --keep   # 保留演示目录供人工查看
```

需要 docker + python3 + jq + rsync。postgres:17-bookworm 本地没有时会自动拉取一次。
selftest 用 compose 真实命名形态（`yx-cloud_` 前缀 + compose 项目 label）造卷，
并验证**脚本内置默认清单**——即生产默认安装的正确性，不是绕过默认值的特判测试。

## 已知限制（如实清单）

- 备份窗口内卷在写入时，tar 会跳过中途变更的文件：记入 `volumesReadWarnings`、
  `overallStatus=partial_warnings`、退出码 4。低频写入窗口（UTC 03:00）下
  实际命中概率低，但发生了就要当作该卷备份不完整对待。
- systemd 单实例语义防止本机并发备份，但没有跨机器锁——不要两台机器同时跑
  同一个 output-root。
- redis（image-quota）数据卷已备份，但 redis 的 AOF 在写入中途打包可能处于
  fsync 间隙——配额计数是可重建数据（次日起重新计数），可接受。
- 租户卷的所属关系靠卷名里的 tenantId 辨认；manifest 记录的是卷名，
  不做 tenantId 解耦映射。
- 校验和防意外损坏不防主动篡改（见「恢复校验的语义闸」一节的威胁模型）。
