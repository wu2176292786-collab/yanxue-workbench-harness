# dsh-study-photo-deck

实景照片风格 PPT 生成器：纪实抓拍照 + 渐变压暗 + 原生可编辑文字 + 多版式排版。
与 study-deck-studio 的纯矢量路线互补——本插件面向「放映/汇报」场景，视觉优先。

## 设计纪律（用户明确要求）

1. **不用米色/奶油色等典型 AI 配色**：三套主题色均为深墨系（深空蓝/森野绿/窑火红）+ 高饱和点缀
2. **每页是实景抓拍图 + 渐变效果**：照片走纪实摄影提示词（photojournalism/candid/natural light），渐变衬底由程序生成透明 PNG，文字始终原生可编辑
3. **不做单一底图+文字**：8 种结构化版式（封面/章节/分栏/数据阵/时间线/拼贴/规则格/尾页），每页都是 照片+渐变+文字+卡片/装饰条 的复合层
4. **文案不过度 AI 化**：内置违禁词表（赋能/之旅/沉浸式/不见不散…）和感叹号禁令，生成即校验、如实警告

## 结构

```
src/photo-client.ts    OpenAI 兼容图像 API 客户端（磁盘缓存/模型路由/失败重试链）
src/png-gradient.ts    零依赖透明渐变 PNG 编码器
src/palette.ts         三套非米色主题色
src/layouts.ts         8 种版式组装器
src/copy-lint.ts       文案去 AI 化校验
src/deck-builder.ts    PPTX 组装 + 自检
src/postprocess-font.ts 东亚字体槽补全（pptxgenjs 已内置，留作兼容补丁）
scripts/generate-demo.ts  演示：航天科技一日研学 11 页
```

## 用法

```bash
export YX_PHOTO_DECK_API_KEY=sk-...
export YX_PHOTO_DECK_API_BASE=https://fast.nyro.lol   # 或任何 OpenAI 兼容图像端点
node scripts/generate-demo.ts
```

照片按提示词摘要做磁盘缓存（`.photo-cache/`），重复生成不花钱。

## 图像 API 实测备忘（fast.nyro.lol，2026-12-17）

- 横版 1536x1024：`gpt-image-2.6` 稳定；`gpt-image-2.5` 恒 400；`gpt-image-2` 遇复杂提示词被上游误判为图片编辑
- 提示词必须简短：长指令/否定句/相机参数堆叠会触发上游对话式拒答；「场景一句话」成功率最高
- 竖版 1024x1536 与方图：`gpt-image-2.5` 正常
- 客户端已实现：按方向路由模型 + 同模型重试 + 降级链

## 视觉验收链

macOS 版 LibreOffice 的 CJK 渲染实测损坏（豆腐块，与字体无关）。
验收走服务器容器：`bash ~/yx-work/qa-render.sh <pptx>`（服务器 docker 容器
yx-pptx-render 内的 libreoffice-impress-nogui + fonts-noto-cjk → PDF → PyMuPDF 逐页 PNG）。

## 内容生成（LLM 文案）

- 环境变量：`YX_DECK_LLM_KEY` / `YX_DECK_LLM_BASE` / `YX_DECK_LLM_MODEL`（OpenAI 兼容对话接口）
- 本机配置在仓库外 `~/yx-work/keys/photo-deck.env`（600 权限）。**MiniMax key 的原始出处**：`~/Desktop/反重力项目/yx-cloud-dev/.minimax-key`（sk-c 开头， api.minimaxi.com 官方端点，MiniMax-M2.7 实测可用）
- ⚠️ `YX_DECK_LLM_BASE` 不含 `/v1`（代码自己拼 `/v1/chat/completions`）
- fast.nyro.lol 的生图 key **不能写文案**——该站只有 gpt-image 系列，文本模型全部 model_not_found
- MiniMax-M2.7 输出带 `<think>` 标签，extractJson 已兼容（取首尾大括号区间）
- 真实生成实测：24.8s / 9 页 / 零违禁词 / 导出渲染零溢出（2026-12-17）
