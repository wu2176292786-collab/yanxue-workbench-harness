/**
 * 底图文字残留反检（M3）：模型有时不听「不要画字」的指令——倒置架构里
 * 底图出现任何文字都是缺陷（合成后会和我们的精确文字重影）。
 *
 * 注意任务形状：这不是校对（文字正确性已由程序合成保证），是反向检测——
 * 底图里「有没有」字。所以阈值设计宁宽勿严：宁可多报几个让界面提示，
 * 不漏掉真实残留。
 *
 * worker 单例复用：模型加载 ~3 秒一次成本，之后每张扫描几十毫秒级；
 * 扫描经队列串行——OCR 是 CPU 密集，并发扫只会互相拖慢。
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Worker } from 'tesseract.js';

const ocrdataDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'ocrdata');

export interface TextResidueScan {
  /** 高置信文字块数（置信度 ≥55 且非空白）。 */
  words: number;
  /** 识别到的字样片段（给人看的证据，截断）。 */
  sample: string;
  /** 整体置信度（tesseract 自评）。 */
  confidence: number;
  durationMs: number;
}

let workerPromise: Promise<Worker> | null = null;
let queue: Promise<unknown> = Promise.resolve();

export function ocrDataReady(): boolean {
  return existsSync(join(ocrdataDir, 'chi_sim.traineddata.gz'));
}

async function workerOf(): Promise<Worker> {
  if (!workerPromise) {
    if (!ocrDataReady()) throw new Error('ocr_data_missing');
    workerPromise = import('tesseract.js').then(({ createWorker }) =>
      createWorker('chi_sim', 1, { logger: () => {}, langPath: ocrdataDir, cacheMethod: 'none' }) as unknown as Worker);
  }
  return workerPromise;
}

interface OcrWord { text: string; confidence: number }
interface OcrLine { words?: OcrWord[] }
interface OcrParagraph { lines?: OcrLine[] }
interface OcrBlock { paragraphs?: OcrParagraph[] }

function collectWords(blocks: OcrBlock[] | undefined): OcrWord[] {
  const out: OcrWord[] = [];
  for (const b of blocks ?? []) {
    for (const p of b.paragraphs ?? []) {
      for (const l of p.lines ?? []) {
        for (const w of l.words ?? []) out.push(w);
      }
    }
  }
  return out;
}

/** 扫描底图文字残留。语言数据缺失时抛错——调用方决定降级策略（跳过扫描并如实记录，不是静默不扫）。 */
export async function scanTextResidue(image: Buffer): Promise<TextResidueScan> {
  const started = Date.now();
  const worker = await workerOf();
  // 串行队列：前一张没扫完，后一张排队
  const job = queue.then(() => worker.recognize(image, {}, { blocks: true, text: true }));
  queue = job.catch(() => {});
  const { data } = await job as { data: { text: string; confidence: number; blocks?: OcrBlock[] } };
  const words = collectWords(data.blocks).filter((w) => w.confidence >= 55 && w.text.trim().length > 0);
  const sample = (data.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return {
    words: words.length,
    sample,
    confidence: Math.round(data.confidence ?? 0),
    durationMs: Date.now() - started,
  };
}

/** 测试收尾用：释放 worker，避免句柄挂住测试进程。 */
export async function closeOcr(): Promise<void> {
  if (workerPromise) {
    const w = await workerPromise.catch(() => null);
    if (w) await w.terminate();
    workerPromise = null;
  }
}
