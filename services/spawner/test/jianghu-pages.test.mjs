import { test } from "node:test";
import assert from "node:assert/strict";
import { renderHomePage, renderLoginPage, renderRegisterPage, renderPrivacyPage } from "../src/http/pages.ts";
import { inkFiles } from "../src/http/jianghu.ts";

test("real forms, private data and navigation survive the Jianghu theme", () => {
  const login = renderLoginPage({ nonce: "abc" });
  assert.match(login, /method="post" action="\/login"/);
  assert.match(login, /autocomplete="current-password"/);
  assert.match(login, /href="\/register"/);
  assert.doesNotMatch(login, /demo2027|云游先生|canvas id="sky"/);
  const register = renderRegisterPage({ nonce: "abc" });
  for (const name of ["inviteCode", "username", "password", "passwordConfirm", "displayName"]) {
    assert.ok(register.includes('name="' + name + '"'));
  }
  for (const { path, data } of inkFiles) {
    assert.ok(path.startsWith("/assets/jianghu-38/"));
    assert.ok(data.length);
  }
});
test("home uses the supplied wallet, workspace and permissions", () => {
  const user = { username: "test", displayName: "<img>", tenantId: "lab", role: "user" };
  const url = "https://test.example.org:9500";
  const page = renderHomePage(
    user,
    { status: "ready", url, host: "test.example.org" },
    {
      summary: {
        freeRemaining: 14.36,
        dailyFreeCredits: 50,
        balanceCredits: 72.14,
        arrearsCredits: 1,
        todayConsumedCredits: 35.64,
        resetAt: new Date(),
      },
      entries: [
        {
          kind: "consume",
          source: "image_count",
          model: "<script>fake</script>",
          createdAt: new Date(),
          priceCredits: 2,
          paidCredits: 2,
          freeCredits: 0,
        },
      ],
    },
  );
  for (const part of [
    url,
    "14.36",
    "72.14",
    "35.64",
    "欠费",
    "&lt;img&gt;",
    "&lt;script&gt;",
    "/logout",
    "/account/delete",
    'data-source="image_count"',
    'id="veil" hidden',
  ])
    assert.ok(page.includes(part), part);
  assert.doesNotMatch(page, /href="\/admin"|<script>fake/);
  const admin = renderHomePage({ ...user, role: "admin" }, { status: "stopped" });
  assert.match(admin, /href="\/admin"/);
  assert.match(admin, /action="\/instance\/ensure"/);
  assert.doesNotMatch(admin, /class="panel wallet"/);
});

test("wide privacy page stays readable outside the account dashboard", () => {
  const html = renderPrivacyPage();
  assert.match(html, /返回登录/);
  assert.doesNotMatch(html, /id="lobby"|<script|jianghu-38/);
});
