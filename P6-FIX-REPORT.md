# P6 修复报告：模板中心页面不能下滑（连带素材中心 / 研学项目）

> 日期：2026-12-02（本地）
> 环境：`@deepseek-ai/dsh@0.2.3-alpha.3`，profile `study`，端口 3180；研学数据后端 8896
> 范围：只改 `harness-poc/plugins/study-material-design`；未使用 git，未改主体仓库，未改上游/其他插件
> 浏览器：Playwright（`playwright-cli`，无头，1440 宽），证据在 `shots/scroll-fix/`

---

## 0. 一页结论

| 项目 | 结果 |
|---|---|
| 现象 | 模板中心内容超出视口时无法滚动 |
| 根因 | CSS 作用域编译把 `.study-page-host` 编译成 `[data-study-pages] .study-page-host`（后代选择器），而滚动容器**自己**就带 `data-study-pages`，选择器永远匹配不到自己 → `height:100% / overflow-y:auto / padding` 全部失效 |
| 影响面 | 三个移植页共用 `PageFrame`，素材中心、研学项目同样中招（内容不够高时看不出来） |
| 修复 | 构建脚本对 `.study-page-host` 特判为复合选择器 `[data-study-pages].study-page-host`；重新生成 `page-css.ts` 并构建 |
| 验证 | 模板中心 1440×900：`scrollHeight 1348 / clientHeight 900`，滚轮可到 `scrollTop 448` 底；素材中心 1440×600：`682/600`，可到 82；研学项目 1440×600：`739/600`，可到 139 |
| typecheck / build | 通过 |
| 3180 | dsh 仍在运行（构建后宿主自动重启过；当前 PID 87736，PPID 1，detached） |

---

## 1. 根因

### 1.1 复现时的计算样式

修复前打开模板中心，对 `.study-page-host` 读取：

```json
{
  "windowH": 900,
  "hostH": 1279.5,
  "hostScrollH": 1280,
  "hostClientH": 1280,
  "hostOverflowY": "visible",
  "hostPadding": "0px",
  "hostBackground": "rgba(0, 0, 0, 0)"
}
```

页面外壳本应是「固定高度 + 内部滚动」，实际变成了「随内容长高、overflow 可见」。
页面外层（Harness 主区）高 900px 且裁切，所以内容超出后既不能滚、也看不到底部。

### 1.2 为什么样式没生效

`src/client/pages/styles/kit.css:41` 的原始规则是：

```css
.study-page-host { height: 100%; width: 100%; overflow-y: auto; ... padding: 20px 32px 48px }
```

`scripts/build-page-css.mjs` 会给每条规则加 `[data-study-pages]` 作用域。旧逻辑对所有非 `[data-study-pages]` 开头的选择器统一加**后代**空格：

```js
.map(s => s.startsWith(SCOPE) ? s : `${SCOPE} ${s}`)
```

编译结果：

```css
[data-study-pages] .study-page-host { ... }
```

但 `PageFrame` 的结构是：

```tsx
<div className="study-page-host" data-study-pages=""> ... </div>
```

`data-study-pages` 与 `.study-page-host` 在**同一个元素**上，`[data-study-pages] .study-page-host` 要求后者是前者的后代，永远不匹配。因此整条外壳规则（高度、overflow、内边距、背景）静默失效。

素材中心、研学项目共用 `PageFrame`，所以是同一个根因，不是三份独立 bug。

---

## 2. 修复

### 2.1 改构建脚本（唯一改动）

`plugins/study-material-design/scripts/build-page-css.mjs:27`：

```js
function prefixSelector(prelude) {
  return prelude.split(',').map(s => s.trim()).filter(Boolean)
    .filter(s => !/^(html|body|:root)(?![\w-])/.test(s))
    // PageFrame 的滚动容器自己带着 data-study-pages，后代选择器永远匹配不到它，
    // 必须编译成 `[data-study-pages].study-page-host` 复合选择器（否则 height/overflow 全部失效）。
    .map(s => s.startsWith(SCOPE) ? s : s.startsWith('.study-page-host') ? `${SCOPE}${s}` : `${SCOPE} ${s}`)
    .join(', ')
}
```

生成结果（`src/client/page-css.ts`）：

```css
[data-study-pages].study-page-host { height: 100%; width: 100%; overflow-y: auto; ... }
[data-study-pages] .study-page-inner { max-width: 1320px; margin: 0 auto }
```

只特判 `PageFrame` 的根节点类；其余规则仍走后代作用域，不扩大影响面。

构建脚本另加一道回归护栏：如果生成结果里找不到 `[data-study-pages].study-page-host`，直接抛错终止构建，避免以后改选择器时再次静默失效：

```js
if (!css.includes(`${SCOPE}.study-page-host`)) {
  throw new Error(`page-css: 滚动容器规则没有编译成 ${SCOPE}.study-page-host，页面将无法滚动`)
}
```

### 2.2 重新生成与构建

```sh
node scripts/build-page-css.mjs     # page-css.ts: 4 files, 76871 chars
npm run typecheck                   # tsc --noEmit，通过
npm run build                       # lib/index.js 20.70 kB；lib/client.js 889.32 kB
```

客户端产物由 Harness 热加载（刷新页面即生效）；宿主在构建后自动重启了一次，3180 未中断服务。

---

## 3. 验证（Playwright 实测）

### 3.1 模板中心（1440×900，内容 12 张卡）

| 指标 | 修复前 | 修复后 |
|---|---|---|
| `getComputedStyle(host).height` | 1279.5px | 832px |
| `overflow-y` | visible | auto |
| `padding` | 0px | 20px 32px 48px |
| `scrollHeight / clientHeight` | 1280 / 1280（不可滚） | 1348 / 900 |
| 滚轮后 `scrollTop` | — | 448（= 最大 448，到底） |
| 判定 | 失败 | `atBottom: true` |

用真实鼠标滚轮（`mousewheel 0 800`，指针在内容区）复测，`scrollTop` 从 0 → 448，不是仅靠 JS 赋值。

### 3.2 素材中心（1440×600，3 个素材 + 文件夹栏）

内容在 900 高时刚好铺满；压到 600 高强制溢出：

- `scrollHeight / clientHeight = 682 / 600`
- `scrollTop` 可到 82（最大 82），`atBottom: true`
- 页面返回真实素材（3 张图，无连接错误）

### 3.3 研学项目（1440×600，4 张项目卡）

- `scrollHeight / clientHeight = 739 / 600`
- `scrollTop` 可到 139（最大 139），`atBottom: true`

### 3.4 截图

| 文件 | 内容 |
|---|---|
| `shots/scroll-fix/templates-bottom.png` | 模板中心滚到底部（能看到最后一行模板卡） |
| `shots/scroll-fix/assets-bottom.png` | 素材中心 1440×600 滚到底（素材列表/上传入口完整） |
| `shots/scroll-fix/projects-bottom.png` | 研学项目 1440×600 滚到底 |

---

## 4. 运行状态与遗留

- 3180 当前监听：`node .../dsh study --port 3180 --no-open`，PID 87736，PPID 1（detached，不随会话回收）；启动时间 21:13:46，晚于本次构建，客户端为最新产物。
- 8896 数据后端仍由既有 `start-mock.sh` 常驻。
- 本次未发现新的 console error；验证期间出现过一次连接中断，是宿主构建后自动重启导致，刷新后恢复。
- 遗留（非本次范围）：`kit.css` 的 `.study-page-host .pit-page` 仍依赖后代作用域，语义正确；若以后新增「只作用于页面根节点」的类，需要同步在 `build-page-css.mjs` 里特判，否则会重演同类问题。
