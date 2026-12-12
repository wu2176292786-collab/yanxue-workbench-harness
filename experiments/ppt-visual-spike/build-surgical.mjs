#!/usr/bin/env node
/**
 * 把同事仓库的确定性手术内核（parseSpTreeDirectElements / applySurgicalPatchToSlideXml /
 * backupSlideSnapshot / restoreSlideFromBackup / getOrderedSlideParts）打成一个可在 spike 里
 * 直接 import 的 ESM 包，LLM 层与 Project 依赖用桩替换。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(__dirname, "surgical-src");

const aliasStubs = {
  "@/types/project": path.join(src, "@stubs/types-project.ts"),
  "@/lib/agent/llm": path.join(src, "@stubs/agent-llm.ts"),
  "@/lib/agent/prompts/copywriting": path.join(src, "@stubs/copywriting.ts"),
};

const aliasPlugin = {
  name: "spike-alias",
  setup(b) {
    b.onResolve({ filter: /^@\// }, (args) => {
      const hit = aliasStubs[args.path];
      if (!hit) throw new Error(`未覆盖的 @/ 别名：${args.path}`);
      return { path: hit };
    });
  },
};

await build({
  entryPoints: [path.join(src, "entry.ts")],
  outfile: path.join(__dirname, "output", "surgical-bundle.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["zod", "jszip"],
  plugins: [aliasPlugin],
  logLevel: "info",
});
