/**
 * 共享测量函数：在浏览器上下文里对一张幻灯片做布局测量。
 * 从 render.mjs 的 evaluate 体抽出来，供单页 spike 与多页 deck 共用。
 *
 * 元素约定：
 *   data-el="<id>"      元素稳定 ID（落成 PPTX 的 objectName）
 *   data-type="text|table|rect|image"
 *
 * 返回的坐标一律相对幻灯片画布，不是浏览器窗口。
 */
export function measureSlide({ selector, SLIDE_W, SLIDE_H }) {
  const slideEl = document.querySelector(selector);
  if (!slideEl) throw new Error(`找不到画布：${selector}`);
  const origin = slideEl.getBoundingClientRect();
  const round = (v) => Math.round(v * 100) / 100;
  const rel = (r) => ({
    x: round(r.left - origin.left),
    y: round(r.top - origin.top),
    width: round(r.width),
    height: round(r.height),
  });

  function extractLines(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const lines = [];
    let node;
    while ((node = walker.nextNode())) {
      const text = node.nodeValue || "";
      for (let i = 0; i < text.length; i++) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rects = range.getClientRects();
        if (!rects.length) continue;
        const r = rects[0];
        if (r.width === 0 && r.height === 0) continue;
        const last = lines[lines.length - 1];
        const overlap = last ? Math.min(last.bottom, r.bottom) - Math.max(last.top, r.top) : 0;
        const minH = Math.min(last ? last.bottom - last.top : 0, r.height) || 1;
        if (last && overlap / minH > 0.4) {
          last.text += text[i];
          last.left = Math.min(last.left, r.left);
          last.right = Math.max(last.right, r.right);
          last.bottom = Math.max(last.bottom, r.bottom);
        } else {
          lines.push({ text: text[i], top: r.top, bottom: r.bottom, left: r.left, right: r.right });
        }
      }
    }
    return lines.map((l) => ({
      text: l.text,
      x: round(l.left - origin.left),
      y: round(l.top - origin.top),
      width: round(l.right - l.left),
      height: round(l.bottom - l.top),
    }));
  }

  const elements = [];
  const nodes = Array.from(slideEl.querySelectorAll("[data-el]"));
  nodes.forEach((el, domIndex) => {
    const cs = getComputedStyle(el);
    const box = rel(el.getBoundingClientRect());
    const type = el.dataset.type || "text";
    const base = {
      elementId: el.dataset.el,
      elementType: type,
      domIndex,
      zIndex: cs.zIndex === "auto" ? domIndex : Number(cs.zIndex),
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      fontFamily: cs.fontFamily,
      fontSize: parseFloat(cs.fontSize),
      fontWeight: Number(cs.fontWeight),
      lineHeight: cs.lineHeight === "normal" ? null : parseFloat(cs.lineHeight),
      letterSpacing: cs.letterSpacing === "normal" ? 0 : parseFloat(cs.letterSpacing),
      color: cs.color,
      textAlign: cs.textAlign,
      text: (el.innerText || "").replace(/\s+/g, " ").trim(),
    };

    if (type === "text") {
      base.lines = extractLines(el);
      base.padding = {
        top: parseFloat(cs.paddingTop),
        right: parseFloat(cs.paddingRight),
        bottom: parseFloat(cs.paddingBottom),
        left: parseFloat(cs.paddingLeft),
      };
      base.borderLeftWidth = parseFloat(cs.borderLeftWidth);
      base.borderLeftColor = cs.borderLeftColor;

      // 段落 → 行内片段（叶子文本节点），保留每段的字号/字重/颜色/斜体
      const blockOf = (node) => {
        let cur = node.parentElement;
        while (cur && cur !== el) {
          const d = getComputedStyle(cur).display;
          if (/^(block|flex|list-item|table-cell|grid)$/.test(d)) return cur;
          cur = cur.parentElement;
        }
        return el;
      };
      const blocks = [];
      let current = null;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const text = node.nodeValue || "";
        if (!text.trim()) continue;
        const parent = node.parentElement;
        const pcs = getComputedStyle(parent);
        const owner = blockOf(node);
        if (!current || current.owner !== owner) {
          current = { owner, fragments: [] };
          blocks.push(current);
        }
        const range = document.createRange();
        range.selectNodeContents(node);
        const r = Array.from(range.getClientRects())[0];
        current.fragments.push({
          text,
          tag: parent.tagName.toLowerCase(),
          fontFamily: pcs.fontFamily,
          fontSize: parseFloat(pcs.fontSize),
          fontWeight: Number(pcs.fontWeight),
          fontStyle: pcs.fontStyle,
          color: pcs.color,
          letterSpacing: pcs.letterSpacing === "normal" ? 0 : parseFloat(pcs.letterSpacing),
          lineHeight: pcs.lineHeight === "normal" ? null : parseFloat(pcs.lineHeight),
          x: r ? round(r.left - origin.left) : null,
          y: r ? round(r.top - origin.top) : null,
          width: r ? round(r.width) : null,
          height: r ? round(r.height) : null,
        });
      }
      base.blocks = blocks;
    }

    if (type === "rect") {
      base.rect = {
        backgroundColor: cs.backgroundColor,
        borderTopWidth: parseFloat(cs.borderTopWidth),
        borderRightWidth: parseFloat(cs.borderRightWidth),
        borderBottomWidth: parseFloat(cs.borderBottomWidth),
        borderLeftWidth: parseFloat(cs.borderLeftWidth),
        borderColor: cs.borderTopColor,
        borderStyle: cs.borderTopStyle,
        borderRadius: parseFloat(cs.borderTopLeftRadius) || 0,
        opacity: parseFloat(cs.opacity),
      };
    }

    if (type === "table") {
      const table = el.querySelector("table");
      const cols = Array.from(table.querySelectorAll("col")).map((c) =>
        round(parseFloat(getComputedStyle(c).width))
      );
      const rows = Array.from(table.querySelectorAll("tr")).map((tr) => {
        const rb = rel(tr.getBoundingClientRect());
        return {
          y: rb.y,
          height: rb.height,
          isHeader: !!tr.querySelector("th"),
          cells: Array.from(tr.children).map((cell) => {
            const ccs = getComputedStyle(cell);
            const cb = rel(cell.getBoundingClientRect());
            return {
              text: (cell.innerText || "").trim(),
              x: cb.x,
              y: cb.y,
              width: cb.width,
              height: cb.height,
              fontSize: parseFloat(ccs.fontSize),
              fontWeight: Number(ccs.fontWeight),
              color: ccs.color,
              backgroundColor: ccs.backgroundColor,
              textAlign: ccs.textAlign,
              paddingLeft: parseFloat(ccs.paddingLeft),
              paddingRight: parseFloat(ccs.paddingRight),
            };
          }),
        };
      });
      base.table = { colWidths: cols, rows };
    }

    elements.push(base);
  });

  return {
    canvas: { width: SLIDE_W, height: SLIDE_H },
    slideRect: { x: 0, y: 0, width: SLIDE_W, height: SLIDE_H },
    userAgent: navigator.userAgent,
    elements,
  };
}
