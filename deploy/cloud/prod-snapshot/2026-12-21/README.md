# 生产快照 2026-12-21

2026-12-21 11:30（北京时间）从新机 `106.52.74.173` 只读取得。用途：记录这次收口时生产实际在跑什么，供以后核对。不要用这里的文件部署。

## 文件

- `docker-compose.prod-verbatim.yml`：`/root/yx-workbench-cloud/deploy/cloud/docker-compose.yml` 的原样副本（当天 11:13 最后修改）。

## 运行中的镜像

| 服务 | 镜像 | compose 文件链 |
|---|---|---|
| spawner | `yx-spawner:proxyfix-20261220` | 只有基础文件 |
| study-backend | `yx-study-backend:ncnn-printpipe-amd64` | 只有基础文件 |
| study-press | `yx-study-press:ncnn-printpipe-amd64` | 只有基础文件 |
| gateway-front | `yx-gateway-front:wave2`（2026-12-15 19:41 构建） | 只有基础文件 |
| web-proxy | `yx-web-proxy:sec-20261219` | 只有基础文件 |
| browser | `yx-browser:sec-20261219` | 只有基础文件 |
| photo-deck | `yx-photo-deck:ppt-024b-20261220` | 基础文件 + `/root/yx-ppt-024-20261220-0321/quality/release.yml` |
| a5-renderer | `yx-student-a5-renderer:sc-worker` | 基础文件 + 9 个旧 overlay |
| 实例 | `.env` 里 `YX_INSTANCE_IMAGE=yx-harness:smooth-drag-amd64` | 3 个实例用这个镜像，1 个实例跑在没有标签的镜像 `sha256:e5426c4b4c38` 上 |

研学知识库 `yanxue-kb` 是独立的 compose 项目（`/root/yanxue-kb`），不在本仓库。

## 源码与仓库的对应关系

- study-backend、study-press：构建目录 `/root/yx-build-ncnn-111cd72/study-mock` 的 203 个文件与分支 `feat/studio-print-pipeline` 完全一致。
- photo-deck：服务器树 `plugins/study-photo-deck` 与发布目录 `/root/yx-ppt-024-20261220-0321/quality/code` 一致，已收进仓库。
- spawner：服务器树有 13 个改过的文件和 3 个新文件不在仓库里，已收进仓库。服务器树里另有 9 个 spawner 文件比主干旧，保留主干版本。
- 服务器树里比主干旧的文件共 45 个（策划插件、雷达界面、手册等），没有同步，主干版本更新。

## 主干 compose 与生产 compose 的差别

主干的 `deploy/cloud/docker-compose.yml` 是生产文件加上三处生产没有的内容：

- `handbook-render` 服务以及 study-backend、spawner 上对应的环境变量和卷（2026-12-18 进主干，从未部署）。其中 `YX_HANDBOOK_ADMIN_TOKEN` 是必填变量，生产 `.env` 里没有它时，整份 compose 的任何命令都会校验失败。
- study-backend 的 `YX_WEB_PROXY_BASE` / `YX_WEB_PROXY_TOKEN`（路线查询）。
- spawner 的 `YX_STUDIO_BACKGROUND*`（印刷管线分支带来）。

`handbook-render` 在主干里原本占用 `172.32.40.14`，与生产的 photo-deck 冲突，这次改成了 `172.32.40.15`。

## 核对时发现、还没处理的问题

- gateway-front 的 `wave2` 镜像比 2026-12-16 的 `b27c6e0` 旧，缺 8 个源文件（A5 付费、PPT 回执恢复、showcase 系列）。是否有意回退没有记录。
- spawner 源码 `src/http/app.ts` 第 270 行调用了没有定义的 `yxTimingSafeEqual`（积分预留接口的令牌比较）。仓库里已改为 `timingSafeEqual`，生产镜像里仍是原样。
- 服务器树的 spawner 没有主干的发布收敛逻辑（`config_revision` 补刷，954c886）。生产上被延后的实例要等自然重启才更新。
