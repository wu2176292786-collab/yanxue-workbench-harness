/**
 * 出稿自检：成品归档到清单行时，程序核对这张图和这一行要的东西对不对得上。
 *
 * 能确定算出来的才下结论：像素、和请求比例是否一致、和成品比例差多少、按成品尺寸折算的印刷精度。
 * 图上的文字对不对，程序现在读不了（没有接识别文字的模型）——如实标成「未自动核对」，并列出要逐字核对的文字，
 * 不假装检查过。自检不拦归档：结果记在这一行上，界面和助手都看得到。
 */
import { MATERIAL_PROMPTS } from './prompts.ts';
import type { MaterialSize } from './materials.ts';

export type CheckLevel = 'ok' | 'warn' | 'unknown';
export interface OutputCheck {
  at: number;
  assetId: string;
  pixels: { width: number; height: number } | null;
  items: { key: 'pixels' | 'ratio' | 'trim' | 'print' | 'text'; level: CheckLevel; text: string }[];
  /** 要人逐字核对的文字（会画进图里的字段）。 */
  texts: { label: string; value: string }[];
  /** 汇总：有任何一项 warn 就是 warn；否则有 unknown 就是 unknown。 */
  level: CheckLevel;
}

const ratioOf = (text: string): number | null => {
  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(text.trim());
  return match && Number(match[2]) > 0 ? Number(match[1]) / Number(match[2]) : null;
};
const off = (a: number, b: number) => Math.abs(a - b) / b;
const inches = (value: number, unit: MaterialSize['unit']) => (unit === 'cm' ? value / 2.54 : unit === 'mm' ? value / 25.4 : null);

export function checkOutput(input: {
  materialId: string;
  size: MaterialSize;
  values: Record<string, string>;
  requestedRatio: string | null;
  asset: { id: string; width: number; height: number };
  now: number;
}): OutputCheck {
  const { size, asset } = input;
  const items: OutputCheck['items'] = [];
  const known = asset.width > 0 && asset.height > 0;
  if (!known) {
    items.push({ key: 'pixels', level: 'unknown', text: '读不到这张图的像素尺寸，比例和印刷精度没有核对' });
  } else {
    items.push({ key: 'pixels', level: 'ok', text: `${asset.width} × ${asset.height} px` });
    const actual = asset.width / asset.height;
    const requested = input.requestedRatio ? ratioOf(input.requestedRatio) : null;
    if (requested !== null) {
      items.push(off(actual, requested) <= 0.03
        ? { key: 'ratio', level: 'ok', text: `画幅和请求的 ${input.requestedRatio} 一致` }
        : { key: 'ratio', level: 'warn', text: `画幅和请求的 ${input.requestedRatio} 不一致（实际约 ${actual.toFixed(2)}:1），可能不是按清单这一行生成的那张` });
    }
    const target = size.w / size.h;
    items.push(off(actual, target) <= 0.03
      ? { key: 'trim', level: 'ok', text: '画幅和成品比例一致，不用裁切' }
      : { key: 'trim', level: 'warn', text: `画幅（约 ${actual.toFixed(2)}:1）和成品 ${size.w} × ${size.h} ${size.unit}（约 ${target.toFixed(2)}:1）比例不同，送印前要裁切或补边` });
    const long = inches(Math.max(size.w, size.h), size.unit);
    if (long !== null) {
      const dpi = Math.round(Math.max(asset.width, asset.height) / long);
      // 远看的大幅面（长边 1 米以上：条幅、背景板、易拉宝）50 dpi 起；拿在手里看的 150 dpi 起。
      const need = long >= 100 / 2.54 ? 50 : 150;
      items.push(dpi >= need
        ? { key: 'print', level: 'ok', text: `按成品尺寸折算约 ${dpi} dpi，够印` }
        : { key: 'print', level: 'warn', text: `按成品尺寸折算只有约 ${dpi} dpi（这类物料建议 ${need} dpi 以上），直接印会糊，需要放大或请印厂重排文字` });
    }
  }
  const fields = MATERIAL_PROMPTS[input.materialId]?.fields ?? [];
  const texts = fields.filter((f) => (f.strategy === 'art' || f.strategy === 'text') && input.values[f.key]).map((f) => ({ label: f.label, value: input.values[f.key]! }));
  items.push(texts.length
    ? { key: 'text', level: 'unknown', text: `图上的文字没有自动核对，请逐字核对：${texts.map((t) => `${t.label}「${t.value}」`).join('、')}` }
    : { key: 'text', level: 'unknown', text: '这张图不应出现任何文字，请看一眼有没有多出来的字' });
  const level: CheckLevel = items.some((i) => i.level === 'warn') ? 'warn' : items.some((i) => i.level === 'unknown') ? 'unknown' : 'ok';
  return { at: input.now, assetId: asset.id, pixels: known ? { width: asset.width, height: asset.height } : null, items, texts, level };
}
