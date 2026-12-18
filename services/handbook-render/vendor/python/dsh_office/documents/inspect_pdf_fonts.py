"""Detect PDFs that would render as blank pages because no usable font was embedded.

2026-12-05 P0-2: the harness image had no Chinese fonts. LibreOffice substituted
``OpenSymbol`` (which has no CJK glyphs), so the PDF text layer existed but every
Chinese glyph was invisible. ``missingFonts`` alone cannot tell that apart from a
successful substitution (the DOCX still declares 宋体/黑体/Times New Roman), so
this module inspects the *rendered* PDF instead.

Read-only: opens the PDF, reads page font resources and a few pages of text.

Output (stdout, JSON):
  ok            bool   the PDF could be inspected
  pageCount     int
  fonts         [{baseFont, subtype, embedded, cjk, symbol}]
  hasCjkText    bool   extracted text contains CJK characters
  hasNonSymbolFont bool at least one embedded non-symbol font
  hasCjkFont    bool   at least one embedded CJK-capable font
  usable        bool   PDF is expected to render its text
  reason        str    ok | no_text_font | cjk_text_without_cjk_font | ...
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

from pypdf import PdfReader

CJK_TEXT_RE = re.compile(r"[㐀-䶿一-鿿豈-﫿]")

# BaseFont name hints for CJK-capable fonts (lowercase, non-alphanumeric removed).
CJK_FONT_HINTS = (
    "cjk",
    "sourcehan",
    "simsun",
    "simhei",
    "songti",
    "heiti",
    "stsong",
    "stheiti",
    "microsoftyahei",
    "pingfang",
    "wenquanyi",
    "arpl",
    "droidsansfallback",
    "notosanssc",
    "notoserifsc",
    "fangsong",
    "kaiti",
)
CJK_CID_ORDERINGS = {"gb1", "gb2", "gbt", "cns1", "cns2", "japan1", "japan2", "korea1"}
SYMBOL_HINTS = ("opensymbol", "symbol", "zapfdingbats", "wingdings", "webdings", "dingbats")


def _norm(value: object) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value).lower())


def _resolve(value):
    return value.get_object() if value is not None else None


def _page_resources(page):
    node = page
    seen: set[int] = set()
    while node is not None and id(node) not in seen:
        seen.add(id(node))
        resources = _resolve(node.get("/Resources"))
        if resources is not None:
            return resources
        node = _resolve(node.get("/Parent"))
    return None


def _font_record(font_obj):
    base_font = str(font_obj.get("/BaseFont") or "")
    subtype = str(font_obj.get("/Subtype") or "")
    desc_owner = font_obj
    if subtype == "/Type0":
        descendants = _resolve(font_obj.get("/DescendantFonts"))
        if descendants:
            try:
                desc_owner = _resolve(descendants[0])
            except Exception:  # malformed PDF, keep the top-level dict
                desc_owner = font_obj
    descriptor = _resolve(desc_owner.get("/FontDescriptor"))
    embedded = bool(
        descriptor
        and any(key in descriptor for key in ("/FontFile", "/FontFile2", "/FontFile3"))
    )
    cid_ordering = ""
    cid = _resolve(desc_owner.get("/CIDSystemInfo")) or (
        _resolve(descriptor.get("/CIDSystemInfo")) if descriptor else None
    )
    if cid:
        cid_ordering = _norm(cid.get("/Ordering") or "")

    name = _norm(base_font)
    cjk = any(hint in name for hint in CJK_FONT_HINTS) or cid_ordering in CJK_CID_ORDERINGS
    symbol = any(hint in name for hint in SYMBOL_HINTS)
    return {
        "baseFont": base_font,
        "subtype": subtype,
        "embedded": embedded,
        "cjk": cjk,
        "symbol": symbol,
    }


def inspect(path: Path) -> dict:
    reader = PdfReader(str(path))
    pages = list(reader.pages)
    fonts: dict[str, dict] = {}
    for page in pages:
        resources = _page_resources(page)
        if not resources:
            continue
        font_dict = _resolve(resources.get("/Font"))
        if not font_dict:
            continue
        try:
            entries = list(font_dict.items())
        except Exception:
            continue
        for _, value in entries:
            try:
                record = _font_record(_resolve(value))
            except Exception:
                continue
            key = record["baseFont"] + "|" + record["subtype"]
            fonts[key] = record

    # CJK appears early in these manuals; sampling keeps big documents cheap.
    sample = pages[:5] if len(pages) > 5 else pages
    text_parts = []
    for page in sample:
        try:
            text_parts.append(page.extract_text() or "")
        except Exception:
            continue
    text = "\n".join(text_parts)

    font_list = list(fonts.values())
    has_cjk_text = bool(CJK_TEXT_RE.search(text))
    has_non_symbol = any(f["embedded"] and not f["symbol"] for f in font_list)
    has_cjk_font = any(f["embedded"] and f["cjk"] for f in font_list)

    if has_cjk_text and not has_cjk_font:
        reason = "cjk_text_without_cjk_font"
    elif not has_non_symbol:
        reason = "no_text_font"
    else:
        reason = "ok"
    return {
        "ok": True,
        "pageCount": len(pages),
        "fonts": font_list,
        "sampleChars": len(text),
        "hasCjkText": has_cjk_text,
        "hasNonSymbolFont": has_non_symbol,
        "hasCjkFont": has_cjk_font,
        "usable": reason == "ok",
        "reason": reason,
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Inspect PDF font usability")
    parser.add_argument("--input", required=True)
    args = parser.parse_args(argv)
    path = Path(args.input)
    if not path.is_file():
        print(json.dumps({"ok": False, "error": f"not a file: {path}"}, ensure_ascii=False))
        return 2
    try:
        report = inspect(path)
    except Exception as error:  # inspection must never fail the caller
        print(json.dumps({"ok": False, "error": f"{type(error).__name__}: {error}"}, ensure_ascii=False))
        return 0
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
