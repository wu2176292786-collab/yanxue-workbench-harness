"""Local ESPCN ×2 luminance inference. No downloads, no user-controlled paths."""
import hashlib
import os
import sys
from pathlib import Path

os.environ["OPENCV_IO_MAX_IMAGE_PIXELS"] = "4194304"
os.environ["OPENCV_IO_MAX_IMAGE_WIDTH"] = "8192"
os.environ["OPENCV_IO_MAX_IMAGE_HEIGHT"] = "8192"
import cv2 as cv
import numpy as np

cv.setNumThreads(1)


def varint(buf, i):
    value = shift = 0
    while buf[i] >= 128:
        value |= (buf[i] & 127) << shift
        i += 1
        shift += 7
    return value | (buf[i] << shift), i + 1


def load_net():
    # OpenCV's TF importer cannot consistently read DepthToSpace across versions.
    # Keep the original convolution weights. Perform the final permutation below.
    buf = (Path(__file__).parent / "vendor" / "ESPCN_x2.pb").read_bytes()
    if hashlib.sha256(buf).hexdigest() != "59f77351e1d7c0057bf6fe088b4a8a07e42c468c8c8aebb674a6b4ea1823221d":
        raise RuntimeError("Unexpected model")
    i, graph = 0, bytearray()
    while i < len(buf) and buf[i] == 10:
        start = i
        size, i = varint(buf, i + 1)
        end = i + size
        length, offset = varint(buf, i + 1)
        name = buf[offset:offset + length]
        if name not in (b"DepthToSpace", b"NHWC_output", b"NCHW_output"):
            graph.extend(buf[start:end])
        i = end
    return cv.dnn.readNetFromTensorflow(np.frombuffer(graph, np.uint8))


def enhance(src, net, tile=256):
    # Reflect borders and crop overlapping tiles, as in Real-ESRGAN tile_process.
    h, w = src.shape[:2]
    y = cv.cvtColor(src, cv.COLOR_BGR2YCrCb)[:, :, 0].astype(np.float32) / 255
    pad = 8
    padded = cv.copyMakeBorder(y, pad, pad, pad, pad, cv.BORDER_REFLECT_101)
    dst = np.empty((2*h, 2*w), np.float32)
    for row in range(0, h, tile):
        for col in range(0, w, tile):
            part = padded[row:row+tile+2*pad, col:col+tile+2*pad]
            ph, pw = part.shape
            net.setInput(part[None, None, :, :])
            pred = net.forward()[0]
            if pred.shape != (4, ph, pw):
                raise RuntimeError("Invalid ESPCN output")
            full = pred.reshape(2, 2, ph, pw).transpose(2, 0, 3, 1).reshape(2*ph, 2*pw)
            dst[row*2:(row+tile)*2, col*2:(col+tile)*2] = full[pad*2:-pad*2, pad*2:-pad*2]
    # Back-project low-frequency error, preserving the source paper and brand colours.
    delta = y - cv.resize(dst, (w, h), interpolation=cv.INTER_AREA)
    dst += cv.resize(delta, (w*2, h*2), interpolation=cv.INTER_CUBIC)
    result = cv.resize(src, (2*w, 2*h), interpolation=cv.INTER_CUBIC)
    luma = cv.cvtColor(result, cv.COLOR_BGR2GRAY)
    correction = np.rint(dst*255).astype(np.int16) - luma
    for k in range(3):
        result[:, :, k] = np.clip(result[:, :, k].astype(np.int16) + correction, 0, 255)
    # Preserve the source structure: full residuals over-sharpened mixed layouts.
    # Retain 35% of the model correction, without blending between unrelated tiles.
    return cv.addWeighted(cv.resize(src,(w*2,h*2),interpolation=cv.INTER_CUBIC),0.65,result,0.35,0)


def crop_print(src, target):
    """Pick the busiest band as in crop-to-ratio.py. Support vertical as well as horizontal trims."""
    h, w = src.shape[:2]
    if abs((w/h)/target - 1) <= 0.005:
        return src
    vertical = w/h < target
    axis = src if vertical else src.transpose(1, 0, 2)
    count = round(w/target if vertical else h*target)
    if count < 8:
        sys.exit(24)
    gray = cv.cvtColor(axis, cv.COLOR_BGR2GRAY)
    small = cv.resize(gray, (64, min(len(axis), 512)), interpolation=cv.INTER_AREA)
    mean = small.mean(axis=1)
    weight = small.std(axis=1) + np.abs(mean - np.median(mean))
    center = (float(np.average(np.arange(len(weight)) + 0.5, weights=weight))/len(weight)
              if weight.sum() else 0.5)
    start = max(0, min(len(axis)-count, round(center*len(axis)-count/2)))
    cropped = axis[start:start+count]
    return cropped if vertical else cropped.transpose(1, 0, 2)


def fit(src, net, tw, th, max_pass_pixels=26000000, max_passes=4):
    # Chain ×2 passes until a uniform scale covers both target dimensions.
    # Never interpolate up beyond what the model produced: overshoot, then
    # INTER_AREA downscale and centre-crop to the exact target.
    h, w = src.shape[:2]
    need = max(tw / w, th / h)
    image, passes = src, 0
    while max(tw / image.shape[1], th / image.shape[0]) > 1:
        if passes >= max_passes or image.shape[0] * image.shape[1] > max_pass_pixels:
            print(f"cover unreachable: need x{need:.2f}, reached x{(2**passes)}", file=sys.stderr)
            sys.exit(24)
        image = enhance(image[:, :, :3], net)
        passes += 1
    scale = max(tw / image.shape[1], th / image.shape[0], 1e-9)
    if scale < 1:
        image = cv.resize(image, (max(tw, int(np.ceil(image.shape[1] * scale))), max(th, int(np.ceil(image.shape[0] * scale)))), interpolation=cv.INTER_AREA)
    ch, cw = image.shape[:2]
    top, left = (ch - th) // 2, (cw - tw) // 2
    if top < 0 or left < 0:
        sys.exit(24)
    return image[top:top + th, left:left + tw]


if __name__ == "__main__":
    src = cv.imdecode(np.frombuffer(sys.stdin.buffer.read(), np.uint8), cv.IMREAD_UNCHANGED)
    if src is None or src.dtype != np.uint8 or src.ndim != 3 or src.shape[2] not in (3, 4):
        sys.exit(21)
    if src.shape[2] == 4 and np.any(src[:, :, 3] < 255):
        sys.exit(22)
    net = load_net()
    if len(sys.argv) == 2:
        cropped = crop_print(src[:, :, :3], float(sys.argv[1]))
        if cropped.shape[0]*cropped.shape[1]*4 > 12000000:
            sys.exit(24)
        image = enhance(cropped, net)
    elif len(sys.argv) == 3 or (len(sys.argv) == 4 and sys.argv[3] == "crop"):
        tw, th = int(sys.argv[1]), int(sys.argv[2])
        if not (8 <= tw <= 20000 and 8 <= th <= 20000):
            print(f"target {tw}x{th} outside 8..20000px bound", file=sys.stderr)
            sys.exit(24)
        base = src[:, :, :3]
        if len(sys.argv) == 4:
            base = crop_print(base, tw/th)
        image = fit(base, net, tw, th)
    else:
        image = enhance(src[:, :, :3], net)
    ok, data = cv.imencode(".png", image, [cv.IMWRITE_PNG_COMPRESSION, 3])
    if not ok:
        sys.exit(23)
    sys.stdout.buffer.write(data.tobytes())
