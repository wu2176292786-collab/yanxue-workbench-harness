# 认证链路 Apple 玻璃风视觉重设计 — 验收报告

日期：2026-12-04
范围：`services/spawner/src/http/pages.ts`（登录 / 注册 / 隐私说明 / 账号页）
性质：**纯视觉层**。未改文案、未改信息架构、未改表单/路由/脚本逻辑。
对齐基线：管理台 `admin-pages.ts` 的 `GLASS_CSS` 与工作台 Liquid Glass token。

---

## 1. 改造前后

| | 改造前 | 改造后 |
| --- | --- | --- |
| 底色 | 米色纸面 `#f6f4ef` | 浅蓝灰渐变 + 柔光斑（与管理台同源） |
| 卡片 | 纯白直角感 14px 圆角、单层灰影 | 半透明磨砂玻璃、24px 圆角、白描边、蓝调三层柔影 |
| 主按钮 | 橙色 `#d9691c` 实心方块 | 玻璃蓝渐变胶囊 + 顶部高光 + 五态 |
| 提示条 | 米黄底 | 蓝色玻璃提示条 / 红色玻璃错误条（带图标） |
| 字体 | 系统栈，层级较平 | SF Pro 系落栈，600/400 字重层级、负字距标题、中文抗锯齿 |

前后截图（真实 Chromium 渲染，桌面 1440 + 移动 375，2x）：

- `shots/auth-glass/before/` — 改造前 7 页 × 2 尺寸
- `shots/auth-glass/after/` — 改造后 10 页 × 2 尺寸
- `shots/auth-glass/live-before/`、`shots/auth-glass/live-after/` — 云上真实环境登录/注册/隐私页前后对比
- `shots/auth-glass/states/` — 按钮五态、输入框聚焦、状态总览

## 2. 设计系统

### 玻璃层

- 卡片填充：`linear-gradient(180deg, rgba(255,255,255,.84), rgba(255,255,255,.56))`
- 磨砂：`backdrop-filter: blur(22px) saturate(1.35)`（含 `-webkit-` 前缀）
- 描边：`1px solid rgba(255,255,255,.88)`；高光 `inset 0 1px 0 rgba(255,255,255,.94)`
- 投影：`0 1px 2px` + `0 12px 28px -14px` + `0 28px 56px -36px` 三层蓝调
- 背景：三组 radial 柔光 + 线性渐变；卡片后方另有 820px 柔光层供磨砂折射
- 圆角：卡片 24 / 内块 18 / 输入 12 / 按钮胶囊 999

### 字体

- 字栈：`-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "SF Pro SC", "PingFang SC", …`
- 标题 24px / 600 / `letter-spacing:-.5px`；正文 15px / 400；辅助 14px / 400 muted
- 标签 13px / 600 / `#3c3c43`；数字 `tabular-nums`
- `-webkit-font-smoothing:antialiased`、`text-rendering:optimizeLegibility`、`font-synthesis:none`

### 配色变量化

全部颜色、玻璃层、投影、圆角、动效时长收敛到 `:root` 变量（`--ink`、`--accent-*`、
`--glass-*`、`--shadow-*`、`--r-*`、`--dur`），本期不启用深色模式，后续加
`@media (prefers-color-scheme: dark)` 覆盖变量即可。

## 3. 按钮与控件全状态

| 控件 | default | hover | active | disabled | loading | focus-visible |
| --- | --- | --- | --- | --- | --- | --- |
| 主按钮 `.btn` | 玻璃蓝渐变胶囊 | 上浮 1px + 加亮 + 投影加深 | 回落 + 压暗 + 内阴影 | 50% 透明、去饱和、禁用光标 | 文字隐藏 + 旋转 spinner | 3px 蓝色焦点环 |
| 次按钮 `.link-button` | 半透明玻璃 + 细描边 | 蓝边 + 浅蓝底 + 上浮 | 内阴影 | 50% 透明 | 同主按钮机制 | 3px 蓝色焦点环 |
| 危险按钮 `.btn-danger` | 克制红字 + 浅红玻璃 | 红边加深 + 上浮 | 内阴影 | 50% 透明 | 同主按钮机制 | 红色焦点环 |
| 输入框 | 半透明白 + 内阴影 | 蓝色描边 | — | — | — | 聚焦白底 + 4px 蓝色光环 |
| 链接 | 玻璃蓝 | 加深 + 下划线（页脚） | — | — | — | 浏览器默认 |

状态证据：`shots/auth-glass/states/state-{primary,secondary,danger}-{default,hover,active,disabled,loading}.png`、
`state-primary-focus.png`、`state-input-focus.png`、`kit-desktop.png`。

> 说明：登录/注册页受严格 CSP 限制（无脚本），提交后即跳转，不存在页面内 loading 停留；
> `.is-loading` 在账号页「创建工作台/启动工作台」真实使用（`after-08-account-creating-*.png`），
> 五态样式对三类按钮统一生效。

## 4. 视觉走查清单

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 按钮五态 | 通过（主/次/危险 × default/hover/active/disabled/loading） | `states/state-*.png` |
| 键盘焦点环 | 通过（3px 焦点环，`:focus-visible`） | `states/state-primary-focus.png` |
| 输入框聚焦 | 通过（白底 + 4px 蓝色光环） | `states/state-input-focus.png` |
| 错误提示 | 通过（红色玻璃条 + 圆形感叹号图标，读屏 `role=alert` 保留） | `after-02-login-error`、`after-04-register-error` |
| 加载态 | 通过（账号页实例创建中显示 spinner + 禁用） | `after-08-account-creating-*` |
| 375px 窄屏 | 通过：10 个页面 `scrollWidth = 375 = innerWidth`，无横向溢出 | `after-*-mobile.png` |
| 移动端输入缩放 | 通过：窄屏输入框 16px，避免 iOS 聚焦自动放大 | CSS `@media (max-width:520px)` |
| 错误/空状态页面 | 通过（`renderSimplePage` 共用同一玻璃基座） | 同 layout |
| 隐私页长文 | 通过（14px / 1.85 行高，可换行） | `after-05-privacy-*` |
| 减少动态效果 | 通过（`prefers-reduced-motion` 关闭过渡与动画） | CSS |
| CSP | 未变：登录/注册/隐私仍为严格无脚本 CSP | 线上响应头实测 |
| 文案 / 信息架构 / 功能 | 未改（diff 仅样式、class 与内联字号） | `git diff` |

## 5. 云上部署与实测

- 时间：2026-12-04 16:28 UTC（容器启动时间）
- 方式：仅同步 `services/spawner/src/http/pages.ts` → 构建 `yx-spawner:wave2` →
  `docker compose up -d --no-deps spawner`
- 影响面：只有 `yx-cloud-spawner-1` 重建；caddy / litellm / gateway-front /
  study-backend / 三个数据库 / redis / mock-upstream 的 uptime 均保持不变
- 回滚备份：`/root/yx-workbench-cloud/services/spawner/src/http/pages.ts.bak-39689f6`
- 实测：
  - `GET /healthz` → 200
  - `GET /login`、`/register`、`/privacy` → 200，HTML 已含新 token（`#a8c5ee`、`backdrop-filter`）
  - 响应头 CSP 仍为 `default-src 'none'; style-src 'unsafe-inline'; …`（无 script-src）
  - 真实浏览器（Playwright Chromium）打开云上登录/注册/隐私页并截图（`live-after/`）
  - 管理员账号真实登录 → `/` 账号页 200，新视觉渲染正常（含实例与积分面板）；
    该截图含真实用户名/租户号，**未入库**，仅本地留存

## 6. 验证命令与结果

- `cd services/spawner && npx tsc -p tsconfig.json --noEmit` → 通过
- `node --test test/auth-http.test.mjs` → 本机无 Postgres 环境，整组 SKIP（未伪造通过）
- 浏览器溢出检查：10/10 页面 375px 无横向滚动

## 7. 遗留

- 深色模式未做（按要求本期只做变量化）。
- 登录/注册页无脚本，无法在页面内展示 loading；如需真实提交中状态，需要放宽 CSP，
  与本期「纯视觉」边界冲突，未做。
