# 实例内 Agent 读取 JS 渲染页（2026-12-05 07:01 UTC）

- 测试用户：`brw1205x`，实例 `inst_b961d4c16377c8d7`
  （tenant-net `172.32.40.4`，镜像 `yx-harness:search2-20261205`）。
- 真实 Agent 运行（实例内 headless，模型 `MiniMax-M3.1-Flash`，走网关虚拟密钥）：

```sh
dsh --profile headless \
  --patch /data/dsh-home/platform/bundle/cordis.patch.yml \
  --patch /data/dsh-home/web-headless.yml \
  --approval-policy never \
  "请只调用一次 yx_web_fetch，打开 https://todomvc.com/examples/react/dist/ ..."
```

- 目标页是纯前端渲染的 TodoMVC React 示例：DeepSeek Fetch 只拿到
  `"TodoMVC: ReacttodosToggle All Input"`（约 30 字符，判定为薄内容），
  web-proxy 自动降级到浏览器；浏览器拿到 657 字节渲染后正文。
- Agent 回答（节选）：

> 已按要求只调用了一次 `yx_web_fetch`，未搜索，也未打开其他页面。
> **1) 页面标题**：文档标题为 **"React"**。
> **2) 是否含有 "Double-click to edit a todo"**：**有。** 该短语出现在页面的
> todos 区域，位于 "todos" 之后、"Created by the TodoMVC Team" 之前。
> （另外提示：页面底部显示 "Part of TodoMVC"。）

其中 `Double-click to edit a todo`、`Created by the TodoMVC Team`、
`Part of TodoMVC` 只存在于浏览器渲染后的 DOM，DeepSeek Fetch 的薄内容里没有。

- web-proxy 审计（原始行）：

```json
{"ts":"2026-12-05T07:01:11.138Z","client":"172.32.40.4","op":"fetch","url":"https://todomvc.com/examples/react/dist/","status":200,"ms":4399,"engine":"browser","fallback":true,"bytes":657,"title":"TodoMVC: React","finalUrl":"https://todomvc.com/examples/react/dist/"}
```

- 同一实例直接调用浏览器（验证实例→浏览器链路）：

```json
{"status":200,"ms":11891,"title":"Quotes to Scrape","chars":1499,
 "first":["Quotes to Scrape","Login","“The world as we have created it is a process of our thinking..."]}
```

- 强制浏览器接口（`POST /v1/tools/browse`）对
  `https://quotes.toscrape.com/js/` 返回 200，标题 `Quotes to Scrape`，
  正文 1544 字节（含 JS 渲染出的引语列表）。
