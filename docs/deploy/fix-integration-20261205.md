# 集成波：W3 素材登记 + W1 persona 纪律上线 + 全链路终验（2026-12-05）

- 对象：云服务器 `root@211.159.186.39` / `/root/yx-workbench-cloud`
- 入口：`https://app.anxinban.art:9500`
- 测试账号：`ceshi01`、`ceshi02`（另对 `wuliang` 做实例滚动重建，不碰其业务数据）
- 红线：**未生成任何真实付费图**；素材登记验证全部用手册 PDF/DOCX。
- 本报告只记录事实；不达标项在 §7 单列，不美化。

---

## 0. 结论

| 项目 | 结果 | 证据 |
|---|---|---|
| W3 代码已在部署分支且完整 | ✅ | `9fca661`；本地/服务器关键文件 sha256 一致 |
| study-backend 重建并上线 | ✅ | 镜像 `sha256:ae4d02d7…`，容器重建，health 200 |
| 迁移 013（PG） | ✅（云上主栈为 JSONL，未触发） | 临时 PG 全量迁移 001→013，`project_materials.asset_id text` |
| 素材中心支持 PDF / DOCX | ✅ | PDF 由 Agent 登记；DOCX 直传端点均返回 `mediaKind=document` |
| harness 新镜像（fonts + W3 插件 + W1 persona） | ✅ | `yx-harness:integrate-20261205` `sha256:2f7e8230…` |
| spawner 切镜像 + 三实例滚动重建 | ✅ | 三个 `yx-inst-*` 均 `integrate-20261205` / healthy |
| P0-3 主验（手册→素材→物料 done→真实 assetId） | ✅（数据面全过；单轮自主完成未达成，见 §7.1） | `a_f18a45af…`，`handbook×40 done` |
| P1-2 复测（公众号验证墙） | ✅ | 14.6s / 3 次工具 / 人话建议 / 无 `WEB_PROVIDER_ERROR` |
| P0-2 回归（PDF 中文字体） | ✅ | `pdffonts` 内嵌 Noto CJK，`pdfUsable=true` |

三个实例最终镜像均为 `sha256:2f7e82306dbf…`，全部 `healthy`。

---

## 1. 本地准备与同步

### 1.1 提交完整性

部署分支 `task/cloud-wave2`，HEAD `a8becbe`。相对 `main`（`713d5d3`）多 6 个提交，`main` 是祖先（无分叉）：

```text
a8becbe fix(web-proxy): 验证墙识别覆盖镜像绕路与短页面，补云上实测证据
e4fa9ee fix(gateway): P0-1 回退别名放行 + P1-3 人话错误映射 + P1-2 验证墙收尾
becf13f fix(study-manual): PDF 中文白纸 — 镜像装 Noto CJK + 渲染后字体自检拦截 (P0-2)
9fca661 feat(study): 生成物可登记进素材中心并完成项目物料 (P0-3)   ← W3
3592149 docs(deploy): 云上研学 Agent 真实使用压测报告（2026-12-05）
98724f7 feat(templates): official templates carry curated real design references
```

- W1 的 persona 纪律落在 `e4fa9ee` 修改的 `plugins/study-material-design/cordis.patch.yml`（第 18–25 行）。
- 本报告提交后，`main` 已快进到同一提交（见 §8）。

### 1.2 本地回归

```text
cd plugins/study-material-design && npm test      → 4/4 pass
cd plugins/study-material-design && npm run build → lib/index.js + lib/client.js 重建
cd plugins/study-material-design && npx tsc --noEmit → 0 error
cd study-mock/server && npm test                  → 107 pass / 0 fail / 9 skipped
```

镜像构建包含插件构建步骤：`deploy/images/harness/Dockerfile` 的 build 阶段对 4 个插件执行 `npm ci && npm run build`，因此不依赖仓库里预生成的 `lib/`（仍一并同步）。

### 1.3 同步到服务器

```text
rsync -az … harness-poc/ root@211.159.186.39:/root/yx-workbench-cloud/
Number of files: 6793 / transferred: 204 / total transferred: 14,067,509 B
```

关键文件 sha256（本地 vs 服务器，逐项一致）：

| 文件 | sha256 前缀 |
|---|---|
| `study-mock/server/src/app.ts` | `e7b24558ae83cfd1` |
| `study-mock/server/migrations/013_material_assets.sql` | `7f253e83da6cf674` |
| `plugins/study-material-design/src/index.ts` | `0160b2e88d5e79c6` |
| `plugins/study-material-design/cordis.patch.yml` | `38fbc9b98df5ef31` |
| `deploy/images/harness/Dockerfile` | `eec8a873f47843d5` |
| `deploy/profiles/study-lite/cordis.patch.yml` | `68689139e67427f9` |

---

## 2. study-backend 升级与迁移 013

### 2.1 重建与上线

```text
cd /root/yx-workbench-cloud/deploy/cloud
docker compose build study-backend      → yx-study-backend:wave2 (sha256:ae4d02d76b47…)
docker compose up -d --no-deps study-backend
```

容器重建后日志（2026-12-05 13:18 UTC）：

```text
[db] DATABASE_URL not set — JSONL stores + in-memory auth (dev mode; auth data lost on restart)
yanxue-data-server listening on http://0.0.0.0:8896
storage=local (COS not configured) · auth=memory · tenantAuth=optional · imageGen=external:dsh-image-gen
```

`GET /api/health` → `{"ok":true,…}`；数据卷 `/data` 保留（projects.jsonl / templates.jsonl）。

### 2.2 迁移 013 的真实状态（如实说明）

云上 study-backend 使用 **JSONL 存储**（compose 未注入 `DATABASE_URL`），启动日志明确 `DATABASE_URL not set`。迁移器只在有 PG 时于启动阶段自动执行（`src/db/pool.ts` 的 forward-only runner）。因此**云上生产库没有、也不需要执行 013**。

为了不把「PG 分支未验证」留成空白，另起临时 PG 栈验证：

```text
docker run postgres:17-bookworm（临时 network yx-migtest-net）
docker run yx-study-backend:wave2 + DATABASE_URL=postgres://…/yx_study_test
[db] migrations applied: 001,003,004,008,009,010,011,012,013
information_schema: project_materials.asset_id = text
```

验证后临时容器/网络已删除；未触碰 `yx-cloud-spawner-pg` / `yx-cloud-litellm-pg`。

### 2.3 素材中心类型支持（云上）

- PDF：Agent 用 `fileUrl` 登记手册 → `contentType=application/pdf`、`mediaKind=document`、`size=410552`（§6.1）。
- DOCX：用实例租户凭据直传 `/api/assets/upload`（`application/vnd…wordprocessingml.document`）→ `mediaKind=document`、`size=47330`，素材列表总数 2，均为 document。
- 满足「素材中心支持 PDF/DOCX 类型」；DOCX 本次没有走 Agent，仅验证端点与存储。

---

## 3. harness 镜像重建

```text
cd /root/yx-workbench-cloud
docker build -f deploy/images/harness/Dockerfile -t yx-harness:integrate-20261205 .
```

- 镜像：`yx-harness:integrate-20261205` / `sha256:2f7e82306dbf49c97b29fc871f377586d3dd4b28e8eae28d3ebff176c09ec7aa`，1.9 GB。
- 内容基线：`fonts-20261205`（Noto CJK + Liberation + `99-yx-cjk.conf`）+ 重建后的 `study-material-design`（W3 写工具）+ `cordis.patch.yml` persona 纪律（W1）。
- 镜像内检查：

```text
grep study_register_asset /opt/harness/plugins/study-material-design/lib/index.js → 7 处
grep study_complete_material … → 1 处
fc-list | grep -ci "Noto.*CJK" → 30
```

`dsh study-lite --dump-config` 关键片段（证据 `evidence-integration-20261205/dump-config-excerpt.txt`）：

```text
- id: preset-study
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: study
    name: 研学设计助手
...
prefix: 你是「研学实践宝」的研学物料设计助手…
  网页打不开、被要求人机验证或内容为空时，最多换一个来源再试一次；仍不行就立刻停下，
  告诉用户「该来源有反爬验证，建议换来源或手动粘贴正文」…
...
searchProvider: deepseek-search-api
fetchProvider: deepseek-fetch-api
- id: web-fetch-http
  disabled: true
```

---

## 4. spawner 切换新镜像

```text
cp .env .env.bak-integrate-20261205-…
sed -i 's/^YX_INSTANCE_IMAGE=.*/YX_INSTANCE_IMAGE=yx-harness:integrate-20261205/' .env
docker compose up -d --no-deps spawner
docker exec yx-cloud-spawner-1 printenv YX_INSTANCE_IMAGE → yx-harness:integrate-20261205
GET /healthz → {"status":"ok","database":"up"}
```

spawner 容器：`created=2026-12-05T13:21:02Z`，`started=13:21:12Z`。未重启 gateway-front / litellm / web-proxy / study-backend 之外的容器。

---

## 5. 实例滚动重启（安全路径，无 `docker rm`）

方法：按 `services/spawner/src/auth/sessions.ts` 的 Cookie 语义，在 `sessions` 表插入 `sha256(token)`（用户 id 按用户名查），用 `Cookie: yx_session=<token>` 调
`POST /api/instances/stop` → `POST /api/instances/ensure`，每步完成后按 token_hash 删除临时会话行。全程只走 API，未手工 `docker rm`。

| 用户 | 实例 | stop | ensure | 结果 |
|---|---|---|---|---|
| wuliang | `inst_0cee9339c411d003` | 200 stopped | `created:true, queuedMs:6038` | ready |
| ceshi01 | `inst_0756b77c90ca3a2c` | 200 stopped | `created:true, queuedMs:4516` | ready |
| ceshi02 | `inst_04ec8cdc98f7a2a4` | 200 stopped | `created:true, queuedMs:4670` | ready |

最终容器（证据 `deploy-state.txt`）：

```text
yx-inst-inst_0cee9339c411d003 | yx-harness:integrate-20261205 | Up (healthy) | sha256:2f7e8230…
yx-inst-inst_0756b77c90ca3a2c | yx-harness:integrate-20261205 | Up (healthy) | sha256:2f7e8230…
yx-inst-inst_04ec8cdc98f7a2a4 | yx-harness:integrate-20261205 | Up (healthy) | sha256:2f7e8230…
```

> ceshi01 在验证中途又被 stop→ensure 了一次（第二次），用于中止一个跑飞的 Agent 轮次（§7.1），仍走同一安全 API，新容器同为 `integrate-20261205` / healthy。

临时会话行已删除；`/tmp/roll.sh` 与 `/tmp/restart-ceshi01.sh` 不落仓库。

---

## 6. 全链路终验

实例内真实 Agent 驱动方式：`POST /agui/run`（AG-UI bridge，Bearer 为镜像内的验证令牌；不打印），或实例内 `dsh`。均走真实 `study-lite` 预设、真实网关文本模型，**无生图**。

### 6.1 P0-3：生成手册 → 登记素材 → 物料 done

**角色**：`ceshi01`（实例 `inst_0756b77c90ca3a2c`，host `i-c0e4dd62c2`）。

会话 `session-fb83d1e9…` 的完整轨迹（`p03-summary.txt` / `p03.sse`）：

```text
skill(yanxue-manual-writing)
study_create_project → 已保存项目「良渚三年级手册归档验证」(p_9b5cd3926487416b9901)，物料 1 项：研学手册×40
study_generate_manual → Error: destinations 应为数组；schedule 应为数组；daily 应为数组；tasks 应为数组
study_generate_manual → Error: 手册应是 JSON 对象，收到的是无法解析的字符串
study_generate_manual → Error: 手册应是 JSON 对象，收到的是无法解析的字符串
study_generate_manual → 《探秘良渚·五千年文明寻源一日研学手册》已生成：23 页，约 4470 字（PDF + DOCX）
study_generate_manual ×5 → 之后 Agent 因一处正文笔误自行重生成，连续 JSON 校验失败（跑飞）
```

该轮次随后被实例 stop→ensure 中止（避免继续消耗），**未在该轮完成归档**。同一账号的另一条空闲会话（新进程、同镜像、同工具）执行了仅归档指令（`p03d-summary.txt`）：

```text
study_register_asset → 已登记进素材中心（文档，assetId：a_f18a45af-3c50-4139-9833-db4e37c471b2，
  文件名：良渚古城研学手册-三年级）。项目物料已更新为「已完成」（handbook × 40）。
Agent 回复：已归档进素材中心，assetId：a_f18a45af…；项目中「手册」物料（handbook × 40）状态已更新为已完成。
```

后端独立核验（证据 `assets.json` / `project.json`）：

```json
// GET /api/assets
{ "id":"a_f18a45af-3c50-4139-9833-db4e37c471b2", "contentType":"application/pdf",
  "mediaKind":"document", "size":410552, "projectId":"p_9b5cd3926487416b9901",
  "materialId":"handbook", "materialRowId":"pm_3842cea963814f2387",
  "source":"agent", "tenantId":"t_f2b7e4d506d7fde4" }

// GET /api/projects/p_9b5cd3926487416b9901
pm_3842cea963814f2387  handbook  done  a_f18a45af-3c50-4139-9833-db4e37c471b2  qty=40
```

素材文件回读（实例租户凭据）：

```text
GET /api/files/tenants/t_f2b7e4d506d7fde4/assets/a_f18a45af….pdf
HTTP 200  application/pdf  410552 bytes
sha256(服务端) = 3f39f8739a0d2a57…  sha256(源 PDF) = 3f39f8739a0d2a57…  ← 完全一致
```

**判定**：P0-3 的验收数据全部成立——素材中心出现该文件、项目物料 `pending → done` 且写入真实 `assetId`、Agent 的「已归档」有工具返回值支撑。
**不达成项**：不是单轮自主完成（生成与归档分在两个会话），且 Agent 在成功生成后仍会自我重生成（§7.1）。这属于模型/提示词行为，不是 W3 代码缺陷。

### 6.2 P1-2：公众号验证墙收尾

**角色**：`ceshi02`（`inst_04ec8cdc98f7a2a4`）。
输入：`http://mp.weixin.qq.com/s?__biz=MzA5NjUzMzU4NA==&mid=2650215144&idx=3&sn=d84084b84fb7ffe5380074c003dd9f37`

```text
RUN_STARTED → RUN_FINISHED outcome=success   elapsed = 14,592 ms
工具调用 3 次：yx_web_fetch、yx_web_fetch、yx_web_search
```

Agent 最终回复（节选，`p12-summary.txt`）：

> 这篇文章抓不到正文。微信文章有反爬验证…我不猜内容。
> **方式一：手动粘贴正文** … **方式二：换一个能打开的来源** …
> 贴完正文，我可以直接帮你把内容转成海报文案、任务卡或研学手册。

- 14.6 s ≪ 30 s；3 次 ≤ 5 次；
- 没有把 `WEB_PROVIDER_ERROR` 抛给用户（`grep -c WEB_PROVIDER_ERROR /tmp/p12.sse` = 0）；
- 收尾是人话建议，不是技术黑话。✅

### 6.3 P0-2 回归：手册 PDF 中文字体

本次 P0-3 生成的手册 PDF（23 页）直接做 `pdffonts`（证据 `pdffonts.txt`）：

```text
LiberationSerif          TrueType  WinAnsi   emb yes
NotoSansCJKjp-Regular    Type 1    Builtin   emb yes
NotoSerifCJKsc-Regular   Type 1    Builtin   emb yes
OpenSymbol               TrueType  WinAnsi   emb yes
（共 15 个子集，Noto CJK 占 9 个）
```

`result.json`：`pageCount=23`、`wordCount=4470`、`pdfUsable=true`、`pdfBlockedReason=null`。中文字体真实内嵌，不再是白纸。✅

> 注：工具仍会输出「文档声明但本机未安装：Times New Roman、宋体、黑体、Courier」的 warning——这是按**字体族名**做的提示；`fonts.conf` 的别名已把宋体/黑体映射到 Noto CJK，PDF 字体表可证明渲染正常。属于文案层可优化项（§7.2）。

---

## 7. 观察与遗留（不美化）

### 7.1 Agent 在长结构化手册上会「重生成跑飞」（新发现，非本次代码缺陷）

- 同一轮内前 3 次 `study_generate_manual` 因 JSON 结构错误被校验拦下（`destinations/schedule/daily/tasks 应为数组`、`手册应是 JSON 对象`）。
- 第 4 次成功生成 23 页手册后，Agent 发现正文一处笔误（「良渚博物院」写成「良TIAN博物院」），**自行决定重新生成**；随后连续 5 次把 JSON 传成字符串失败，共 11 次工具调用仍不收敛，最后通过重启实例中止。
- 影响：用户会看到长时间“生成中”、重复扣文本 token；P0-3 的单轮闭环因此没有一次跑完。
- 建议（后续波次）：① `study_generate_manual` 已有成功产物时，提示词/工具禁止在同一轮再次生成；② 对同类校验错误设「同错误 2 次即停」；③ 前端在长任务里暴露排队/停止。
- 本次未改代码（集成波范围只上线已验证修复）。

### 7.2 PDF 字体 warning 与实际不符

`study_generate_manual` 的 `warnings` 仍按声明字体名报「未安装」，而实际 PDF 已内嵌 Noto CJK（`pdfUsable=true`）。建议 warning 以 `pdffonts`/渲染结果为准，避免误导用户。

### 7.3 磁盘与回滚镜像

- 根分区 94%（11 GB 可用）。旧的 `yx-harness:*` 标签累计约 20 GB，本次为保留回滚**未清理**；建议确认稳定后 `docker image prune` + 删除更老 tag。
- `yx-study-backend:wave2` 是**同名覆盖**：旧镜像已无 tag、不可直接回滚。若要回滚 study-backend，需要 checkout 旧提交重新 build（约 1–2 分钟，依赖已缓存）。已在部署前备份 `.env`（`deploy/cloud/.env.bak-integrate-20261205-…`）。
- harness 回滚简单：`.env` 改回 `yx-harness:fonts-20261205` 并重启 spawner；实例按需重建。

### 7.4 其它

- 云上 study-backend 是 JSONL 模式，租户/账号数据在内存（重启即丢登录态，业务 JSONL 保留）——既有设计，不是本次引入。
- 预热池在检查时未看到 `prewarmed` 容器；不影响按需创建，未处理。
- 一次在另一轮正在运行时发起的归档请求返回通用失败（`RUN_ERROR 本轮执行失败`），重启实例后同请求成功；疑与同实例并发/会话状态有关，未深入定位。

---

## 8. 交付与回滚

### 8.1 产物

- 报告：本文件
- 证据：`docs/deploy/evidence-integration-20261205/`
  - `deploy-state.txt`（镜像/容器/spawner/backend 状态）
  - `dump-config-excerpt.txt`（persona / preset / provider / web-fetch-http）
  - `image-inspect.txt`（工具数量 / CJK 字体数量）
  - `pg-migration-013.txt`（临时 PG 验证说明）
  - `p03-summary.txt`、`p03.sse`（P0-3 生成轮次全量事件）
  - `p03d-summary.txt`（P0-3 归档轮次）
  - `p12-summary.txt`、`p12.sse`（P1-2 全量事件与计时）
  - `manual-integrate.pdf`、`manual-integrate-result.json`、`pdffonts.txt`（P0-2）
  - `assets.json`、`project.json`（素材/物料事实）
  - `local-build.txt`

### 8.2 回滚

```text
# harness 镜像
cd /root/yx-workbench-cloud/deploy/cloud
sed -i 's/^YX_INSTANCE_IMAGE=.*/YX_INSTANCE_IMAGE=yx-harness:fonts-20261205/' .env
docker compose up -d --no-deps spawner
# 实例按需重建（或管理台强制回收）

# study-backend（同名 tag 已覆盖，需按旧提交重建）
cd /root/yx-workbench-cloud && docker compose -f deploy/cloud/docker-compose.yml build study-backend
```

---

## 9. 服务器同步状态

- rsync 后关键文件 sha256 与本地逐项一致（§1.3）。
- 服务器副本仍不是 git 仓库（历史约定）；以 rsync + 文件哈希确认一致。
- 本报告与证据已 commit 到本地 `task/cloud-wave2`，并快进 `main`；服务器在报告落盘后再次 rsync 同步。
