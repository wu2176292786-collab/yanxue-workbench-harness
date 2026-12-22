/**
 * 路由组管理台 eval 用例（按功能重要性分级）。
 *
 * 每个用例返回一组 { name, pass, detail? } 检查项；用例内的 tier 决定这些检查项的权重。
 * 用例只通过真实 HTTP（管理台表单/页面）操作 Spawner，并观察假网关、catalog.json 与数据库状态。
 * 用例开始前的夹具重置由钩子 case:before 完成（见 hooks.mjs）；用例结束后还有两条内置不变量钩子。
 */
import { createServer } from "node:http";
import { testUpstreamModel } from "../../src/platform/probe.ts";
import { renderAdminRoutesPage } from "../../src/http/admin-pages.ts";


function ok(name, pass, detail = "") {
  return { name, pass: Boolean(pass), detail: pass ? "" : String(detail || "断言未通过") };
}

function routeForm(name, members) {
  const pairs = [["name", name]];
  for (const [model, priority] of members) {
    pairs.push(["member", model], [`priority:${model}`, String(priority)]);
  }
  return pairs;
}

function modelEditForm(model, overrides = {}) {
  return [
    ["modelName", overrides.modelName ?? model.model_name],
    ["kind", overrides.kind ?? model.kind],
    ["upstreamModel", overrides.upstreamModel ?? model.upstream_model],
    ["apiBase", overrides.apiBase ?? model.api_base],
    ["apiKey", overrides.apiKey ?? ""],
    ["displayPrice", String(overrides.displayPrice ?? model.display_price_cny ?? 2)],
    ["inputPrice", String(overrides.inputPrice ?? 1)],
    ["outputPrice", String(overrides.outputPrice ?? 3)],
    ["contextWindow", String(overrides.contextWindow ?? model.context_window ?? 64000)],
    ["maxTokens", String(overrides.maxTokens ?? model.max_tokens ?? 4096)],
  ];
}

export const cases = [
  // ───────────────────────── P0 红线 ─────────────────────────
  {
    id: "p0-access-and-no-secret-leak",
    tier: "P0",
    title: "权限隔离与密钥不泄漏",
    async run(ctx) {
      const alpha = await ctx.seedTextModel("alpha-text");
      const beta = await ctx.seedTextModel("beta-text");
      await ctx.seedImageModel("img-eval");
      const modelsBefore = (await ctx.service.listModels(true)).length;
      const modelAddsBefore = ctx.modelNewBodies().length;
      const routingBefore = ctx.routingUpdateBodies().length;

      const anon = await ctx.get("/admin/routes", { as: "none" });
      const anonDenied = [301, 302, 303, 401, 403].includes(anon.status) || /登录/.test(anon.body);
      const userGet = await ctx.get("/admin/routes", { as: "user" });
      const userModels = await ctx.get("/admin/models", { as: "user" });
      const userCreate = await ctx.postForm("/admin/routes", routeForm("hack-group", [["alpha-text", 1], ["beta-text", 2]]), { as: "user" });
      const userHealth = await ctx.postForm("/admin/routes/health", [], { as: "user" });
      const userAddModel = await ctx.postForm("/admin/models", [
        ["modelName", "hack-model"], ["kind", "text"], ["upstreamModel", "x"], ["apiBase", "https://api.deepseek.com/v1"], ["apiKey", "sk-not-allowed"], ["displayPrice", "1"],
      ], { as: "user" });
      const modelsAfter = (await ctx.service.listModels(true)).length;

      const routesPage = await ctx.get("/admin/routes");
      const modelsPage = await ctx.get("/admin/models");
      const editPage = await ctx.get(`/admin/models/${alpha.id}/edit`);
      const htmlPages = [routesPage.body, modelsPage.body, editPage.body, anon.body, userGet.body].join("\n");
      const leaksHtml = [...ctx.secrets].filter((secret) => htmlPages.includes(secret));
      const leaksCatalog = [...ctx.secrets].filter((secret) => ctx.catalogRaw().includes(secret));
      const leaksGatewayConfig = [...ctx.secrets].filter((secret) => JSON.stringify(ctx.routingUpdateBodies()).includes(secret));

      return [
        ok("未登录用户不能打开路由组管理台", anonDenied, `状态 ${anon.status}`),
        ok(
          "普通用户不能查看或提交模型管理、路由组与体检",
          userGet.status === 403 && userModels.status === 403 && userCreate.status === 403 && userHealth.status === 403 && userAddModel.status === 403
            && (await ctx.service.listRouteGroups()).length === 0
            && (await ctx.service.listModels(true)).length === modelsBefore
            && ctx.modelNewBodies().length === modelAddsBefore
            && ctx.routingUpdateBodies().length === routingBefore,
          `GET /admin/routes=${userGet.status}, GET /admin/models=${userModels.status}, POST route=${userCreate.status}, health=${userHealth.status}, addModel=${userAddModel.status}；模型数 ${modelsBefore}→${modelsAfter}`,
        ),
        ok(
          "管理台页面、catalog.json 与路由组网关载荷里都没有明文密钥",
          leaksHtml.length === 0 && leaksCatalog.length === 0 && leaksGatewayConfig.length === 0,
          `页面泄漏 ${leaksHtml.length} 处、目录 ${leaksCatalog.length} 处、网关载荷 ${leaksGatewayConfig.length} 处`,
        ),
        ok(
          "路由组页面正常打开且不泄露密钥文件位置",
          routesPage.status === 200 && routesPage.body.includes("路由组（主备与渠道池）") && !routesPage.body.includes(alpha.api_key_file),
          `状态 ${routesPage.status}`,
        ),
        ok("模型管理页面正常打开且不出现明文密钥", modelsPage.status === 200 && ![...ctx.secrets].some((s) => modelsPage.body.includes(s)), `状态 ${modelsPage.status}`),
      ];
    },
  },

  {
    id: "p0-publish-atomicity",
    tier: "P0",
    title: "网关拒绝时发布原子性（不留下半个路由组）",
    async run(ctx) {
      await ctx.seedTextModel("alpha-text");
      await ctx.seedTextModel("beta-text");
      const created = await ctx.postForm("/admin/routes", routeForm("steady-main", [["alpha-text", 1], ["beta-text", 2]]));
      const group = (await ctx.service.listRouteGroups())[0];
      const catalogBefore = ctx.catalog().models.map((m) => m.id).sort();

      ctx.setGatewayFailRouting(true);
      const createFail = await ctx.postForm("/admin/routes", routeForm("ghost-group", [["alpha-text", 1], ["beta-text", 1]]));
      const afterCreateFail = await ctx.service.listRouteGroups();
      const catalogAfterCreateFail = ctx.catalog().models.map((m) => m.id);
      const flash = await ctx.get("/admin/routes?error=route_gateway_failed");

      const updateFail = await ctx.postForm(`/admin/routes/${group.id}/update`, routeForm("steady-main", [["alpha-text", 2], ["beta-text", 1]]));
      const groupAfterUpdateFail = await ctx.service.findRouteGroup(group.id);
      const deleteFail = await ctx.postForm(`/admin/routes/${group.id}/delete`, []);
      const groupAfterDeleteFail = await ctx.service.findRouteGroup(group.id);
      const catalogAfterDeleteFail = ctx.catalog().models.map((m) => m.id);

      ctx.setGatewayFailRouting(false);
      const deleteOk = await ctx.postForm(`/admin/routes/${group.id}/delete`, []);
      const groupsFinal = await ctx.service.listRouteGroups();
      const catalogFinal = ctx.catalog().models.map((m) => m.id).sort();

      return [
        ok(
          "网关拒绝新建时：数据库、目录都没有新路由组",
          created.location === "/admin/routes?ok=route_added"
            && createFail.location === "/admin/routes?error=route_gateway_failed"
            && afterCreateFail.length === 1 && afterCreateFail[0].name === "steady-main"
            && !catalogAfterCreateFail.includes("ghost-group")
            && flash.body.includes("写入模型网关没有成功"),
          `新建返回 ${createFail.location}；库内组 ${afterCreateFail.map((g) => g.name).join(",")}`,
        ),
        ok(
          "网关拒绝调整时：原成员与优先级保持不变",
          updateFail.location === "/admin/routes?error=route_gateway_failed"
            && groupAfterUpdateFail?.members.map((m) => [m.model_name, m.priority]).every(([name, prio]) => (name === "alpha-text" && prio === 1) || (name === "beta-text" && prio === 2)),
          `调整返回 ${updateFail.location}`,
        ),
        ok(
          "网关拒绝删除时：路由组与目录条目都还在",
          deleteFail.location === "/admin/routes?error=route_gateway_failed"
            && Boolean(groupAfterDeleteFail)
            && catalogAfterDeleteFail.includes("steady-main")
            && catalogAfterDeleteFail.length === catalogBefore.length,
          `删除返回 ${deleteFail.location}`,
        ),
        ok(
          "网关恢复后可以正常删除，目录/网关/白名单都清掉该组",
          deleteOk.location === "/admin/routes?ok=route_deleted"
            && groupsFinal.length === 0
            && !catalogFinal.includes("steady-main")
            && ctx.gatewayRoutingGroups().length === 0
            && !ctx.gatewayKeyModels().includes("steady-main"),
          `删除返回 ${deleteOk.location}；剩余组 ${groupsFinal.length}`,
        ),
      ];
    },
  },

  {
    id: "p0-routing-priority-and-pool",
    tier: "P0",
    title: "主备顺序与同优先级渠道池写入网关（及其目录/白名单契约）",
    async run(ctx) {
      await ctx.seedTextModel("pri-a");
      await ctx.seedTextModel("pri-b");
      await ctx.seedTextModel("pri-c", { contextWindow: 128000 });
      const main = await ctx.postForm("/admin/routes", routeForm("smart-main", [["pri-b", 3], ["pri-c", 1], ["pri-a", 2]]));
      const pool = await ctx.postForm("/admin/routes", routeForm("pool-main", [["pri-b", 1], ["pri-a", 1]]));
      const groups = ctx.gatewayRoutingGroups();
      const mainGroup = groups.find((g) => g.group_name === "smart-main");
      const poolGroup = groups.find((g) => g.group_name === "pool-main");
      const catalog = ctx.catalog();
      const mainEntry = catalog.models.find((m) => m.id === "smart-main");
      const poolEntry = catalog.models.find((m) => m.id === "pool-main");
      const keyModels = ctx.gatewayKeyModels();

      return [
        ok(
          "主备组按优先级从小到大排给网关（输入无序也会排好）",
          main.location === "/admin/routes?ok=route_added"
            && Boolean(mainGroup)
            && mainGroup.routing_strategy === "priority"
            && JSON.stringify(mainGroup.models) === JSON.stringify(["pri-c", "pri-a", "pri-b"])
            && mainGroup.model_priorities["pri-c"] === 1
            && mainGroup.model_priorities["pri-a"] === 2
            && mainGroup.model_priorities["pri-b"] === 3,
          `主备组网关载荷 ${JSON.stringify(mainGroup)}；新建返回 ${main.location}`,
        ),
        ok(
          "同优先级成员以相同优先级进入分摊池",
          pool.location === "/admin/routes?ok=route_added"
            && Boolean(poolGroup)
            && poolGroup.routing_strategy === "priority"
            && poolGroup.models.length === 2
            && poolGroup.model_priorities["pri-a"] === 1
            && poolGroup.model_priorities["pri-b"] === 1,
          `渠道池网关载荷 ${JSON.stringify(poolGroup)}；新建返回 ${pool.location}`,
        ),
        ok(
          "老师目录里出现路由组名（文字模型），元数据取主成员，且不含密钥",
          mainEntry?.kind === "text" && mainEntry?.builtin === false && mainEntry?.contextWindow === 128000
            && poolEntry?.kind === "text" && poolEntry?.builtin === false
            && ![...ctx.secrets].some((secret) => ctx.catalogRaw().includes(secret)),
          `主备目录项 ${JSON.stringify(mainEntry)}；渠道池目录项 ${JSON.stringify(poolEntry)}`,
        ),
        ok(
          "存量虚拟密钥白名单同步包含两个路由组名和全部成员",
          ["smart-main", "pool-main", "pri-a", "pri-b", "pri-c"].every((name) => keyModels.includes(name)),
          `白名单模型：${keyModels.join(", ")}`,
        ),
        ok(
          "每次发布都全量同步所有路由组（不是只发变动的那个）",
          groups.length === 2 && groups.some((g) => g.group_name === "smart-main") && groups.some((g) => g.group_name === "pool-main"),
          `网关收到 ${groups.length} 个组`,
        ),
      ];
    },
  },

  {
    id: "p0-image-never-failover",
    tier: "P0",
    title: "生图模型不进入自动切换链（避免失败重试重复扣费）",
    async run(ctx) {
      const alpha = await ctx.seedTextModel("alpha-text");
      await ctx.seedTextModel("beta-text");
      await ctx.seedImageModel("img-eval");

      const mix = await ctx.postForm("/admin/routes", routeForm("image-mix", [["alpha-text", 1], ["img-eval", 2]]));
      const flash = await ctx.get("/admin/routes?error=invalid_route");
      const groupsAfterMix = await ctx.service.listRouteGroups();
      const catalogAfterMix = ctx.catalog().models.map((m) => m.id);

      const okGroup = await ctx.postForm("/admin/routes", routeForm("text-only", [["alpha-text", 1], ["beta-text", 2]]));
      const group = (await ctx.service.listRouteGroups())[0];
      const ruledOut = (await ctx.service.createRouteGroup({ name: "direct-image", members: [{ modelName: "img-eval", priority: 1 }, { modelName: "beta-text", priority: 2 }] }, ctx.admin.userId).then(() => null, (error) => String(error?.message ?? error)));

      const turnImage = await ctx.postForm(`/admin/models/${alpha.id}/update`, modelEditForm(alpha, { kind: "image" }));
      const editFlash = await ctx.get(`/admin/models/${alpha.id}/edit?error=model_in_use`);
      const alphaAfter = await ctx.service.findModel(alpha.id);
      const groupAfter = await ctx.service.findRouteGroup(group.id);
      const routesPage = await ctx.get("/admin/routes");

      return [
        ok(
          "路由组包含生图模型时被拒绝，且没有创建任何组/目录条目",
          mix.location === "/admin/routes?error=invalid_route"
            && groupsAfterMix.length === 0
            && !catalogAfterMix.includes("image-mix")
            && !ctx.gatewayRoutingGroups().some((g) => g.group_name === "image-mix"),
          `新建返回 ${mix.location}；库内组 ${groupsAfterMix.length}`,
        ),
        ok(
          "页面上的拒绝提示可读，说明路由组只接受不同文字模型",
          flash.body.includes("路由组没有保存") && flash.body.includes("文字模型"),
          "错误页没有给出可读的拒绝提示",
        ),
        ok(
          "服务层拒绝生图模型的理由明确提到重复扣费",
          typeof ruledOut === "string" && ruledOut.includes("生图模型不能加入路由组") && ruledOut.includes("重复扣费"),
          `服务层结果：${String(ruledOut)}`,
        ),
        ok(
          "已被路由组使用的文字模型不能改成生图用途，并提示先移除引用",
          okGroup.location === "/admin/routes?ok=route_added"
            && turnImage.location === `/admin/models/${alpha.id}/edit?error=model_in_use`
            && alphaAfter?.kind === "text"
            && groupAfter?.members.length === 2
            && editFlash.body.includes("正在被路由组使用")
            && editFlash.body.includes("路由组（主备）")
            && editFlash.body.includes("移除"),
          `改用途返回 ${turnImage.location}；模型当前 kind=${alphaAfter?.kind}`,
        ),
        ok(
          "候选列表不展示生图模型（已添加的与内置的都不展示）",
          !routesPage.body.includes('value="img-eval"') && !routesPage.body.includes('value="builtin-image"'),
          "候选列表出现了生图模型",
        ),
      ];
    },
  },

  // ───────────────────────── P1 核心功能 ─────────────────────────
  {
    id: "p1-route-group-lifecycle",
    tier: "P1",
    title: "路由组创建 / 调整 / 删除完整闭环",
    async run(ctx) {
      await ctx.seedTextModel("alpha-text", { contextWindow: 64000 });
      await ctx.seedTextModel("beta-text", { contextWindow: 128000 });
      await ctx.seedTextModel("gamma-text", { contextWindow: 32000 });

      const created = await ctx.postForm("/admin/routes", routeForm("life-main", [["beta-text", 2], ["alpha-text", 1]]));
      const pageCreated = await ctx.get("/admin/routes?ok=route_added");
      const group = (await ctx.service.listRouteGroups())[0];
      const catalogAfterCreate = ctx.catalog();
      const entryAfterCreate = catalogAfterCreate.models.find((m) => m.id === "life-main");
      const gwAfterCreate = ctx.gatewayRoutingGroups().find((g) => g.group_name === "life-main");
      const keyModelsAfterCreate = ctx.gatewayKeyModels();

      const updated = await ctx.postForm(`/admin/routes/${group.id}/update`, routeForm("life-main", [["gamma-text", 5], ["alpha-text", 1]]));
      const groupAfterUpdate = await ctx.service.findRouteGroup(group.id);
      const gwAfterUpdate = ctx.gatewayRoutingGroups().find((g) => g.group_name === "life-main");
      const keyModelsAfterUpdate = ctx.gatewayKeyModels();
      const catalogAfterUpdate = ctx.catalog();

      const deleted = await ctx.postForm(`/admin/routes/${group.id}/delete`, []);
      const groupsAfterDelete = await ctx.service.listRouteGroups();
      const catalogAfterDelete = ctx.catalog();
      const remainingModels = (await ctx.service.listModels(true)).map((m) => m.model_name).sort();
      const emptyPage = await ctx.get("/admin/routes?ok=route_deleted");

      return [
        ok(
          "通过表单创建路由组：落库、目录、网关、密钥白名单同步生效",
          created.status === 303 && created.location === "/admin/routes?ok=route_added"
            && group?.name === "life-main"
            && group.members.length === 2
            && group.members[0].model_name === "alpha-text" && group.members[0].priority === 1
            && group.members[1].model_name === "beta-text" && group.members[1].priority === 2
            && entryAfterCreate?.kind === "text" && entryAfterCreate?.contextWindow === 64000
            && Boolean(gwAfterCreate)
            && keyModelsAfterCreate.includes("life-main"),
          `创建返回 ${created.location}；成员 ${JSON.stringify(group?.members.map((m) => [m.model_name, m.priority]))}`,
        ),
        ok(
          "创建成功页展示新组、主备标签、操作入口与成功提示",
          pageCreated.status === 200
            && pageCreated.body.includes("路由组已创建并发布")
            && pageCreated.body.includes("老师看到的模型名就是它")
            && pageCreated.body.includes("优先级 1 · 先试")
            && pageCreated.body.includes(`action="/admin/routes/${group.id}/update"`)
            && pageCreated.body.includes(`action="/admin/routes/${group.id}/delete"`),
          `页面状态 ${pageCreated.status}`,
        ),
        ok(
          "调整成员与优先级：数据库、网关、白名单和主成员元数据都更新",
          updated.location === "/admin/routes?ok=route_updated"
            && groupAfterUpdate?.members.length === 2
            && groupAfterUpdate.members[0].model_name === "alpha-text" && groupAfterUpdate.members[0].priority === 1
            && groupAfterUpdate.members[1].model_name === "gamma-text" && groupAfterUpdate.members[1].priority === 5
            && JSON.stringify(gwAfterUpdate?.models) === JSON.stringify(["alpha-text", "gamma-text"])
            && gwAfterUpdate?.model_priorities["gamma-text"] === 5
            && catalogAfterUpdate.models.find((m) => m.id === "life-main")?.contextWindow === 64000
            && keyModelsAfterUpdate.includes("life-main")
            && keyModelsAfterUpdate.includes("gamma-text")
            && keyModelsAfterUpdate.includes("beta-text"),
          `调整返回 ${updated.location}；网关 ${JSON.stringify(gwAfterUpdate)}`,
        ),
        ok(
          "删除路由组：目录、网关、白名单清掉组名，但成员模型都保留",
          deleted.location === "/admin/routes?ok=route_deleted"
            && groupsAfterDelete.length === 0
            && !catalogAfterDelete.models.some((m) => m.id === "life-main")
            && ctx.gatewayRoutingGroups().length === 0
            && !ctx.gatewayKeyModels().includes("life-main")
            && JSON.stringify(remainingModels) === JSON.stringify(["alpha-text", "beta-text", "gamma-text"]),
          `删除返回 ${deleted.location}；剩余模型 ${remainingModels.join(", ")}`,
        ),
        ok(
          "删除后页面显示空态提示与删除成功文案",
          emptyPage.body.includes("路由组已删除并发布") && emptyPage.body.includes("还没有路由组"),
          "删除后的页面没有空态或成功提示",
        ),
      ];
    },
  },

  {
    id: "p1-validation",
    tier: "P1",
    title: "非法输入全部被如实拒绝且无副作用",
    async run(ctx) {
      await ctx.seedTextModel("alpha-text");
      await ctx.seedTextModel("beta-text");
      await ctx.seedImageModel("img-eval");
      await ctx.postForm("/admin/routes", routeForm("taken-group", [["alpha-text", 1], ["beta-text", 2]]));
      const group = (await ctx.service.listRouteGroups())[0];
      const routingBefore = ctx.routingUpdateBodies().length;
      const catalogBefore = ctx.catalogRaw();
      const groupsBefore = (await ctx.service.listRouteGroups()).length;

      const attempts = [
        { key: "members", expected: "invalid_route", pairs: routeForm("one-member", [["alpha-text", 1]]) },
        { key: "members", expected: "invalid_route", pairs: [["name", "dup-member"], ["member", "alpha-text"], ["priority:alpha-text", "1"], ["member", "alpha-text"], ["priority:alpha-text", "2"]] },
        { key: "priority", expected: "invalid_route", pairs: routeForm("zero-priority", [["alpha-text", 0], ["beta-text", 2]]) },
        { key: "priority", expected: "invalid_route", pairs: routeForm("high-priority", [["alpha-text", 1], ["beta-text", 1000]]) },
        { key: "priority", expected: "invalid_route", pairs: routeForm("fraction-priority", [["alpha-text", 1.5], ["beta-text", 2]]) },
        { key: "priority", expected: "invalid_route", pairs: [["name", "missing-priority"], ["member", "alpha-text"], ["member", "beta-text"], ["priority:beta-text", "2"]] },
        { key: "name", expected: "invalid_route", pairs: routeForm("bad name!", [["alpha-text", 1], ["beta-text", 2]]) },
        { key: "name", expected: "route_name_taken", pairs: routeForm("alpha-text", [["alpha-text", 1], ["beta-text", 2]]) },
        { key: "name", expected: "route_name_taken", pairs: routeForm("builtin-text-a", [["alpha-text", 1], ["beta-text", 2]]) },
        { key: "name", expected: "route_name_taken", pairs: routeForm("taken-group", [["alpha-text", 1], ["beta-text", 2]]) },
        { key: "members", expected: "invalid_route", pairs: routeForm("unknown-member", [["alpha-text", 1], ["ghost-model", 2]]) },
        { key: "members", expected: "invalid_route", pairs: routeForm("image-member", [["alpha-text", 1], ["img-eval", 2]]) },
      ];
      const results = [];
      for (const attempt of attempts) {
        const response = await ctx.postForm("/admin/routes", attempt.pairs);
        results.push({ ...attempt, response });
      }
      const afterAttempts = await ctx.service.listRouteGroups();
      const routingAfter = ctx.routingUpdateBodies().length;
      const catalogAfter = ctx.catalogRaw();

      const badUpdate = await ctx.postForm(`/admin/routes/${group.id}/update`, routeForm("taken-group", [["alpha-text", 1]]));
      const afterBadUpdate = await ctx.service.findRouteGroup(group.id);
      const invalidFlash = await ctx.get("/admin/routes?error=invalid_route");
      const takenFlash = await ctx.get("/admin/routes?error=route_name_taken");

      const bucket = (key) => results.filter((r) => r.key === key);
      const allRejected = (rows) =>
        rows.every((r) => r.response.status === 303 && r.response.location === `/admin/routes?error=${r.expected}`);

      return [
        ok(
          "成员不足两个、重复成员、未知模型都被拒绝",
          allRejected(bucket("members")),
          bucket("members").map((r) => `${r.response.location}`).join(" | "),
        ),
        ok(
          "优先级不是 1–999 整数（0、1000、小数、缺失）都被拒绝",
          allRejected(bucket("priority")),
          bucket("priority").map((r) => `${r.response.location}`).join(" | "),
        ),
        ok(
          "组名格式非法或与已有模型/内置模型/其他路由组重名都被拒绝",
          allRejected(bucket("name")),
          bucket("name").map((r) => `${r.response.location}`).join(" | "),
        ),
        ok(
          "所有失败尝试之后：数据库、目录、网关都保持原样",
          afterAttempts.length === groupsBefore
            && afterAttempts[0]?.name === "taken-group"
            && routingAfter === routingBefore
            && catalogAfter === catalogBefore,
          `组数 ${groupsBefore}→${afterAttempts.length}；网关载荷更新次数 ${routingBefore}→${routingAfter}`,
        ),
        ok(
          "调整时只剩一个成员会被拒绝，原成员不变",
          badUpdate.location === "/admin/routes?error=invalid_route"
            && afterBadUpdate?.members.length === 2
            && afterBadUpdate.members[0].model_name === "alpha-text"
            && afterBadUpdate.members[1].model_name === "beta-text",
          `调整返回 ${badUpdate.location}`,
        ),
        ok(
          "失败提示是运营能看懂的中文，不是技术报错",
          invalidFlash.body.includes("路由组没有保存")
            && invalidFlash.body.includes("至少要选两个不同的文字模型")
            && takenFlash.body.includes("请换一个名字")
            && !invalidFlash.body.includes("undefined")
            && !invalidFlash.body.includes("Exception"),
          "错误页文案不符合预期",
        ),
      ];
    },
  },

  {
    id: "p1-member-lifecycle",
    tier: "P1",
    title: "成员模型改名 / 删除保护跟随路由组",
    async run(ctx) {
      const alpha = await ctx.seedTextModel("alpha-text");
      await ctx.seedTextModel("beta-text");
      await ctx.postForm("/admin/routes", routeForm("smart-live", [["alpha-text", 1], ["beta-text", 2]]));
      const group = (await ctx.service.listRouteGroups())[0];
      await ctx.service.recordModelHealth("alpha-text", { ok: false, latencyMs: 10, message: "上次体检失败" });

      const rename = await ctx.postForm(`/admin/models/${alpha.id}/update`, modelEditForm(alpha, { modelName: "alpha-v2" }));
      const groupAfterRename = await ctx.service.findRouteGroup(group.id);
      const gwAfterRename = ctx.gatewayRoutingGroups().find((g) => g.group_name === "smart-live");
      const healthAfterRename = await ctx.service.listModelHealth();
      const routesPage = await ctx.get("/admin/routes");

      const deleteBlocked = await ctx.postForm(`/admin/models/${alpha.id}/delete`, []);
      const blockedFlash = await ctx.get("/admin/models?error=model_in_use");
      const stillThere = await ctx.service.findModel(alpha.id);
      const groupStill = await ctx.service.findRouteGroup(group.id);

      const deleteGroup = await ctx.postForm(`/admin/routes/${group.id}/delete`, []);
      const deleteAfter = await ctx.postForm(`/admin/models/${alpha.id}/delete`, []);
      const alphaGone = await ctx.service.findModel(alpha.id);
      const catalogAfter = ctx.catalog();
      const gwModelsAfter = ctx.gatewayModels();
      const keyModelsAfter = ctx.gatewayKeyModels();

      return [
        ok(
          "模型改名后：路由组成员、网关配置、页面都跟着更新",
          rename.location === "/admin/models?ok=model_updated"
            && groupAfterRename?.members[0].model_name === "alpha-v2"
            && groupAfterRename.members[0].priority === 1
            && JSON.stringify(gwAfterRename?.models) === JSON.stringify(["alpha-v2", "beta-text"])
            && routesPage.body.includes("alpha-v2")
            && !routesPage.body.includes('value="alpha-text"'),
          `改名返回 ${rename.location}；网关 ${JSON.stringify(gwAfterRename)}`,
        ),
        ok(
          "体检记录随模型改名保留，不丢历史，也不留旧名残留",
          healthAfterRename.some((row) => row.model_name === "alpha-v2" && row.message === "上次体检失败" && row.consecutive_failures === 1)
            && !healthAfterRename.some((row) => row.model_name === "alpha-text"),
          `体检记录模型名：${healthAfterRename.map((r) => r.model_name).join(",")}`,
        ),
        ok(
          "被路由组使用的模型不能删除，并给出明确指引",
          deleteBlocked.location === "/admin/models?error=model_in_use"
            && Boolean(stillThere)
            && groupStill?.members.length === 2
            && blockedFlash.body.includes("正在被路由组使用")
            && blockedFlash.body.includes("路由组（主备）")
            && blockedFlash.body.includes("移除"),
          `删除返回 ${deleteBlocked.location}`,
        ),
        ok(
          "先移除路由组后模型可以删除，网关/目录/白名单同步清理",
          deleteGroup.location === "/admin/routes?ok=route_deleted"
            && deleteAfter.location === "/admin/models?ok=model_deleted"
            && !alphaGone
            && !catalogAfter.models.some((m) => m.id === "alpha-v2")
            && !gwModelsAfter.some((m) => m.modelName === "alpha-v2")
            && !keyModelsAfter.includes("alpha-v2")
            && catalogAfter.models.some((m) => m.id === "beta-text"),
          `删组 ${deleteGroup.location}；删模型 ${deleteAfter.location}`,
        ),
      ];
    },
  },

  {
    id: "p1-key-pool-multi-key",
    tier: "P1",
    title: "多把密钥的渠道池（同优先级分摊 ↔ 不同优先级主备）",
    async run(ctx) {
      const keyA = ctx.newSecret();
      const keyB = ctx.newSecret();
      await ctx.seedTextModel("pool-key-a", { apiKey: keyA, upstreamModel: "deepseek-chat" });
      await ctx.seedTextModel("pool-key-b", { apiKey: keyB, upstreamModel: "deepseek-chat" });
      const gwModels = ctx.gatewayModels();
      const modelA = gwModels.find((m) => m.modelName === "pool-key-a");
      const modelB = gwModels.find((m) => m.modelName === "pool-key-b");

      const created = await ctx.postForm("/admin/routes", routeForm("pool-eval", [["pool-key-b", 1], ["pool-key-a", 1]]));
      const poolGroup = ctx.gatewayRoutingGroups().find((g) => g.group_name === "pool-eval");
      const group = (await ctx.service.listRouteGroups())[0];

      const toPrimaryBackup = await ctx.postForm(`/admin/routes/${group.id}/update`, routeForm("pool-eval", [["pool-key-a", 1], ["pool-key-b", 2]]));
      const mainGroup = ctx.gatewayRoutingGroups().find((g) => g.group_name === "pool-eval");
      const reversed = await ctx.postForm(`/admin/routes/${group.id}/update`, routeForm("pool-eval", [["pool-key-a", 2], ["pool-key-b", 1]]));
      const reversedGroup = ctx.gatewayRoutingGroups().find((g) => g.group_name === "pool-eval");

      return [
        ok(
          "同一路由组的多个成员各自用自己的密钥独立注册到网关，互不覆盖",
          modelA?.apiKey === keyA && modelB?.apiKey === keyB && keyA !== keyB
            && gwModels.filter((m) => m.modelName.startsWith("pool-key-")).length === 2,
          "网关里的成员密钥与注册时不一致",
        ),
        ok(
          "同优先级成员写入网关为同一优先级分摊池（适合多渠道/多把密钥分流）",
          created.location === "/admin/routes?ok=route_added"
            && poolGroup?.routing_strategy === "priority"
            && poolGroup.models.length === 2
            && poolGroup.model_priorities["pool-key-a"] === 1
            && poolGroup.model_priorities["pool-key-b"] === 1,
          `渠道池载荷 ${JSON.stringify(poolGroup)}`,
        ),
        ok(
          "同组成员改成不同优先级后，网关立刻切换为主备顺序",
          toPrimaryBackup.location === "/admin/routes?ok=route_updated"
            && JSON.stringify(mainGroup?.models) === JSON.stringify(["pool-key-a", "pool-key-b"])
            && mainGroup?.model_priorities["pool-key-a"] === 1
            && mainGroup?.model_priorities["pool-key-b"] === 2
            && reversed.location === "/admin/routes?ok=route_updated"
            && JSON.stringify(reversedGroup?.models) === JSON.stringify(["pool-key-b", "pool-key-a"])
            && reversedGroup?.model_priorities["pool-key-b"] === 1
            && reversedGroup?.model_priorities["pool-key-a"] === 2,
          `切换后载荷：${JSON.stringify(mainGroup)} / ${JSON.stringify(reversedGroup)}`,
        ),
      ];
    },
  },

  {
    id: "p1-health-check",
    tier: "P1",
    title: "渠道体检：正常/异常落库、连续失败累加与恢复、SSRF 防护",
    async run(ctx) {
      await ctx.seedTextModel("ok-text", { upstreamModel: "ok-upstream" });
      await ctx.seedTextModel("bad-text", { upstreamModel: "bad-upstream" });
      await ctx.seedImageModel("img-eval", { upstreamModel: "img-upstream" });

      let badNow = true;
      ctx.setProbe(async (input) => {
        if (input.model === "bad-upstream" && badNow) {
          return { ok: false, message: "密钥无效或已过期，服务商拒绝了请求。", durationMs: 12, calledModel: input.kind === "text" };
        }
        return input.kind === "text"
          ? { ok: true, message: "连通正常。", durationMs: 34, calledModel: true }
          : { ok: true, message: "模型列表可用。", durationMs: 18, calledModel: false };
      });

      const first = await ctx.postForm("/admin/routes/health", []);
      const firstPage = await ctx.get(first.location ?? "/admin/routes");
      const rowsFirst = Object.fromEntries((await ctx.service.listModelHealth()).map((row) => [row.model_name, row]));
      const probeKinds = ctx.probeCalls.map((call) => `${call.model}:${call.kind}`).sort();
      const allKeysProvided = ctx.probeCalls.every((call) => typeof call.apiKey === "string" && call.apiKey.length > 0);

      const second = await ctx.postForm("/admin/routes/health", []);
      const rowsSecond = Object.fromEntries((await ctx.service.listModelHealth()).map((row) => [row.model_name, row]));
      const routesPage = await ctx.get("/admin/routes?ok=health_checked&checked=3&bad=1");
      const modelsPage = await ctx.get("/admin/models");

      badNow = false;
      const third = await ctx.postForm("/admin/routes/health", []);
      const rowsThird = Object.fromEntries((await ctx.service.listModelHealth()).map((row) => [row.model_name, row]));
      const thirdFlash = await ctx.get(third.location ?? "/admin/routes");

      // SSRF 防护：探针直接对回环地址发请求时，必须在发请求前拒绝（本机假上游一次请求都收不到）。
      let hits = 0;
      const bait = createServer((_req, res) => {
        hits += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
      await new Promise((resolve) => bait.listen(0, "127.0.0.1", resolve));
      const baitPort = bait.address().port;
      let ssrfMessage = "";
      try {
        await testUpstreamModel({ apiBase: `http://127.0.0.1:${baitPort}/v1`, apiKey: "ssrf-bait-key-not-real", model: "bait-model", kind: "text" });
      } catch (error) {
        ssrfMessage = String(error?.message ?? error);
      } finally {
        await new Promise((resolve) => bait.close(resolve));
      }

      return [
        ok(
          "体检覆盖所有启用模型，并区分文字模型与生图模型（读取已保存的密钥）",
          first.location === "/admin/routes?ok=health_checked&checked=3&bad=1"
            && JSON.stringify(probeKinds) === JSON.stringify(["bad-upstream:text", "img-upstream:image", "ok-upstream:text"])
            && allKeysProvided,
          `体检返回 ${first.location}；探针调用 ${probeKinds.join(", ")}`,
        ),
        ok(
          "正常/异常结果落库并显示汇总",
          rowsFirst["ok-text"]?.status === "ok" && rowsFirst["ok-text"]?.latency_ms === 34 && rowsFirst["ok-text"]?.consecutive_failures === 0
            && rowsFirst["bad-text"]?.status === "bad" && rowsFirst["bad-text"]?.latency_ms === 12 && rowsFirst["bad-text"]?.consecutive_failures === 1
            && rowsFirst["img-eval"]?.status === "ok" && rowsFirst["img-eval"]?.message === "模型列表可用。"
            && firstPage.body.includes("检查了 3 个已添加模型，2 个正常，1 个异常"),
          `第一次体检：${JSON.stringify(Object.fromEntries(Object.entries(rowsFirst).map(([k, v]) => [k, [v.status, v.consecutive_failures]])))}`,
        ),
        ok(
          "连续失败次数累加，恢复后清零并回到正常",
          rowsSecond["bad-text"]?.status === "bad" && rowsSecond["bad-text"]?.consecutive_failures === 2
            && third.location === "/admin/routes?ok=health_checked&checked=3&bad=0"
            && rowsThird["bad-text"]?.status === "ok" && rowsThird["bad-text"]?.consecutive_failures === 0
            && thirdFlash.body.includes("3 个正常，0 个异常"),
          `第二次连续失败=${rowsSecond["bad-text"]?.consecutive_failures}；第三次状态=${rowsThird["bad-text"]?.status}/${rowsThird["bad-text"]?.consecutive_failures}`,
        ),
        ok(
          "路由组页与模型管理页都展示体检结果（含连续失败与上次体检时间）",
          routesPage.body.includes("连续 2 次")
            && routesPage.body.includes("密钥无效或已过期")
            && modelsPage.body.includes("上次体检")
            && /异常|正常/.test(modelsPage.body),
          "页面没有展示预期体检信息",
        ),
        ok(
          "体检探针拒绝回环/内网地址（SSRF 防护），不向该地址发出请求",
          hits === 0 && /内网|本机|不能探测/.test(ssrfMessage),
          `收到请求 ${hits} 次；报错：${ssrfMessage}`,
        ),
      ];
    },
  },

  {
    id: "p1-model-admin",
    tier: "P1",
    title: "模型管理：添加/删除与密钥隔离",
    async run(ctx) {
      const secret = ctx.newSecret();
      const added = await ctx.postForm("/admin/models", [
        ["modelName", "new-text"], ["kind", "text"], ["upstreamModel", "new-upstream"],
        ["apiBase", "https://api.deepseek.com/v1"], ["apiKey", secret],
        ["displayPrice", "2"], ["inputPrice", "1"], ["outputPrice", "3"], ["contextWindow", "64000"], ["maxTokens", "4096"],
      ]);
      const model = (await ctx.service.listModels(true)).find((m) => m.model_name === "new-text");
      const gwModel = ctx.gatewayModels().find((m) => m.modelName === "new-text");
      const catalog = ctx.catalog();
      const keyModels = ctx.gatewayKeyModels();
      const page = await ctx.get("/admin/models");
      const keyFiles = ctx.keyFileMode();
      const fileModesOk = (keyFiles?.files.length ?? 0) >= 1 && keyFiles.files.every((f) => f.mode === 0o400);

      const deleted = await ctx.postForm(`/admin/models/${model.id}/delete`, []);
      const modelGone = await ctx.service.findModel(model.id);
      const catalogAfter = ctx.catalog();
      const gwAfter = ctx.gatewayModels();
      const keyModelsAfter = ctx.gatewayKeyModels();
      const keyFilesAfter = ctx.keyFileMode();

      return [
        ok(
          "通过管理台添加模型：写入网关、目录、灰度白名单",
          added.location === "/admin/models?ok=model_added"
            && Boolean(model)
            && gwModel?.apiKey === secret
            && catalog.models.some((m) => m.id === "new-text")
            && keyModels.includes("new-text"),
          `添加返回 ${added.location}；网关记录 ${Boolean(gwModel)}`,
        ),
        ok(
          "密钥只保存在权限 0400 的密钥文件里，不出现在 catalog 或管理台页面",
          fileModesOk
            && !ctx.catalogRaw().includes(secret)
            && !page.body.includes(secret)
            && ![...ctx.secrets].some((s) => ctx.catalogRaw().includes(s)),
          `密钥文件权限 ${JSON.stringify(keyFiles?.files)}；页面/目录是否出现明文已检查`,
        ),
        ok(
          "删除模型：网关、目录、白名单与密钥文件都清理",
          deleted.location === "/admin/models?ok=model_deleted"
            && !modelGone
            && !catalogAfter.models.some((m) => m.id === "new-text")
            && !gwAfter.some((m) => m.modelName === "new-text")
            && !keyModelsAfter.includes("new-text")
            && (keyFilesAfter?.files.length ?? 0) === 0,
          `删除返回 ${deleted.location}；剩余密钥文件 ${keyFilesAfter?.files.length ?? 0}`,
        ),
      ];
    },
  },

  // ───────────────────────── P2 体验与运维 ─────────────────────────
  {
    id: "p2-ux-and-copy",
    tier: "P2",
    title: "管理台页面信息清晰、空态有出口、错误文案可懂",
    async run(ctx) {
      await ctx.seedTextModel("alpha-text");
      await ctx.seedTextModel("beta-text");
      await ctx.postForm("/admin/routes", routeForm("pool-ux", [["alpha-text", 1], ["beta-text", 1]]));
      const page = await ctx.get("/admin/routes");
      const gatewayFlash = await ctx.get("/admin/routes?error=route_gateway_failed");
      const inUseFlash = await ctx.get("/admin/models?error=model_in_use");
      const emptyHtml = renderAdminRoutesPage({
        groups: [],
        models: [],
        builtinText: ["only-one"],
        builtinImage: ["builtin-image"],
        health: [],
        liveInstances: 0,
      });

      return [
        ok(
          "同优先级以分摊池展示，不写成先试/第几个尝试",
          page.body.includes("优先级 1 · 同优先级分摊")
            && page.body.includes("2 个成员分摊请求")
            && !page.body.includes("优先级 1 · 先试")
            && !page.body.includes("第 1 个尝试"),
          "同优先级展示文案不符合预期",
        ),
        ok(
          "新建表单可操作：必填优先级、确认文案准确、导航高亮",
          /name="priority:alpha-text"[^>]*required/.test(page.body)
            && page.body.includes("保存后会把路由组写进模型网关")
            && !page.body.includes("发布后会把模型写进模型网关")
            && page.body.includes('href="/admin/routes" class="active"')
            && page.body.includes('action="/admin/routes/health"'),
          "表单属性/确认文案/导航不符合预期",
        ),
        ok(
          "空态与候选不足时都有明确提示（不是死胡同）",
          emptyHtml.includes("还没有路由组") && emptyHtml.includes("不到两个，还不能创建路由组"),
          "空态或候选不足提示缺失",
        ),
        ok(
          "失败提示是运营能看懂的中文且指明下一步",
          gatewayFlash.body.includes("写入模型网关没有成功")
            && gatewayFlash.body.includes("请确认网关已升级，或换一个组名再试")
            && inUseFlash.body.includes("请先到「路由组（主备）」里把它移除"),
          "错误提示文案不完整",
        ),
      ];
    },
  },

  {
    id: "p2-health-rate-limit",
    tier: "P2",
    title: "体检/探测限流：高频操作被挡住而不是打爆上游",
    async run(ctx) {
      let limited = null;
      for (let i = 0; i < 25; i += 1) {
        const response = await ctx.postForm("/admin/routes/health", []);
        if (response.location?.includes("error=too_many_probes")) {
          limited = response;
          break;
        }
      }
      const flash = await ctx.get("/admin/routes?error=too_many_probes");
      return [
        ok(
          "一分钟内超过 20 次体检请求会被限流（error=too_many_probes）",
          Boolean(limited) && limited.location === "/admin/routes?error=too_many_probes",
          limited ? `返回 ${limited.location}` : "连续 25 次请求都没有触发限流",
        ),
        ok(
          "限流提示告诉管理员等待多久、不是技术黑话",
          flash.body.includes("操作太频繁了") && flash.body.includes("等一分钟再试"),
          "限流提示文案不符合预期",
        ),
      ];
    },
  },

  // ───────────────────────── P3 细节 ─────────────────────────
  {
    id: "p3-ux-confirm-details",
    tier: "P3",
    title: "发布确认文案区分有/无在线实例，措辞诚实",
    async run(ctx) {
      await ctx.seedTextModel("alpha-text");
      await ctx.seedTextModel("beta-text");
      const withLive = renderAdminRoutesPage({
        groups: [], models: [], builtinText: ["alpha-text", "beta-text"], builtinImage: [], health: [], liveInstances: 3,
      });
      const withoutLive = renderAdminRoutesPage({
        groups: [], models: [], builtinText: ["alpha-text", "beta-text"], builtinImage: [], health: [], liveInstances: null,
      });
      return [
        ok(
          "有在线实例时确认框说清在线数和活跃保护",
          withLive.includes("当前在线 3 个工作台")
            && withLive.includes("空闲工作台将滚动重启")
            && withLive.includes("使用中的工作台在下次重启时更新"),
          "有在线实例的确认文案不符合预期",
        ),
        ok(
          "不知道在线实例数时不编造数字，用通用说明",
          withoutLive.includes("使用中的工作台在下次重启时更新")
            && withoutLive.includes("保存后会把路由组写进模型网关"),
          "缺省确认文案不符合预期",
        ),
      ];
    },
  },
];

export default cases;
