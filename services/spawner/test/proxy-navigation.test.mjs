/**
 * 从别的网站点链接打开工作台首页不应该被 Harness 的跨站检查挡成 forbidden；
 * 但只放行「打开首页」这一种，接口和其他路径的跨站请求仍然原样交给 Harness 拦截。
 * 纯函数测试，不连数据库。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { isCrossSiteShellNavigation } = await import("../src/proxy/instance-proxy.ts");

const nav = { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

test("a cross-site top-level navigation to the workbench home is recognised", () => {
  assert.equal(isCrossSiteShellNavigation("GET", "/", nav), true);
  assert.equal(isCrossSiteShellNavigation("GET", "/", { ...nav, "sec-fetch-site": "Cross-Site" }), true);
});

test("everything else is left for the harness to judge", () => {
  // 不是跨站：不需要处理
  assert.equal(isCrossSiteShellNavigation("GET", "/", { ...nav, "sec-fetch-site": "same-site" }), false);
  assert.equal(isCrossSiteShellNavigation("GET", "/", { ...nav, "sec-fetch-site": "none" }), false);
  // 跨站的接口调用、表单提交、带参数或其他路径：不放行
  assert.equal(isCrossSiteShellNavigation("POST", "/", nav), false);
  assert.equal(isCrossSiteShellNavigation("GET", "/api/session/list", nav), false);
  assert.equal(isCrossSiteShellNavigation("GET", "/?token=abc", nav), false);
  assert.equal(isCrossSiteShellNavigation("GET", "/study/api/workspace", nav), false);
  // 跨站页面里用脚本、图片、iframe 发起的请求：不放行
  assert.equal(isCrossSiteShellNavigation("GET", "/", { ...nav, "sec-fetch-mode": "cors" }), false);
  assert.equal(isCrossSiteShellNavigation("GET", "/", { ...nav, "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" }), false);
  assert.equal(isCrossSiteShellNavigation("GET", "/", { ...nav, "sec-fetch-dest": "iframe" }), false);
  assert.equal(isCrossSiteShellNavigation("GET", "/", { ...nav, origin: "https://evil.example" }), false);
  assert.equal(isCrossSiteShellNavigation("GET", "/", {}), false);
});
