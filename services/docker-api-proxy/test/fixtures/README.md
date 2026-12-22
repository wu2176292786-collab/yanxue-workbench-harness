# CLI 抓包形状夹具

`cli-shapes.jsonl` / `cli-exec-shapes.jsonl` 是 2026-12-22 在 Lima VM（gvisor-spike，
docker client+server 29.10.2）用记录型假 daemon 实抓的 Docker CLI 请求形状
（方法/路径/头/正文），对应 spawner `docker-runtime.ts` 的全部 CLI 操作：
version / volume inspect+create+rm / create / start / stop / rm / inspect /
stats / ps --filter / exec（cat 与 token 替换）。

**校验器必须接受这些形状、拒绝一切偏离**——这是「不按 API 文档手猜」的
实证基线（工作包 2-2 任务卡要求）。形状变化（CLI 升级）时需要重抓并评审差异，
不允许为「兼容未知字段」放开危险面。

每行一个 JSON：`{"head": "<请求行+头，CRLF 分隔>", "body": "<正文原文>"}`。
exec start 的正文是 hijack 请求的 JSON（{"Detach":false,"Tty":false}）。

## 抓包后实证补记（2026-12-22 E2E 三轮）

首轮夹具有三个缺口，是 E2E 阶段才发现、用补充抓包/实测补上的：

1. **`Env:null` 形状**：`cli-shapes.jsonl` 的 create 都带了 `--env-file`，所以 Env 是数组；
   CLI 不带 env-file 时发 `"Env":null`（不是省略、不是 `[]`）。校验器已接受 null，
   validate.test 有专门用例。补抓命令见 e2e-lima.sh 头部注释链路。
2. **`GET /exec/<id>/json`**：CLI 在 hijack exec 结束后查退出码会发这个请求——
   首轮抓包只录到 start 为止（录制器连接处理不完整），漏了它。代理对它放行
   本代理登记的 execId（TTL 内），未登记一律 403。
3. **stdin EOF 半关闭**：`docker exec -i` 的 stdin 关闭是 TCP 半关闭（FIN），
   代理必须传播（`socket end → daemon.end()`），否则容器内 `readFileSync(0)`
   永远收不到 EOF——首轮实现在这里把 token 注入挂死。这不是抓包形状问题，
   是传输层语义，夹具无法表达；只有真实 hijack 端到端能暴露。
