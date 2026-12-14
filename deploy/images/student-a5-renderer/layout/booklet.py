"""Editable A5 student workbook. No networking, model, billing, or storage logic."""
from __future__ import annotations

import io
from dataclasses import dataclass
from unicodedata import east_asian_width

from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_ROW_HEIGHT_RULE
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor

FONT = 'Noto Sans CJK SC'
TEAL, INK, MID, PALE = '175853', '203B3C', '3B655F', 'E7F2ED'
RUST, CREAM, RULE, WHITE = '8A471D', 'FFF0D8', '95B4A9', 'FFFFFF'
WIDTH = 122  # mm; 13 mm safe area on each side
PW = Mm(WIDTH).pt
RIGHT = WD_ALIGN_PARAGRAPH.RIGHT
CENTER = WD_ALIGN_PARAGRAPH.CENTER
LEFT = WD_ALIGN_PARAGRAPH.LEFT


@dataclass(frozen=True)
class Art:
    data: bytes
    width: int
    height: int
    sha256: str


def _xml(parent, name, **props):
    child = OxmlElement('w:' + name)
    for k, v in props.items():
        child.set(qn('w:' + k), str(v))
    parent.append(child)
    return child


def _font(run, size, color, bold):
    run.font.name = FONT
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = RGBColor.from_string(color)
    props = run._element.get_or_add_rPr()
    props.rFonts.set(qn('w:eastAsia'), FONT)
    props.rFonts.set(qn('w:hint'), 'eastAsia')
    _xml(props, 'lang', val='zh-CN', eastAsia='zh-CN')


def _fmt(p, before=0, after=0, line=18, align=LEFT, fill=None, indent=0):
    pf = p.paragraph_format
    pf.space_before, pf.space_after = Pt(before), Pt(after)
    pf.line_spacing = Pt(line)
    pf.widow_control = False
    pf.keep_with_next = False
    pf.alignment = align
    if indent:
        pf.left_indent = Pt(indent)
    if fill:
        _xml(p._p.get_or_add_pPr(), 'shd', fill=fill, val='clear')


def _rule(p, sides=('bottom',), color=RULE, space=1, thickness=5):
    b = _xml(p._p.get_or_add_pPr(), 'pBdr')
    for side in sides:
        _xml(b, side, val='single', sz=thickness, color=color, space=space)


def assessment_widths(levels, width=WIDTH):
    """One wide criterion column plus 1–4 equally sized response columns, in mm."""
    if not 1 <= len(levels) <= 4:
        raise ValueError('assessment_level_count')
    cell = min(22, (width - 46) // len(levels))
    if cell < 15:
        raise ValueError('assessment_too_narrow')
    return [width - cell * len(levels)] + [cell] * len(levels)


def _estimate_lines(s, width, size):
    # Reserve two Latin glyphs' worth to allow for CJK line-break rules.
    units = sum(1 if east_asian_width(c) in 'WFA' else .63 for c in s)
    return 1 + int(units // max(1, int(width / size) - 1))


class Workbook:
    """One explicit DOCX page break per logical transition, never a trailing break."""

    def __init__(self, draft, assets, proof):
        self.d, self.assets, self.proof = draft, assets, proof
        self.doc = Document()
        sec = self.doc.sections[0]
        sec.page_width, sec.page_height = Mm(148), Mm(210)
        sec.left_margin = sec.right_margin = Mm(13)
        sec.top_margin, sec.bottom_margin = Mm(12), Mm(14)
        sec.footer_distance = Mm(7)
        normal = self.doc.styles['Normal']
        normal.font.name = FONT
        normal.font.size = Pt(12)
        default_props = normal._element.get_or_add_rPr()
        default_props.rFonts.set(qn('w:eastAsia'), FONT)
        _xml(default_props, 'lang', val='zh-CN', eastAsia='zh-CN')
        normal.paragraph_format.space_after = Pt(0)
        for name, size, rank in [('册名', 26, 0), ('页标题', 20, 0), ('小标题', 13, 1)]:
            style = self.doc.styles.add_style(name, WD_STYLE_TYPE.PARAGRAPH)
            style.base_style = normal
            style.font.size, style.font.bold = Pt(size), True
            _xml(style._element.get_or_add_pPr(), 'outlineLvl', val=rank)
        _xml(self.doc.settings.element, 'doNotHyphenateInCaps')
        self.doc.core_properties.title = draft['title']
        self.doc.core_properties.author = ''
        self.doc.core_properties.comments = ''
        self.doc.core_properties.subject = '学生研学手册校样' if proof else '学生研学手册'
        self.pages = []
        self.current = None
        f = sec.footer.paragraphs[0]
        f.style = normal
        _fmt(f, line=14)
        f.paragraph_format.tab_stops.add_tab_stop(Mm(WIDTH), WD_TAB_ALIGNMENT.RIGHT)
        _font(f.add_run('校样　请勿发放' if proof else '学生研学手册'), 9, MID, False)
        _font(f.add_run('\t'), 9, MID, False)
        fld = _xml(f._p, 'fldSimple', instr='PAGE')
        _xml(_xml(fld, 'r'), 't').text = '1'
        _font(f.add_run('  /  20'), 9, MID, False)

    def text(self, s, size=12, color=INK, *, bold=False, line=None, before=0, after=0,
             fill=None, align=LEFT, indent=0, style=None):
        p = self.doc.add_paragraph(style=style)
        _fmt(p, before, after, line or size * 1.55, align, fill, indent)
        _font(p.add_run(s), size, color, bold)
        if s.strip():
            self.current['text'].append(s)
        return p

    def start(self, key, section, title, *, large=False, warm=False):
        self.current = {'page': len(self.pages) + 1, 'key': key, 'text': []}
        self.pages.append(self.current)
        tag = self.text('  ' + section, 11, WHITE, bold=True, line=25, fill=RUST if warm else TEAL)
        tag.paragraph_format.page_break_before = len(self.pages) > 1
        self.text(title, 26 if large else 20, RUST if warm else TEAL, bold=True,
                  before=13 if large else 8, after=9, line=37 if large else 30,
                  style='册名' if large else '页标题')

    def sub(self, s, *, warm=False, before=8, after=4):
        self.text(s, 13, RUST if warm else TEAL, bold=True, line=21, before=before,
                  after=after, style='小标题')

    def ruled(self, count, pitch=25):
        if pitch < 20:  # 20 pt = 7.05 mm
            raise ValueError('writing_pitch')
        # Word and Writer merge equal neighbouring paragraph borders. Draw
        # inside rules explicitly as well as the bottom edge of the group.
        for _ in range(count):
            _rule(self.text('', size=11, line=pitch), ('bottom', 'between'), space=0)

    def sketch(self, height, label=None):
        if label:
            self.text(label, 11, MID, before=7, after=5, line=18)
        # A native empty paragraph inside a frame remains a drawing area on paper.
        _rule(self.text('', line=height, after=4), ('top', 'left', 'bottom', 'right'), space=0)

    def art(self, key, height, placeholder):
        asset = self.assets.get(key)
        if asset is None:
            self.sketch(height - 29, placeholder)
            return
        box = self.doc.add_paragraph()
        # An EXACT inline picture line may clip the top of a tall image in
        # Word. Fit to a bounding box, let the line grow with the image.
        _fmt(box, before=6, line=10, align=CENTER)
        box.paragraph_format.line_spacing = 1.0
        scale = min((PW - 14) / asset.width, (height - 11) / asset.height)
        run = box.add_run()
        _font(run, 2, INK, False)
        shape = run.add_picture(io.BytesIO(asset.data), width=Pt(asset.width * scale),
                                height=Pt(asset.height * scale))
        shape._inline.docPr.set('descr', '主题插画' if key == 'cover' else '任务示意插画，不是现场观察记录')
        self.current['asset'] = key
        self.current['sourceDpi'] = int(72 / scale)
        self.current['placedWidthPt'] = round(asset.width * scale, 3)
        self.current['aspect'] = round(asset.width / asset.height, 6)

    def table(self, rows, widths, *, header=True, height=35, font=11.5, center=()):
        if sum(widths) != WIDTH or any(len(row) != len(widths) for row in rows):
            raise ValueError('invalid_column_widths')
        t = self.doc.add_table(rows=len(rows), cols=len(widths))
        t.autofit = False
        p = t._tbl.tblPr
        margins = _xml(p, 'tblCellMar')
        for side, twips in [('top', 32), ('bottom', 32), ('left', 80), ('right', 80)]:
            _xml(margins, side, w=twips, type='dxa')
        b = _xml(p, 'tblBorders')
        for side in ('top', 'bottom', 'left', 'right', 'insideH', 'insideV'):
            _xml(b, side, val='single', sz=4, color=RULE)
        for col, width in zip(t.columns, widths):
            col.width = Mm(width)
        for i, (row, data) in enumerate(zip(t.rows, rows)):
            head = header and not i
            row.height, row.height_rule = Pt(29 if head else height), WD_ROW_HEIGHT_RULE.AT_LEAST
            pr = row._tr.get_or_add_trPr()
            _xml(pr, 'cantSplit')
            if head:
                _xml(pr, 'tblHeader')
            for j, (cell, val) in enumerate(zip(row.cells, data)):
                cell.width = Mm(widths[j])
                cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
                _xml(cell._tc.get_or_add_tcPr(), 'shd', val='clear', fill=PALE if head else WHITE)
                line = cell.paragraphs[0]
                _fmt(line, line=18, align=CENTER if j in center else LEFT)
                _font(line.add_run(val), font, TEAL if head else INK, head)
                if val:
                    self.current['text'].append(val)

    def intro(self):
        d = self.d
        label = '学生研学手册　　' + d['grade']
        self.start('cover', label, d['title'], large=True)
        self.doc.paragraphs[-1].alignment = CENTER
        when = (d['date'] or '日期待确认') + '　' + (d['venue'] or '地点待确认')
        reserve = (37 * _estimate_lines(d['title'], PW, 26) + 19 * _estimate_lines(when, PW, 11.5))
        self.art('cover', 389 - reserve, '先画一画，这次出发，你最想看见什么？')
        self.text(when, 11.5, TEAL, bold=True, before=7, after=5, line=19, align=CENTER)
        _rule(self.text('班级　　　　　　　小组　　　　　姓名', size=11.5, line=32))
        self.start('guide', '出发前   /   使用指南', '翻到今天的第一站')
        self.text('听老师说清楚你们组从哪一站开始。先读左页的任务，再把看到的、量到的或画下来的证据留在右页。', after=10)
        self.table([['站点', '任务', '页码']] + [
            [str(i + 1).zfill(2), s['title'], f'{6 + i * 2}–{7 + i * 2}']
            for i, s in enumerate(d['stations'])], [18, 80, 24], height=38, center=(0, 2))
        self.sub('我们组的行走顺序', before=19)
        self.text('听到老师安排后，把站点编号填进圈里。', after=8)
        self.text('○　 →　 ○　 →　 ○　 →　 ○　 →　 ○', 15, TEAL, bold=True, align=CENTER, line=34, fill=PALE)
        self.start('checklist', '出发前   /   准备', '准备好了，就打个勾')
        self.text('每检查好一项，就在前面的方框里打勾。', after=10)
        self.table([['□', item] for item in d['checklist']], [13, 109], header=False,
                   height=42 if len(d['checklist']) < 7 else 34, center=(0,))
        self.sub('这次我最想弄清楚的是……', before=15)
        self.ruled(3 if len(d['checklist']) == 4 else 4 if len(d['checklist']) <= 5 else 2)
        if len(d['checklist']) <= 4:
            self.sub('出发前还想提醒同伴什么？', before=14)
            self.ruled(2 if len(d['checklist']) == 4 else 3)
        self.start('safety', '出发前   /   安全', '先和同伴说好', warm=True)
        for i, rule in enumerate(d['safety']):
            self.text(f'{i + 1:02}   {rule}', 12, INK, line=18, after=8)
        self.sub('遇到不确定的事，先停下，问老师。', warm=True, before=6)
        self.text('请听老师指认集合位置，再用自己的话写下来。', 11.5, RUST, line=20)
        self.ruled(2)
        if sum(_estimate_lines('01   ' + x, PW, 12) for x in d['safety']) <= 7:
            self.sub('和同伴演一演', warm=True, before=15)
            self.text('如果一抬头看不见小组了，你会怎么做？先说给老师听，再记下老师的提醒。')
            self.ruled(3)
        self.start('schedule', '出发前   /   行程', '今天怎么走？')
        self.text('活动开始前，和老师一起核对时间与地点。', after=10)
        self.table([['时间', '活动安排']] + [[s['time'], s['activity']] for s in d['schedule']],
                   [24, 98], height=37, center=(0,))
        n = len(d['schedule'])
        if n < 8:
            self.sub('老师补充的提醒', before=10)
            self.ruled(2 if n == 7 else 3 if n > 4 else 6)

    def station(self, s, index):
        ident = f'{index + 1:02}'
        self.start('task:' + s['id'], '探索站  ' + ident + '   /   动手做', s['title'])
        self.text(s['goal'], 12, MID, line=18, after=5)
        # Resolve space by adapting only the illustration, not body type or handwriting.
        goal = 18 * _estimate_lines(s['goal'], PW, 12)
        question = 21 * _estimate_lines(s['question'], PW, 14)
        steps = sum(18 * _estimate_lines('□  ' + a, PW, 12) + 5 for a in s['steps'])
        caution = 18 * _estimate_lines('提醒　' + s['safety'], PW, 11.5) + 7 if s.get('safety') else 0
        h = min(193, max(88, 504 - 143 - goal - question - steps - caution))
        self.art(s['id'], h, '先猜一猜，用几笔画出你想到的样子。')
        if s['id'] in self.assets:
            self.text('示意图，请以现场观察为准。', 9.5, MID, line=15, align=RIGHT)
        self.text(s['question'], 14, TEAL, bold=True, before=6, after=7, line=21)
        for action in s['steps']:
            self.text('□  ' + action, 12, line=18, after=5)
        if s.get('safety'):
            self.text('提醒　' + s['safety'], 11.5, RUST, line=18, before=7, fill=CREAM)
        self.start('record:' + s['id'], '探索站  ' + ident + '   /   留证据', '我的现场记录')
        self.text(s['evidencePrompt'], 12, TEAL, bold=True, line=19, after=4)
        prompts = s['recordPrompts']
        for i, q in enumerate(prompts):
            self.text(f'{i + 1}   {q}', 12, line=18, before=8)
            self.ruled(3 if len(prompts) == 1 else 2, 23)
        self.sketch({1: 205, 2: 152, 3: 91}[len(prompts)], '画下关键细节，用箭头标出你找到的线索。')

    def closing(self):
        self.start('group', '回顾   /   小组分享', '用证据讲一个发现')
        self.text('选一条有意思的记录，和组员一起试讲。请一位同伴听，看看还有哪里没讲清。', after=7)
        for q in ['我们在哪一站发现了什么？', '哪一页的记录能证明这一点？说出一个细节。', '同伴追问了什么？我们怎么回答？']:
            self.sub(q, before=9)
            self.ruled(3)
        self.start('assessment', '回顾   /   自评与互评', '今天的我做得怎样？')
        self.text('先自己选一格打勾，再请同伴说说他看到了什么。', after=12)
        levels = ['要帮忙', '能独立', '能教人']
        items = ['把任务说给同伴听', '如实记录现场细节', '用证据解释发现', '听完同伴的不同意见']
        self.table([['我能做到的事', *levels]] + [[item, *(['□'] * len(levels))] for item in items],
                   assessment_widths(levels), height=40, font=11, center=range(1, len(levels) + 1))
        self.sub('同伴看见我做得好的一件事', before=16)
        self.ruled(2)
        self.sub('下一次，我想试着这样做')
        self.ruled(2)
        self.start('reflection', '回顾   /   我的思考', '回看自己的记录')
        self.text('翻一翻前面的几页，找出能帮你回答问题的细节。', after=5)
        qs = self.d['reflectionPrompts']
        for i, q in enumerate(qs):
            self.text(f'{i + 1}   {q}', 12, TEAL, bold=True, before=11, line=19)
            self.ruled({1: 8, 2: 5, 3: 3}[len(qs)])
        self.start('extension', '回到学校   /   继续调查', '下一步，我来设计')
        self.text('从今天没弄明白的地方挑一个问题。想一想，怎样在老师的指导下找到答案？', after=4)
        self.sub('我还想问')
        self.ruled(2)
        self.sub('我打算怎样查证？需要谁的帮助？')
        self.ruled(3)
        self.sub('先画出你准备怎么记录')
        self.sketch(145)
        self.start('back', '研学手记', '留给未来的自己', large=True)
        self.text('翻到你最喜欢的一页。用一句话或一幅画，记住当时让你好奇的那个瞬间。', after=12)
        self.sketch(213)
        self.ruled(2)
        self.text('回到教室后，和一位没来过的同学分享。', 12, TEAL,
                  bold=True, before=18, line=24)

    def build(self, path):
        self.intro()
        for index, s in enumerate(self.d['stations']):
            self.station(s, index)
        self.closing()
        if len(self.pages) != 20:
            raise ValueError('invalid_page_count')
        self.doc.save(path)
        return self.pages
