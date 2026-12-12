#!/usr/bin/env python3
"""把位图按目标宽高比裁切（上下裁，宽度全保留）。

用途：条幅 50:7、手环 10:1 等超宽物料。位图生图模型单次出不来这种比例
（上游压回约 2.4–2.9:1），提示词已要求内容集中在中央横向带，裁切即成品。

定位：按行像素方差找内容带，把裁切窗口对齐内容带中心；找不到（均匀底图）时
退回正中央。宁可保守居中，绝不为了对齐把内容裁掉一半。

用法：crop-to-ratio.py <输入 png/jpeg> <输出 png> <目标宽高比>
退出码：0 成功；2 输入不是图片或已窄于/等于目标比例（无需裁切）。
"""
import sys
from PIL import Image, ImageStat

def content_center_y(im):
    """行均值的绝对差分能量分布：内容带在哪里，返回其加权中心（0-1）。"""
    small = im.convert('L').resize((64, im.height if im.height < 512 else 512))
    w, h = small.size
    px = small.load()
    means = []
    energy = []
    for y in range(h):
        row = [px[x, y] for x in range(0, w, 4)]
        mean = sum(row) / len(row)
        var = sum((v - mean) ** 2 for v in row) / len(row)
        means.append(mean)
        energy.append(var ** 0.5)
    # 行内纹理（方差）+ 行亮度与整图中位行亮度的偏离：均匀色带没有行内纹理，
    # 但和净底的亮度差本身就是内容位置信号。
    ordered = sorted(means)
    median = ordered[len(ordered) // 2]
    energy = [e + abs(m - median) for e, m in zip(energy, means)]
    total = sum(energy)
    if total <= 0:
        return 0.5
    center = sum(i * e for i, e in enumerate(energy)) / total / max(h - 1, 1)
    return center

def main():
    src, dst, ratio_text = sys.argv[1], sys.argv[2], sys.argv[3]
    target = float(ratio_text)
    if target <= 1.0:
        print('只支持横幅裁切（目标宽高比必须大于 1）', file=sys.stderr)
        return 2
    im = Image.open(src)
    im.load()
    w, h = im.size
    current = w / h
    if current >= target * 0.995:
        # 已经比目标还宽（或基本一致）：裁切无意义，调用方应直接用原图。
        print(f'原图比例 {current:.3f} 已达到或超过目标 {target}，无需裁切', file=sys.stderr)
        return 2
    crop_h = max(1, round(w / target))
    if crop_h >= h:
        print(f'原图比例 {current:.3f} 已达到或超过目标 {target}，无需裁切', file=sys.stderr)
        return 2
    center = content_center_y(im)
    # 裁切窗口中心对齐内容带，但不许越界。
    mid = center * h
    top = int(round(mid - crop_h / 2))
    top = max(0, min(h - crop_h, top))
    cropped = im.crop((0, top, w, top + crop_h))
    if cropped.mode not in ('RGB', 'RGBA'):
        cropped = cropped.convert('RGB')
    cropped.save(dst, 'PNG')
    print(f'cropped {w}x{h} -> {w}x{crop_h} (target {target}, content center {center:.2f}, top {top})')
    return 0

if __name__ == '__main__':
    sys.exit(main())
