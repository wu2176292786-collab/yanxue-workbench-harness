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


if __name__ == "__main__":
    src = cv.imdecode(np.frombuffer(sys.stdin.buffer.read(), np.uint8), cv.IMREAD_UNCHANGED)
    if src is None or src.dtype != np.uint8 or src.ndim != 3 or src.shape[2] not in (3, 4):
        sys.exit(21)
    if src.shape[2] == 4 and np.any(src[:, :, 3] < 255):
        sys.exit(22)
    image = enhance(src[:, :, :3], load_net())
    ok, data = cv.imencode(".png", image, [cv.IMWRITE_PNG_COMPRESSION, 3])
    if not ok:
        sys.exit(23)
    sys.stdout.buffer.write(data.tobytes())
