// compose mock-upstream 服务的独立入口：把计费门禁的 mock provider（图片
// 内联 b64_json，与生产上游同形态）以容器服务形态跑起来。
//
// 为什么不用 docs/deploy/mock-openai-upstream.py：它返回 http://mock.local/*
// 的 URL 形态图片响应，gateway-front 的防 SSRF 内联器无法解析该域名——
// 全链路生图在 mock 下必然 502（计费门禁 mock-upstream.mjs 头部注释亦有记载）。
// python mock 只服务 deploy/gateway 的独立验证脚本（verify-m2/verify-quota），
// compose 栈不使用它的 JSONL 证据日志。
//
// 环境变量：MOCK_PORT（默认 18899）；绑定 0.0.0.0（egress-net 内被 litellm 访问）。

import { createMockUpstream } from "./mock-upstream.mjs";

const port = Number.parseInt(process.env.MOCK_PORT ?? "18899", 10);
const upstream = createMockUpstream();
upstream.server.listen(port, "0.0.0.0", () => {
  console.log(`mock-upstream listening on 0.0.0.0:${port}`);
});
process.on("SIGTERM", () => { upstream.close().finally(() => process.exit(0)); });
process.on("SIGINT", () => { upstream.close().finally(() => process.exit(0)); });
