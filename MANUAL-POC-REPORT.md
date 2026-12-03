# P1 study-manual 薄层插件：研学手册 DOCX/PDF 管线 POC

> 日期：2026-12-02
> 宿主：`@deepseek-ai/dsh@0.2.3-alpha.3`（Node 24.22.3，darwin-arm64），study profile，端口 3180
> 后端：mock 研学服务 8896（未改动）
> 成本：**零 LLM 调用、零生图调用**；全流程本地 Python + LibreOffice
> 结论：**打通**。结构化手册 JSON → 真 DOCX（python-docx）→ 22 页 PDF（宿主 LibreOffice Kit），中文全部嵌入 PingFang SC，无豆腐块；工具已注册进 Agent 工具表，产物可经 `/study-manual/files` 预览下载。

---

## 1. 管线

```
Agent（先加载 yanxue-manual-writing 技能）
  │  按十章骨架写出手册 JSON
  ▼
study_generate_manual(manual, filename)
  │
  ├─ src/manual-schema.ts     类型归一化 + 章节校验（缺章降级，错误汇总）
  ├─ src/render-spec.ts       手册 JSON → Office spec
  │                            title / heading / paragraph / list / table /
  │                            image / page_break；A4、2.2/2.0cm 页边距、页码
  ├─ vendored python-docx     vendor/python/runner.py documents.create_document
  │                            （-I -B -X utf8，项目根目录沙箱，JSON report）
  ├─ documents.validate_document   OOXML 结构校验（ZIP/parts/XML/关系）
  ├─ 宿主 LibreOffice Kit     node <runtime>/…/libreoffice-kit/lib/cli.js convert
  │                            DOCX → PDF（native backend，22 页）
  └─ 落盘 + result.json       manual-demo/<id>/manual.docx、manual.pdf、manual.json
     /study-manual/files/…    同源鉴权下载/预览（inline PDF、DOCX）
```

与 Knowledge Studio 的关系：**只借零件，不装整包**。没有 Studio 的 884KB 前端、20MB LadybugDB、Remotion/Chromium 链；Office 部分只取 artifact-services 的 DOCX 引擎、校验和宿主已带的 LibreOffice Kit。

---

## 2. 产物与证据

| 产物 | 路径 |
| --- | --- |
| 示例手册 DOCX | `manual-demo/karst-3d/探秘喀斯特·地质研学 3 日.docx`（50,463 B，275 段，11 表） |
| 示例手册 PDF | `manual-demo/karst-3d/探秘喀斯特·地质研学 3 日.pdf`（22 页，A4 595.3×841.9pt，557 KB） |
| 逐页 PNG | `manual-demo/karst-3d/pages/page-0001…0022.png` |
| 截图证据 | `shots/study-manual/`：封面、目录、简介、日程、每日、任务卡、安全、行前、评价、附录 + `contact-sheet.png` |
| 文本抽取 | `manual-demo/karst-3d/evidence/pdf-text.txt` |
| 字体证据 | `manual-demo/karst-3d/evidence/pdf-fonts.txt`、`pdf-info.txt` |
| DOCX 结构 | `evidence/docx-inspect.json`、`evidence/docx-validate.json` |
| 宿主证据 | `evidence/host-health.json`、`evidence/host-generate-response.json`、`evidence/boot-config.txt` |
| 客户端 bundle | `evidence/client-bundle.txt`（boot 预加载 bundle 含 `dsh-study-manual` 与工具卡片代码） |
| 示例输入 | `plugins/study-manual/examples/karst-geology-3d.json`（6,189 汉字，10 章齐全） |

生成命令（不经宿主，便于复现）：

```sh
cd harness-poc/plugins/study-manual
node lib/cli.js examples/karst-geology-3d.json \
  --out ../../manual-demo/karst-3d \
  --python ../../.tools/office-venv/bin/python \
  --host-runtime ../../runtime --render
```

宿主内验证（cookie 由 `/?token=…` 换取）：

```sh
curl -b cookies http://127.0.0.1:3180/study-manual/api/health
curl -b cookies -H 'content-type: application/json' \
     --data-binary @body.json http://127.0.0.1:3180/study-manual/api/generate
curl -b cookies -o out.pdf http://127.0.0.1:3180/study-manual/files/<id>/<name>.pdf
```

---

## 3. 验收核对

| 验收点 | 结果 | 证据 |
| --- | --- | --- |
| dsh study 启动无 slot/error | 通过，stdout 仅一行 `dsh web:` | `/tmp/dsh-study.log` |
| boot graph / dump-config 含 study-manual | 通过 | `evidence/boot-config.txt` |
| 工具出现在 Agent 工具表 | 通过，`tools.get('study_generate_manual')` 返回定义；技能 `yanxue-manual-writing` 同时可列出 | `evidence/host-health.json` `toolRegistered:true` / `skillRegistered:true` |
| 十章齐全 | 通过：cover/intro/destinations/schedule/daily/tasks/safety/packing/evaluation/appendix | `pdf-text.txt` 章节行 + 截图 |
| 中文无豆腐块 | 通过：PDF 嵌入 PingFangSC-Regular/Semibold，`pdftotext` 0 个替换字符 | `pdf-fonts.txt`、`missingFonts: []` |
| 表格是真表格 | 通过：DOCX 11 张 table；PDF 日程/目标/量表/联系人等按列对齐 | `docx-inspect.json`、`page-07-schedule.png` |
| 分页正常 | 通过：封面、目录、每章独立起页，共 22 页，页脚页码 1–22；页面尺寸 A4（595.3×841.9pt） | `pdf-info.txt`、逐页 PNG |
| 章节可空降级 | 通过：仅 `{meta.title,daily}` 也生成 3 页 PDF | `/tmp/manual-minimal`（测试用） |
| 非法输入报错 | 通过：缺 title / 日程缺字段 → 400 风格错误并列出 issues | 校验测试输出 |

---

## 4. Schema 决策

依据 `YANXUE-HANDBOOK-REFS.md` 的十章骨架，字段命名与行业样本对齐（世纪明德 / 云展网 / 浙江课程指南）。

```ts
Manual {
  meta          { title*, subtitle, organization, dateRange, location, audience, headcount, theme, version }
  cover         { title, subtitle, organization, dateRange, location, slogan, image }
  intro         { background, significance, objectives{knowledge[],process[],attitude[]}, overview[], policyBasis }
  destinations  [{ name*, summary, highlights[], education[], safety }]
  schedule      [{ day*, date, theme, rows[{ time*, content*, place, lead, note }] }]
  daily         [{ day*, date, theme, goal, segments[{time*,title,content*,place,lead}], taskIds[], evening{...} }]
  tasks         [{ id*, title*, type, question, steps[], deliverable, rubric[{level*,criteria*}], note }]
  safety        { principles[], rules[], lost[], emergency{contacts[{role*,name,phone}],procedure[]}, weather, note }
  packing       { required[], optional[], forbidden[], note }
  evaluation    { selfCheck[{item*,levels[]}], reflection{questions[],linesPerQuestion}, groupReport{...}, summary }
  appendix      { notes[], disclaimers[], contact }
}
```

关键决策：

1. **只有 `meta.title` 是硬要求**，其余章节/字段全可选。缺章不渲染，不算失败；日程行、任务卡、评价项这类「数组元素」缺关键字段时跳过该元素并记一条 issue，不整单失败。
2. **数组容错**：单个字符串自动包成数组；数字自动转字符串（如 `headcount: 120`）。未知字段忽略而不报错，避免模型多写一个字段就整份失败。
3. **错误汇总**：一次返回最多 8 条可读问题（路径 + 原因），例如 `schedule[0].rows[0] time 与 content 不能为空`，便于 Agent 自修。
4. **不做业务事实校验**：电话、人数、日期未知时约定写「待填 / 待确认」，由写作规范约束，插件只保证结构与排版，不编造事实。
5. **`meta` 与 `cover` 分离**：封面可有自己的短标题/口号，文件属性用 `meta`，避免为了封面好看污染文档元数据。

---

## 5. 渲染映射决策

| 手册内容 | Office spec | 说明 |
| --- | --- | --- |
| 封面 | `title` + 居中 `paragraph` runs | 主题名、副标题、单位、日期地点、口号；封面后强制分页 |
| 目录 | `heading(1)` + `list` | 只列实际存在的章节，不编页码（LibreOffice 不自动回填静态目录） |
| 三维目标 | `table` 2 列 4 行 | 知识与技能 / 过程与方法 / 情感态度与价值观；一格里多条目标用「；」分隔 |
| 日程总表 | `table` 6 列 | 日期 / 时间 / 课程内容 / 地点 / 负责人 / 备注；固定列宽 |
| 每日详解 | `heading(2)` + 表格 + 晚间小节 | 表格 5 列；若模型没写晚间环节，自动补「辅导员指导完成研学手册」合规段落 |
| 任务卡 | `heading(2)` + 加粗标签 + 有序列表 + 量表 | 每张卡独立工作页，末尾留「小组记录 / 记录人」横线 |
| 安全 | 列表 + 联系人 `table` | 紧急联系三列；走散流程有序列表 |
| 行前清单 | 独立段落 `□ / ×` | 不用项目符号，避免「• □ 物品」双标记 |
| 评价 | 自评 `table` + 感悟工作页 + 结题页 | 每个开放问题自动留 4 行手写横线（可配 `linesPerQuestion`） |
| 页眉页脚 | `page_numbers: true` | 页脚居中页码，封面也计数（1–22） |

三处对 vendored 引擎的**小补丁**（均在 `vendor/python` 内，注释标明 `study-manual patch`）：

1. `create_document.py`：`defaults` 增加 `heading_color`（默认深绿 `1F3A2E`），并把 Normal 行距设为 1.35、段后 4pt——否则 Word 默认主题蓝和紧凑行距不适合学生手册。
2. `shared.py` 表格：声明 `column_widths_cm` 时关闭 autofit 并写入 `w:tblLayout=fixed`，否则 Word 会忽略列宽，中文表格被挤成一列窄条（修复前 25 页且目标表跨页）。
3. `shared.py` 有序列表：改为手动编号段落。Word 的 `List Number` 样式共用同一 numbering 实例，会出现任务卡步骤从 17 开始连续编号；手动编号每张卡从 1 重启，Word/LibreOffice/PDF 表现一致。
4. `create_document.py` 页面：python-docx 默认模板是 US Letter，改为显式写入 A4（21×29.7cm，横向时 29.7×21cm），避免中文手册按 Letter 打印。

---

## 6. 中文字体验证

- 正文字体：`defaults.east_asia_font = "PingFang SC"`，对 Normal / Title / Heading 1–3 同时写入 `w:rFonts/@w:eastAsia`；拉丁字符用 Aptos。
- LibreOffice 转换结果：`missingFonts: []`，PDF 内嵌 `PingFangSC-Regular`、`PingFangSC-Semibold`（`pdffonts` 显示 emb=yes）。
- `pdftotext -layout` 抽取 0 个 `�`；章节标题、表格单元格、任务卡正文均正常还原。
- 字体名可配置：`config.fontFamily` / CLI `--font`。Linux 部署应改为 `Noto Sans CJK SC`，Windows 改为 `微软雅黑`；未安装时 LibreOffice 会回退，`missingFonts` 会出现在工具结果的 `warnings` 里。

---

## 7. Office 零件裁剪清单

来源：`@eduwork/dsh-artifact-services@0.3.4`（`/tmp/eval-edu/as/package`）。

**保留（vendor 到 `plugins/study-manual/vendor/python`，64 KB）**

- `runner.py`（只允许 `documents` 三个命令）
- `dsh_office/__init__.py`
- `dsh_office/documents/shared.py`、`create_document.py`、`validate_document.py`、`inspect_document.py`
- `requirements.txt`（裁剪为 python-docx + Pillow 两个实际使用项）

**JS 侧保留的语义（重写为 `src/office-runtime.ts`，未直接复制 office.js）**

- `structuredSpec`：必须是对象、非双重 JSON 编码、≤1MB；
- `runOffice` 调用约定：`python -I -B -X utf8 runner.py documents.<cmd> --project-root …`、项目根目录沙箱、JSON report、stderr 截断；
- `DSH_OFFICE_PYTHON` 环境变量优先级；
- 输出不得覆盖源文件、write 操作要求新路径。

**剔除**

| 剔除项 | 原因 |
| --- | --- |
| spreadsheets / presentations / pdfs 的 Python 模块与契约 | 手册只需要 DOCX |
| speech / transcription / media / video-runner / Remotion / mediabunny | 与手册无关，且是 227MB 整包的主要体积 |
| images / image-tools | 生图走现有 `study_generate_designs`，手册不重复造入口 |
| office-preview / office-preview-client | 预览直接用浏览器打开 PDF |
| `official-office.js` 的 provider facade | 只保留 `convertOfficeFile` 的等价能力，直接调用宿主 kit CLI，避免 provider 注册与 skill 改写 |
| LadybugDB / Studio UI / pdfjs | 不需索引与 Studio 面板 |

**Python 运行时**

- 宿主 python 的依赖分散在 Homebrew site-packages 与 user site（`python-docx` 在一处、`lxml` 在另一处），而引擎用 `-I` 隔离解释器，会读不到 user site。
- 因此新建专用 venv：`harness-poc/.tools/office-venv`（52MB），安装 `python-docx==1.2.0`、`Pillow==12.2.0`，配置 `pythonPath` 指向其绝对路径。这样不污染系统 Python，也不依赖 `DSH_OFFICE_PYTHON` 的用户环境。
- 若换机器：`python3 -m venv .tools/office-venv && .tools/office-venv/bin/pip install -r plugins/study-manual/vendor/python/requirements.txt`。

**PDF**

- 复用宿主 runtime 已安装的 `@deepseek-ai/libreoffice-kit-darwin-arm64`（156MB），不额外下载、不搜索系统 PATH。
- 找不到 kit 时 `convertToPdf` 返回降级原因：工具仍产出 DOCX，结果里 `pdfUrl=null`、`warnings` 说明原因；不会让整次生成失败。

---

## 8. Agent 接入

- 工具：`study_generate_manual({ manual, filename? })`，参数 `manual` 为完整 JSON（`type:'json'`），结构由技能承担，避免把 10 章嵌套 schema 塞进每轮工具表。
- 技能：`yanxue-manual-writing`，内容即 `references/yanxue-manual-guide.md`（137 行）：十章骨架表、三维目标写法、日程负责人列、每晚手册环节、任务卡四要素、合规声明、JSON 示例、交付前检查。插件 `apply` 时 `skills.register`，Agent 在写内容前加载。
- 工具卡片：`lib/client.js` 注册 `tool.call.toolview` key=`study_generate_manual`，结果态显示标题、页数、字数、表格/任务卡/天数、警告，以及「打开 PDF」「下载 DOCX」按钮。首页 HTML 的客户端预加载 bundle 已包含 `dsh-study-manual/client.js`，且 bundle 内可检索到 `study_generate_manual`。
- 路由：`/study-manual/api/health|manuals|generate`，`/study-manual/files/<id>/<file>`（同源鉴权、路径穿越防护、inline PDF）。
- 与现有插件的边界：没有改 `study-material-design`、`study-agui-bridge`，没有动 `主体` 仓库；`/study` 前缀仍归物料插件，手册用独立的 `/study-manual` 前缀。

---

## 9. 安装与运行态

- `dsh plugin --profile study add link:plugins/study-manual` 成功；profile `bundles` 追加 `dsh-study-manual`。
- `--dump-config` 出现 `# == dsh-study-manual` 与完整 config。
- 重启后 3180 与 8896 均在监听；`/study-manual/api/health` 返回 `toolRegistered:true`、`skillRegistered:true`。
- 启动日志只有 `dsh web: http://127.0.0.1:3180/?token=…`，无 slot/error 输出。
- 最终运行态：**3180（dsh study，PID 25668）、8896（mock 后端，PID 41450）**。

---

## 10. 遗留与风险

1. **封面图 / 地图未接**：引擎支持 `image` block，schema 也留了 `cover.image`，但映射层尚未把图片路径复制进产物目录；当前示例为纯文字封面。接物料/生图产出后可直接补。
2. **目录无页码**：LibreOffice 不会回填静态目录页码；要页码需插 TOC 域并在转换时更新（kit 目前不暴露更新域参数）。当前目录只列章节名。
3. **标题用 Word 内置样式**：保留 Heading 1–3 以维持文档结构/书签，颜色由补丁统一为深绿；若要做完全自定义版式，需要按块写 runs，会牺牲结构语义。
4. **字体跨平台**：PingFang SC 仅 macOS；Linux/Windows 需通过 `fontFamily` 切换，否则回退字体可能改变换行与页数。
5. **PDF 覆盖语义**：同一目录重跑会删除旧 PDF 再转换；工具每次生成新时间戳目录，正常路径不冲突。
6. **未绑定业务项目**：手册产物写在 `manual-demo/`，没有写入研学后端项目物料行；后续若要「项目 → 手册」生命周期，需要在 `study-material-design` 的项目模型上挂附件。
7. **工具参数是开放 JSON**：模型写错字段名时只能靠技能与校验错误自修；若真实使用中错误率高，可把 `meta/intro/schedule/tasks` 提升为显式参数 schema。
8. **无 PPTX**：当前只出 DOCX/PDF；同一内容模型可扩 presentation spec，但不在本次范围。
9. **venv 是本机产物**：52MB，不进插件包；换机需按第 7 节重建。

---

## 11. 复现与自检命令

```sh
# 1. Python 运行时
cd harness-poc
python3 -m venv .tools/office-venv
.tools/office-venv/bin/pip install -r plugins/study-manual/vendor/python/requirements.txt

# 2. 构建插件
cd plugins/study-manual
npm install && npm run typecheck && npm run build

# 3. 零宿主生成 + 逐页 PNG
node lib/cli.js examples/karst-geology-3d.json \
  --out ../../manual-demo/karst-3d \
  --python ../../.tools/office-venv/bin/python \
  --host-runtime ../../runtime --render

# 4. 文本/字体/结构自检
pdftotext -layout "../../manual-demo/karst-3d/探秘喀斯特·地质研学 3 日.pdf" - | head -40
pdffonts "../../manual-demo/karst-3d/探秘喀斯特·地质研学 3 日.pdf"
../../.tools/office-venv/bin/python -I -B -X utf8 \
  vendor/python/runner.py documents.validate_document \
  --project-root ../../manual-demo/karst-3d \
  --input "../../manual-demo/karst-3d/探秘喀斯特·地质研学 3 日.docx"

# 5. 安装/重启
cd ../..
DSH_HOME=$PWD/dsh-home PATH=$PWD/.tools/node-v24.22.3-darwin-arm64/bin:$PATH \
  ./runtime/node_modules/.bin/dsh plugin --profile study add link:$PWD/plugins/study-manual
./start-harness.sh   # 或 nohup ./start-harness.sh >/tmp/dsh-study.log 2>&1 &
```

---

## 12. 一句话总结

手册内容用**结构化 JSON** 管，排版用 **artifact-services 的 DOCX 引擎**，PDF 用**宿主已有的 LibreOffice**；只 vendor 了 64KB Python 与约 1,500 行 TS，换来一份 22 页、十章齐全、中文零豆腐块、可下载可二次编辑的研学手册。整包 Knowledge Studio 的 227MB 与 11 个工具没有进入这条链路。
