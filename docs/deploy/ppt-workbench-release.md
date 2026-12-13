# 策划工作台 PPT 灰度发布配置

正式实例必须同时具备两项配置：一是只给指定租户开启「美化整套 PPT」，二是让云端预览和页图渲染使用镜像内的 OfficeKit。仅构建或注册 PPT 插件，不代表这两个功能已经开启。

用已经构建并验证的、含 `study-deck-studio` 的工作台镜像作为底座。这里不重新安装依赖，也不会调用模型：

```sh
: "${BASE_IMAGE:?指定本机已有且已验证的基础镜像}"
: "${PPT_PILOT_TENANT:?指定已核对的唯一灰度租户 ID}"
: "${PPT_PILOT_IMAGE:?指定新镜像标签}"
docker build --network none --pull=false \
  --build-arg BASE_IMAGE="$BASE_IMAGE" \
  --build-arg PPT_PILOT_TENANT="$PPT_PILOT_TENANT" \
  -f deploy/images/harness/PptPilot.Dockerfile -t "$PPT_PILOT_IMAGE" .
docker image inspect --format '{{.Id}}' "$PPT_PILOT_IMAGE"
```

- 构建要求明确指定一个租户，不支持 `all`；没有指定、插件未注册或 OfficeKit 缺失都会失败。
- 镜像 ID 仅用于 Spawner 的单账号灰度固定版本；账号必须与租户和既有的网关计费、回执灰度范围一致。不得改全站默认镜像，不改变积分规则、磁盘保护或正式数据。
- 验收顺序：确认可下载可编辑原稿、确认预览渲染页数与原稿一致、确认「美化整套 PPT」入口和预计积分出现。此步骤只做无生图检查。日后需要回滚，恢复原镜像 ID，并经管理台停止再启动目标实例，保留数据卷。
- 不把密钥、线上账号标识、生产数据或短时降磁盘门槛的测试配置带入仓库。本发布配置不涉及 A5 插画模型或其格式校验。
