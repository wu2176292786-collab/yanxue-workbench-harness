/** 动态模型目录读取：管理台加模型后无需重启网关前端。 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { readCatalogFile, createCatalogReader } = await import("../src/catalog.ts");

describe("catalog", () => {
  test("splits models by kind and tolerates malformed files", () => {
    const dir = mkdtempSync(join(tmpdir(), "yx-catalog-"));
    try {
      const path = join(dir, "catalog.json");
      writeFileSync(path, JSON.stringify({
        revision: 3,
        models: [
          { id: "MiniMax-M3.1-Flash", kind: "text" },
          { id: "gpt-image-2.6-flare", kind: "image" },
        ],
      }));
      const lists = readCatalogFile(path);
      assert.deepEqual(lists.text, ["MiniMax-M3.1-Flash"]);
      assert.deepEqual(lists.image, ["gpt-image-2.6-flare"]);

      writeFileSync(path, "not json");
      assert.equal(readCatalogFile(path), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reloads after the file changes (mtime cache)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yx-catalog-"));
    try {
      const path = join(dir, "catalog.json");
      writeFileSync(path, JSON.stringify({ models: [{ id: "A", kind: "text" }] }));
      const read = createCatalogReader(path);
      assert.deepEqual(read().text, ["A"]);
      // 确保 mtime 变化（部分文件系统精度较粗）。
      await new Promise((resolve) => setTimeout(resolve, 12));
      writeFileSync(path, JSON.stringify({ models: [{ id: "B", kind: "text" }] }));
      assert.deepEqual(read().text, ["B"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
