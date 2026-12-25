import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { signTenantToken } from '../../../services/spawner/src/tenant-token.ts';
import { signBrowser, proofPath } from '../../../services/spawner/src/proxy/browser-proof.ts';

const root = mkdtempSync(join(tmpdir(),'isolated-desk-'));
after(()=>rmSync(root,{recursive:true,force:true}));
const secret = randomBytes(32).toString('hex'), key = randomBytes(32).toString('hex');
const tenant = 't_aaaaaaaaaaaaaaaa', instance = 'inst_1111111111111111';
Object.assign(process.env,{
  NODE_ENV:'production', YX_LOCAL_TRUST_BROWSER:'0', YX_DATA_DIR:root,
  TENANT_AUTH_MODE:'required', TENANT_TOKEN_SECRET:secret, YX_BROWSER_PROOF_KEY:key,
  YX_DESK_PILOT_TENANT:tenant, YX_DESK_PILOT_INSTANCE:instance,
});
const { buildApp } = await import('../src/app.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlAssetStore } = await import('../src/assets/store.ts');
const { JsonlWorkspaceStore } = await import('../src/workspaces/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

function identity(tenantId,instanceId) {
  const config = { tenantTokenSecret:secret,tenantTokenTtlSeconds:3600,
    tenantTokenIssuer:'yanxue-spawner',tenantTokenAudience:'yanxue-study-backend' };
  return {authorization:'Bearer '+signTenantToken({tenantId,instanceId,config}).token};
}
export async function pilot(t, { allTenants = false } = {}) {
  const dir = mkdtempSync(join(root,'data-'));
  const deps = {
    projectStore:new JsonlProjectStore(join(dir,'projects.jsonl')),
    workspaceStore:new JsonlWorkspaceStore(join(dir,'workspaces.jsonl')),
    assetStore:new JsonlAssetStore(join(dir,'assets.jsonl')),
    planningStore:new JsonlPlanningStore(join(dir,'planning.jsonl')),
    storage:new LocalStorageDriver(),authStore:new MemoryAuthStore(),
    smsSender:new LogSmsSender(),drivers:{storage:'local',authStore:'memory'},
  };
  function open(inst=instance) {
    if (allTenants) {
      process.env.YX_DESK_TENANT_MODE = 'on';
      process.env.YX_DESK_DB = join(dir, 'tenant.sqlite');
      delete process.env.YX_DESK_PILOT_TENANT;
      delete process.env.YX_DESK_PILOT_INSTANCE;
    } else {
      delete process.env.YX_DESK_TENANT_MODE;
      process.env.YX_DESK_PILOT_TENANT=tenant;
      process.env.YX_DESK_PILOT_INSTANCE=inst;
      process.env.YX_DESK_DB=join(dir, 'pilot.sqlite');
    }
    const server=buildApp(deps);
    t.after(()=>server.close());
    return server;
  }
  const app=open(), A=identity(tenant,instance), B=identity('t_bbbbbbbbbbbbbbbb',instance),
    C=identity(tenant,'inst_2222222222222222');
  const created=await app.inject({method:'POST',url:'/api/projects',headers:A,
    payload:{name:'沿着海河读天津',activityDate:'2027-04-12',school:'阳光小学',headcount:120}});
  assert.equal(created.statusCode,201,created.body);
  const projectId=created.json().project.projectId;
  const url='/api/projects/'+projectId+'/studio/desk';
  function request(path=url,body,sub=tenant,inst=instance) {
    const method=body ? 'POST':'GET', type=body?'application/json':'';
    const raw=Buffer.from(body?JSON.stringify(body):'');
    const scope=proofPath('/study'+path);
    assert.equal(scope,path);
    const proof=signBrowser(key,sub,inst,method,scope,type,raw);
    return {url:path,method,headers:{...identity(sub,inst),'x-yx-browser-proof':proof,
      ...(body?{'content-type':type}:{})},payload:body?raw:undefined};
  }
  const signed=(path,body,server=app)=>server.inject(request(path,body));
  const get=()=>signed();
  const post=(revision,command,payload)=>signed(url,{revision,command,payload});
  return {app,open,A,B,C,projectId,url,signed,get,post,store:deps.projectStore,request,deps,buildApp,dir};
}
