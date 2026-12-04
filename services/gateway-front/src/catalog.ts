/**
 * 平台模型目录读取（2026-12-04）。
 *
 * Spawner 把管理台维护的模型清单物化成 catalog.json（只读挂载）。这里按
 * mtime 缓存读取——管理员加模型后，网关前端不需要重启就能放行新模型名。
 * 读不到或格式不对时返回 null，调用方回落到启动时的环境变量白名单。
 */

import { statSync, readFileSync } from "node:fs";

export interface ModelLists {
  text: string[];
  image: string[];
}

interface CatalogShape {
  models?: Array<{ id?: unknown; kind?: unknown }>;
}

export function readCatalogFile(path: string): ModelLists | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as CatalogShape;
    if (!Array.isArray(parsed.models)) return null;
    const text: string[] = [];
    const image: string[] = [];
    for (const model of parsed.models) {
      if (typeof model?.id !== "string" || !model.id) continue;
      if (model.kind === "image") image.push(model.id);
      else if (model.kind === "text") text.push(model.id);
    }
    if (text.length === 0 && image.length === 0) return null;
    return { text, image };
  } catch {
    return null;
  }
}

export function createCatalogReader(path: string): () => ModelLists | null {
  let cachedMtime = -1;
  let cached: ModelLists | null = null;
  return () => {
    try {
      const mtime = statSync(path).mtimeMs;
      if (mtime !== cachedMtime) {
        cached = readCatalogFile(path);
        cachedMtime = mtime;
      }
      return cached;
    } catch {
      return null;
    }
  };
}
