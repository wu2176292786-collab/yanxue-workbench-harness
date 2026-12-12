# ppt-visual-spike

技术验证（Technical Spike）：**HTML 设计稿 → Playwright 测量 → 艺术背景层 → pptxgenjs 原生叠加 → 手术式编辑**。

结论与数据见 [`findings.md`](./findings.md)，现状审查见 [`audit.md`](./audit.md)。

## 恢复基准文件

从仓库根目录运行 `python3 scripts/restore-experiments.py`。脚本从提交
`7646e45c18918a0a67aee02b84e28da64fb43a74` 提取 5 个字体、144 个实验输出
（含原始背景、测量结果和手术式编辑样例）及根目录下的 Deck Studio 样例。
脚本逐文件核对 [SHA-256 清单](../baseline.sha256)，跳过相同文件，遇到改动则停止。
可用 `--dest` 指定空目录来对照现有工作。恢复过程无需调用生图服务。

浅克隆需先取得该提交，或使用 `--source` 指向离线快照的解包目录。
在完整仓库可重新生成离线快照。

```sh
git archive --format=tar.gz -o experiments-7646e45.tar.gz 7646e45c18918a0a67aee02b84e28da64fb43a74 -- \
  experiments/ppt-visual-spike/fonts experiments/ppt-visual-spike/output deck-studio \
  runtime-a2 deploy/gateway/Dockerfile.spike deploy/gateway/docker-compose.spike.yml \
  deploy/gateway/litellm-config.spike.yaml deploy/gateway/verify-spike04.sh
```

## 目录

```text
experiments/ppt-visual-spike/
├── README.md              本文件
├── audit.md               第一阶段：现有项目审查报告
├── findings.md            实验报告 + Go/No-Go 决策
├── slide.html             实验页面（真实研学手册内容，1920×1080 逻辑画布）
├── render.mjs             实验 A：Playwright 截图 + 布局测量 + 安全区蒙版
├── generate-image.mjs     实验 B：生图模型构图服从度（本次因凭据阻塞未产出）
├── compose-background.mjs 方案 B 回退：局部艺术素材 → 受控背景合成
├── score-background.mjs   背景自动评分器（对比度/杂乱度/边缘密度/构图相似度）
├── export-pptx.mjs        实验 C：layout.json → 原生 PPTX
├── verify.mjs             实验 D：XML 几何核对 + LibreOffice 渲染 + PDF 词盒比对
├── compare-render.mjs     实验 D：设计稿 vs 渲染图的逐元素「墨迹」比对
├── verify-abnormal.mjs    实验 D：故意制造溢出/重叠，检验验证链是否报警
├── build-surgical.mjs     把同事仓库的确定性手术内核打成可 import 的包（LLM 层用桩替换）
├── surgical-verify.mjs    第三阶段：7 项手术式编辑验证
├── make-alt-art.mjs       造替代艺术素材 + 脏背景对照样本
├── tools/                 渲染容器 Dockerfile + 生产字体映射 fonts.conf
├── surgical-src/          手术内核副本（未改造）+ 桩文件
├── deck/                  多页/多套 deck 复测（deck-a 6 页 + deck-b 5 页）
└── output/                全部实验产物
```

## 关键产物（与任务书交付物对照）

| 任务书要求 | 本次产物 | 说明 |
|---|---|---|
| `preview.png` | `output/preview.png` | 完整设计稿 |
| `visual-guide.png` | `output/visual-guide.png` | 去文字/去原生内容的生图参考图（布局零漂移） |
| `layout.json` | `output/layout.json` | 元素坐标/尺寸/样式/行盒/表格结构 |
| `safe-zone-mask.png` | `output/safe-zone-mask.png` | 文字安全区蒙版（白=必须保持干净） |
| `ai-background.png` | `output/ai-background.png` | **不是生图结果**（生图因凭据 401 阻塞），是「局部素材 + 受控合成」回退路径的产物 |
| `final.pptx` | `output/final.pptx` | 真实可编辑 PPTX（原生文字/表格/装饰条 + 独立背景图片对象） |
| `final-render.png` | `output/final-render.png` | LibreOffice 渲染的真实 PPTX |
| `findings.md` | `findings.md` | 实验报告 + Go/No-Go |

其余：`ink-compare-*.json`（墨迹比对）、`verify-*.json`（几何/内容/换行/溢出）、`surgical-report.json`（7 项手术式编辑）、`verify-abnormal.json`（异常样本自检）、`score-*.json`（背景评分）、`image-runs.json`（生图调用记录，含 401 失败证据）。

## 运行

前置：Node 24、Docker（用于 LibreOffice 渲染）、本机 Google Chrome（Playwright 用 `channel: chrome`）。

```bash
npm install

# 渲染容器（镜像内字体映射对齐生产 harness 镜像）
docker build -f tools/render.Dockerfile -t ppt-spike-render tools

node render.mjs                 # → preview.png / visual-guide.png / layout.json / safe-zone-mask.png
node export-pptx.mjs --bg output/visual-guide.png
node verify.mjs --tag final
node compare-render.mjs --tag final
node verify-abnormal.mjs

node build-surgical.mjs && node surgical-verify.mjs
```

## 多页 / 多套 deck 复测（deck-a、deck-b）

同一份真实手册数据 `plugins/study-manual/examples/karst-geology-3d.json`，两套版式、共 11 页。

deck-a（封面 / 目录 / 简介 / 日程 / 任务卡 / 评价，6 页）：

```bash
node deck/build-deck.mjs && node deck/render-deck.mjs && node deck/export-deck.mjs && node deck/verify-deck.mjs
node deck/ink-compare.mjs
```

deck-b（安全须知 / 走散与应急 / 行前准备 / 每日详解 / 附录空白表，5 页）：

```bash
export SPIKE_DECK_DIR=output/deck-b
node deck/build-deck-b.mjs && node deck/render-deck.mjs && node deck/export-deck.mjs && node deck/verify-deck.mjs
node deck/ink-compare.mjs
```

脚本职责：

- `deck/deck-kit.mjs`：两套 deck 共用的画布常量、样式、页眉页脚、输出目录解析
- `deck/build-deck.mjs` / `deck/build-deck-b.mjs`：生成 `deck.html`
- `deck/render-deck.mjs`：逐页 Playwright 截图 + 测量（复用 `measure.mjs`）
- `deck/export-deck.mjs`：多页 PPTX，rect→原生形状，带换行风险预检，`--linespacing off` 做对照实验
- `deck/verify-deck.mjs`：逐页 XML 几何 + LibreOffice 渲染 + 词盒归属（面积最小包含框）+ 换行/溢出/孤儿词
- `deck/ink-compare.mjs`：设计稿 vs 渲染图的同口径「墨迹框」位置偏差（纯 CJK / 混排分开统计）
- `deck/char-width-probe.mjs`：逐字宽度探针，定位哪类字符在真实 PPTX 里变宽

## 常用变体

```bash
# 同字体对照：浏览器用容器里那份静态 Noto Sans CJK SC 测量
node render.mjs --tag notocjk --font noto-cjk
node export-pptx.mjs --layout output/layout-notocjk.json \
  --bg output/visual-guide-notocjk.png --out output/final-notocjk.pptx \
  --font "Noto Sans CJK SC"
node verify.mjs --pptx output/final-notocjk.pptx --layout output/layout-notocjk.json --tag notocjk
node compare-render.mjs --render output/render-notocjk/notocjk-1.png \
  --preview output/preview-notocjk.png --bg output/visual-guide-notocjk.png \
  --layout output/layout-notocjk.json --tag notocjk

# 背景评分器自检
node score-background.mjs --bg output/visual-guide.png          # 底稿：应全通过
node score-background.mjs --bg output/ai-background-candidate.png
node score-background.mjs --bg output/bg-dirty.png             # 脏背景：应大量报警
```

## 生图实验（当前阻塞）

`generate-image.mjs` 复用项目现有 provider（`主体/server/config.local.json` 的 `openaiCompat`）。
本次实测该密钥返回 `401 INVALID_API_KEY`，脚本会在 `output/image-runs.json` 留下失败记录后退出。
恢复密钥后直接跑：

```bash
node generate-image.mjs probe
node generate-image.mjs run --scheme A --n 5     # 无文字草稿 + 统一风格提示词
node generate-image.mjs run --scheme B --n 5     # 无文字草稿 + 安全区蒙版
node score-background.mjs --bg output/ai-A-01.png   # 逐张客观打分
```

护栏：全局最多 10 次调用（对齐生产网关 10 张/自然日），每次最多 1 次重试，鉴权/额度类错误立即停止。
