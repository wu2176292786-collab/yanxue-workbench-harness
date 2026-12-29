"""Optional offline two-model raster path. Model files are staged at build time."""
import hashlib
import math
import sys
from pathlib import Path

MODELS = Path(__file__).parent / 'models'
REVISION = 'a00d55fee90e0f9435d5eaa86e76700df8199af8'
FILES = {
    'digital-art-4x.param': '2b8fb6e0ae4d2d85704ca08c119a2f5ea40add4f2ecd512eb7f4cd44b6127ed4',
    'digital-art-4x.bin': 'fe01c269cfd10cdef8e018ab66ebe750cf79c7af4d1f9c16c737e1295229bacc',
    'upscayl-lite-4x.param': '22174924330297357434ad21ed0af7f4b820008d2a502b492754d130d4142714',
    'upscayl-lite-4x.bin': '85ee266b632a765a725425ba6a5620c088c8aa2939a03063b2d83b3462724cc1',
}


def verify_models(fetch=False):
    for name, expected in FILES.items():
        path = MODELS / name
        if fetch and not path.exists():
            from urllib.request import urlopen
            MODELS.mkdir(exist_ok=True)
            with urlopen(f'https://raw.githubusercontent.com/upscayl/upscayl/{REVISION}/resources/models/{name}',
                         timeout=90) as response:
                data = response.read(10_000_000)
            if hashlib.sha256(data).hexdigest() != expected:
                raise ValueError(name)
            path.write_bytes(data)
        if fetch:
            path.chmod(0o644)
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError(name)


def net(name):
    import ncnn
    model = ncnn.Net()
    model.opt.num_threads = 2
    model.opt.use_vulkan_compute = False
    if model.load_param(str(MODELS / (name+'.param'))) or model.load_model(str(MODELS / (name+'.bin'))):
        raise ValueError(name)
    return model, 'data', 'output'


def stage(src, name, tile, halo, tick):
    from upscale import np, _infer_tile
    context = net(name)
    h, w = src.shape[:2]
    result = np.empty((4*h, 4*w, 3), np.uint8)
    for y in range(0, h, tile):
        for x in range(0, w, tile):
            a, b = max(x-halo, 0), max(y-halo, 0)
            patch = src[b:y+tile+halo, a:x+tile+halo, ::-1].astype(np.float32) / 255
            enhanced = _infer_tile(context, patch)
            ty, tx = (y-b)*4, (x-a)*4
            dest = result[y*4:(y+tile)*4, x*4:(x+tile)*4]
            core = enhanced[ty:ty+dest.shape[0], tx:tx+dest.shape[1], ::-1]
            dest[:] = np.clip(core*255 + .5, 0, 255)
            del core, enhanced, patch
        tick(min(y+tile, h)/h)
    return result


def split_raster(mid, w, h, mmw, mmh, work, progress, reject):
    from upscale import cv, np
    # Overlap in model space, but embed abutting images in one page. Keep both
    # passes on the same 192 px grid and discard the incomplete edge tiles.
    tile, halo = 192, 35
    n = mid.shape[1]
    cut = n // 2
    left_end = min(n, math.ceil(cut/tile)*tile + halo)
    right_begin = max(0, (cut//tile-1)*tile)
    bx, by = round(w*3/(mmw+6)), round(h*3/(mmh+6))
    preview = np.empty((round(7680*mmh/mmw), 7680, 3), np.uint8)
    for i, (start, end, lo, hi, width) in enumerate((
        (0, left_end, 0, cut, w//2), (right_begin, n, cut, n, w-w//2)
    )):
        block = stage(mid[:, start:end], 'upscayl-lite-4x', tile, halo,
                      lambda p: progress(46+round(37*(i+p)/2)))
        piece = cv.resize(block[:, 4*(lo-start):4*(hi-start)], (width, h), interpolation=cv.INTER_LANCZOS4)
        del block
        preview[:, i*3840:(i+1)*3840] = cv.resize(
            piece[by:h-by, 0 if i else bx:width-bx if i else width],
            (3840, preview.shape[0]), interpolation=cv.INTER_AREA)
        opts = [cv.IMWRITE_JPEG_QUALITY, 96, cv.IMWRITE_JPEG_SAMPLING_FACTOR, cv.IMWRITE_JPEG_SAMPLING_FACTOR_444]
        if not cv.imwrite(str(work/f'base-{i}.jpg'), piece, opts):
            raise reject('分块底图写入失败')
        del piece
    if not cv.imwrite(str(work/'base-8k.png'), preview):
        raise reject('8K 底图写入失败')


def raster(src, spec, work, progress, reject):
    from upscale import cv
    mmw, mmh = spec['mmW'], spec['mmH']
    w, h = spec['width'], spec['height']
    dpi = spec['dpi']
    hd = dpi == 150
    if hd and (mmh <= 0 or spec.get('bannerLayout') is not True or spec.get('compensate') or spec['dualTop'] != 0 or
               (mmw > 10000 and (mmw, mmh) != (12000, 1000)) or
               src.shape[:2] != (512, math.floor(512*mmw/mmh + .5))):
        raise reject('高清印刷仅支持已核对的独立排版条幅')
    if not (3000 <= mmw <= 12000 and 0 < mmh <= 1000 and 5 <= mmw/mmh <= 12 and
            dpi in (75, 150) and spec['bleed'] == 3 and
            (w, h) == tuple(math.ceil((mm+6)*dpi/25.4) for mm in (mmw, mmh)) and
            (hd or (w <= 32000 and w*h <= 100_000_000) or (mmw, mmh) == (12000, 1000))):
        raise reject('条幅尺寸与双阶段制版规格不符')
    top = spec['dualTop']
    sh, sw = src.shape[:2]
    ch = math.floor(sw * mmh/mmw + .5)
    if not isinstance(top, int) or not 0 <= top <= sh-ch:
        raise reject('原稿裁切位置已变化，请重新核对')
    if max(w/sw, h/ch) > 16 and not (spec.get('compensate') and (mmw, mmh) == (12000, 1000)
                                      and sw >= 2172 and ch >= 181):
        raise reject('裁切后原稿尺寸不足')
    verify_models()
    # Keep actual scenery around the selected band. Reflect only missing edges.
    # Limit the input of the second pass to a quarter of the final dimensions.
    mw, mh = math.ceil(w/4), math.ceil(h/4)
    edge = 12
    above, below = min(top, edge), min(sh-top-ch, edge)
    strip = src[top-above:top+ch+below]
    first = stage(cv.copyMakeBorder(strip, edge-above, edge-below, edge, edge, cv.BORDER_REFLECT),
                  'digital-art-4x', 80, 22, lambda p: progress(10+round(36*p)))
    rim = edge*4
    trim = first[rim:-rim, rim:-rim]
    dx, dy = round(3*trim.shape[1]/mmw), round(3*trim.shape[0]/mmh)
    bleed = first[rim-dy:first.shape[0]-rim+dy, rim-dx:first.shape[1]-rim+dx]
    mid = cv.resize(bleed, (min(mw, bleed.shape[1]), min(mh, bleed.shape[0])), interpolation=cv.INTER_AREA)
    del trim, bleed, first
    if hd:
        split_raster(mid, w, h, mmw, mmh, work, progress, reject)
        return None, 16, [sw, ch]
    enhanced = stage(mid, 'upscayl-lite-4x', 192, 35, lambda p: progress(46+round(37*p)))
    if enhanced.shape[:2] != (h, w):
        enhanced = cv.resize(enhanced, (w, h), interpolation=cv.INTER_LANCZOS4)
    bx, by = round(w*3/(mmw+6)), round(h*3/(mmh+6))
    preview = cv.resize(enhanced[by:h-by, bx:w-bx], (7680, round(7680*mmh/mmw)), interpolation=cv.INTER_AREA)
    if not cv.imwrite(str(work/'base-8k.png'), preview):
        raise reject('8K 底图写入失败')
    return enhanced, 16, [sw, ch]


if __name__ == '__main__':
    verify_models(fetch=sys.argv[1:] == ['--fetch'])
