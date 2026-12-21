#!/bin/bash
# 灵感图缓存种子(2026-12-18)——实例无外网,dsh-image-gen 的三个硬编码图源
# (jsdelivr/canghe/github-raw) 全部不可达,灵感面板因此永远 502。
# 本脚本把 spawner 宿主机的灵感镜像按插件磁盘缓存的命名契约
# (<sourceId>_<caseId>.<ext>)硬链接进每个实例卷的缓存目录。
# 硬链接零磁盘成本;缓存命中语义下种子文件永不被覆写,安全。
# 时机:新实例/新用户卷创建后、镜像数据更新后,都需重跑。
set -e
MIRROR=/root/yx-workbench-cloud/data/inspiration-mirror
SEED=/tmp/insp-seed
rm -rf "$SEED" && mkdir -p "$SEED"
for f in "$MIRROR"/awesome-gpt-image-2/case*.jpg; do
  num=$(basename "$f" .jpg | sed 's/^case//')
  cp "$f" "$SEED/awesome-gpt-image-2_${num}.jpg"
done
for f in "$MIRROR"/handraw-style/s-*.webp; do
  cp "$f" "$SEED/handraw-style_$(basename "$f")"
done
chown -R 10001:10001 "$SEED"
count=$(ls "$SEED" | wc -l)
echo "种子集: $count 文件 $(du -sh $SEED | cut -f1)"
volumes=0
for vol in /var/lib/docker/volumes/yx-tenant-*-data /var/lib/docker/volumes/yx-prewarm-*-data; do
  [ -d "$vol" ] || continue
  target="$vol/_data/home/.dsh/cache/dsh-image-gen/inspiration"
  mkdir -p "$target"
  cp -al "$SEED"/. "$target/" 2>/dev/null || cp -a "$SEED"/. "$target/"
  chown -R 10001:10001 "$vol/_data/home/.dsh" 2>/dev/null || true
  volumes=$((volumes+1))
done
echo "已播种 $volumes 个卷"
