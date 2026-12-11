from __future__ import annotations

import sys
from typing import Any

from .shared import (
    JsonArgumentParser,
    SkillError,
    add_blocks,
    apply_properties,
    atomic_save,
    emit,
    finite_number,
    non_empty_text,
    path_result,
    project_path,
    project_root,
    read_json_spec,
    reject_unknown,
    require_docx,
    run,
)


def parse_args() -> Any:
    parser = JsonArgumentParser(description="Create a DOCX document from a JSON specification.")
    parser.add_argument("--project-root", required=True)
    parser.add_argument("--output", required=True)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--spec-json")
    group.add_argument("--spec-file")
    parser.add_argument("--overwrite", action="store_true")
    return parser.parse_args()


def configure_defaults(document: Any, spec: Any, docx: Any) -> dict[str, Any]:
    if spec is None:
        spec = {}
    if not isinstance(spec, dict):
        raise SkillError("invalid_defaults", "defaults must be an object.")
    reject_unknown(spec, {
        "font", "east_asia_font", "font_size_pt", "heading_color", "heading_east_asia_font",
        "line_spacing_pt", "space_after_pt", "heading_color_title", "heading_sizes_pt",
    }, label="defaults")
    font = non_empty_text(spec.get("font", "Aptos"), label="defaults.font", maximum=100)
    east_asia = non_empty_text(spec.get("east_asia_font", "微软雅黑"), label="defaults.east_asia_font", maximum=100)
    size = finite_number(spec.get("font_size_pt", 11), label="defaults.font_size_pt", minimum=6, maximum=72)
    # study-manual patch: 公文式排版——标题用墨色而非主题蓝/彩色，正文用中文公文的
    # 固定行距而不是西式 1.5 倍行距。所有参数留在同一个受校验的 defaults 对象里。
    heading_color = non_empty_text(spec.get("heading_color", "000000"), label="defaults.heading_color", maximum=6)
    heading_east_asia = non_empty_text(spec.get("heading_east_asia_font", east_asia), label="defaults.heading_east_asia_font", maximum=100)
    if not all(character in "0123456789abcdefABCDEF" for character in heading_color):
        raise SkillError("invalid_heading_color", "defaults.heading_color must be a six-digit RGB hex value.")
    # 固定行距（磅）。公文标准：四号字 28-29pt、小四 26pt、五号 22pt 上下。
    # None 时保留模板默认倍数行距。
    line_spacing_pt = spec.get("line_spacing_pt")
    if line_spacing_pt is not None:
        line_spacing_pt = finite_number(line_spacing_pt, label="defaults.line_spacing_pt", minimum=8, maximum=96)
    space_after_pt = spec.get("space_after_pt", 2)
    space_after_pt = finite_number(space_after_pt, label="defaults.space_after_pt", minimum=0, maximum=40)
    heading_sizes = spec.get("heading_sizes_pt")
    if heading_sizes is not None:
        if not isinstance(heading_sizes, dict) or set(heading_sizes) - {"title", "h1", "h2", "h3"}:
            raise SkillError("invalid_heading_sizes", "defaults.heading_sizes_pt keys must be among title/h1/h2/h3.")
        heading_sizes = {key: finite_number(value, label=f"defaults.heading_sizes_pt.{key}", minimum=8, maximum=60) for key, value in heading_sizes.items()}
    styles = [document.styles["Normal"]]
    for style_name in ("Title", "Heading 1", "Heading 2", "Heading 3"):
        try:
            styles.append(document.styles[style_name])
        except KeyError:
            pass
    for style in styles:
        style.font.name = font
        style._element.get_or_add_rPr().rFonts.set(docx.oxml.ns.qn("w:eastAsia"), east_asia)
    document.styles["Normal"].font.size = docx.shared.Pt(size)
    normal_format = document.styles["Normal"].paragraph_format
    if line_spacing_pt is not None:
        # 固定值行距：python-docx 传 Length 对象即为「固定值」语义（exactly）。
        normal_format.line_spacing = docx.shared.Pt(line_spacing_pt)
    normal_format.space_after = docx.shared.Pt(space_after_pt)
    # 标题字号显式覆盖模板默认（公文层级靠字号而不是颜色）。
    size_by_style = {
        "Title": (heading_sizes or {}).get("title", 22),
        "Heading 1": (heading_sizes or {}).get("h1", 15),
        "Heading 2": (heading_sizes or {}).get("h2", 13),
        "Heading 3": (heading_sizes or {}).get("h3", 12),
    }
    for style_name in ("Title", "Heading 1", "Heading 2", "Heading 3"):
        try:
            style = document.styles[style_name]
        except KeyError:
            continue
        style.font.color.rgb = docx.shared.RGBColor.from_string(heading_color.upper())
        style.font.size = docx.shared.Pt(size_by_style[style_name])
        style.font.bold = True
        style.font.italic = False
        style.font.underline = False
        heading_fonts = style._element.get_or_add_rPr().rFonts
        # 模板的主题字体优先于显式字体。镜像内直接选择 TTC 中的简体家族。
        heading_fonts.attrib.pop(docx.oxml.ns.qn("w:eastAsiaTheme"), None)
        heading_face = "Noto Sans CJK SC" if sys.platform == "linux" and heading_east_asia in {"黑体", "SimHei"} else heading_east_asia
        heading_fonts.set(docx.oxml.ns.qn("w:eastAsia"), heading_face)
        heading_format = style.paragraph_format
        heading_format.space_before = docx.shared.Pt(10 if style_name != "Title" else 0)
        heading_format.space_after = docx.shared.Pt(6)
        heading_format.line_spacing = docx.shared.Pt(max(line_spacing_pt or 26, size_by_style[style_name] + 8))
        # study-manual patch: python-docx 模板的 Title 样式带一条主题色下边框线，
        # Heading 1/2 有时带下划线——全是「AI 网页蓝」味。公文标题只有字，没有线。
        style_format = style.element.get_or_add_pPr()
        for borders in style_format.findall(docx.oxml.ns.qn("w:pBdr")):
            style_format.remove(borders)
    return {
        "font": font, "east_asia_font": east_asia, "font_size_pt": size, "heading_color": heading_color,
        "line_spacing_pt": line_spacing_pt, "space_after_pt": space_after_pt,
    }


def configure_page(document: Any, spec: Any, docx: Any) -> dict[str, Any]:
    if spec is None:
        spec = {}
    if not isinstance(spec, dict):
        raise SkillError("invalid_page", "page must be an object.")
    reject_unknown(spec, {"orientation", "margins_cm"}, label="page")
    orientation = spec.get("orientation", "portrait")
    if orientation not in {"portrait", "landscape"}:
        raise SkillError("invalid_orientation", "page.orientation must be portrait or landscape.")
    margins = spec.get("margins_cm", {})
    if not isinstance(margins, dict):
        raise SkillError("invalid_margins", "page.margins_cm must be an object.")
    allowed = {"top", "right", "bottom", "left"}
    if set(margins) - allowed:
        raise SkillError("invalid_margins", "page.margins_cm contains unsupported keys.")
    applied = {name: finite_number(margins.get(name, 2.54), label=f"page.margins_cm.{name}", minimum=0.5, maximum=10) for name in allowed}
    for section in document.sections:
        section.orientation = (
            docx.enum.section.WD_ORIENT.LANDSCAPE
            if orientation == "landscape"
            else docx.enum.section.WD_ORIENT.PORTRAIT
        )
        # study-manual patch: the stock python-docx template is US Letter.
        # Chinese study handbooks print on A4, so set the paper size explicitly
        # instead of swapping whatever the template shipped with.
        if orientation == "landscape":
            section.page_width = docx.shared.Cm(29.7)
            section.page_height = docx.shared.Cm(21.0)
        else:
            section.page_width = docx.shared.Cm(21.0)
            section.page_height = docx.shared.Cm(29.7)
        section.top_margin = docx.shared.Cm(applied["top"])
        section.right_margin = docx.shared.Cm(applied["right"])
        section.bottom_margin = docx.shared.Cm(applied["bottom"])
        section.left_margin = docx.shared.Cm(applied["left"])
    return {"orientation": orientation, "margins_cm": applied}


def main() -> int:
    args = parse_args()
    root = project_root(args.project_root)
    output = project_path(args.output, root, label="--output", suffix=".docx")
    spec = read_json_spec(inline=args.spec_json, file_path=args.spec_file, root=root)
    reject_unknown(spec, {"properties", "defaults", "page", "blocks", "page_numbers", "header_text"}, label="document specification")
    blocks = spec.get("blocks")
    docx = require_docx()
    document = docx.Document()
    if "properties" in spec:
        apply_properties(document, spec["properties"])
    defaults = configure_defaults(document, spec.get("defaults"), docx)
    page = configure_page(document, spec.get("page"), docx)
    counts = add_blocks(document, blocks, root=root, docx=docx)
    # study-manual patch: 页眉——正式印发文件与裸文档的分水岭。
    # 小号灰字 + 下边框线，内容形如「文件名｜编制单位」。
    header_text = spec.get("header_text")
    if header_text:
        header_text = non_empty_text(header_text, label="header_text", maximum=200)
        for section in document.sections:
            header_paragraph = section.header.paragraphs[0]
            header_paragraph.text = ""
            run = header_paragraph.add_run(header_text)
            run.font.size = docx.shared.Pt(9)
            run.font.color.rgb = docx.shared.RGBColor.from_string("595959")
            header_paragraph.alignment = docx.enum.text.WD_ALIGN_PARAGRAPH.RIGHT
            p_pr = header_paragraph._p.get_or_add_pPr()
            borders = docx.oxml.OxmlElement("w:pBdr")
            bottom = docx.oxml.OxmlElement("w:bottom")
            bottom.set(docx.oxml.ns.qn("w:val"), "single")
            bottom.set(docx.oxml.ns.qn("w:sz"), "4")
            bottom.set(docx.oxml.ns.qn("w:color"), "A6A6A6")
            borders.append(bottom)
            p_pr.append(borders)
    if spec.get("page_numbers", False):
        for section in document.sections:
            paragraph = section.footer.paragraphs[0]
            paragraph.alignment = docx.enum.text.WD_ALIGN_PARAGRAPH.CENTER
            # study-manual patch: 公文式页码「— N —」。
            for affix in ("— ",):
                affix_run = paragraph.add_run(affix)
                affix_run.font.size = docx.shared.Pt(9)
            field = docx.oxml.OxmlElement("w:fldSimple")
            field.set(docx.oxml.ns.qn("w:instr"), "PAGE")
            paragraph._p.append(field)
            tail_run = paragraph.add_run(" —")
            tail_run.font.size = docx.shared.Pt(9)
    atomic_save(document, output, overwrite=args.overwrite)
    emit(
        {
            "ok": True,
            "operation": "create",
            **path_result(output, root),
            "blocks_written": sum(counts.values()),
            "block_counts": counts,
            "defaults": defaults,
            "page": page,
        }
    )
    return 0


if __name__ == "__main__":
    run("create", main)
