/**
 * Minimal multipart/form-data parser used by the upload and plan-parse
 * endpoints. One file field + a handful of small text fields, body
 * already buffered by Fastify.
 *
 * Deliberately NOT a general multipart implementation — no streaming, no
 * nested content types, no content-transfer-encoding. Those don't occur in
 * browser/fetch uploads of a single image. Rejected shapes fail loudly with
 * invalid_multipart rather than being misparsed.
 */

export interface MultipartFile {
  fieldName: string;
  filename: string;
  contentType: string;
  data: Buffer;
}

export interface ParsedMultipart {
  files: MultipartFile[];
  fields: Record<string, string>;
}

export interface ParseMultipartOptions {
  /** Browser multipart filenames are raw UTF-8 bytes; pass 'utf8' to decode Chinese names. */
  filenameCharset?: 'latin1' | 'utf8';
}

function parseDisposition(value: string, filenameCharset: 'latin1' | 'utf8' = 'latin1'): { name: string | null; filename: string | null } {
  let name: string | null = null;
  let filename: string | null = null;
  for (const piece of value.split(';')) {
    const eq = piece.indexOf('=');
    if (eq === -1) continue;
    const key = piece.slice(0, eq).trim().toLowerCase();
    let val = piece.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1);
    }
    if (key === 'name') name = val;
    else if (key === 'filename') {
      filename = filenameCharset === 'utf8' ? Buffer.from(val, 'latin1').toString('utf8') : val;
    }
  }
  return { name, filename };
}

export function parseMultipart(body: Buffer, contentType: string, opts: ParseMultipartOptions = {}): ParsedMultipart {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  if (!match) throw new Error('invalid_multipart: missing boundary');
  const boundary = match[1] ?? match[2]!;
  if (!boundary) throw new Error('invalid_multipart: empty boundary');

  const delimiter = Buffer.from(`--${boundary}`, 'ascii');
  const files: MultipartFile[] = [];
  const fields: Record<string, string> = {};

  // Split the buffer on the boundary delimiter. Binary-safe scan.
  const parts: Buffer[] = [];
  let cursor = 0;
  let idx = body.indexOf(delimiter, cursor);
  while (idx !== -1) {
    const next = body.indexOf(delimiter, idx + delimiter.length);
    if (next === -1) break;
    parts.push(body.subarray(idx + delimiter.length, next));
    idx = next;
  }

  for (const rawPart of parts) {
    let part = rawPart;
    // Strip leading CRLF after boundary; a trailing "--" part terminator
    // appears as a part whose content starts with '--' — skip it.
    if (part.length >= 2 && part[0] === 0x2d && part[1] === 0x2d) continue;
    if (part.length >= 2 && part[0] === 0x0d && part[1] === 0x0a) {
      part = part.subarray(2);
    }
    // Strip trailing CRLF before the next boundary.
    if (part.length >= 2 && part[part.length - 2] === 0x0d && part[part.length - 1] === 0x0a) {
      part = part.subarray(0, part.length - 2);
    }
    if (part.length === 0) continue;

    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd === -1) throw new Error('invalid_multipart: part missing header terminator');
    const headerText = part.toString('latin1', 0, headerEnd);
    const data = part.subarray(headerEnd + 4);

    let disposition = '';
    let contentTypePart = 'application/octet-stream';
    for (const line of headerText.split('\r\n')) {
      const colon = line.indexOf(':');
      if (colon === -1) continue;
      const key = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      if (key === 'content-disposition') disposition = value;
      else if (key === 'content-type') contentTypePart = value.toLowerCase();
    }
    if (!disposition.toLowerCase().startsWith('form-data')) {
      throw new Error('invalid_multipart: part without form-data disposition');
    }
    const { name, filename } = parseDisposition(disposition, opts.filenameCharset);
    if (!name) throw new Error('invalid_multipart: part missing field name');
    if (filename !== null) {
      files.push({ fieldName: name, filename, contentType: contentTypePart, data: Buffer.from(data) });
    } else {
      fields[name] = data.toString('utf8');
    }
  }

  return { files, fields };
}
