# 学生 A5 手册 PDF／Word 出件器

该镜像只负责文档排版和验证；不连项目库、图片模型、积分系统或文件发布接口。正式安装前，宿主须基于已鉴权的当前项目，读取草稿和采用的素材，用手册校验器核对两个版本与素材摘要。只能从可信进程传入素材字节，不能把 URL 或任意用户路径交给这里。输出进入受限目录，成功后重新核对版本再通过工作台的鉴权下载路径发布。

- 出件输入是受审查的学生版 JSON 与该册批准的插画。插画进预留图框，日期、题目、安全提醒、页码和可写区域留在 Word 正文里。
- 默认输出正式 20 页 A5（148 × 210 mm）PDF 和可编辑 Word；有待确认事项时拒绝正式导出。只有明确的校样调用带 `--proof`，每页有校样标记。
- 输入与工作目录隔离，运行时禁网；输出目录必须全新或空，验证失败不留下半份成品，不覆盖旧版。宿主可用 `manifest.json` 核实页数、输入版本和 SHA-256。
- 该镜像不需要 Docker socket、租户令牌或供应方凭据。不要把生产数据目录直接挂载进去。

在仓库根目录以非生产环境验证：

```sh
cd deploy/images/student-a5-renderer
wheel_dir=$(mktemp -d)
python3 -m pip download --only-binary=:all: --platform manylinux_2_28_x86_64 \
  --platform manylinux2014_x86_64 --python-version 3.12 --implementation cp --abi cp312 \
  --require-hashes -r layout/requirements-amd64.lock --dest "$wheel_dir"
font_dir=$(mktemp -d)
python3 prepare-fonts.py "$font_dir"
docker build --platform linux/amd64 --build-context "a5_wheels=$wheel_dir" \
  --build-context "a5_fonts=$font_dir" -t yx-student-a5-renderer:verify .
docker run --rm --platform linux/amd64 --network none --read-only --tmpfs /tmp:rw,size=384m \
  --mount "type=bind,source=$PWD,target=/app,readonly" \
  --entrypoint python3 yx-student-a5-renderer:verify -I -B /app/layout/tests/test_render.py -v
```

测试夹具为虚构项目，测试插画是合成色块，只证明插画落在指定页且不改变文字，不证明模型美化效果。
