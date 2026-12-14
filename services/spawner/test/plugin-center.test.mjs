/**
 * 插件中心集成测试（真实 PostgreSQL，零网关/零实例费用）：
 * PlatformService 是公开 seam——管理台与 catalog 都消费它，测试只观察
 * 数据库状态与物化 catalog，不触达内部实现。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { PlatformService } = await import("../src/platform/service.ts");
const { renderAdminPluginsPage, renderAdminBuiltinPluginPage, renderAdminUploadedPluginPage } = await import("../src/http/admin-pages.ts");
const { inspectPluginTarballDetails } = await import("../src/platform/plugin-package.ts");

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;

function makeTarball(packageName, version) {
  const workdir = mkdtempSync(join(tmpdir(), "yx-plugin-center-pkg-"));
  try {
    const pkgDir = join(workdir, "package");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({
      name: packageName,
      version,
      dsh: { bundle: { patch: "./cordis.patch.yml" } },
    }));
    writeFileSync(join(pkgDir, "cordis.patch.yml"), "- insert:\n    - id: replacement\n");
    const archive = join(workdir, "pkg.tgz");
    execFileSync("tar", ["-czf", archive, "-C", workdir, "package"]);
    return readFileSync(archive);
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

describeDb("plugin center platform service", () => {
  let pool;
  let service;
  let dir;
  let refreshCount = 0;
  let blockNextRefresh = null;

  before(async () => {
    pool = createPool({ databaseUrl: TEST_DB });
    await runMigrations(pool);
    await pool.query("TRUNCATE platform_builtin_plugin_overrides, platform_plugins, platform_models RESTART IDENTITY CASCADE");
    dir = mkdtempSync(join(tmpdir(), "yx-plugin-center-"));
    refreshCount = 0;
    service = new PlatformService({
      pool,
      gateway: {
        async syncKeyModels() { return 0; },
        async addModel() { throw new Error("not used"); },
        async deleteModel() { throw new Error("not used"); },
      },
      dir,
      internalBaseUrl: "http://spawner.test",
      builtinTextModels: [],
      builtinImageModels: [],
      imageEditModel: "",
      usdPerCny: 0.139,
      refreshInstances: async () => {
        refreshCount += 1;
        if (blockNextRefresh) {
          const gate = blockNextRefresh;
          blockNextRefresh = null;
          await gate;
        }
        return { total: 0, refreshed: 0, failed: 0 };
      },
    });
    await service.init();
  });

  after(async () => {
    await pool?.end().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  });

  test("initial catalog exposes the baked inventory and disables nothing", async () => {
    const center = await service.listPluginCenter();
    assert.ok(center.builtin.some(plugin => plugin.packageName === "dsh-study-context-hub"));
    assert.ok(center.builtin.every((state) => state.status === "active"));
    const catalog = JSON.parse(readFileSync(service.catalogPath(), "utf8"));
    assert.deepEqual(catalog.builtinPlugins.map(p => p.name).sort(), center.builtin.map(p => p.packageName).sort());
    assert.deepEqual(catalog.disabledPlugins, []);
  });


  test("admin HTML exposes baked plugins, capability copy and content links", async () => {
    const center = await service.listPluginCenter();
    const html = renderAdminPluginsPage({ center });
    assert.match(html, /已安装插件/);
    assert.ok(html.includes("dsh-study-material-design"));
    assert.match(html, /研学工作台的核心界面/);
    assert.match(html, /作为新插件安装/);
    assert.ok(html.includes("/admin/plugins/builtin/dsh-study-rag"));

    const rag = center.builtin.find((state) => state.packageName === "dsh-study-rag");
    const detail = renderAdminBuiltinPluginPage({ state: rag, replacement: null });
    assert.match(detail, /插件自身文件/);
    assert.match(detail, /cordis.patch.yml/);
    assert.ok(detail.includes("/admin/plugins/builtin/dsh-study-rag/file?path=src%2Findex.ts"));
  });

  test("disabling a builtin plugin persists the override, publishes once and materializes disabledPlugins", async () => {
    const before = refreshCount;
    await service.setBuiltinPluginEnabled("dsh-study-radar", false, "admin_test");
    assert.equal(refreshCount, before + 1);
    const override = await pool.query(
      "SELECT enabled, updated_by FROM platform_builtin_plugin_overrides WHERE package_name = $1",
      ["dsh-study-radar"],
    );
    assert.equal(override.rows[0].enabled, false);
    assert.equal(override.rows[0].updated_by, "admin_test");
    const catalog = JSON.parse(readFileSync(service.catalogPath(), "utf8"));
    assert.ok(catalog.disabledPlugins.includes("dsh-study-radar"));
  });

  test("same-name replacement is recorded and stays active; disabling the replacement disables the old bundle too", async () => {
    const tarball = makeTarball("dsh-study-rag", "9.9.9");
    const row = await service.addPlugin({
      packageName: "dsh-study-rag",
      version: "9.9.9",
      tarball,
      originalFilename: "rag.tgz",
      replacesBuiltin: "dsh-study-rag",
    }, "admin_test");
    assert.equal(row.replaces_builtin, "dsh-study-rag");
    let catalog = JSON.parse(readFileSync(service.catalogPath(), "utf8"));
    assert.equal(catalog.disabledPlugins.includes("dsh-study-rag"), false);
    const rag = catalog.builtinPlugins.find((plugin) => plugin.name === "dsh-study-rag");
    assert.equal(rag.status, "replaced");
    assert.equal(rag.replacedBy, "dsh-study-rag");

    const tarballPath = service.pluginTarballPath(row.tarball_file);
    const details = inspectPluginTarballDetails(readFileSync(tarballPath));
    const uploadedHtml = renderAdminUploadedPluginPage({ row, details });
    assert.match(uploadedHtml, /插件自身文件/);
    assert.match(uploadedHtml, /替换镜像内置插件/);
    assert.ok(uploadedHtml.includes("cordis.patch.yml"));

    await service.setPluginEnabled(row.id, false);
    catalog = JSON.parse(readFileSync(service.catalogPath(), "utf8"));
    assert.ok(catalog.disabledPlugins.includes("dsh-study-rag"), "停用同名替代包不能让镜像旧版复活");
  });


  test("concurrent publishes are serialized so two instance rolls never overlap", async () => {
    let release;
    blockNextRefresh = new Promise((resolve) => { release = resolve; });
    const before = refreshCount;
    const first = service.publish();
    for (let index = 0; index < 50 && refreshCount === before; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(refreshCount, before + 1, "第一轮发布必须已进入实例刷新");
    const second = service.publish();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(refreshCount, before + 1, "第一轮未结束时第二轮不得开始刷新实例");
    release();
    await Promise.all([first, second]);
    assert.equal(refreshCount, before + 2);
  });

  test("re-uploading the same replacement updates the row instead of rejecting it as a duplicate", async () => {
    const existing = await pool.query("SELECT id FROM platform_plugins WHERE package_name = 'dsh-study-rag'");
    assert.equal(existing.rowCount, 1);
    const row = await service.addPlugin({
      packageName: "dsh-study-rag",
      version: "9.9.10",
      tarball: makeTarball("dsh-study-rag", "9.9.10"),
      originalFilename: "rag-next.tgz",
      replacesBuiltin: "dsh-study-rag",
    }, "admin_test");
    assert.equal(row.id, existing.rows[0].id);
    assert.equal(row.version, "9.9.10");
    const count = await pool.query("SELECT count(*)::int AS count FROM platform_plugins WHERE package_name = 'dsh-study-rag'");
    assert.equal(count.rows[0].count, 1);
  });
});
