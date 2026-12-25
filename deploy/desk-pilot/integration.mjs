// Isolated database only. Tests create and clear local fixtures.
import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

const { loadConfig } = await import("../src/config.ts");
const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { createApp } = await import("../src/http/app.ts");
const { SessionStore } = await import("../src/auth/sessions.ts");
const { InstanceManager } = await import("../src/instances/manager.ts");
const { MockVirtualKeyIssuer } = await import("../src/instances/key-issuer.ts");
const { verifyTenantToken } = await import("../src/tenant-token.ts");
const { FakeRuntime, sleep } = await import("./helpers/fake-runtime.mjs");

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
if (!TEST_DB || !/^\/tmp\/deskpg\.[A-Za-z0-9]+$/.test(new URL(TEST_DB).searchParams.get('host') ?? '') ||
    new URL(TEST_DB).hostname !== 'localhost' || !process.env.LAB) throw Error('Use test-local.sh only')
const describeDb = describe;

const SECRET = "m".repeat(48); // 测试夹具，不是凭据
const TENANT_SECRET = "n".repeat(48); // 测试夹具，不是凭据

function makeConfig(overrides = {}) {
  return loadConfig({
    YX_DATABASE_URL: TEST_DB,
    YX_PUBLIC_BASE_URL: "http://127.0.0.1:1",
    YX_SESSION_SECRET: SECRET,
    YX_TENANT_TOKEN_SECRET: TENANT_SECRET,
    YX_COOKIE_SECURE: "false",
    YX_GATEWAY_MODE: "mock",
    YX_INSTANCE_ENDPOINT_MODE: "published",
    YX_MAX_INSTANCES: "10",
    YX_PREWARM_SIZE: "0",
    YX_INSTANCE_START_TIMEOUT_MS: "3000",
    YX_INSTANCE_HEALTH_POLL_MS: "50",
    YX_INSTANCE_QUEUE_WAIT_SECONDS: "5",
    ...overrides,
  });
}

describeDb("instance lifecycle (fake runtime)", () => {
  let pool;
  const cleanups = [];

  before(async () => {
    pool = createPool(makeConfig());
    await runMigrations(pool);
    await pool.query(
      "TRUNCATE audit_log, sessions, invites, instances, users RESTART IDENTITY CASCADE",
    );
  });

  // 每个用例只看到自己的实例：否则闲置回收 / 预热池 / 上限会被前一个用例的行污染。
  beforeEach(async () => {
    await pool.query("TRUNCATE audit_log, instances");
  });

  after(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup().catch(() => undefined);
    }
    await pool.end();
  });

  async function makeUser(key, role = "user") {
    const userId = `u_${key}`;
    const tenantId = `t_${key}`;
    await pool.query(
      `INSERT INTO users (id, tenant_id, username, password_hash, role)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO NOTHING`,
      [userId, tenantId, `user_${key}`, "test-hash", role],
    );
    return { userId, tenantId };
  }

  async function makeManager(configOverrides = {}, runtimeOptions = {}) {
    const config = makeConfig(configOverrides);
    // 与真实接线（src/index.ts 把 config.instances.owner 传给 DockerRuntime）
    // 对齐：runtime owner 默认跟随 config owner，runtimeOptions 显式传值时优先。
    const runtime = new FakeRuntime({ owner: config.instances.owner, ...runtimeOptions });
    const keys = new MockVirtualKeyIssuer();
    const manager = new InstanceManager({
      config,
      pool,
      runtime,
      keys,
      autoReaper: false,
      logger: () => undefined,
    });
    await manager.start();
    cleanups.push(async () => {
      await manager.shutdown();
      await runtime.shutdown();
    });
    return { manager, runtime, keys, config };
  }

  const pin = (user, hash = "a") => ({
    YX_INSTANCE_CANARY_USER_ID: user.userId,
    YX_INSTANCE_CANARY_IMAGE_ID: "sha256:" + hash.repeat(64),
  });

  async function restartManager(previous, runtime, keys, overrides) {
    await previous.shutdown();
    const next = new InstanceManager({
      config: makeConfig(overrides), pool, runtime, keys, autoReaper: false, logger: () => undefined,
    });
    await next.start();
    cleanups.push(() => next.shutdown());
    return next;
  }

  test("pilot catalog, actual archives, isolated access and rollback",async t=>{
    const fs=await import("node:fs"), {join}=await import("node:path");
    const {randomBytes,createHash}=await import("node:crypto");
    const {PlatformService}=await import("../src/platform/service.ts");
    const name="dsh-study-material-design",dir=fs.mkdtempSync(join(process.env.LAB,"platform-"));
    const old=fs.readFileSync(process.env.OLD),next=fs.readFileSync(process.env.NEXT);
    const sha=createHash("sha256").update(next).digest("hex");
    const seed=()=>randomBytes(32).toString("hex");
    const common=seed(), privateToken=seed();
    const admin=await makeUser("testAdmin001","admin"), target=await makeUser("testPilot001");
    target.tenantId="t_aaaaaaaaaaaaaaaa";
    await pool.query("UPDATE users SET tenant_id=$1 WHERE id=$2",[target.tenantId,target.userId]);
    const other=await makeUser("testOther001");
    const fresh=await makeUser("testFresh001");
    const {manager,runtime,keys}=await makeManager({...pin(target),YX_PLATFORM_CONFIG_TOKEN:common});
    const slot=(await manager.ensureInstance(target)).instance.id;
    await manager.ensureInstance(other);
    await manager.stopInstance(target.userId);
    const opts={...pin(target),YX_PLATFORM_CONFIG_TOKEN:common,YX_PLATFORM_DIR:dir,
      YX_DESK_PILOT_TOKEN:privateToken,YX_DESK_PILOT_SHA256:sha,YX_DESK_PILOT_TENANT:target.tenantId,YX_DESK_PILOT_INSTANCE:slot};
    for(const bad of [{YX_DESK_PILOT_TOKEN:common},{YX_DESK_PILOT_TENANT:"*"},{YX_DESK_PILOT_INSTANCE:"*"},{YX_DESK_PILOT_SHA256:""}])
      assert.equal(makeConfig({...opts,...bad}).instances.deskPilot,null);
    const active=await restartManager(manager,runtime,keys,opts);
    assert.equal((await active.ensureInstance(target)).instance.id,slot);
    await active.ensureInstance(other);await active.ensureInstance(fresh);
    const calls=user=>runtime.createsForTenant(user.tenantId);
    const token=user=>calls(user).at(-1).spec.env.YX_PLATFORM_CONFIG_TOKEN;
    assert.ok(token(target)===privateToken && token(other)===common && token(fresh)===common);
    assert.equal(calls(other).length,1);
    const config=makeConfig(opts);
    let refresh=0,sync=0;
    const deps={pool,dir,internalBaseUrl:"http://127.0.0.1",builtinTextModels:["test-model"],builtinImageModels:[],
      imageEditModel:"",usdPerCny:0.14,gateway:{async syncKeyModels(){sync++;return 0}},
      async refreshInstances(){refresh++;return null}};
    const platform=new PlatformService(deps);
    const app=createApp({config,pool,instances:active,platform,logger:()=>{}});
    await new Promise(resolve=>app.server.listen(0,"127.0.0.1",resolve));
    t.after(()=>app.close());
    const origin="http://127.0.0.1:"+app.server.address().port;
    config.platform.internalBaseUrl=deps.internalBaseUrl=origin;
    await platform.init();
    await platform.addPlugin({packageName:name,version:"0.4.10",originalFilename:"old.tgz",tarball:old,replacesBuiltin:name},admin.userId);
    const base=platform.readCatalog(),before=fs.readFileSync(platform.catalogPath()),rows=await platform.listPlugins();
    const counts=[refresh,sync];
    const sessions=new SessionStore(pool,60);
    const cookie=async user=>config.cookieName+"="+(await sessions.create(user)).token;
    const privileged=await cookie(admin),ordinary=await cookie(other);
    const upload=async ({path="/admin/plugins/desk-pilot",action="stage",bytes=next,auth=privileged,source=origin,id=slot}={})=>{
      const form=new FormData();
      form.set("instance",id);form.set("sha256",sha);form.set("action",action);
      if(action==="stage")form.set(path.endsWith("desk-pilot")?"pilotPackage":"package",new Blob([bytes]),"test.tgz");
      return fetch(origin+path,{method:"POST",headers:{cookie:auth,origin:source},body:form,redirect:"manual"});
    };
    const request=(path,key)=>fetch(origin+path,{headers:{authorization:"Bearer "+key}});
    const catalog=async key=>(await request("/internal/instance-config",key)).json();
    for (const reject of [{auth:ordinary},{source:"https://wrong.invalid"},{id:"inst_1234"},{bytes:old},
        {path:"/admin/plugins"},{path:"/admin/plugins/builtin/"+name+"/replace"}]) {
      const r=await upload(reject);
      assert.ok(!r.ok && !/ok=plugin/.test(r.headers.get("location")||""));
      assert.deepEqual(await catalog(privateToken),base);
    }
    const posted=await upload();
    assert.equal(posted.status,200,await posted.clone().text());
    assert.equal((await posted.json()).globalPublish,false);
    const trial=await catalog(token(target));
    assert.equal(trial.plugins[0].version,"0.4.12");
    assert.deepEqual({...trial,plugins:base.plugins},base);
    for(const user of [other,fresh])assert.deepEqual(await catalog(token(user)),base);
    const link=new URL(trial.plugins[0].url).pathname;
    for(const key of [common,seed()])assert.equal((await request(link,key)).status,404);
    const install=async(user,expected)=>{
      const {installBundle}=await import("./pilot-install.mjs");
      const result=await installBundle(origin,token(user),fs.mkdtempSync(join(dir,"home-")));
      assert.equal(result,expected);
      console.log("installed",user.userId,expected);
    };
    await install(target,"0.4.12");await install(other,"0.4.10");await install(fresh,"0.4.10");
    await pool.query("UPDATE users SET status='disabled' WHERE id=$1",[target.userId]);
    assert.equal((await request(link,privateToken)).status,404);
    assert.deepEqual(await catalog(privateToken),base);
    await pool.query("UPDATE users SET status='active' WHERE id=$1",[target.userId]);
    const f=join(dir,"desk-pilot",fs.readdirSync(join(dir,"desk-pilot"))[0]);
    fs.writeFileSync(f,old);
    assert.equal((await request(link,privateToken)).status,404);
    assert.deepEqual(await catalog(privateToken),base);
    assert.equal((await upload()).status,200);
    assert.equal((await upload({action:"remove"})).status,200);
    assert.equal((await request(link,privateToken)).status,404);
    await install(target,"0.4.10");
    assert.deepEqual(fs.readFileSync(platform.catalogPath()),before);
    assert.equal(await platform.currentRevision(),base.revision);
    assert.deepEqual(await platform.listPlugins(),rows);
    assert.deepEqual([refresh,sync],counts);
    assert.equal(calls(other).length,1);assert.equal(calls(fresh).length,1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM audit_log WHERE target_type='desk_pilot'")).rows[0].n,3);
    console.log("PASS private package, global catalog unchanged, zero extra refresh / sync, withdrawal");
  });
  test("prewarm pool and replacement instance never receive the private credential",async()=>{
    const target=await makeUser("testWarm0001");
    const common="common-lab-only";
    const {manager,runtime}=await makeManager({...pin(target), YX_PREWARM_SIZE:"1", YX_PLATFORM_CONFIG_TOKEN:common,
      YX_DESK_PILOT_TOKEN:"d".repeat(64),YX_DESK_PILOT_SHA256:"b".repeat(64),
      YX_DESK_PILOT_TENANT:"t_aaaaaaaaaaaaaaaa",YX_DESK_PILOT_INSTANCE:"inst_1111111111111111"});
    await manager.prewarmNow();
    const warm=runtime.activeContainers()[0];
    assert.equal(warm.spec.tenantId,null);
    assert.ok(warm.spec.env.YX_PLATFORM_CONFIG_TOKEN===common);
    await manager.ensureInstance(target);
    assert.ok(runtime.createsForTenant(target.tenantId)[0].spec.env.YX_PLATFORM_CONFIG_TOKEN===common);
  });

});
