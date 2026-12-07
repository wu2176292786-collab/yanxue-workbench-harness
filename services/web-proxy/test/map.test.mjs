/**
 * 地图接口测试：全部指向本机假高德，不访问公网。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const { createWebProxy } = await import("../src/app.ts");
const { loadConfig } = await import("../src/config.ts");

const TOKEN = "test-platform-token";
const KEY = "amap-secret-key";
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

const POIS = {
  "良渚古城遗址公园": { name: "良渚古城遗址公园", address: "凤都路", location: "120.021,30.378", cityname: "杭州市", adname: "余杭区", type: "风景名胜", tel: [], biz_ext: { opentime2: "09:00-17:00" } },
  "西溪实验小学": { name: "西溪实验小学", address: "文一西路", location: "120.080,30.280", cityname: "杭州市", adname: "西湖区", type: "学校", tel: "0571-1", biz_ext: [] },
  "良渚博物院": { name: "良渚博物院", address: "美丽洲路", location: "120.030,30.370", cityname: "杭州市", adname: "余杭区", type: "博物馆", tel: [], biz_ext: {} },
};

describe("map", () => {
  let upstream, proxy, base, calls, mode;

  before(async () => {
    calls = [];
    mode = "ok";
    upstream = createServer((req, res) => {
      const url = new URL(req.url, "http://amap.local");
      calls.push({ path: url.pathname, params: Object.fromEntries(url.searchParams) });
      const send = (body, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
      if (mode === "quota") return send({ status: "0", info: "DAILY_QUERY_OVER_LIMIT", infocode: "10003" });
      if (mode === "badkey") return send({ status: "0", info: `INVALID_USER_KEY ${KEY}`, infocode: "10001" });
      if (mode === "http500") return send({}, 500);
      if (url.pathname === "/v3/place/text") {
        const poi = POIS[url.searchParams.get("keywords")];
        return send({ status: "1", pois: poi ? [poi] : [] });
      }
      if (url.pathname === "/v3/place/around") {
        return send({ status: "1", pois: [{ name: "余杭区第二人民医院", address: "安乐路", location: "120.01,30.39", distance: "1850", cityname: "杭州市", adname: "余杭区", type: "综合医院", tel: "0571-2", biz_ext: {} }] });
      }
      if (url.pathname === "/v3/direction/driving") return send({ status: "1", route: { paths: [{ distance: "18200", duration: "2100", tolls: "0" }] } });
      if (url.pathname === "/v3/direction/walking") return send({ status: "1", route: { paths: [{ distance: "1300", duration: "1080" }] } });
      return send({ status: "0", infocode: "20000" });
    });
    await listen(upstream);
    const config = { ...loadConfig({ YX_WEB_PROXY_TOKEN: TOKEN, YX_WEB_PROXY_AUDIT_PATH: "", YX_MAP_AMAP_KEY: KEY, YX_MAP_UPSTREAM_BASE: `http://127.0.0.1:${upstream.address().port}`, YX_BROWSER_PROXY_PORT: "0", YX_WEB_PROXY_RPM: "10000" }) };
    proxy = createWebProxy(config);
    await listen(proxy.server);
    base = `http://127.0.0.1:${proxy.server.address().port}`;
  });

  after(async () => { await proxy.close(); await new Promise((r) => upstream.close(r)); });

  const post = async (body, token = TOKEN) => {
    const response = await fetch(`${base}/v1/tools/map`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const textBody = await response.text();
    return { status: response.status, text: textBody, json: JSON.parse(textBody) };
  };

  test("健康检查报告地图已配置；未带令牌 401", async () => {
    const health = await (await fetch(`${base}/healthz`)).json();
    assert.equal(health.mapConfigured, true);
    assert.equal((await post({ op: "place", query: "x" }, null)).status, 401);
  });

  test("place：返回地点并带城市限定，响应里没有密钥和审计字段", async () => {
    calls.length = 0;
    const { status, json, text } = await post({ op: "place", query: "良渚古城遗址公园", city: "杭州" });
    assert.equal(status, 200);
    assert.equal(json.places[0].name, "良渚古城遗址公园");
    assert.equal(json.places[0].openHours, "09:00-17:00");
    assert.equal(json.places[0].tel, "");
    assert.equal(calls[0].params.city, "杭州");
    assert.equal(calls[0].params.citylimit, "true");
    assert.equal(calls[0].params.key, KEY);
    assert.ok(!text.includes(KEY));
    assert.equal(json.audit, undefined);
  });

  test("route：多站驾车逐段给出距离和时间并汇总", async () => {
    const { status, json } = await post({ op: "route", stops: ["西溪实验小学", "良渚古城遗址公园", "良渚博物院"], city: "杭州" });
    assert.equal(status, 200);
    assert.equal(json.legs.length, 2);
    assert.equal(json.legs[0].from.name, "西溪实验小学");
    assert.equal(json.legs[0].distanceMeters, 18200);
    assert.equal(json.legs[0].durationSeconds, 2100);
    assert.equal(json.legs[0].tollsYuan, 0);
    assert.equal(json.totalDurationSeconds, 4200);
    assert.equal(json.basis, "passenger_car");
  });

  test("route：步行模式与直接传坐标", async () => {
    calls.length = 0;
    const { json } = await post({ op: "route", stops: ["120.021,30.378", "良渚博物院"], mode: "walking" });
    assert.equal(json.legs[0].durationSeconds, 1080);
    assert.equal(json.legs[0].tollsYuan, undefined);
    assert.equal(json.basis, "walking_adult");
    assert.equal(calls.filter((c) => c.path === "/v3/place/text").length, 1);
  });

  test("route：找不到地点时明确报错，不猜", async () => {
    const { status, json } = await post({ op: "route", stops: ["西溪实验小学", "不存在的基地"], city: "杭州" });
    assert.equal(status, 404);
    assert.equal(json.error.code ?? json.error, "place_not_found");
  });

  test("nearby：按类型查周边并带距离", async () => {
    calls.length = 0;
    const { status, json } = await post({ op: "nearby", center: "良渚古城遗址公园", city: "杭州", kind: "hospital", radius: 5000 });
    assert.equal(status, 200);
    assert.equal(json.places[0].distanceMeters, 1850);
    const around = calls.find((c) => c.path === "/v3/place/around");
    assert.equal(around.params.location, "120.021,30.378");
    assert.equal(around.params.radius, "5000");
  });

  test("参数校验", async () => {
    assert.equal((await post({ op: "fly" })).status, 400);
    assert.equal((await post({ op: "place" })).status, 400);
    assert.equal((await post({ op: "route", stops: ["a"] })).status, 400);
    assert.equal((await post({ op: "route", stops: Array(11).fill("西溪实验小学") })).status, 400);
    assert.equal((await post({ op: "route", stops: ["a", "b"], mode: "bus" })).status, 400);
    assert.equal((await post({ op: "nearby", center: "x", kind: "bar" })).status, 400);
    assert.equal((await post({ op: "nearby", center: "良渚博物院", kind: "parking", radius: 50 })).status, 400);
  });

  test("上游失败：额度用完 429；密钥错误不回显上游原文；HTTP 500 → 502", async () => {
    mode = "quota";
    assert.equal((await post({ op: "place", query: "良渚博物院" })).status, 429);
    mode = "badkey";
    const bad = await post({ op: "place", query: "良渚博物院" });
    assert.equal(bad.status, 502);
    assert.ok(!bad.text.includes(KEY) && !bad.text.includes("INVALID_USER_KEY"));
    mode = "http500";
    assert.equal((await post({ op: "place", query: "良渚博物院" })).status, 502);
    mode = "ok";
  });

  test("未配置密钥时返回 503", async () => {
    const bare = createWebProxy(loadConfig({ YX_WEB_PROXY_TOKEN: TOKEN, YX_WEB_PROXY_AUDIT_PATH: "", YX_BROWSER_PROXY_PORT: "0" }));
    await listen(bare.server);
    try {
      const url = `http://127.0.0.1:${bare.server.address().port}`;
      assert.equal((await (await fetch(`${url}/healthz`)).json()).mapConfigured, false);
      const response = await fetch(`${url}/v1/tools/map`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ op: "place", query: "x" }) });
      assert.equal(response.status, 503);
    } finally { await bare.close(); }
  });
});
