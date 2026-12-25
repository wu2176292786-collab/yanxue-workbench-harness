import { HttpError } from '../errors.ts';
import type { MaterialSize } from './materials.ts';
import type { PrintRecipe } from './print-proof.ts';

export type DualOrder = { top: number; compensate: boolean; dpi?: 75 | 150 };

export function dualOrder(fields: Record<string, string>): DualOrder | undefined {
  if (fields.pressDpi !== undefined && (fields.mode !== 'banner' || fields.pressEngine !== 'dual-v1' ||
      !['75', '150'].includes(fields.pressDpi)))
    throw new HttpError(400, 'bad_press_engine', '条幅独立排版仅支持 75 或 150 DPI');
  if (fields.pressEngine === undefined && fields.dualTop === undefined && fields.compensate === undefined)
    return undefined;
  if (fields.printAction !== 'press' || fields.pressEngine !== 'dual-v1' || !/^\d{1,4}$/.test(fields.dualTop ?? '') ||
      ![undefined, 'yes'].includes(fields.compensate))
    throw new HttpError(400, 'bad_press_engine', '请重新选择印刷增强方式和裁切位置');
  return { top: Number(fields.dualTop), compensate: fields.compensate === 'yes', ...(fields.pressDpi === '150' ? {dpi: 150 as const} : {}) };
}

// The artwork bytes and dimensions come from the server's verified proof.
export function dualOffer(materialId: string, size: MaterialSize, recipe: PrintRecipe) {
  const factor = size.unit === 'cm' ? 10 : 1;
  const w = size.w * factor, h = size.h * factor;
  const large = w === 12000 && h === 1000;
  if (materialId !== 'banner' || !['standard','banner'].includes(recipe.mode) || size.unit === 'px' ||
      w < 3000 || w > 12000 || h <= 0 || h > 1000 || w / h < 5 || w / h > 12 ||
      (!large && w > 10000)) return undefined;
  const cropHeight = Math.round(recipe.sourceWidth * h / w);
  const maxTop = recipe.sourceHeight - cropHeight;
  const need = Math.max(Math.ceil((w+6)*75/25.4) / recipe.sourceWidth, Math.ceil((h+6)*75/25.4) / cropHeight);
  const compensate = need > 16;
  const reason = maxTop < 0 ? '原图太扁，请换用高度足够的原稿' :
    compensate && !(large && recipe.sourceWidth >= 2172 && cropHeight >= 181)
      ? '裁切后需放大超过 16 倍，请换用更大的原稿' : '';
  const hd = recipe.mode === 'banner' && maxTop === 0 && !reason &&
    Math.ceil((w+6)*150/25.4) <= recipe.sourceWidth*16 && Math.ceil((h+6)*150/25.4) <= cropHeight*16;
  return { cropHeight, maxTop, compensate, reason, large, hd };
}
