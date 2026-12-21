# 研学图像工作台 · 素材后处理

## 范围

从已选中的清单行打开「素材处理」，用已有 PNG/JPEG 或当前画布图对照处理。前端只上传素材、模式、修订号与是否要求预览。后端 POST /api/projects/:id/studio/sheet/items/:rowId/artwork 认浏览器用户、项目写权限、行与版本。无外发、无付费生成、无归档写入，无权改变批次状态。处理后由老师逐字核对，下载候选。已压平的含字海报不能自动分层。新流程不会从画面读取项目事实。

- ink 用于白底黑字或透明底深色字。固定二值阈值，透明 SVG。已确认、有标题、3∶1 到 20∶1 的印刷条幅另出带毫米尺寸的转曲预览。套版仅使用真实清单副标题、机构与日期，主标题轮廓来自图片，必须逐字核对。可识别的项目十六进制色用于底色和饰边，否则使用默认色。不会生成 Logo、二维码或认定可印。
- color 适合少色标识和扁平插画，取最多 16 种主色，细小低频颜色、半透明和纹理可能损失。输出路径上限 12000，SVG 上限 4 MiB。
- upscale 用于 8 位不透明彩色底图。Real-ESRGAN animevideov3 ×4 全彩深度超分（ncnn，纯 CPU 多线程），按 192px 分块、24px 反射上下文接缝拼接，×4 后降采样至宽高各 2 倍交付。模型有烘焙的约 +2% 乘法性亮度放大（固有行为，转换链无损已实证排除），远低于印刷工艺波动。PNG 最多 24 MiB。预览套版需勾选、清单已确认、输出不超过 600 万像素、比例相差小于 1%、有可绘制文字模板。此预览用现有合成器，输出为 PNG。
- 前端上传上限 11 MiB，路由含封装上限 12 MiB。输入单边 8–8192 px，总像素 ≤4194304。每个后端进程只允许 1 个处理子进程，超时 45 秒，并发返回 429。多实例独立限流，网关需另核实。印前按清单全幅的双轴最小值估算，实际局部落位仍需复算。
- NODE_ENV=production 时默认关闭素材入口和接口。仅在验收环境设 YX_STUDIO_ARTWORK=on 并重启，回滚设 off 并重启。开关只覆盖新增处理能力，印前规则和原有合成器不受影响。放行脚本只核验证据记录，未接管云端部署权限。

## 印刷选稿与归档

在已确认、已补齐、未归档的实体物料行点击「用已有素材制作印刷稿」，或在批量结果中逐项核对。两条入口复用上面的浏览器鉴权和项目权限。只处理已有素材，批次批准和第三方生图路径保持原样。数字物料和未开启功能的部署保留原流程。

1. 同一接口的 printAction=preview 只返回候选，不写入素材或清单。按清单文字合成原尺寸稿。若像素密度不足或画幅偏差超过 1%，另试内容感知裁切并放大两倍，再排字。底图 OCR 只提示可能的残字，识别失败会提醒人工核对。不要把像素达标当成细节或文字已校验。
2. 若启用 YX_UPSCALE_LOCAL=on 且没有配置 YX_UPSCALE_URL，可手动按物料最低 PPI 试做成品尺寸版。像素取整会低于最低值时提高 1 DPI。只使用本地 ncnn animevideov3 ×4 链，按内容裁切，再链式放大和排字。此处按净尺寸估算，无出血。超过 1200 万像素、单边 20000 像素或 16 倍上限不提供该候选。更大成品需另行评估，原有 /studio/compose 的能力边界不变。
3. 3∶1 到 20∶1 条幅可上传独立黑白标题。此版本会换掉背景并按项目色套版，PNG 用于校样，纯路径 SVG 为可缩放源稿。标题取自字样，须逐字比对清单，不自动修复笔画。矢量源上限 512 KiB。下载前需人工检查文字、留白、印厂要求。
4. 用户选版并勾选核对后，printAction=save 由服务端重算，核对行版本、视觉版本、原图和输出指纹。只将选用稿存为待验收素材。涉及警告时必须明确接受风险，再经 review 和 complete 归档。关闭验收后可在素材中心续办。清单变化会拒绝过期验收。印刷 SVG 通过受限的 GET /api/assets/:id/print-source 下载。
5. 离线回归用临时项目、测试签名和本地样本。应验证预览零写入、入库图与候选逐字节相同、错误输入和过期版本拒绝、跨行不可挂接、重复验收幂等、归档源 SVG 一致。浏览器试验台以 ?fixture=hero 复用本地主视觉模拟回传，不连接生图通道。

## 依赖与复测

从仓库根目录运行。Node 24，Python 3.11/3.12。字体脚本需要 curl、unzip 与 GitHub 访问，依赖安装需要 npm/PyPI，准备好后离线评测。云镜像构建上下文为 study-mock。固定的 OpenCV 4.12 组合需在 Linux 镜像验证。本机实测的 Python 3.14、OpenCV 5.0、NumPy 2.4.6 与镜像不同。

```sh
python3 -m venv /tmp/yx-artwork-venv
. /tmp/yx-artwork-venv/bin/activate
python3 -m pip install -r study-mock/server/artwork/requirements.txt Pillow
node study-mock/server/scripts/fetch-fonts.mjs
npm ci --prefix study-mock/server
npm ci --prefix plugins/study-material-design
npm ci --prefix scripts/lint
npm ci --prefix runtime
D="$(mktemp -d)"
A=study-mock/server/artwork
node "$A/check-vector.mjs" "$D"
npm --prefix plugins/study-material-design run build
node study-mock/scripts/studio-artwork-e2e.mjs "$D"
python3 "$A/check-materials.py" "$D/materials.json"
python3 "$A/check-materials.py" "$D/holdout.json" --holdout
node "$A/check-load.mjs" "$D/load.json"
node scripts/sync-studio-core.mjs --check
node scripts/check.mjs --only plugins/study-material-design,study-mock/server --json "$D/check.json"
```

额外照片检查需将 [OpenCV 的样本](https://github.com/opencv/opencv/tree/4.x/samples/data) 中 fruits、baboon、building、butterfly、squirrel_cls 五张 .jpg 放到单独目录。执行 `python3 study-mock/server/artwork/check-sr.py /path/to/data /tmp/sr.json`，脚本校验原文件 Git blob。素材目录每类按文件名排序，前两张 15×2 用于调试，余下 53 张用于留出验证。质量断言为诚实三件套（2026-12-20 重构，理由见 check-sr.py 头注释）：灾难哨兵 PSNR 下限、强边缘锐度显著优于双三次、平色区不发明噪声；不再使用原始 PSNR 增益——感知取向模型在感知-失真权衡下会被其误罚，且旧断言对 65% 双三次基底的ESPCN 近似循环论证。以后变更参数须补新盲测集。目标是对照原图的结构保真，不代表人眼感受、字形正确或实际印刷质量。check-load 为同一文件串行 30 次，仅测本机子进程层。

## 生产验收

执行 `node study-mock/server/artwork/release.mjs --template > /tmp/release.json`，录入证据后运行 `node study-mock/server/artwork/release.mjs /tmp/release.json`。失败退出 1。不要把含用户素材或个人信息的验收记录提交到代码库。

1. 记录待验版本和技术报告，确认目标镜像构建、字体加载、离线回归、工作台操作、原生生图审批和隔离检查通过。全仓检查遗留问题要由维护者处理或明确记录。技术记录不可以只有自报结论。
2. 六类各 5 张独立授权样本，两人分开对照原件，10 倍查断笔、粘连、色块、人物变化与接缝。核对清单原文、尺寸和留白。关键错误零容忍。记录「采用」「保留原图」「退回」，保留原图需有合理性证据。每组至少 4 张双人通过，总计至少 27 张。增加实际采用至少 18 张的要求，避免靠全部保留原图过关。
3. 条幅与易拉宝各有一次印厂打样合格凭据，确认工艺、安全区、可读性和现场观距。目标容器在至少 100 万像素输入下完成 30 次串行任务，全链路 P95 ≤10 秒，容器峰值 RSS/限额 ≤70%，单独并发探测须拒绝第二请求，无意外失败、OOM、越权或扣费。只填证据编号，脚本无法判断证据真实性。
4. 若真实样本、工艺或资源未过，保留现有生产流程。未来如需更强超分，以相同评测集核验推理延迟和退化样本后再选引擎。

## 代码与方法来源

- [ImageTracerJS 1.2.6](https://github.com/jankovicsandras/imagetracerjs) 原始 imagetracer.js Git blob 97f6558a304ff574e176067e1ca2edfd6c06186a。vendor/imagetracer.cjs 保留 Unlicense，整理尾部空白并移除 layeringstep 中未使用的局部变量。
- [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) 的 realesr-animevideov3-x4 ncnn 模型（param/bin 启动时校验 SHA-256，BSD-3 许可见 vendor/REALESRGAN-LICENSE），为插画/动画类平色内容训练，兼净化生成噪点。前任 TF-ESPCN 的 ESPCN_x2.pb（亮度-only、35% 校正量的增强插值）已退役移除，git 历史可查。
- [Infinite Canvas](https://github.com/basketikun/infinite-canvas) 和 [InvokeAI](https://github.com/invoke-ai/InvokeAI) 参考已有素材复用和分层操作。[VTracer](https://github.com/visioncortex/vtracer) 与 [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) 参考分色曲线和分块思路。上述四个项目未作为运行依赖。
