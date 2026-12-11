"""用真实 python-docx 检查目录域、书签和东亚字体优先级。"""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import docx
from docx.oxml.ns import qn

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'vendor/python'))
from dsh_office.documents.create_document import configure_defaults
from dsh_office.documents.shared import add_blocks


class LayoutTest(unittest.TestCase):
    def test_page_references_point_to_actual_headings(self):
        document = docx.Document()
        blocks = [{'type': 'title', 'text': '手册'}, {'type': 'heading', 'level': 1, 'text': '目录'},
                  {'type': 'contents'}, {'type': 'heading', 'level': 1, 'text': '安全须知'}]
        add_blocks(document, blocks, root=Path.cwd(), docx=docx)
        for position, title, target in [(2, '封面', 'chapter_1'), (3, '安全须知', 'chapter_4')]:
            entry = document.paragraphs[position]
            self.assertEqual(entry.text, title + '\t')
            field, = entry._p.xpath('w:fldSimple')
            self.assertEqual(field.get(qn('w:instr')), 'PAGEREF ' + target)
            self.assertIn(target, document._element.xpath('//w:bookmarkStart/@w:name'))
            tab, = entry._p.xpath('w:pPr/w:tabs/w:tab')
            self.assertEqual((tab.get(qn('w:val')), tab.get(qn('w:leader'))), ('right', 'dot'))

    def test_linux_heading_fonts(self):
        for requested, expected in [('黑体', 'Noto Sans CJK SC'), ('仿宋', '仿宋')]:
            document = docx.Document()
            with patch.object(sys, 'platform', 'linux'):
                configure_defaults(document, {'heading_east_asia_font': requested, 'east_asia_font': '宋体'}, docx)
            fonts = document.styles['Heading 1']._element.rPr.rFonts
            self.assertEqual(fonts.get(qn('w:eastAsia')), expected)
            self.assertIsNone(fonts.get(qn('w:eastAsiaTheme')))
            self.assertEqual(document.styles['Normal']._element.rPr.rFonts.get(qn('w:eastAsia')), '宋体')


if __name__ == '__main__':
    unittest.main()
