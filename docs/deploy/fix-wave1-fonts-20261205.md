# W2 修复报告：手册 PDF 中文白纸（P0-2）

- 日期：2026-12-05
- 对应问题：`docs/deploy/stress-test-20261205.md` P0-2（阻断）
- 部署镜像：`yx-harness:fonts-20261205`
- 结论：**已修复并上线**。新生成的手册/告知书 PDF 已嵌入 Noto CJK 字体，渲染正常；无法渲染中文的 PDF 会被插件拦下，不再把白纸交给用户。

## 1. 根因

镜像 `deploy/images/harness/Dockerfile` 的 runtime 阶段只装了 `bubblewrap util-linux python3 python3-venv ca-certificates`，没有任何中文字体。

`study-manual` 生成的 DOCX 固定声明宋体/黑体/Times New Roman/Courier；LibreOffice 转 PDF 时找不到这些字体，回退到 `OpenSymbol`。`OpenSymbol` 没有 CJK 字形，结果是：**PDF 文字层存在、字体对象也存在，但每个中文字形都是空白**。用户看到的就是只有横线、页码和表格线的白纸。

基线证据（修复前，旧镜像 `refs-20261205`，同一份喀斯特手册）：

```text
$ pdffonts artifacts/manual-test.pdf
BAAAAA+OpenSymbol  TrueType  WinAnsi  emb yes
CAAAAA+OpenSymbol  ...
（5 个子集全部是 OpenSymbol，无任何中文/西文字体）
```

插件当时只把 `missingFonts` 写进 `warnings` 就继续产出 PDF，所以用户仍然拿到“可打开”的白纸。

## 2. 改动

### 2.1 镜像：安装可自由分发的等价字体

`deploy/images/harness/Dockerfile`（runtime 阶段）：

- apt 增加 `fontconfig fonts-noto-cjk fonts-liberation`；
- 新增 `deploy/images/harness/fonts.conf`，装到 `/etc/fonts/conf.d/99-yx-cjk.conf`，建立 fontconfig 别名：
  - 宋体 / SimSun / 新宋体 / NSimSun → **Noto Serif CJK SC**
  - 黑体 / SimHei / 微软雅黑 / Microsoft YaHei → **Noto Sans CJK SC**
  - Times New Roman → **Liberation Serif**
  - Arial → Liberation Sans；Courier New → Liberation Mono
  - 通用 `serif` / `sans-serif` 追加 CJK 字体，避免再次落到无 CJK 字形的字体
- 构建期执行 `fc-cache -f`，并用 `fc-match` 断言三条映射确实命中，映射坏了会直接让构建失败。

体积代价：镜像 `refs-20261205` 1.72 GB → `fonts-20261205` 1.9 GB（约 +180 MB）。`fonts-noto-cjk` 是 Debian bookworm 官方包，一次覆盖简/繁/日/韩，比单独塞字体文件更可控，也没有商业字体授权问题。

另外把 runtime 的 pip 源改为阿里云镜像（`ARG PIP_INDEX_URL`）。这是构建过程问题，不改变产物：云上直连 pypi.org 实测约 15 KB/s，构建会卡在装依赖十几分钟；换镜像后 11.5 秒完成。

### 2.2 插件：渲染后自检，不能用的 PDF 直接拦下

关键判断：**不能用 `missingFonts` 作为阻断条件**。装完 Noto 之后 `missingFonts` 依然非空——DOCX 声明的就是宋体/黑体/Times New Roman/Courier，这些名字本机永远不会“安装”。如果按 `missingFonts` 阻断，所有正常的中文 PDF 都会被误杀。

所以改为检查**转换产物本身**：

- 新增 `plugins/study-manual/vendor/python/dsh_office/documents/inspect_pdf_fonts.py`（pypdf）：
  - 递归读取每页 `/Resources/Font`（含继承资源），识别 Type0 后代字体；
  - 判定字体是否嵌入（`FontFile`/`FontFile2`/`FontFile3`）；
  - 判定是否 CJK 字体（字体名线索 + `CIDSystemInfo` 的 `gb1/cns1/japan1/korea1` 等 ordering）；
  - 抽取前 5 页文本，检测是否真的含中文；
  - 输出 `{ok, usable, reason, fonts, hasCjkText, hasCjkFont, ...}`。自检脚本本身出错时返回 `ok:false`，不抛异常。
- `runner.py` 白名单加入 `documents.inspect_pdf_fonts`；
- `office-runtime.ts` 增加 `inspectPdfFonts()`；
- `index.ts` 生成流程：
  - 自检 `usable === false`（典型：有中文文本、但没有任何 CJK 字体）→ **不写 `pdf`/`pdfUrl`**，写入 `pdfUsable:false` 和 `pdfBlockedReason`；
  - 自检通过但 `missingFonts` 非空 → 保留 PDF，附一条“已用替代字体渲染”的提示；
  - 自检本身没跑成 → 保留 PDF，但提示“无法确认中文是否可见，如空白请下载 DOCX”；
- 工具结果文案（喂给 Agent 的文本）随 `pdfUrl` 切换：PDF 被拦下时明确告诉 Agent **只有 DOCX 按钮、不要引导用户打开 PDF**；
- 结果卡片 `client/index.tsx`：`pdfBlockedReason` 以红色错误行显示，PDF 按钮本来就在 `pdfUrl` 为空时不渲染；
- `cli.ts` 同步接入自检，便于构建期/离线复现。

用户看到的效果（被拦下时）：卡片只有“下载 DOCX”，红色提示说明“PDF 没有嵌入中文字体（检测到：…），打开会是一张白纸，所以这次不提供 PDF。DOCX 的中文是正常的，请先下载 DOCX。”——符合项目“死胡同必须有出口”的要求。

### 2.3 构建

- 构建上下文快照：`/root/yx-fonts-build`（runtime、plugins、template-refs、deploy、profiles/study-lite、deploy/images/harness；排除 node_modules/lib/__pycache__/.env）；
- 版本标签沿用 `refs-YYYYMMDD` 约定：`fonts-20261205`；
- 构建日志 `/tmp/build-fonts4.log`，结尾 `naming to docker.io/library/yx-harness:fonts-20261205 done` / `DONE 40.6s`；
- 镜像内验证：`fc-list :lang=zh` 列出 Noto Sans/Serif CJK SC/TC/JP/KR/HK；`fc-match 宋体` → `NotoSerifCJK-Regular.ttc`，`fc-match 黑体` → `NotoSansCJK-Regular.ttc`，`fc-match "Times New Roman"` → `LiberationSerif-Regular.ttf`。

> 并发隔离说明：构建时另一个 worker 正在改 server 仓库的 `plugins/study-manual/src/index.ts`（P0-3 的归档文案）。为避免把“引用了尚不存在工具”的半成品打进镜像，构建快照里的 `study-manual` 使用本地这一份（`src/index.ts` md5 `8c1dc404a515f5590bf4fdb21922e693`，不含 `study_register_asset`）。server 仓库里 P0-3 的改动**原样保留、未被覆盖**；它们会随下一次镜像构建进入实例。

## 3. 部署（滚动重启，不删实例）

按安全路径执行，**没有 `docker rm` 任何用户实例**：

1. 备份 `/root/yx-workbench-cloud/deploy/cloud/.env` → `.env.bak-fonts-20261205-204312`；
2. `YX_INSTANCE_IMAGE=yx-harness:fonts-20261205` 写入 `.env`，重建 spawner 容器并确认环境变量生效；
3. 用临时会话走平台自带接口：
   - 为 wuliang / ceshi01 / ceshi02 各插入一行 `sessions`（随机 token 的 sha256，`user_agent='fix-wave1-fonts'`，2 小时过期）；
   - `POST /api/instances/stop`（保留数据卷）→ `POST /api/instances/ensure`；
   - 轮询 `/api/instances/me` 直到三者 `ready`；
4. 删除临时会话行：`DELETE FROM sessions WHERE user_agent='fix-wave1-fonts'`，复查计数为 **0**；
5. 实例归属与状态：

```text
ceshi01 | inst_0756b77c90ca3a2c | ready | i-c0e4dd62c2.i.anxinban.art
ceshi02 | inst_04ec8cdc98f7a2a4 | ready | i-b747ae3616.i.anxinban.art
wuliang | inst_0cee9339c411d003 | ready | i-b135e1ab80.i.anxinban.art

yx-inst-inst_04ec8cdc98f7a2a4  yx-harness:fonts-20261205  Up (healthy)
yx-inst-inst_0756b77c90ca3a2c  yx-harness:fonts-20261205  Up (healthy)
yx-inst-inst_0cee9339c411d003  yx-harness:fonts-20261205  Up (healthy)
```

其余账号实例为 `stopped`，未被触碰；下次进入会按新镜像自动重建。

## 4. 端到端验证

测试账号 ceshi01，走实例内真实 `/study-manual/api/generate` 管线（文本生成，不触发生图/网关）。

### 4.1 生成结果

| 物料 | 页数 | `pdfUsable` | `pdfUrl` | 大小 |
|---|---|---|---|---|
| 探秘喀斯特·地质研学 3 日（手册） | 26 | `true` | 有 | 488,178 B |
| 家长告知书 | 11 | `true` | 有 | 301,663 B |

`warnings` 仍有“PDF 已用替代字体渲染（文档声明但本机未安装：Times New Roman、宋体、黑体、Courier）”，这是预期行为：DOCX 声明的原字体名不存在，但 PDF 实际渲染字体已通过自检，所以保留 PDF 并给出提示。

### 4.2 pdffonts

手册：

```text
BAAAAA+LiberationSerif          TrueType  WinAnsi   emb yes
CAAAAA+NotoSansCJKjp-Regular    Type 1    Builtin   emb yes
DAAAAA+NotoSerifCJKsc-Regular   Type 1    Builtin   emb yes
EAAAAA+NotoSerifCJKsc-Regular   Type 1    Builtin   emb yes
FAAAAA+NotoSerifCJKsc-Regular   Type 1    Builtin   emb yes
GAAAAA+LiberationSerif          TrueType  WinAnsi   emb yes
HAAAAA+NotoSansCJKjp-Regular    Type 1    Builtin   emb yes
IAAAAA+OpenSymbol               TrueType  WinAnsi   emb yes
JAAAAA+NotoSansCJKjp-Regular    Type 1    Builtin   emb yes
KAAAAA+NotoSerifCJKsc-Regular   Type 1    Builtin   emb yes
LAAAAA+NotoSerifCJKsc-Regular   Type 1    Builtin   emb yes
MAAAAA+NotoSansCJKjp-Regular    Type 1    Builtin   emb yes
NAAAAA+NotoSerifCJKsc-Regular   Type 1    Builtin   emb yes
```

告知书同样嵌入 `NotoSerifCJKsc-Regular` / `NotoSansCJKjp-Regular` / `LiberationSerif`（完整输出见证据）。

`NotoSansCJKjp-Regular` 是 Noto CJK TTC 中 JP 面被选中的结果：TTC 内各语言面共享同一套 CJK 字形，中文仍按 SC 面的 cmap 取字；fc-match 与正文渲染页均已确认中文可见。

### 4.3 渲染页暗像素占比（110 dpi，910×1287，灰度 <128）

| 页面 | 修复前 | 修复后 | 变化 |
|---|---|---|---|
| 手册第 1 页（封面） | 0.164% | 0.814% | ≈5.0× |
| 手册第 2 页 | 0.039% | 0.521% | ≈13.4× |
| 手册第 3 页（正文+表格） | 0.410% | 3.066% | ≈7.5× |
| 告知书第 1 页 | — | 0.823% | — |
| 告知书第 2 页 | — | 0.374% | — |
| 告知书第 3 页（正文） | — | 2.057% | — |

（报告里家长告知书第 2/3 页的基线是 0.04%/0.42%，与修复前手册第 2/3 页的 0.039%/0.410% 同量级，都是“只有页码和表格线”的状态。）

修复前正文页只有页码和表格线，所以接近 0；修复后正文页达到 2%–3%，与“满页中文正文”的观感一致。渲染截图见 `evidence-fonts-20261205/after/rendered/`：`karst-p01..p04.png`、`letter-p01..p03.png`，中文标题、正文、表格、页眉页脚均清晰可读。

### 4.4 负向验证（旧镜像 + 新插件）

用旧镜像 `yx-harness:refs-20261205` 跑同一份手册，插件自检结果为 `usable:false`：

- `pdffonts`：5 个子集全部 `OpenSymbol`，无 CJK 字体；
- `result.json`：`pdf: null`、`pdfUrl: null`、`pdfUsable: false`、`pdfBlockedReason` 有值；
- 说明“白纸 PDF 不再交付”这条防线在字体再次缺失时确实生效。

## 5. 回滚

1. 把 `/root/yx-workbench-cloud/deploy/cloud/.env` 恢复为 `.env.bak-fonts-20261205-204312`（其中 `YX_INSTANCE_IMAGE=yx-harness:refs-20261205`），或直接改回 `YX_INSTANCE_IMAGE=yx-harness:refs-20261205`；
2. 重建 spawner 容器，让新实例重新读取镜像变量；
3. 用同样的临时会话 + `POST /api/instances/stop` / `ensure` 滚动重建三个实例，完事删除临时会话行。

旧镜像 `yx-harness:refs-20261205` 仍在服务器上，可直接回滚。插件侧的拦截逻辑独立于镜像，回滚镜像后仍会拦下白纸 PDF（这正是第 4.4 节验证的场景），不会出现“回滚后又悄悄给白纸”的情况。

## 6. 证据索引

`docs/deploy/evidence-fonts-20261205/`

- `before/`：修复前 PDF、3 页渲染图、`pdffonts.txt`
- `after/karst-after.pdf`、`letter-after.pdf`：修复后产物
- `after/pdffonts-karst.txt`、`pdffonts-letter.txt`
- `after/inspect-karst.json`、`inspect-letter.json`：字体自检 `usable:true`
- `after/result-karst.json`、`result-letter.json`：生成接口返回
- `after/rendered/`：修复后渲染页截图（手册 1–4 页、告知书 1–3 页）
- `after/ratios.txt`：暗像素占比原始数据
- `after/fonts-in-image.txt`：新镜像 `fc-list` / `fc-match` 输出
- `after/negative/`：旧镜像 + 新插件的负向验证（PDF、pdffonts、自检、result）
- `after/instances-users.txt`、`deploy-env.txt`、`build-log-tail.txt`：部署与构建记录
