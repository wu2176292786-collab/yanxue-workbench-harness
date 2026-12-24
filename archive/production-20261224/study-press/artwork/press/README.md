# 图像工作台独立制版服务

## 使用

在物料清单打开已确认的实体物料，选「用已有素材制作印刷稿」上传无字底图，或在批量结果打开「核对印刷稿」。从原底图选 0、3 或 5 mm 四边出血，点「提交后台制版」。默认 3 mm 是软件预选值，先和印厂确认。收到提交回执后可以离开页面。清单每约 5 秒更新，可停止任务或下载文件。没有生成、扣费、选用或归档动作。

- 校样 PDF 单页 RGB，JPEG 插画加矢量轮廓排版，按物料最低 PPI 向上取整。TrimBox 是净成品，BleedBox 是出血范围。含出血长边超过 5080 mm 使用 1∶10 的页面，交印须按 1000% 输出，下载名和界面标明倍率。
- 排版 SVG 不含底图，净成品尺寸，文字已转曲，art、text、scrims 分组分别标记艺术字、信息字和衬底。底图 JPG 含出血，无后叠文字。若分层交付，请以净成品框对齐 SVG。
- 只处理不透明的 8 位 PNG/JPEG 彩色原底图。该功能按清单重新排字，不复用「独立艺术字」轮廓；艺术字条幅仍可从原入口取得 SVG。原图上的字样、水印、错字都可能保留。OCR 只作提示。放大不能恢复真实细节。
- 核对裁切主体、校名、日期、标识预留区、出血、装订和设备夹持区。此版本检查实际文字轮廓和成品边缘至少 0.5% 的距离。它不自动检查所有文字互相遮挡、缺字、可读性或专属刀模。不含 CMYK 配置文件、PDF/X 认证或印厂打样。
- 只展示本行最新任务。文件完成起保留 24 小时，需及时下载。清单版本、项目视觉规范或主视觉变化后拒绝下载旧版。新的制版任务使用原底图，与正式验收成品分别管理。

## 单机部署

数据后端负责账户、项目、清单、预览指纹、模板与字体。独立 Python 进程从私有本地卷领取任务，只做离线处理。SQLite WAL 只适用于同一台机器上的本地文件系统。不要挂在对象存储、NFS 或对外文件目录。此服务不需要公网端口、模型凭据、平台 Token 或任何 GPU 服务地址。

1. 先创建私有目录，数据后端和制版容器用同一 UID/GID 读写。建议挂独立限额卷。后端容器也挂此目录，设置 YX_PRESS_DIR 为容器内绝对路径，生产还需 YX_STUDIO_ARTWORK=on。目录不应在 YX_DATA_DIR/files 下。数据后端需要 Node 24、已有字体和素材处理运行时。缺少 OCR 数据时显示未检测。
2. 在仓库根目录运行下列命令。以下使用本机当前用户，部署时取数据后端实际运行 UID/GID。

```sh
export PRESS_HOST_DIR=/srv/yanxue/press
export PRESS_UID="$(id -u)" PRESS_GID="$(id -g)"
install -d -m 700 "$PRESS_HOST_DIR"
docker compose -f study-mock/server/artwork/press/compose.yaml config --quiet
docker compose -f study-mock/server/artwork/press/compose.yaml up -d --build
docker compose -f study-mock/server/artwork/press/compose.yaml ps
```

3. 工作进程心跳超过 15 秒显示离线。一次处理 1 件，全局最多 32 件待处理或运行中，每个账户最多 5 件。100 份未过期成稿后暂停新任务。单任务 600 秒，单页不超过 1 亿像素、单边 32000 像素、最大 16 倍，每份 PDF 最多 128 MiB。每 30 秒清理过期数据。进程重启后，排队任务继续，超过 120 秒未更新的运行任务标记失败，不自动重做。关闭工作进程时不再清理磁盘，但接口仍拒绝过期文件。回滚时先停新提交、下载所需文件，移除后端 YX_PRESS_DIR 并重启，再停制版容器。

## 离线回归

在已准备好 Node 依赖和字体的工作树执行。使用 Python 3.12 虚拟环境。集成脚本只用临时目录和现有样本，独立进程与真实 HTTP 代理通信由签名测试客户端验证。大图样本是库内带字的压力测试素材，不能直接交印。

```sh
python3 -m pip install -r study-mock/server/artwork/press/requirements.txt
python3 study-mock/server/artwork/press/check_press.py -v
npm --prefix plugins/study-material-design run build
D="$(mktemp -d)"
node study-mock/server/artwork/check-vector.mjs "$D"
node study-mock/scripts/studio-artwork-e2e.mjs "$D" --press --large
```

必须通过容错和隔离用例，包含重复入队复用、取消、重启、过期、跨行、跨项目、跨租户、旧版本拒绝，处理过程中清单仍可读取。80 × 200 cm 易拉宝加 3 mm 出血须得到 4760 × 11847 像素，下载 PDF 与后台文件逐字节一致。4 倍分块放大与整幅算法对照每通道最大误差不超过 3、均值小于 0.02。云端放行还需复测容器内存、硬盘、实际打印机输出。

## 与后台批量生图的接口边界

交接方案见仓库 docs/plans/2026-12-19-batch-background-generation.md。该文档中的批准、派发、模型执行和生成失败对账仍属于生图链路。这里不读取或消费 run，不轮询任何已批准生图行。后续后台生成器应保存带项目、行和修订号的无字底图候选，用户在候选上提交制版。前端传递的是原图、服务端预览指纹、清单版本和出血。服务端重新核对原图与排版，不接收外部提示词、文字层、SVG 或下载地址。不要授予后台生成器浏览器签名权限。
