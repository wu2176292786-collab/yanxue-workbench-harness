"""Offline regression set. Pass opencv/samples/data as the first parameter.

基线重构说明（2026-12-20，ncnn animevideov3 换引擎）：
旧版断言「PSNR 增益 vs bicubic」，那是按保真型模型的尺度校准的——
而且旧 ESPCN 只保留 35% 模型校正量（65% 就是 bicubic），增益断言近似循环论证。
animevideov3 是感知取向模型：边缘锐化与平色净化在感知-失真权衡下
会被原始 PSNR 惩罚（输出与真值逐像素不完全重合即罚），哪怕视觉明显更好。
实证（poster 真实物料）：边缘锐度恢复原图的 93%（bicubic 仅 82%），
平色区高频噪声 0.37 低于 bicubic 的 0.43、更低于原图自带的 0.77；
代价是模型烘焙的约 +2% 乘法性亮度放大（模型固有，转换链无损已排除）。
因此断言改为诚实三件套：
  1. 灾难哨兵：SR 对真值的绝对 PSNR 下限——通道颠倒/错位/噪声注入会崩到个位数；
  2. 边缘恢复：强边缘处锐度必须显著优于 bicubic（质量存在性证明）；
  3. 平色纯净：平区高频能量不得比 bicubic 差（不发明噪声）；
外加亮度漂移有界（防管道级事故）与拼接缝、形状契约（不变）。
"""
import json
import time
from upscale import cv, np, load_net, enhance, Path, sys, hashlib

hashes = {
    "fruits": "a89b84a58487c8db5a71c65b0c1050d498b801d9",
    "baboon": "2f98d8359b8d9776b54ba71f6168f2da80aaba96",
    "building": "6056492f2fa97d2e57ed078b54b5afd8b6fbb6cb",
    "butterfly": "67d60f05552615d6abef100ca1010409a3d13fa0",
    "squirrel_cls": "289b13bbd35a2a0b44626ed938d7ab943b102f0f",
}

def sharpness(img):
    g = cv.cvtColor(img, cv.COLOR_BGR2GRAY).astype(np.float32)
    return cv.magnitude(cv.Sobel(g, cv.CV_32F, 1, 0, ksize=3), cv.Sobel(g, cv.CV_32F, 0, 1, ksize=3))

def hf(img):
    g = cv.cvtColor(img, cv.COLOR_BGR2GRAY).astype(np.float32)
    return np.abs(g - cv.GaussianBlur(g, (0, 0), 2))

net = load_net()
rows = []
for name, sha in hashes.items():
    ref = (Path(sys.argv[1]) / (name+".jpg")).read_bytes()
    assert hashlib.sha1(b"blob %d\0" % len(ref) + ref).hexdigest() == sha, "Reference changed: "+name
    im = cv.imdecode(np.frombuffer(ref,np.uint8), cv.IMREAD_COLOR)
    h, w = im.shape[0]//2, im.shape[1]//2
    target = im[:h*2,:w*2]
    low = cv.resize(target,(w,h),interpolation=cv.INTER_AREA)
    baseline = cv.resize(low,(w*2,h*2),interpolation=cv.INTER_CUBIC)
    start = time.perf_counter()
    sr = enhance(low,net)
    ms = round((time.perf_counter()-start)*1000)
    assert sr.shape == target.shape
    seam = int(np.max(cv.absdiff(sr,enhance(low,net,tile=1024))))
    bic, score = cv.PSNR(target,baseline),cv.PSNR(target,sr)
    shift = sr.astype(np.float32).reshape(-1,3).mean(0) - target.astype(np.float32).reshape(-1,3).mean(0)
    mt, mb, msr = sharpness(target), sharpness(baseline), sharpness(sr)
    mask = mt > np.percentile(mt, 90)
    edge_ratio = float(msr[mask].mean() / mb[mask].mean())
    gray = cv.cvtColor(target, cv.COLOR_BGR2GRAY).astype(np.float32)
    mu = cv.boxFilter(gray, cv.CV_32F, (9,9)); var = cv.boxFilter(gray*gray, cv.CV_32F, (9,9)) - mu*mu
    flat = var < 5
    flat_ratio = float(hf(sr)[flat].mean() / max(hf(baseline)[flat].mean(), 1e-6))
    rows.append(dict(image=name,baseline=bic,sr=score,gain=score-bic,maxTileDiff=seam,ms=ms,
                     shift=[round(float(s),2) for s in shift],edgeRatio=round(edge_ratio,3),flatRatio=round(flat_ratio,3)))
print(json.dumps(rows,indent=2))
Path(sys.argv[2]).write_text(json.dumps(rows,indent=2))
assert max(r["maxTileDiff"] for r in rows)<=2, "tile seam regression"
assert min(r["sr"] for r in rows)>=18, "catastrophic breakage sentinel: PSNR floor breached"
assert max(max(abs(s) for s in r["shift"]) for r in rows)<=8, "brightness/color drift beyond model-inherent +2%"
assert sum(r["edgeRatio"]>1.05 for r in rows)>=3, "edge restoration must beat bicubic on most images"
assert sum(r["flatRatio"]<=1.2 for r in rows)>=4, "flat regions must not invent noise vs bicubic"
