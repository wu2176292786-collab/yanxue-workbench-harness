# upstream/ 上游只读副本

`upstream/` 存放三个上游仓库的副本，供本地阅读与对照。它们各自带有 `.git`，合计约 2.9 GB，且不属于本项目代码，因此**不纳入版本控制**（已在 `.gitignore` 中忽略）。

需要时按下列固定 commit 重新克隆，保证与开发时的基线一致：

| 目录 | 远程 | 固定 commit |
|---|---|---|
| `upstream/ag-ui` | https://github.com/ag-ui-protocol/ag-ui.git | `497efca88695fac56df65d99d1330c1c52670196` |
| `upstream/deepseek-harness` | https://github.com/deepseek-ai/deepseek-harness.git | `841f76d3c51966375ebed9b25512ebce4ac02079` |
| `upstream/dsh-superagent-prototype` | https://github.com/deepseek-ai/dsh-superagent-prototype.git | `8c32a9dc5d72c033816c6a8110b37f40cf94fba4` |

一键获取：

```sh
sh scripts/fetch-upstream.sh
```

脚本对已存在的目录会跳过；只读用途，**任何任务都不得修改 `upstream/`**。升级上游版本属于单独任务，需同时更新上表与本脚本。
