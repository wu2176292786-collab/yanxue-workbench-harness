"""Local adapter: form the editable DOCX and only release a verified A5 DOCX/PDF pair."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from datetime import date
from tempfile import TemporaryDirectory
import unicodedata

from PIL import Image
from pypdf import PdfReader

# Support -I mode: only import this shipped module, never caller-supplied directories.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from booklet import Art, Workbook


class Reject(Exception):
    """Codes include field names and page numbers, never student or project values."""


def validate(d, proof=False):
    if not isinstance(d, dict) or type(d.get('schemaVersion')) is not int or d['schemaVersion'] != 1:
        raise Reject('unsupported_schema')
    def text(value, field, limit):
        if (not isinstance(value, str) or not value.strip() or len(value) > limit
                or any(unicodedata.category(c) in {'Cc', 'Cf', 'Cs'} for c in value)):
            raise Reject('invalid_text:' + field)

    def strings(values, field, low, high, limit):
        if not isinstance(values, list) or not low <= len(values) <= high:
            raise Reject('invalid_items:' + field)
        for i, value in enumerate(values):
            text(value, f'{field}[{i}]', limit)

    for k in ['sourceRevision', 'draftRevision']:
        if type(d.get(k)) is not int or d[k] < 0:
            raise Reject('invalid_revision:' + k)
    for k, n in [('projectId', 160), ('title', 26), ('grade', 12)]:
        text(d.get(k), k, n)
    if not isinstance(d.get('pending'), list):
        raise Reject('invalid_pending')
    if (d['pending'] or not d.get('date') or not d.get('venue')) and not proof:
        raise Reject('requires_confirmation')
    if d.get('venue') is not None:
        text(d['venue'], 'venue', 36)
    if d.get('date') is not None:
        try:
            if date.fromisoformat(d['date']).isoformat() != d['date']:
                raise ValueError
        except (ValueError, TypeError):
            raise Reject('invalid_date')
    strings(d.get('checklist'), 'checklist', 1, 8, 36)
    strings(d.get('safety'), 'safety', 1, 6, 54)
    strings(d.get('reflectionPrompts'), 'reflectionPrompts', 1, 3, 44)
    if not isinstance(d.get('schedule'), list) or not 1 <= len(d['schedule']) <= 8:
        raise Reject('invalid_items:schedule')
    for i, row in enumerate(d['schedule']):
        if not isinstance(row, dict) or not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', str(row.get('time'))):
            raise Reject(f'invalid_time:schedule[{i}]')
        text(row.get('activity'), f'schedule[{i}].activity', 32)
    if not isinstance(d.get('stations'), list) or len(d['stations']) != 5:
        raise Reject('requires_five_stations')
    seen = {'cover'}
    for i, s in enumerate(d['stations']):
        if not isinstance(s, dict) or not isinstance(s.get('id'), str) or not re.fullmatch(
                r'[A-Za-z0-9_-]{1,64}', s['id']) or s['id'].casefold() in seen:
            raise Reject(f'invalid_id:stations[{i}]')
        seen.add(s['id'].casefold())
        for k, n in [('title', 14), ('goal', 42), ('question', 42), ('evidencePrompt', 44)]:
            text(s.get(k), f'stations[{i}].{k}', n)
        if s.get('safety') is not None:
            text(s['safety'], f'stations[{i}].safety', 40)
        strings(s.get('steps'), f'stations[{i}].steps', 2, 3, 36)
        strings(s.get('recordPrompts'), f'stations[{i}].recordPrompts', 1, 3, 42)


def load_assets(directory, d):
    """Only approved bytes in a fresh, private staging directory; no external links."""
    if directory is None:
        return {}
    valid = {'cover'} | {s['id'] for s in d['stations']}
    result = {}
    if directory.is_symlink() or not directory.is_dir():
        raise Reject('invalid_asset_dir')
    for f in directory.iterdir():
        key = f.stem
        if (f.is_symlink() or not f.is_file() or f.suffix not in ('.png', '.jpg', '.jpeg')
                or key not in valid or key in result or f.stat().st_size > 12 * 1024 * 1024):
            raise Reject('invalid_asset')
        data = f.read_bytes()
        try:
            with Image.open(io.BytesIO(data), formats=('PNG', 'JPEG')) as im:
                if (im.width * im.height > 24_000_000 or min(im.size) < 32 or im.is_animated
                        or im.getexif().get(274, 1) != 1
                        or (im.format == 'PNG') != (f.suffix == '.png')):
                    raise Reject('invalid_image')
                width, height = im.size
                im.load()
        except (ValueError, OSError, Image.DecompressionBombError, AttributeError):
            raise Reject('invalid_image')
        result[key] = Art(data, width, height, hashlib.sha256(data).hexdigest())
    return result


def _norm(s):
    return ''.join(unicodedata.normalize('NFC', s).split())


def drawn_images(page):
    # Writer shares one XObject dictionary across pages. page.images therefore
    # includes pictures on *other* pages. Inspect actual paint commands.
    content = page.get_contents()
    if content is None:
        return []
    images = []
    for operands, op in content.operations:
        if op == b'Do':
            obj = page['/Resources']['/XObject'][operands[0]]
            if obj.get('/Subtype') == '/Image':
                images.append(obj)
    return images


def verify_pdf(pdf, plan, proof):
    reader = PdfReader(pdf)
    if len(reader.pages) != len(plan) or len(plan) != 20:
        raise Reject('layout_page_count:' + str(len(reader.pages)))
    for index, (page, spec) in enumerate(zip(reader.pages, plan), 1):
        mm = (float(page.mediabox.width) * 25.4 / 72, float(page.mediabox.height) * 25.4 / 72)
        if abs(mm[0] - 148) > .2 or abs(mm[1] - 210) > .2 or page.rotation != 0:
            raise Reject(f'layout_size:{index}')
        text = _norm(page.extract_text())
        if not text or ('校样请勿发放' in text) != proof:
            raise Reject(f'layout_proof:{index}')
        for j, expected in enumerate(spec['text']):
            if _norm(expected) not in text:
                raise Reject(f'layout_missing_text:{index}:{j}')
        resources = page['/Resources']
        fonts = resources.get('/Font', {})
        if not any('NotoSansCJKsc' in str(font.get_object().get('/BaseFont', ''))
                   for font in fonts.get_object().values()):
            raise Reject(f'layout_cjk_font:{index}')
        drawn = drawn_images(page)
        if len(drawn) != int('asset' in spec):
            raise Reject(f'layout_unexpected_art:{index}')
        if drawn:
            image = drawn[0]
            aspect = image['/Width'] / image['/Height']
            if abs(aspect / spec['aspect'] - 1) > .02:
                raise Reject(f'layout_art_aspect:{index}')
            spec['pdfDpi'] = round(72 * image['/Width'] / spec['placedWidthPt'])


def render(draft_path: Path, out: Path, assets: Path | None = None, proof: bool = False):
    if draft_path.stat().st_size > 512 * 1024:
        raise Reject('draft_size')
    raw = draft_path.read_bytes()
    d = json.loads(raw)
    validate(d, proof)
    images = load_assets(assets, d)
    if out.is_symlink() or (out.exists() and (not out.is_dir() or any(out.iterdir()))):
        raise Reject('output_not_empty')
    out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out.parent, prefix='.a5-') as path:
        job = Path(path).resolve()
        deliver = job / 'pair'
        deliver.mkdir()
        docx = deliver / 'handbook.docx'
        pdf = deliver / 'handbook.pdf'
        plan = Workbook(d, images, proof).build(docx)
        soffice = shutil.which('soffice') or shutil.which('libreoffice')
        if not soffice:
            raise Reject('office_unavailable')
        proc = subprocess.run([soffice, '-env:UserInstallation=' + (job / 'profile').as_uri(),
                               '--headless', '--norestore', '--convert-to', 'pdf:writer_pdf_Export',
                               '--outdir', str(deliver), str(docx)],
                              cwd=job, capture_output=True, timeout=45, check=False)
        if proc.returncode or not pdf.exists():
            raise Reject('office_conversion')
        verify_pdf(pdf, plan, proof)
        manifest = dict(schemaVersion=1, mode='proof' if proof else 'final', paper='A5',
                        widthMm=148, heightMm=210, pageCount=len(plan),
                        sourceRevision=d['sourceRevision'], draftRevision=d['draftRevision'],
                        draftSHA256=hashlib.sha256(raw).hexdigest(),
                        files={f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in [docx, pdf]},
                        assets={k: v.sha256 for k, v in images.items()},
                        pages=[{k: v for k, v in p.items() if k != 'text'} for p in plan])
        (deliver / 'manifest.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
        # One atomic rename on a single volume. Do not leave a partial file or overwrite a prior job.
        os.replace(deliver, out)
        return manifest


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--draft', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--assets', type=Path)
    parser.add_argument('--proof', action='store_true')
    args = parser.parse_args()
    try:
        result = render(args.draft, args.out, args.assets, args.proof)
        print(json.dumps(dict(ok=True, pageCount=result['pageCount'], mode=result['mode'],
                              files=list(result['files']), images=len(result['assets']))))
    except (Reject, ValueError, OSError, subprocess.TimeoutExpired) as err:
        print(json.dumps(dict(ok=False, code=str(err) if isinstance(err, Reject) else type(err).__name__)),
              file=sys.stderr)
        sys.exit(2)
