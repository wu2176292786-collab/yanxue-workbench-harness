# study-lite（SPIKE-01 草案）

面向多用户部署的精简研学 profile。基于 `dsh-home/profiles/study` 的同一组 bundle，
在 profile 自己的 `cordis.patch.yml` 里关闭研学主流程用不到的产品面。

- **状态**：草案 / SPIKE-01 产出，未上线。TASK-1.1 在此基础上做网关、密钥、主题、中文与打包改造。
- **实测报告**：`docs/deploy/spike-01-report.md`（内存对比、裁剪清单、风险）。
- **上游版本**：`@deepseek-ai/dsh 0.2.3-alpha.3`。

## 目录

| 文件 | 说明 |
|---|---|
| `package.json` | 与 study profile 相同的 bundle 列表；`link:` 依赖指向本仓库 `plugins/`，TASK-1.1 应改为发布版本或镜像内路径 |
| `cordis.yml` | profile 根，空数组；组合全部来自 bundle + patch |
| `cordis.patch.yml` | 研学业务配置（模型、生图、web）+ study-lite 裁剪层 |
| `pnpm-workspace.yaml` | 与 study profile 一致 |

## 本地使用

```sh
# 1) 安装依赖（profile 目录内）
cd deploy/profiles/study-lite
pnpm install

# 2) 用独立 DSH_HOME 启动，避免碰生产 3180
export DSH_HOME=/path/to/isolated-dsh-home   # 其 profiles/ 下放本目录
dsh study-lite --port 3190 --no-open
```

> 本目录不是完整的 DSH_HOME；启动前需把本目录放到 `$DSH_HOME/profiles/study-lite/`，
> 并确保 `dsh` 可执行文件来自 `runtime/`（或镜像内的等价位置）。

## 裁剪原则

保留：研学对话、研学预设（`preset-study`）、4 个研学插件、`dsh-image-gen`、pi-ai 模型路由、
会话/投影/存储、web 搜索与抓取、附件上传、右侧文档预览、主题与中文界面。

关闭：插件管理/Cordis 开发者界面、MCP、Schedule、Goal、子代理/Agent Team/Workflow/PTC、
终端 host API、打开本机应用与文件操作菜单、Office Kit、OTel 遥测、推荐/行动卡/反馈、
未使用的设置页、标准/PTC/minimal/cordis 四个预设。

逐项理由和风险见 `docs/deploy/spike-01-report.md`。

## TASK-1.1 待办

1. 模型 `baseURL` 指向 LiteLLM 网关；`apiKeyEnv` 读每用户虚拟密钥（不要提交真实 key）。
2. `dsh-image-gen` 的 `openaiCompatBaseURL` 指向网关；按张数限额（依 SPIKE-04）。
3. `llm-retry` / guard 重试上限按线上策略收紧。
4. 默认浅色主题与中文（`ui-theme`、`locale`）显式写入 patch。
5. 把 `link:../../../plugins/*` 换成镜像内固定路径或发布包；去掉本机绝对路径。
6. 确认 `study-manual` 的 `pythonPath` / `hostRuntime` 在镜像内可用；Office Kit 已关闭，
   若右侧文档预览需要直接渲染 Office 文件，需改回 `office-kit`。
