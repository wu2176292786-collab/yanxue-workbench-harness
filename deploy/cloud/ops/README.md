# deploy/cloud/ops — 备份与恢复校验

对应架构加固计划（docs/plans/2026-12-21-architecture-hardening.md）工作包 1-6：
把原先只在服务器上的手工备份收进仓库，补上租户卷与 `/etc/yx` 密钥目录、
可选异地上传、以及恢复校验。

## 备份什么

| 对象 | 方式 | 产物 |
|---|---|---|
| spawner PostgreSQL（`yx_spawner`） | `docker exec pg_dump -Fc` + 备份时刻逐表行数清单 | `pg-spawner.dump` / `pg-spawner.counts.txt` |
| litellm PostgreSQL（密钥账本） | 同上 | `pg-litellm.dump` / `pg-litellm.counts.txt` |
| compose 声明的全部命名卷 | tar+gzip（docker 卷经临时 helper 容器只读打包） | `vol-<名>.tar.gz` |
| 租户/预热实例卷（label `yx.spawner.managed=true`） | 自动发现，同上 | `vol-yx-tenant-*.tar.gz` 等 |
| `/etc/yx` 密钥目录 | tar+gzip | `etc-yx.tar.gz` |

产物目录 `<output-root>/<UTC 时间戳>/` 内含 `manifest.json`（逐项状态、
文件大小、异地状态）和 `SHA256SUMS`。**产物含密钥**：目录 0700、文件 0600，
日志只出现计数/大小/状态，绝不出现密钥内容。

不在备份范围内的：`/etc/yx/seccomp-bwrap.json` 之外的主机配置、caddy 证书
（caddy-data 卷已含）、docker 镜像本身（按 1-1 可由 git 提交重建）。

## 一致性口径（如实说明，不夸大）

这是**暖备份**：备份时服务在运行，数据库与卷不在同一时刻冻结。
`pg_dump` 单库内部是一致的快照，但两个库之间、库与卷之间不保证原子。
对本系统的实际影响有限：租户业务数据在 JSONL/卷文件里，逐表行数核对
针对的是恢复可用性而非某一全局时刻。要真正一致的冻结窗口，需要先停写
（维护窗口内 stop 实例与后端再备份）——这是发布流程（1-2）决策事项，
本脚本不替它做选择。

## 文件

- `backup.sh` — 备份主脚本。退出码：0 全部成功；1 有失败项（产物保留供排查）；
  2 异地上传失败/参数错误；**3 备份成功但未配置异地目标**（仅有本机副本——
  用于定时任务/监控告警，宁可吵也不能静默）。
- `restore-verify.sh <产物目录>` — 恢复校验：SHA256SUMS 全量核对 → 临时
  PostgreSQL 容器恢复每个库 → 逐表 `count(*)` 与备份时刻清单比对 →
  归档 gzip/tar 完整性与成员计数核对。全程离线，不碰生产库。
- `selftest.sh` — 全闭环演示（合成数据）：临时数据库 + 合成卷 + 合成密钥目录
  跑一遍备份和恢复校验，含负例（篡改检测、异地未配置提示、保留清理）。
  不产生任何费用、不含任何真实密钥。
- `yx-backup.service` / `yx-backup.timer` — 每日备份（UTC 03:00，抖动 15 分钟）。
- `yx-backup-verify.service` / `yx-backup-verify.timer` — 每周日恢复演练，
  自动校验最新一份产物。
- `yx-backup.conf.example` — 配置文件示例（安装为 `/etc/yx-backup.conf`，0600）。

## 安装（由发布流程执行，不在本仓库自动化）

```sh
cd /root/yx-workbench-cloud/deploy/cloud/ops
install -m 0644 yx-backup.service yx-backup.timer yx-backup-verify.service yx-backup-verify.timer /etc/systemd/system/
install -m 0600 yx-backup.conf.example /etc/yx-backup.conf   # 按需编辑（见下）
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

`YX_BACKUP_REMOTE` 用 rsync/scp 语法（`user@host:/path`），经 ssh。
建议：

1. 异地机建专用账号 + 只写备份目录的受限密钥（`authorized_keys` 里
   `command="rrsync /srv/yx-backups"` 或同等包装），备份机root 的私钥放
   `/root/.ssh/`（0400），口令或 ssh-agent 二选一——无人值守场景用无口令
   专用私钥、远端配合 rrsync 限定路径。
2. **没配异地目标时脚本每次退出码都是 3**，manifest 里记录
   `offsite.status=not_configured`。这不是装饰：整机丢失（腾讯云故障、
   误删实例）时本机副本什么都救不了。监控上把「连续成功但退出码恒为 3」
   当作待办告警，而不是习惯成自然。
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
bash deploy/cloud/ops/selftest.sh          # 全闭环演示，约 2-4 分钟（含拉镜像时间）
bash deploy/cloud/ops/selftest.sh --keep   # 保留演示目录供人工查看
```

需要 docker + python3 + jq。postgres:17-bookworm 本地没有时会自动拉取一次。
macOS 的 Docker Desktop 下命名卷 helper 路径同样可用（selftest 已覆盖
docker 卷 + 宿主机路径两种形态）。

## 已知限制（如实清单）

- 备份窗口内卷在写入时，tar 会跳过中途变更的文件并在 manifest/日志如实记
  `partial_warnings`——不伪造「一致快照」。低频写入窗口（UTC 03:00）下
  实际命中概率低，但发生了就要当作该卷备份不完整对待。
- systemd 单实例语义防止并发备份，但没有跨机器锁——不要两台机器同时跑
  同一个 output-root。
- redis（image-quota）数据卷已备份，但 redis 的 AOF 在写入中途打包可能处于
  fsync 间隙——配额计数是可重建数据（次日起重新计数），可接受。
- 租户卷的所属关系靠卷名里的 tenantId 辨认；manifest 记录的是卷名，
  不做 tenantId 解耦映射。
