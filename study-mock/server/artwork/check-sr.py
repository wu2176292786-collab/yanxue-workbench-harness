"""Offline regression set. Pass opencv/samples/data as the first parameter."""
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
    rows.append(dict(image=name,baseline=bic,espcn=score,gain=score-bic,maxTileDiff=seam,ms=ms))
print(json.dumps(rows,indent=2))
Path(sys.argv[2]).write_text(json.dumps(rows,indent=2))
assert max(r["maxTileDiff"] for r in rows)<=2
assert sum(r["gain"]>0 for r in rows)>=3 and sum(r["gain"] for r in rows)>=0
