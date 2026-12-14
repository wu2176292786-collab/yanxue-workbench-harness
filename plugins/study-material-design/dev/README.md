# 团队协作预览

在插件目录运行 `npm run build:demo`，从 `dist/demo/client.js` 加载本地预览。
预览只替换团队协作数据，其他模块仍使用宿主接口。仅在隔离开发环境使用。

页面查询参数 `collab` 接受 ready、empty、error、forbidden、expired、offline 和 stale。
offline 和 stale 首次返回列表，刷新后展示错误。运行 `npm test` 可离线检查这些场景。

正式构建 `npm run build` 输出到 `lib/`，忽略旧的浏览器演示开关。

图像工作台物料模式的本地试验台见 `studio-bench/README.md`。
