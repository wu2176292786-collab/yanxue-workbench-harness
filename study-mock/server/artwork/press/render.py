"""Offline RGB press proof. The only vector input is a server-outlined resvg document."""
import os
import sys
import json
import math
import sqlite3
import time
from pathlib import Path
from xml.etree import ElementTree
from reportlab import rl_config
from reportlab.graphics.svgpath import SvgPath
from reportlab.lib.colors import HexColor
from reportlab.pdfgen import canvas

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from upscale import cv, np, load_net, enhance4, crop_print

rl_config.useA85 = 0
MM = 72 / 25.4


class Rejected(Exception):
    pass


def decode(source):
    src = cv.imdecode(np.frombuffer(source, np.uint8), cv.IMREAD_UNCHANGED)
    if src is None or src.dtype != np.uint8 or src.ndim != 3 or src.shape[2] not in (3, 4):
        raise Rejected("请换用完整的 8 位彩色 PNG 或 JPEG 底图")
    if src.shape[2] == 4 and np.any(src[:, :, 3] < 255):
        raise Rejected("透明底图无法直接送印，请先铺底色")
    return src[:, :, :3]


def raster(source, w, h, progress):
    base = crop_print(decode(source), w / h)
    bh, bw = base.shape[:2]
    need = max(w / bw, h / bh)
    if need > 16:
        raise Rejected("裁切后需放大超过 16 倍，请换更大的原底图")
    steps = max(0, math.ceil(math.log(max(need, 1)) / math.log(4)))
    scale = 4 ** steps
    if scale == 1:
        return cv.resize(base, (w, h), interpolation=cv.INTER_AREA), scale, [bw, bh]
    net = load_net()
    # Work in source coordinates with a halo covering all cascaded convolution
    # receptive fields. Keep a single final canvas, never a full 16x intermediate.
    # Each tile samples the same global pixel grid, including partial edge tiles.
    # halo 必须盖住级联卷积感受野在源图像素里的足迹：单遍约 24px，
    # 两遍级联约 24+24/4≈30px（内部 tile 反射边同理），取 32 留余量。
    tile, pad = max(64, 1536 // scale), 32
    out = np.empty((h, w, 3), np.uint8)
    for top in range(0, bh, tile):
        for left in range(0, bw, tile):
            bottom, right = min(bh, top + tile), min(bw, left + tile)
            a, b = max(0, top - pad), max(0, left - pad)
            piece = base[a:bottom + pad, b:right + pad]
            for _ in range(steps):
                piece = enhance4(piece, net)
            y0, y1 = round(top*h/bh), round(bottom*h/bh)
            x0, x1 = round(left*w/bw), round(right*w/bw)
            ys = ((np.arange(y0, y1) + .5) * bh/h - a)*scale - .5
            xs = ((np.arange(x0, x1) + .5) * bw/w - b)*scale - .5
            xx, yy = np.meshgrid(xs.astype('f'), ys.astype('f'))
            out[y0:y1, x0:x1] = cv.remap(piece, xx, yy, cv.INTER_LINEAR, borderMode=cv.BORDER_REPLICATE)
            del piece, xx, yy
        progress(10 + round(74 * bottom/bh))
    return out, scale, [bw, bh]


def vectors(svg, spec):
    root = ElementTree.fromstring(svg)
    paths = []
    def visit(node, opacity=1):
        if 'transform' in node.attrib:
            raise Rejected("文字层含不支持的变换，请先检查模板")
        tag = node.tag.split('}')[-1]
        opacity *= float(node.get('opacity', 1))
        if tag in ('svg', 'g', 'defs'):
            for child in node:
                visit(child, opacity)
            return
        if tag != 'path':
            raise Rejected("文字层未完全转曲，已停止导出")
        path = SvgPath(node.attrib['d'])
        stroke = node.get('stroke', 'none')
        pen = float(node.get('stroke-width', 1)) if stroke != 'none' else 0
        if len(paths) >= spec['scrims']:
            x0, y0, x1, y1 = path.getBounds()
            sw, sh = spec['trimW'], spec['trimH']
            if min(x0-pen/2, sw-x1-pen/2) < sw*.005 or min(y0-pen/2, sh-y1-pen/2) < sh*.005:
                raise Rejected("文字轮廓进入成品边缘 0.5% 安全区，请缩短文字或调整尺寸")
        paths.append((path, node, opacity, pen))
    visit(root)
    if len(paths) < spec['scrims'] + spec['lines']:
        raise Rejected("转曲后文字行缺失，请检查字体")
    return paths


def draw_paths(c, paths):
    for shape, node, opacity, pen in paths:
        c.saveState()
        path = c.beginPath()
        points = iter(shape.points)
        for op in shape.operators:
            if op == 0:
                path.moveTo(next(points), next(points))
            elif op == 1:
                path.lineTo(next(points), next(points))
            elif op == 2:
                path.curveTo(*[next(points) for _ in range(6)])
            elif op == 3:
                path.close()
            else:
                raise Rejected("字形轮廓格式不支持")
        if pen:
            c.setStrokeColor(HexColor(node.attrib['stroke']))
            c.setStrokeAlpha(opacity * float(node.get('stroke-opacity', 1)))
            c.setLineWidth(pen)
            c.setLineJoin(1)
            c.drawPath(path, stroke=1, fill=0)
        c.setFillColor(HexColor(node.attrib['fill']))
        c.setFillAlpha(opacity * float(node.get('fill-opacity', 1)))
        c.drawPath(path, stroke=0, fill=1, fillMode=int(node.get('fill-rule') != 'evenodd'))
        c.restoreState()


def render(folder, jid):
    db = sqlite3.connect(folder/'press.db', timeout=5, isolation_level=None)
    def progress(n):
        r = db.execute("UPDATE jobs SET progress=?,updated=? WHERE id=? AND state='running'",
                       (n, int(time.time()*1000), jid))
        if not r.rowcount:
            raise Rejected('任务已停止')
    row = db.execute("SELECT spec,source,outlines FROM jobs WHERE id=? AND state='running'", (jid,)).fetchone()
    if not row:
        raise Rejected('任务已停止')
    spec = json.loads(row[0])
    paths = vectors(row[2], spec)
    progress(8)
    w, h = spec['width'], spec['height']
    if spec.get('engine') == 'desk-banner-v1':
        # Server-rendered, exact-size RGB only. Keep OpenCV's upload limits intact.
        from io import BytesIO
        from PIL import Image
        sizes = {(8000, 700): (23640, 2085), (12000, 1000): (35451, 2971)}
        if (sizes.get((spec['mmW'], spec['mmH'])) != (w, h) or paths or
                (spec['bleed'], spec['dpi'], spec['pageScale']) != (3, 75, 10)):
            raise Rejected('条幅尺寸、出血或分辨率不符合要求')
        with Image.open(BytesIO(row[1]), formats=['PNG']) as src:
            if src.size != (w, h) or src.mode != 'RGB':
                raise Rejected('条幅底图像素或色彩不符合要求')
            image = cv.cvtColor(np.asarray(src), cv.COLOR_RGB2BGR)
        scale, crop = 1, [w, h]
    elif spec.get('engine') == 'dual-v1':
        if os.environ.get('YX_PRESS_DUAL') != 'on':
            raise Rejected('双阶段印刷增强未启用，请使用标准制版或稍后重试')
        from dual import raster as dual_raster
        image, scale, crop = dual_raster(decode(row[1]), spec, folder/jid, progress, Rejected)
    else:
        image, scale, crop = raster(row[1], w, h, progress)
    progress(86)
    work = folder / jid
    jpeg = str(work/'base.jpg')
    opts = [cv.IMWRITE_JPEG_QUALITY, 96, cv.IMWRITE_JPEG_SAMPLING_FACTOR, cv.IMWRITE_JPEG_SAMPLING_FACTOR_444]
    if image is not None and not cv.imwrite(jpeg, image, opts):
        raise Rejected('底图写入失败，请检查印刷服务存储')
    split = image is None
    del image
    # Physical trim is exact in PDF units, independent of integer raster rounding.
    unit = MM / spec['pageScale']
    tw, th, bleed = spec['mmW']*unit, spec['mmH']*unit, spec['bleed']*unit
    pw, ph = tw + 2*bleed, th + 2*bleed
    pdf = work/'proof.pdf'
    c = canvas.Canvas(str(pdf), pagesize=(pw, ph), pageCompression=1, invariant=1,
                      trimBox=(bleed, bleed, pw-bleed, ph-bleed), bleedBox=(0, 0, pw, ph))
    if spec.get('engine') == 'desk-banner-v1':
        c.setTitle(f"Banner RGB {spec['mmW']} x {spec['mmH']} mm + 3 mm bleed | 1:10 | Print at 1000%")
        if spec['mmW'] == 12000:
            c.setSubject('Print at 1000%, disable fit to page. Trim to 12000 x 1000 mm.')
    else:
        c.setTitle('Image Studio RGB proof 1:'+str(spec['pageScale']))
    if split:
        boundary = pw * (w//2) / w
        c.drawImage(str(work/'base-0.jpg'), 0, 0, boundary, ph)
        c.drawImage(str(work/'base-1.jpg'), boundary, 0, pw-boundary, ph)
    else:
        c.drawImage(jpeg, 0, 0, pw, ph)
    c.translate(bleed, th + bleed)
    c.scale(tw / spec['trimW'], -th / spec['trimH'])
    draw_paths(c, paths)
    c.showPage()
    c.save()
    if pdf.stat().st_size > 128*1024*1024:
        raise Rejected('文件超过 128 MiB，请缩小尺寸')
    progress(98)
    result = dict(bytes=pdf.stat().st_size, scale=scale, crop=crop, paths=len(paths))
    if spec.get('engine') == 'desk-banner-v1':
        import hashlib
        result['digest'] = hashlib.sha256(pdf.read_bytes()).hexdigest()
    print(json.dumps(result))


if __name__ == '__main__':
    try:
        render(Path(sys.argv[1]), sys.argv[2])
    except Rejected as error:
        print(str(error))
        sys.exit(42)
