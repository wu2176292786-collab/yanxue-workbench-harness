/**
 * Minimal .docx text extraction.
 *
 * A .docx is a zip; the document body lives in word/document.xml as WordprocessingML.
 * Text runs are <w:t> elements; paragraphs <w:p>, line breaks <w:br>, tabs <w:tab>.
 * Everything else (styles, field codes, drawings) is irrelevant to plain text.
 *
 * Implementation: treat the XML as text — replace structural tags with their
 * whitespace semantics, strip all remaining tags, decode the five XML entities.
 * This is NOT a general XML parser and doesn't need to be: word/document.xml
 * from every major producer (Word, WPS, LibreOffice, python-docx) nests text
 * inside w:t with no markup-bearing attributes that could survive stripping.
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

export function extractDocxText(buf: Buffer): string {
  let xml: Buffer | null;
  try {
    xml = extractZipEntry(buf, 'word/document.xml');
  } catch (err) {
    if (err instanceof ZipError) throw new DocxError(`无效的 docx 文件：${err.message}`);
    throw err;
  }
  if (!xml) throw new DocxError('无效的 docx 文件：缺少 word/document.xml');

  let text = xml.toString('utf8');
  // Structural whitespace BEFORE tag stripping.
  text = text
    .replace(/<w:tab\s*\/>/g, '\t')
    .replace(/<w:br\s*\/>/g, '\n')
    .replace(/<w:cr\s*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    // table cells/rows keep tabular separation readable as plain text
    .replace(/<\/w:tc>/g, '\t')
    .replace(/<\/w:tr>/g, '\n')
    // strip every remaining tag (w:t itself included — its CONTENT survives)
    .replace(/<[^>]+>/g, '');

  text = decodeXmlEntities(text);
  // Normalize: collapse runs of blank lines, trim trailing whitespace per line.
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
