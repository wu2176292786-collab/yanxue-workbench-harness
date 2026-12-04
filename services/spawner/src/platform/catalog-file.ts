/**
 * 读取物化后的 catalog.json，给「签发虚拟密钥」提供当前模型清单。
 *
 * 实例重启会轮换密钥；如果签发时只用启动期的环境变量白名单，管理台新增的
 * 模型会在下一次重启后从 key 的 models 里丢失。这里按 mtime 缓存读取目录，
 * 保证新 key 与目录一致。
 */

import { readFileSync, statSync } from "node:fs";

interface CatalogFileShape {
  models?: Array<{ id?: unknown; kind?: unknown }>;
}

export function createModelListReader(path: string): () => string[] | null {
  let cachedMtime = -1;
  let cached: string[] | null = null;
  return () => {
    try {
      const mtime = statSync(path).mtimeMs;
      if (mtime !== cachedMtime) {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as CatalogFileShape;
        const models = Array.isArray(parsed.models)
          ? parsed.models
              .map((model) => (typeof model?.id === "string" ? model.id : ""))
              .filter((id) => id.length > 0)
          : [];
        cached = models.length > 0 ? models : null;
        cachedMtime = mtime;
      }
      return cached;
    } catch {
      return null;
    }
  };
}
