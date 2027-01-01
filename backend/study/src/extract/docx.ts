/**
 * Minimal .docx text extraction.
 *
 * A .docx is a zip; the document body lives in word/document.xml as WordprocessingML.
 * Text runs are <w:t> elements; paragraphs <w:p>, line breaks <w:br>, tabs <w:tab>.
 * Everything else (styles, field codes, drawings) is irrelevant to plain text.
 *
 * Implementation: treat the XML as text — replace structural tags with their
 * whitespace semantics, strip all remaining tags/comments/PIs/CDATA wrappers,
 * decode the five XML entities. word/document.xml from every major producer
 * (Word, WPS, LibreOffice, python-docx) nests text inside w:t.
 */
import { extractZipEntry, ZipError } from './zip.ts';

export class DocxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocxError';
  }
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&'); // must run LAST — it introduces no new entities
}

function isNameStart(cp: number): boolean {
  return cp === 0x3a || (cp >= 0x41 && cp <= 0x5a) || cp === 0x5f || (cp >= 0x61 && cp <= 0x7a)
    || (cp >= 0xc0 && cp <= 0xd6) || (cp >= 0xd8 && cp <= 0xf6) || (cp >= 0xf8 && cp <= 0x2ff)
    || (cp >= 0x370 && cp <= 0x37d) || (cp >= 0x37f && cp <= 0x1fff) || (cp >= 0x200c && cp <= 0x200d)
    || (cp >= 0x2070 && cp <= 0x218f) || (cp >= 0x2c00 && cp <= 0x2fef) || (cp >= 0x3001 && cp <= 0xd7ff)
    || (cp >= 0xf900 && cp <= 0xfdcf) || (cp >= 0xfdf0 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0xeffff);
}

function isNameChar(cp: number): boolean {
  return isNameStart(cp) || cp === 0x2d || cp === 0x2e || (cp >= 0x30 && cp <= 0x39) || cp === 0xb7
    || (cp >= 0x300 && cp <= 0x36f) || cp === 0x203f || cp === 0x2040;
}

function validXmlName(name: string): boolean {
  if (name.length === 0) return false;
  let first = true;
  for (let k = 0; k < name.length;) {
    const cp = name.codePointAt(k)!;
    if (cp >= 0xd800 && cp <= 0xdfff) return false; // lone surrogate
    if (first ? !isNameStart(cp) : !isNameChar(cp)) return false;
    k += cp > 0xffff ? 2 : 1;
    first = false;
  }
  return true;
}

const XML_ENCODINGS = '(?:UTF-8|utf-8|UTF-16|utf-16|UTF-16BE|UTF-16LE|US-ASCII|us-ascii|ISO-8859-1|iso-8859-1)';
const XML_DECL = new RegExp(`^xml[ \\t\\r\\n]+version[ \\t\\r\\n]*=[ \\t\\r\\n]*(?:"1\\.[0-9]+"|'1\\.[0-9]+')(?:[ \\t\\r\\n]+encoding[ \\t\\r\\n]*=[ \\t\\r\\n]*(?:"${XML_ENCODINGS}"|'${XML_ENCODINGS}'))?(?:[ \\t\\r\\n]+standalone[ \\t\\r\\n]*=[ \\t\\r\\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \\t\\r\\n]*$`);

/**
 * XML 1.0 well-formedness check for word/document.xml (Gate 4 复评 P1-N1).
 * Enforces: exactly one root element; only whitespace/comments/PIs outside it;
 * optional prolog XML declaration; no DOCTYPE/DTD (not used by OOXML producers
 * and rejected to keep entity expansion out of the parser); balanced element
 * stack; XML 1.0 NameStartChar/NameChar; strict end tags and attribute syntax;
 * quoted attributes with `=`, no raw `<` in values, no duplicate attribute names;
 * legal character/entity references; legal raw characters only.
 * This is intentionally not a DTD/schema validator.
 */
export function isWellFormedXml(input: string): boolean {
  let xml = input;
  if (xml.charCodeAt(0) === 0xfeff) xml = xml.slice(1);
  if (xml.length === 0) return false;

  // Raw characters must be legal XML 1.0 Char values; lone surrogates are invalid.
  for (let k = 0; k < xml.length; k++) {
    const c = xml.charCodeAt(k);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = xml.charCodeAt(k + 1);
      if (!(d >= 0xdc00 && d <= 0xdfff)) return false;
      k++;
      continue;
    }
    if (c >= 0xdc00 && c <= 0xdfff) return false;
    if (c === 0xfffe || c === 0xffff) return false;
    if (c <= 0x8 || c === 0xb || c === 0xc || (c >= 0xe && c <= 0x1f)) return false;
  }

  const isWs = (ch: string | undefined): boolean => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
  const validName = (name: string): boolean => validXmlName(name);
  const validCodePoint = (cp: number): boolean =>
    cp === 0x9 || cp === 0xa || cp === 0xd ||
    (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
  const validRefs = (text: string): boolean => {
    let pos = 0;
    while (pos < text.length) {
      const amp = text.indexOf('&', pos);
      if (amp === -1) return true;
      const semi = text.indexOf(';', amp + 1);
      if (semi === -1) return false;
      const ref = text.slice(amp + 1, semi);
      if (ref === 'amp' || ref === 'lt' || ref === 'gt' || ref === 'quot' || ref === 'apos') {
        pos = semi + 1;
        continue;
      }
      if (/^#x[0-9a-fA-F]+$/.test(ref)) {
        if (!validCodePoint(parseInt(ref.slice(2), 16))) return false;
      } else if (/^#[0-9]+$/.test(ref)) {
        if (!validCodePoint(parseInt(ref.slice(1), 10))) return false;
      } else {
        return false; // undeclared entity (e.g. &nbsp;) is not well-formed XML
      }
      pos = semi + 1;
    }
    return true;
  };

  const stack: string[] = [];
  let i = 0;
  const n = xml.length;
  let rootSeen = false;
  let rootClosed = false;

  while (i < n) {
    if (xml[i] === '<') {
      if (xml.startsWith('<!--', i)) {
        const e = xml.indexOf('-->', i + 4);
        if (e === -1) return false;
        const body = xml.slice(i + 4, e);
        if (body.includes('--') || body.endsWith('-')) return false; // '--' forbidden, and comment cannot end with '-'
        i = e + 3;
        continue;
      }
      if (xml.startsWith('<![CDATA[', i)) {
        if (stack.length === 0) return false;
        const e = xml.indexOf(']]>', i + 9);
        if (e === -1) return false;
        i = e + 3;
        continue;
      }
      if (xml.startsWith('<?', i)) {
        const e = xml.indexOf('?>', i + 2);
        if (e === -1) return false;
        const body = xml.slice(i + 2, e);
        let tEnd = 0;
        while (tEnd < body.length && !isWs(body[tEnd])) tEnd++;
        const target = body.slice(0, tEnd);
        if (!validName(target)) return false;
        // XML declaration: exact lowercase target, document start only, strict VersionInfo/EncodingDecl/SDDecl.
        if (target === 'xml') {
          if (i !== 0 || !XML_DECL.test(body)) return false;
        } else if (target.toLowerCase() === 'xml') {
          return false;
        }
        i = e + 2;
        continue;
      }
      // DTD/DOCTYPE is not used by WordprocessingML producers; reject rather than implement a DTD parser.
      if (xml.startsWith('<!DOCTYPE', i)) return false;
      if (xml.startsWith('</', i)) {
        i += 2;
        const closeStart = i;
        while (i < n && !isWs(xml[i]) && xml[i] !== '>') {
          if (xml[i] === '<' || xml[i] === '/' || xml[i] === '=' || xml[i] === '"' || xml[i] === "'") return false;
          i++;
        }
        const name = xml.slice(closeStart, i);
        if (!validName(name)) return false; // no whitespace is allowed before the end-tag name
        while (i < n && isWs(xml[i])) i++;
        if (xml[i] !== '>') return false;
        if (stack.length === 0 || stack.pop() !== name) return false;
        i++;
        if (stack.length === 0) rootClosed = true;
        continue;
      }
      // Start tag
      i++;
      const nameStart = i;
      while (i < n && !isWs(xml[i]) && xml[i] !== '>' && xml[i] !== '/') {
        if (xml[i] === '<' || xml[i] === '=' || xml[i] === '"' || xml[i] === "'") return false;
        i++;
      }
      const name = xml.slice(nameStart, i);
      if (!validName(name)) return false;
      if (stack.length === 0) {
        if (rootSeen || rootClosed) return false; // multiple roots
        rootSeen = true;
      }
      const attrs = new Set<string>();
      let selfClose = false;
      for (;;) {
        const wsStart = i;
        while (i < n && isWs(xml[i])) i++;
        if (i >= n) return false;
        if (xml[i] === '>') {
          i++;
          break;
        }
        if (xml[i] === '/') {
          if (xml[i + 1] !== '>') return false;
          i += 2;
          selfClose = true;
          break;
        }
        if (i === wsStart) return false; // attributes must be whitespace-separated
        const attrStart = i;
        while (i < n && !isWs(xml[i]) && xml[i] !== '=' && xml[i] !== '>' && xml[i] !== '/' && xml[i] !== '<' && xml[i] !== '"' && xml[i] !== "'") i++;
        const attrName = xml.slice(attrStart, i);
        if (!validName(attrName) || attrs.has(attrName)) return false;
        attrs.add(attrName);
        while (i < n && isWs(xml[i])) i++;
        if (xml[i] !== '=') return false;
        i++;
        while (i < n && isWs(xml[i])) i++;
        const quote = xml[i];
        if (quote !== '"' && quote !== "'") return false;
        i++;
        const valStart = i;
        while (i < n && xml[i] !== quote) {
          if (xml[i] === '<') return false; // raw '<' forbidden in attribute values
          i++;
        }
        if (i >= n) return false;
        if (!validRefs(xml.slice(valStart, i))) return false;
        i++;
      }
      if (selfClose) {
        if (stack.length === 0) rootClosed = true;
      } else {
        stack.push(name);
      }
      continue;
    }

    // Character data up to the next '<'
    const nextLt = xml.indexOf('<', i);
    const text = xml.slice(i, nextLt === -1 ? n : nextLt);
    i = nextLt === -1 ? n : nextLt;
    if (text.includes(']]>')) return false;
    if (!validRefs(text)) return false;
    if (stack.length === 0 && /[^ \t\r\n]/.test(text)) return false; // non-whitespace outside root
  }
  return rootSeen && rootClosed && stack.length === 0;
}

/**
 * Extract visible WordprocessingML text. When the worker already validated one
 * decompressed entry, pass that exact XML string as `documentXml` so validation
 * and extraction can never read two different ZIP entries.
 */
export function extractDocxText(buf: Buffer, documentXml?: string): string {
  let xmlText: string;
  if (documentXml !== undefined) {
    xmlText = documentXml;
  } else {
    let xml: Buffer | null;
    try {
      xml = extractZipEntry(buf, 'word/document.xml');
    } catch (err) {
      if (err instanceof ZipError) throw new DocxError(`无效的 docx 文件：${err.message}`);
      throw err;
    }
    if (!xml) throw new DocxError('无效的 docx 文件：缺少 word/document.xml');
    xmlText = xml.toString('utf8');
  }
  if (xmlText.charCodeAt(0) === 0xfeff) xmlText = xmlText.slice(1);

  let out = '';
  let i = 0;
  const n = xmlText.length;
  while (i < n) {
    if (xmlText[i] !== '<') {
      const next = xmlText.indexOf('<', i);
      const end = next === -1 ? n : next;
      out += decodeXmlEntities(xmlText.slice(i, end));
      i = end;
      continue;
    }
    if (xmlText.startsWith('<!--', i)) {
      const e = xmlText.indexOf('-->', i + 4);
      if (e === -1) { out += decodeXmlEntities(xmlText.slice(i)); break; }
      i = e + 3;
      continue;
    }
    if (xmlText.startsWith('<?', i)) {
      const e = xmlText.indexOf('?>', i + 2);
      if (e === -1) { out += decodeXmlEntities(xmlText.slice(i)); break; }
      i = e + 2;
      continue;
    }
    if (xmlText.startsWith('<![CDATA[', i)) {
      const e = xmlText.indexOf(']]>', i + 9);
      if (e === -1) { out += xmlText.slice(i + 9); break; }
      out += xmlText.slice(i + 9, e); // literal character data, no entity decoding
      i = e + 3;
      continue;
    }
    if (xmlText.startsWith('<!DOCTYPE', i)) {
      let j = i + 9;
      let bracket = 0;
      let quote: string | null = null;
      for (; j < n; j++) {
        const ch = xmlText[j];
        if (quote) { if (ch === quote) quote = null; continue; }
        if (ch === '"' || ch === "'") { quote = ch; continue; }
        if (ch === '[') { bracket++; continue; }
        if (ch === ']') { if (bracket > 0) bracket--; continue; }
        if (bracket > 0 && xmlText.startsWith('<!--', j)) {
          const e = xmlText.indexOf('-->', j + 4);
          if (e === -1) { j = n; break; }
          j = e + 2;
          continue;
        }
        if (bracket > 0 && xmlText.startsWith('<?', j)) {
          const e = xmlText.indexOf('?>', j + 2);
          if (e === -1) { j = n; break; }
          j = e + 1;
          continue;
        }
        if (ch === '>' && bracket === 0) break;
      }
      if (j >= n) { out += decodeXmlEntities(xmlText.slice(i)); break; }
      i = j + 1;
      continue;
    }
    if (xmlText[i] === '<') {
      let j = i + 1;
      let quote: string | null = null;
      for (; j < n; j++) {
        const ch = xmlText[j];
        if (quote) { if (ch === quote) quote = null; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') break;
      }
      if (j >= n) { out += decodeXmlEntities(xmlText.slice(i)); break; }
      const tag = xmlText.slice(i + 1, j);
      if (/^w:tab\s*\/$/.test(tag)) out += '\t';
      else if (/^w:(?:br|cr)\s*\/$/.test(tag)) out += '\n';
      else if (/^\/w:p\s*$/.test(tag)) out += '\n';
      else if (/^\/w:tc\s*$/.test(tag)) out += '\t';
      else if (/^\/w:tr\s*$/.test(tag)) out += '\n';
      i = j + 1;
      continue;
    }
  }

  // Normalize: collapse runs of blank lines, trim trailing whitespace per line.
  return out
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
