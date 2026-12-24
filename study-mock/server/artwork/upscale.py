"""Local ncnn Real-ESRGAN animevideov3 ×4 inference. No downloads, no user-controlled paths.

为什么是这个模型：研学物料底图是 AI 生成的扁平插画——大面积平色、锐利边缘、
渐变，正是 animevideov3 的训练目标内容类。模型 1.25MB、全彩三通道，
纯 CPU 多线程在生产机型（AMD EPYC 8vCPU）实测 1024×1536→4096×6144 仅 8.8 秒。
前任 ESPCN ×2 只处理亮度通道且只保留 35% 校正量，本质接近增强插值，已退役。
"""
import hashlib
import os
import sys
from pathlib import Path

# 与入库归一化天花板对齐（attcap 后 4096×8192=33.5MP）——印刷链必须能 decode
# 平台可能存储的任何原稿；1K 时代的 4194304 在 2K 原稿（12.6MP）上全部撞墙。
os.environ["OPENCV_IO_MAX_IMAGE_PIXELS"] = "33554432"
os.environ["OPENCV_IO_MAX_IMAGE_WIDTH"] = "8192"
os.environ["OPENCV_IO_MAX_IMAGE_HEIGHT"] = "8192"
import cv2 as cv
import numpy as np

cv.setNumThreads(1)

PARAM_SHA256 = "850a248e7c14c27e5bd8cf7265113a9441036a7db63963bb8aa5169d788a435e"
BIN_SHA256 = "548a36f9c3f4ab8da56cd3b13badf23968bee207b396dad14d04b830e5f2ab2d"


def load_net():
    """Pinned vendored ncnn model. Returns (net, input_blob, output_blob)."""
    import ncnn

    vendor = Path(__file__).parent / "vendor"
    param = (vendor / "realesr-animevideov3-x4.param").read_bytes()
    weights = (vendor / "realesr-animevideov3-x4.bin").read_bytes()
    if hashlib.sha256(param).hexdigest() != PARAM_SHA256 or hashlib.sha256(weights).hexdigest() != BIN_SHA256:
        raise RuntimeError("Unexpected model")

    # Blob names are read out of the param graph, never hardcoded:
    # input blob = last token of the Input layer line, output = last token of the final layer.
    lines = [l.split() for l in param.decode().splitlines() if l.strip() and not l.startswith("7767517")]
    in_blob = out_blob = None
    for parts in lines:
        if parts[0] == "Input":
            in_blob = parts[-1]
            break
    out_blob = lines[-1][-1]

    net = ncnn.Net()
    # 串行队列一次只有一张在跑（调用方 running>=1 守门），线程可以给足。
    net.opt.num_threads = int(os.environ.get("YX_NCNN_THREADS") or min(8, os.cpu_count() or 4))
    net.opt.use_fp16_storage = False
    net.opt.use_fp16_arithmetic = False
    net.opt.use_packing_layout = True
    if net.load_param(str(vendor / "realesr-animevideov3-x4.param")) != 0:
        raise RuntimeError("param load failed")
    if net.load_model(str(vendor / "realesr-animevideov3-x4.bin")) != 0:
        raise RuntimeError("model load failed")
    return net, in_blob, out_blob


def _infer_tile(ctx, tile_rgb):
    """(h,w,3) float32 0..1 RGB tile -> (h*4,w*4,3) float32, one ncnn forward pass."""
    import ncnn

    net, in_blob, out_blob = ctx
    chw = np.ascontiguousarray(tile_rgb.transpose(2, 0, 1))
    ex = net.create_extractor()
    ex.input(in_blob, ncnn.Mat(chw))
    ret, out = ex.extract(out_blob)
    if ret != 0:
        raise RuntimeError("ncnn extract failed")
    arr = np.array(out)
    if arr.ndim == 3 and arr.shape[0] == 3:
        arr = arr.transpose(1, 2, 0)
    return arr


def enhance4(src, ctx, tile=192, pad=24):
    """Native ×4 super-resolution, tiled. src: uint8 BGR (h,w,3) -> uint8 BGR (4h,4w,3).

    拼接纪律（2026-12-19 基准实证）：只按「缺口」补反射边——内部 tile 零填充、
    图像边缘才镜像。直接把 pad 全量加在已含上下文的切片上会双重 padding，
    裁剪锚点错位，产出肉眼可见的接缝撕裂。
    """
    h, w = src.shape[:2]
    rgb = np.ascontiguousarray(src[:, :, ::-1]).astype(np.float32) / 255.0
    out = np.empty((h * 4, w * 4, 3), np.uint8)
    for y in range(0, h, tile):
        for x in range(0, w, tile):
            y1, x1 = min(y + tile, h), min(x + tile, w)
            sy0, sx0 = max(y - pad, 0), max(x - pad, 0)
            sy1, sx1 = min(y1 + pad, h), min(x1 + pad, w)
            part = rgb[sy0:sy1, sx0:sx1]
            pt, pl = pad - (y - sy0), pad - (x - sx0)
            pb, pr = pad - (sy1 - y1), pad - (sx1 - x1)
            part = np.pad(part, ((pt, pb), (pl, pr), (0, 0)), mode="reflect")
            up = _infer_tile(ctx, part)
            th, tw = (y1 - y) * 4, (x1 - x) * 4
            crop = up[pad * 4 : pad * 4 + th, pad * 4 : pad * 4 + tw]
            out[y * 4 : y * 4 + th, x * 4 : x * 4 + tw] = np.clip(crop * 255.0 + 0.5, 0, 255).astype(np.uint8)
    return np.ascontiguousarray(out[:, :, ::-1])


def enhance(src, ctx, tile=192):
    """Exact ×2 of the source, preserving the long-standing caller contract.

    ×4 native inference then INTER_AREA downscale: the overshoot-then-decimate
    path keeps model detail that direct ×2 resampling cannot represent.
    """
    h, w = src.shape[:2]
    up = enhance4(src, ctx, tile=tile)
    return cv.resize(up, (2 * w, 2 * h), interpolation=cv.INTER_AREA)


def crop_print(src, target):
    """Pick the busiest band as in crop-to-ratio.py. Support vertical as well as horizontal trims."""
    h, w = src.shape[:2]
    if abs((w / h) / target - 1) <= 0.005:
        return src
    vertical = w / h < target
    axis = src if vertical else src.transpose(1, 0, 2)
    count = round(w / target if vertical else h * target)
    if count < 8:
        sys.exit(24)
    gray = cv.cvtColor(axis, cv.COLOR_BGR2GRAY)
    small = cv.resize(gray, (64, min(len(axis), 512)), interpolation=cv.INTER_AREA)
    mean = small.mean(axis=1)
    weight = small.std(axis=1) + np.abs(mean - np.median(mean))
    center = (
        float(np.average(np.arange(len(weight)) + 0.5, weights=weight)) / len(weight) if weight.sum() else 0.5
    )
    start = max(0, min(len(axis) - count, round(center * len(axis) - count / 2)))
    cropped = axis[start : start + count]
    return cropped if vertical else cropped.transpose(1, 0, 2)


def fit(src, ctx, tw, th, max_pass_pixels=26000000, max_passes=2):
    # Chain ×4 passes until a uniform scale covers both target dimensions.
    # ×4 单遍即覆盖绝大多数印刷目标（条幅 7:1 源 3584px 单遍触 12MP 帽）；
    # 两遍 ×16 与旧 ×2 四遍同等的极限覆盖。超目标后 INTER_AREA 降采样+居中裁切，
    # 输出里没有任何「超过模型产出的向上插值」。
    h, w = src.shape[:2]
    need = max(tw / w, th / h)
    image, passes = src, 0
    while max(tw / image.shape[1], th / image.shape[0]) > 1:
        if passes >= max_passes or image.shape[0] * image.shape[1] > max_pass_pixels:
            print(f"cover unreachable: need x{need:.2f}, reached x{(4**passes)}", file=sys.stderr)
            sys.exit(24)
        image = enhance4(image[:, :, :3], ctx)
        passes += 1
    scale = max(tw / image.shape[1], th / image.shape[0], 1e-9)
    if scale < 1:
        image = cv.resize(
            image,
            (max(tw, int(np.ceil(image.shape[1] * scale))), max(th, int(np.ceil(image.shape[0] * scale)))),
            interpolation=cv.INTER_AREA,
        )
    ch, cw = image.shape[:2]
    top, left = (ch - th) // 2, (cw - tw) // 2
    if top < 0 or left < 0:
        sys.exit(24)
    return image[top : top + th, left : left + tw]


if __name__ == "__main__":
    src = cv.imdecode(np.frombuffer(sys.stdin.buffer.read(), np.uint8), cv.IMREAD_UNCHANGED)
    if src is None or src.dtype != np.uint8 or src.ndim != 3 or src.shape[2] not in (3, 4):
        sys.exit(21)
    if src.shape[2] == 4 and np.any(src[:, :, 3] < 255):
        sys.exit(22)
    net = load_net()
    if len(sys.argv) == 2:
        cropped = crop_print(src[:, :, :3], float(sys.argv[1]))
        if cropped.shape[0] * cropped.shape[1] * 4 > 12000000:
            sys.exit(24)
        image = enhance(cropped, net)
    elif len(sys.argv) == 3 or (len(sys.argv) == 4 and sys.argv[3] == "crop"):
        tw, th = int(sys.argv[1]), int(sys.argv[2])
        if not (8 <= tw <= 20000 and 8 <= th <= 20000):
            print(f"target {tw}x{th} outside 8..20000px bound", file=sys.stderr)
            sys.exit(24)
        base = src[:, :, :3]
        if len(sys.argv) == 4:
            base = crop_print(base, tw / th)
        image = fit(base, net, tw, th)
    else:
        image = enhance(src[:, :, :3], net)
    ok, data = cv.imencode(".png", image, [cv.IMWRITE_PNG_COMPRESSION, 3])
    if not ok:
        sys.exit(23)
    sys.stdout.buffer.write(data.tobytes())
