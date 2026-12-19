"""Thirty in-repo stress cases. Full mixed layouts, not blank backgrounds or OCR truth."""
import time
import json
import sys
from upscale import cv, np, load_net, enhance, Path
root = Path(__file__).resolve().parents[3] / "template-refs"
holdout = '--holdout' in sys.argv
net = load_net()
rows = []
for kind in sorted(root.iterdir()):
    if not kind.is_dir():
        continue
    samples = sorted(kind.glob('*.jpg'))
    for source in (samples[2:] if holdout else samples[:2]):
        ref = cv.imdecode(np.frombuffer(source.read_bytes(), np.uint8), cv.IMREAD_COLOR)
        h, w = ref.shape[0]//2, ref.shape[1]//2
        ref = ref[:h*2,:w*2]
        low = cv.resize(ref,(w,h),interpolation=cv.INTER_AREA)
        base = cv.resize(low,(w*2,h*2),interpolation=cv.INTER_CUBIC)
        start = time.perf_counter()
        sr = enhance(low,net)
        ms = round((time.perf_counter()-start)*1000)
        assert ref.shape == sr.shape
        bic, score = cv.PSNR(ref,base),cv.PSNR(ref,sr)
        rows.append(dict(image=str(source.relative_to(root)),baseline=bic,espcn=score,gain=score-bic,ms=ms))
Path(sys.argv[1]).write_text(json.dumps(rows,indent=2))
if holdout:
    assert len(rows)>=20
else:
    assert len(rows)==30 and len(set(r['image'].split('/')[0] for r in rows))==15
print(len(rows),sum(r['gain']>0 for r in rows),sum(r['gain'] for r in rows)/len(rows))
# Additional release check fixed before scoring withheld samples.
assert sum(r['gain'] for r in rows)>0 and sum(r['gain']>0 for r in rows)/len(rows)>=0.60
