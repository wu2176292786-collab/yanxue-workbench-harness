# 工作台积分 UI —— 实现报告（2026-12-05）

设计稿：`docs/design-refs/credits-ui-mockup.png`。本报告按设计元素逐项说明实现程度，并写清数据通路、安全边界与降级原因。

---

## 1. 数据通路：采用方案 A（控制面代理层直接应答）

浏览器在实例子域（`i-xxx.i.anxinban.art`）上同源请求三条固定路径：

```
GET /__yx/credits/summary
GET /__yx/credits/transactions?limit=20
GET /__yx/credits/pricing
```

Spawner 在 `handleHttp` 里**解析实例之前**用平台会话直接应答，请求不会进入容器。选择方案 A 的原因：

- 实例零配置：不需要内网地址、不需要租户 token，也不用给容器增加控制面出口；
- 身份只来自 Spawner 自己的 HttpOnly 会话 Cookie（生产 `YX_SESSION_COOKIE_DOMAIN=anxinban.art`，实例子域会带上）；
- 实例拿不到任何控制面凭据，浏览器也拿不到；无法通过这三条路径访问控制面其他接口。

安全约束（均有测试）：

- 只认 3 条**精确路径**且只认 `GET`；`/api/credits/*`、`/__yx/credits/../admin`、编码穿越、`/summaryx` 等一律不拦截，继续按实例流量处理；
- 用户身份只从会话读取，查询参数（`userId` 等）被忽略，无法查看他人积分；
- 带 `Origin` 时必须与当前实例 authority 一致，否则 403；
- 响应 `cache-control: no-store`、`x-content-type-options: nosniff`；失败只回 503/`credits_unavailable`，不泄露内部错误；
- 三条路径没有写操作，不存在 CSRF 改数据面。

`summary` 还补了 `monthConsumedCredits`（按 Asia/Shanghai 自然月聚合流水），供「本月已用」使用；原账号页不受影响。`pricing` 只暴露售价与免费额度，**不包含 `cost_cny` 等上游成本**。

实现位置：`services/spawner/src/proxy/instance-proxy.ts`（`matchCreditsBridge` / `serveCreditsBridge`）、`services/spawner/src/credits/service.ts`（`userPricing`、月度聚合）、`services/spawner/src/index.ts`（注入）。

---

## 2. 设计元素逐项对照

| # | 设计稿元素 | 状态 | 实现说明 |
|---|---|---|---|
| 1 | 右上角积分胶囊（💎 余额 + 信息图标 + 紫色「充值」） | ✅ 完整 | 顶部对话栏、页面页签栏、工作台首页页头三处都有。宽容器显示「38.5 积分 ℹ 充值」，对话栏变窄时按容器宽度收成「38.5 充值」，避免挤掉账户区。 |
| 2 | 「我的积分」面板（余额大字 + 充值、今日、本月、明细、计费规则） | ✅ 完整 | 下拉浮层：余额/充值、今日已用、本月已用、积分明细（最近 20 条流水）、计费规则（1 积分=¥0.1、生图单价、文本每百万 token 价、每日免费额度）。Esc / 点外部关闭；底部说明免费额度先扣、00:00 重置。 |
| 3 | Agent 执行流程节点右上角积分小标签（0.2/0.3/0.5） | ❌ 未做 | 现有流水只有模型级 token / 生图张数，没有「会话 → 轮次 → 工具调用」的归因字段；硬贴标签就是编数据。按任务要求降级，不伪造。 |
| 4 | 「Agent 正在做什么」每条记录右侧积分消耗 | ❌ 未做 | 同上：无法把某条会话活动映射到某笔扣费。流水级数量在「我的积分 → 积分明细」里完整可见（类型、模型、张数/token、免费/付费拆分、时间）。 |
| 5 | 操作确认卡上的「预计消耗 4.0 积分」 | ❌ 未做 | 确认卡是宿主对话里的 Agent 文案/卡片，本插件没有可注入的结构；且文本类费用事前不可精确预测。工具页改为静态定价卡（#7），不写假的「预计」。 |
| 6 | 底部状态栏「本次预计 4.0 积分」 | ⚠️ 降级 | 输入框底栏（`conversation.composer.dock`）已接入紫色积分胶囊，但显示的是**真实**「今日已用 X 积分」，点开同一面板。没有轮次级归因，所以不写「本次预计」。 |
| 7 | 工具调用面板定价标注（物料生成/文档生成/内容优化） | ✅ 完整（数值为真实定价） | 「工具与资源」页新增「工具调用与积分」卡：AI 物料生成按定价表的 `image_credits`（当前 seed 值是 **10 积分/张**），文档生成/内容优化如实写「按 token 计费」并列出模型输入/输出每百万 token 价。 |

设计稿里的 4.0/1.0/0.2 是示意值；控制面真实定价表是「生图 10 积分/张、1 积分=¥0.1、文本=成本×1.2 折积分」。界面一律显示真实定价表值，并注明「售价，不是上游成本；实际扣费以流水为准」。

---

## 3. 充值

主站目前没有在线支付页，只有账户页 `https://app.anxinban.art:9500/` 的兑换码入口。因此：

- 「充值」按钮/胶囊跳主站账户页（`publicBaseUrl`，服务端随 summary 一起下发，不硬编码域名）；
- 面板底部明确写「充值使用兑换码，在主站账户页完成」；
- 没有兑换码页可接时，按钮不会假装成功。

---

## 4. 视觉

- 紫色积分色系（`#7b61ff` / `#6448e8` / 淡紫 `#f1edff`），与全站玻璃蓝区分；
- 胶囊 34px、999 圆角、顶部高光 + 细边；充值按钮为紫色渐变实心胶囊；
- 面板 340px、22px 圆角、毛玻璃层 + 分层柔和投影；
- 明细行带紫色/绿色积分 chip，规则页按「图片 / 文本 / 免费额度」分块；
- 工具页定价为三块淡紫卡片，与设计稿右下角一致的三列结构。

样式全部收敛在 `stcr-` 前缀，卸载插件即移除；顶栏新增容器查询，只在空间不足时收起次要按钮/头像，不影响其他页面。

---

## 5. 验证

### 自动测试

```sh
cd services/spawner
npx tsc -p tsconfig.json --noEmit     # 通过
npm test                              # 81/81 通过（含新增 10 条积分桥测试）
node --test test/credits-bridge.test.mjs

cd ../plugins/study-material-design
npx tsc --noEmit                      # 通过
npm run build                         # 通过
npm test                              # 4/4 通过
```

新增 `services/spawner/test/credits-bridge.test.mjs` 覆盖：三条路径命中、非 GET 拒绝、控制面路径/穿越不命中、按会话用户取数、查询参数不能换用户、跨源 403、无会话 303、响应 no-store。测试不连数据库（用替身），可在没有 Postgres 的机器上跑。

### 视觉验证

本地 Harness（3180）直连时没有控制面，积分接口 404；为了看到真实渲染，用了开发预览代理：

```sh
node scripts/credits-preview-proxy.mjs   # http://127.0.0.1:3181 -> 3180，/__yx/credits/* 返回演示数据
```

截图（`shots/`）：

| 文件 | 内容 |
|---|---|
| `credits-final-topbar.png` | 对话顶栏胶囊（窄容器形态：38.5 + 充值） |
| `credits-final-panel.png` | 「我的积分」概览（38.5 / 11.5 / 86.0、明细/规则入口） |
| `credits-panel-detail.png` | 积分明细流水（模型、张数、token、免费/付费拆分） |
| `credits-panel-rules.png` | 计费规则 |
| `credits-tools-pricing.png` | 工具与资源页的真实定价卡（页签栏为完整胶囊形态） |
| `credits-workspace-home.png` | 工作台首页页头的完整胶囊 |
| `credits-dock.png` | 输入框底栏「今日已用 11.5 积分」 |
| `credits-final-unavailable.png` | 未接控制面时的诚实降级（不显示假余额） |

> 截图数据来自 `scripts/credits-preview-proxy.mjs` 的演示值（余额 38.5、今日 11.5、本月 86.0）；定价取真实表结构（生图 10/张）。生产环境由 Spawner 积分桥返回真实数据。

---

## 6. 上线注意

1. 先部署 Spawner（新增积分桥与 summary 字段，无数据库迁移），再重新构建/分发 study-material-design 插件；
2. 实例子域的会话 Cookie 必须仍然覆盖 `.anxinban.art`（部署已是 `YX_SESSION_COOKIE_DOMAIN=anxinban.art`），否则胶囊会显示不可用；
3. 控制面升级前，旧 Spawner 会让 `/__yx/credits/*` 落到实例并 404 —— 界面会如实显示「积分服务暂不可用」，不会造假；
4. 未改动 `deploy/`，未执行任何部署。

## 7. 已知限制

- 无工具级/轮次级计费归因，因此执行节点标签、「每条活动 → 积分」、确认卡「本次预计」均未做（原因见 §2）；
- 充值仅兑换码，主站尚无在线支付；
- 积分明细默认最近 20 条；控制面接口上限 100 条；
- 免费额度与余额口径以账本为准，界面不提供手动调整。

## 8. 改动文件

```
services/spawner/src/proxy/instance-proxy.ts    积分桥 + 路由匹配 + 安全校验
services/spawner/src/credits/service.ts          monthConsumedCredits + userPricing
services/spawner/src/index.ts                    把 credits 注入 InstanceProxy
services/spawner/test/credits-bridge.test.mjs    新增 10 条测试
plugins/study-material-design/src/client/credits/         api/store/pill/pricing card/css
plugins/study-material-design/src/client/index.tsx       注入 CSS + 输入框底栏胶囊
plugins/study-material-design/src/client/shell.tsx       对话顶栏/页签栏 + 工具页定价卡
plugins/study-material-design/src/client/shell.css.ts    顶栏空间收缩规则
plugins/study-material-design/src/client/workspace/WorkspaceTopBar.tsx  工作台首页胶囊
scripts/credits-preview-proxy.mjs                本地预览代理（开发工具，不参与部署）
```
