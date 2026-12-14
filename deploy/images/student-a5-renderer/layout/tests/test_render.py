"""Run from the package root: python3 -I -B layout/tests/test_render.py -v."""
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from docx import Document
from pypdf import PdfReader
from pypdf import PdfWriter
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'layout'))

import render
from booklet import Workbook, assessment_widths


def fixture(name='wetland'):
    return json.loads((ROOT / 'demo' / f'{name}.json').read_text(encoding='utf-8'))


@contextmanager
def job(d):
    with TemporaryDirectory() as folder:
        scope = Path(folder)
        source = scope / 'source.json'
        source.write_text(json.dumps(d, ensure_ascii=False), encoding='utf-8')
        yield source, scope / 'export'


class BoundaryTests(unittest.TestCase):
    def test_dynamic_columns(self):
        for n in range(1, 5):
            levels = ['甲', '乙', '丙', '丁'][:n]
            for width in [122, 158]:
                widths = assessment_widths(levels, width)
                self.assertEqual(sum(widths), width)
                self.assertEqual(len(widths), 1 + n)
                self.assertGreaterEqual(min(widths), 15)
            b = Workbook(fixture(), {}, True)
            b.start('test', '表格', '测试')
            b.table([['能力', *levels], ['比较', *(['□'] * n)]], assessment_widths(levels))
            self.assertEqual(len(b.doc.tables[0].columns), n + 1)
        for n in [0, 5]:
            with self.assertRaisesRegex(ValueError, 'assessment_level_count'):
                assessment_widths(['甲'] * n)

    def test_pending_and_unknown_fields(self):
        for x in [{'pending': ['校方待复核']}, {'date': None}, {'venue': None}]:
            d = fixture() | x
            with self.assertRaisesRegex(render.Reject, 'requires_confirmation'):
                render.validate(d)
            render.validate(d, proof=True)
        for x in [{'date': '2027-02-29'}, {'title': '甲' * 27}, {'grade': '甲\n乙'}, {'safety': []},
                  {'draftRevision': -1}, {'sourceRevision': True}, {'checklist': ['甲'] * 9},
                  {'schedule': [{'time': '25:10', 'activity': '返校'}]}, {'stations': []}]:
            with self.assertRaises(render.Reject):
                render.validate(fixture() | x, proof=True)

    def test_unsafe_ids_and_assets(self):
        for bad in ['../B', 'COVER', 'B', 'a\\b', 'x/path', 'Ａ']:
            d = fixture()
            d['stations'][0]['id'] = bad
            with self.assertRaisesRegex(render.Reject, 'invalid_id'):
                render.validate(d)
        with TemporaryDirectory() as folder:
            f = Path(folder)
            image = f/'cover.png'
            Image.new('RGB', (64, 64), '#c8e0de').save(image)
            (f/'A.png').symlink_to(image)
            with self.assertRaisesRegex(render.Reject, 'invalid_asset'):
                render.load_assets(f, fixture())
        with TemporaryDirectory() as folder:
            f = Path(folder)
            (f/'A.png').write_bytes(b'not an image')
            with self.assertRaisesRegex(render.Reject, 'invalid_image'):
                render.load_assets(f, fixture())

    def test_failure_does_not_publish_or_overwrite(self):
        with job(fixture()) as (source, out):
            with patch.object(render.shutil, 'which', return_value=None):
                with self.assertRaisesRegex(render.Reject, 'office_unavailable'):
                    render.render(source, out)
            self.assertFalse(out.exists())
            out.mkdir()
            prior = out / 'handbook.pdf'
            prior.write_bytes(b'previous')
            with self.assertRaisesRegex(render.Reject, 'output_not_empty'):
                render.render(source, out)
            self.assertEqual(prior.read_bytes(), b'previous')


class PrintTests(unittest.TestCase):
    def test_two_verified_images_and_handwriting(self):
        draft = fixture()
        with job(draft) as (source, out):
            out.mkdir()  # an existing empty directory is valid
            assets = source.parent / 'art'
            assets.mkdir()
            Image.new('RGB', (1600, 1200), '#c8e0de').save(assets / 'cover.png')
            Image.new('RGB', (1200, 1600), '#d5b996').save(assets / 'B.png')
            m = render.render(source, out, assets, proof=True)
            self.assertEqual(m['pageCount'], 20)
            self.assertEqual(m['mode'], 'proof')
            self.assertEqual(set(m['assets']), {'cover', 'B'})
            pdf = PdfReader(out / 'handbook.pdf')
            self.assertEqual([i for i, p in enumerate(pdf.pages, 1) if render.drawn_images(p)], [1, 8])
            plain = source.parent / 'plain'
            render.render(source, plain, proof=True)
            plain_pdf = PdfReader(plain / 'handbook.pdf')
            artwork_labels = {
                '先画一画，这次出发，你最想看见什么？',
                '先猜一猜，用几笔画出你想到的样子。',
                '示意图，请以现场观察为准。',
            }
            for page_no, (illustrated, original) in enumerate(zip(pdf.pages, plain_pdf.pages), 1):
                a, b = (render._norm(p.extract_text()) for p in (illustrated, original))
                if page_no in (1, 8):
                    for label in artwork_labels:
                        a, b = a.replace(label, ''), b.replace(label, '')
                self.assertEqual(a, b, f'non-art text changed on page {page_no}')
            a, b = Document(plain / 'handbook.docx'), Document(out / 'handbook.docx')
            self.assertEqual([p.text for p in a.paragraphs if p.text and p.text not in artwork_labels],
                             [p.text for p in b.paragraphs if p.text and p.text not in artwork_labels])
            self.assertTrue(all('校样' in p.extract_text() for p in pdf.pages))
            for i, station in enumerate(draft['stations']):
                page_no = 6 + i * 2
                self.assertEqual(m['pages'][page_no-1]['key'], 'task:' + station['id'])
                self.assertEqual(m['pages'][page_no]['key'], 'record:' + station['id'])
                self.assertIn(station['title'], pdf.pages[page_no-1].extract_text())
                self.assertIn('我的现场记录', pdf.pages[page_no].extract_text())
            docx = Document(out / 'handbook.docx')
            self.assertEqual(len(docx.inline_shapes), 2)
            self.assertAlmostEqual(docx.sections[0].page_width.mm, 148, places=1)
            self.assertAlmostEqual(docx.sections[0].page_height.mm, 210, places=1)
            self.assertEqual(sum(p.paragraph_format.page_break_before is True for p in docx.paragraphs), 19)
            ruled = [p for p in docx.paragraphs if p._p.xpath('w:pPr/w:pBdr/w:between')]
            self.assertGreater(len(ruled), 30)
            self.assertTrue(all(p.paragraph_format.line_spacing.mm >= 7 for p in ruled))
            with ZipFile(out / 'handbook.docx') as f:
                digests = {hashlib.sha256(f.read(n)).hexdigest() for n in f.namelist()
                           if n.startswith('word/media/')}
                self.assertEqual(digests, set(m['assets'].values()))
                self.assertNotIn(b'TargetMode="External"', f.read('word/_rels/document.xml.rels'))
                self.assertIn(draft['stations'][1]['question'], f.read('word/document.xml').decode())
            self.assertNotIn('晚间', ''.join(p.extract_text() for p in pdf.pages))
            self.assertNotIn('住宿', ''.join(p.extract_text() for p in pdf.pages))

    def test_museum_no_art_and_tampered_pdf(self):
        d = fixture('museum')
        with job(d) as (source, out):
            m = render.render(source, out)
            self.assertEqual(m['mode'], 'final')
            self.assertEqual(m['assets'], {})
            pdf = PdfReader(out / 'handbook.pdf')
            all_text = ''.join(p.extract_text() for p in pdf.pages)
            for forbidden in ['校样', '湿地', '漏斗', '晚间', '住宿']:
                self.assertNotIn(forbidden, all_text)
            self.assertTrue(all(not render.drawn_images(p) for p in pdf.pages))
            b = Workbook(d, {}, False)
            plan = b.build(out / 'tamper.docx')
            plan[7]['text'].append('未写入的句子')
            with self.assertRaisesRegex(render.Reject, 'layout_missing_text:8'):
                render.verify_pdf(out / 'handbook.pdf', plan, False)
            writer = PdfWriter()
            writer.add_blank_page(width=415, height=594)
            writer.write(out / 'blank.pdf')
            with self.assertRaisesRegex(render.Reject, 'layout_page_count'):
                render.verify_pdf(out / 'blank.pdf', plan, False)

    def test_boundary_lengths_and_8_schedule_rows(self):
        d = fixture()
        d.update(title='题' * 26, grade='级' * 12, venue='馆' * 36, safety=['行' * 54] * 6,
                 checklist=['物' * 36] * 8, reflectionPrompts=['思' * 44] * 3,
                 schedule=[dict(time=f'{i+8:02}:00', activity='活' * 32) for i in range(8)])
        for i, s in enumerate(d['stations']):
            s.update(title='站' * 13 + str(i), goal='想' * 42, steps=['做' * 36] * 3,
                     question='问' * 42, evidencePrompt='证' * 44, safety='安' * 40,
                     recordPrompts=['写' * 42] * 3)
        with job(d) as (source, out):
            self.assertEqual(render.render(source, out)['pageCount'], 20)


if __name__ == '__main__':
    unittest.main()
