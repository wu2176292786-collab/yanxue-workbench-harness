/**
 * Main-thread parse orchestrator (DESIGN §6): runs heavy extractors in a
 * worker thread with a hard timeout, truncates oversized text, classifies
 * PDF scan vs corrupt/encrypted, and returns a normalized outcome.
 */
import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from '../../config.ts';
import type { BidParseError, BidParseStatus } from '../types.ts';
import type { ParseKind } from '../files.ts';
import type { WorkerRequest, WorkerResponse } from './worker.ts';

export interface ParseOutcome {
  status: Extract<BidParseStatus, 'ready' | 'needs_ocr' | 'failed'>;
  markdown: string | null;
  lineCount: number | null;
  parseError: BidParseError | null;
  parser: string;
}

export interface ParseOptions {
  timeoutMs?: number;
  maxMarkdownChars?: number;
}

function workerUrl(): URL {
  const ts = new URL('./worker.ts', import.meta.url);
  if (existsSync(fileURLToPath(ts))) return ts;
  return new URL('./worker.js', import.meta.url);
}

type WorkerResult = WorkerResponse | { ok: false; code: 'timeout' | 'worker_error'; message: string };

function parseInWorker(kind: WorkerRequest['kind'], buf: Buffer, timeoutMs: number): Promise<WorkerResult> {
  return new Promise((resolve) => {
    let settled = false;
    let worker: Worker;
    const finish = (r: WorkerResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, code: 'timeout', message: `解析超时（超过 ${timeoutMs} ms）` });
      void worker.terminate();
    }, timeoutMs);
    try {
      worker = new Worker(workerUrl(), {
        workerData: { kind, bytes: new Uint8Array(buf) } satisfies WorkerRequest,
      });
    } catch (err) {
      finish({ ok: false, code: 'worker_error', message: `无法启动解析线程：${(err as Error).message}` });
      return;
    }
    worker.on('message', (msg: WorkerResponse) => {
      finish(msg);
      void worker.terminate();
    });
    worker.on('error', (err) => finish({ ok: false, code: 'worker_error', message: `解析线程错误：${err.message}` }));
    worker.on('exit', (code) => {
      if (!settled) finish({ ok: false, code: 'worker_error', message: `解析线程异常退出（${code}）` });
    });
  });
}

function decodeText(buf: Buffer): string {
  let s = buf.toString('utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  return s.replace(/\r\n?/g, '\n');
}

export async function parseSource(kind: ParseKind, buf: Buffer, opts: ParseOptions = {}): Promise<ParseOutcome> {
  const timeoutMs = opts.timeoutMs ?? config.bid.parseTimeoutMs;
  const maxChars = opts.maxMarkdownChars ?? config.bid.maxMarkdownChars;
  const parser = kind;

  let text: string;
  const warnings: string[] = [];

  if (kind === 'text' || kind === 'csv') {
    text = decodeText(buf);
  } else {
    const res = await parseInWorker(kind, buf, timeoutMs);
    if (!res.ok) {
      if (res.code === 'timeout') {
        return { status: 'failed', markdown: null, lineCount: null, parser, parseError: { code: 'bid_parse_timeout', message: res.message } };
      }
      const fixed: Record<string, string> = {
        corrupt_pdf: 'PDF 文件已损坏或不是有效的 PDF',
        encrypted_pdf: 'PDF 文件已加密，无法解析（请上传未加密的版本）',
        limit: '文件解压数据超出安全上限，无法解析',
        invalid_doc: '文件结构损坏或不是有效的 Office 文档，无法解析',
        unsupported: '不支持的文件类型',
        error: '解析过程发生异常，无法解析该文件',
      };
      const message = fixed[res.code] ?? '解析失败，无法解析该文件';
      const code = res.code === 'limit' ? 'bid_parse_limit' : 'bid_parse_failed';
      return { status: 'failed', markdown: null, lineCount: null, parser, parseError: { code, message, detail: res.code } as BidParseError };
    }
    text = res.text.replace(/\r\n?/g, '\n');
    warnings.push(...res.warnings);
  }

  if (kind === 'pdf' && text.replace(/\s+/g, '').length < 20) {
    return {
      status: 'needs_ocr',
      markdown: null,
      lineCount: null,
      parser,
      parseError: { code: 'bid_needs_ocr', message: 'PDF 几乎不含可提取的文字，可能是扫描件，请上传文字版文件' },
    };
  }

  let markdown = text;
  if (markdown.length > maxChars) {
    markdown = markdown.slice(0, maxChars);
    warnings.push(`解析文本超过上限（${maxChars} 字符），已截断`);
  }
  const lineCount = markdown.split('\n').length;
  const parseError: BidParseError | null = warnings.length > 0 ? { warnings } : null;
  return { status: 'ready', markdown, lineCount, parser, parseError };
}
