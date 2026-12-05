# 主输入栏生图模型切换器（2026-12-05）

老板实测反馈：主输入栏（「工作区内修改」那一行）在本地单机版有 flare/sunburst
生图切换器，云上实例里这个位置没有。用户的使用记忆是「在输入框那行切模型」，
以体验为准，把切换器放回该行，并保证真的能切。

## 现状与根因

| 环境 | 入口 | 是否可切换 |
|---|---|---|
| 本地 3180（profile `study`） | 主输入栏「生图」胶囊 + 图像工作台图标 | 可以，选择写入 profile `cordis.patch.yml` |
| 云上（profile `study-lite`，旧 `pill2`） | 胶囊已显示，菜单能列出两个模型 | **不行**，点击报「切换失败：设置未保存，请重试」 |

根因不在 UI，而在配置层级：云上 entrypoint 用
`dsh study-lite --patch /data/dsh-home/platform/models.patch.yml` 下发平台模型目录。
dsh 的 patch 应用顺序是 **bundle → profile `cordis.patch.yml` → home → `--patch`
overlay**，overlay 在最高层。生图插件的胶囊通过 settings 写 profile 用户层；
ConfigEditor 发现同 id 的配置被更高层覆盖，拒绝写入并返回 `false`，插件如实报错。
本地没有 overlay，所以同一份客户端代码在本地可以切。

## 修复

1. **平台目录改走 bundle 层**（`deploy/images/harness/entrypoint.mjs`）
   - 生成 `$DSH_HOME/platform/bundle/`（`package.json` 声明 `dsh.bundle.patch`，
     `cordis.patch.yml` 为目录生成的 `llm-pi-ai` + `image-gen` 条目）。
   - 软链进 profile `node_modules/yx-platform-config`，并把名字追加到
     `dsh.profile.bundles` 最后：高于内置 bundle，低于 profile 用户层。
   - 不再给 dsh 传 `--patch`。
   - catalog 拉取失败时使用镜像内置 fallback 目录，实例仍能对话/生图。
   - 保留上一次运行的 `cordis.patch.yml`（profile 目录每次启动从镜像重建），
     让用户选择跨重启存活；catalog revision 变化时剔除受管的
     `image-gen` / `llm-pi-ai` 条目，避免旧用户配置挡住管理台新增的模型。

2. **去掉 profile 里的重复条目**（`deploy/profiles/study-lite/cordis.patch.yml`）
   - 删除 `llm-pi-ai`、`image-gen` 两段；否则它们（用户层）会盖住平台 bundle，
     管理台目录变更不再生效。

3. UI 侧无需改动：胶囊本来就注册在 `conversation.input.right`，构建期补丁已把中文
   标签改为「生图」，菜单标题「生图模型」。画布/工作台内的入口保留。

## 云上验证（镜像 `yx-harness:pill3-20261205`）

- 主输入栏同一行出现「生图」胶囊（`docs/deploy/pill-switch-shots/cloud-composer-row.png`）；
  点开菜单列出 `gpt-image-2.6-flare` 与 `gpt-image-2.6-sunburst`
  （`cloud-menu.png`），当前模型有选中态。
- 点击另一模型后菜单关闭、无报错；浏览器发出
  `settings/mutate {ns:"image-gen", op:set, path:["openaiCompatModel"]}`，
  实例内 `/data/dsh-home/profiles/study-lite/cordis.patch.yml` 新增完整
  `image-gen` 条目，`settings/describe` 的 `value.openaiCompatModel` 随之改变。
- 反向切换同样成功；切回平台默认（sunburst）时，ConfigEditor 会删除该用户条目，
  有效值回到 bundle 默认。
- 重启实例后用户选择仍在（入口脚本保留用户层），未触发任何生图（只做 UI/设置）。
- 实例内合成配置确认 bundle 顺序：`… dsh-study-execution-canvas, yx-platform-config`，
  `image-gen` 有效值来自平台目录，`showProviderPill: true`。

## 已知代价

加入胶囊后宿主输入栏进入 compact 布局：在窄宽度下文本模型标签收成图标（title /
aria-label 仍为「选择模型，当前 MiniMax-M3.1-Flash」），生图胶囊保持可见。宿主
按可用宽度自动收缩，隐藏工作台快捷图标也无法避免；这是宿主布局行为，不影响模型
选择器可用性。

## 相关文件

- `deploy/images/harness/entrypoint.mjs`
- `deploy/profiles/study-lite/cordis.patch.yml`
- `docs/deploy/contracts/instance-gateway.md`
- `docs/deploy/platform-model-plugin-report.md`
