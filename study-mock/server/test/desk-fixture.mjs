import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'desk-tests-'));
after(() => rmSync(root, { recursive: true, force: true }));
const secret = randomBytes(32);
Object.assign(process.env, {
  TENANT_AUTH_MODE: 'optional', TENANT_TOKEN_SECRET: secret.toString('hex'),
  AUTH_REQUIRED: 'false', NODE_ENV: 'test', YX_LOCAL_TRUST_BROWSER: '1', YX_DATA_DIR: root,
});
const { buildApp } = await import('../src/app.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlAssetStore } = await import('../src/assets/store.ts');
const { JsonlWorkspaceStore } = await import('../src/workspaces/store.ts');
const { hashCode } = await import('../src/auth/service.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

function headers(sub) {
  const encode = v => Buffer.from(JSON.stringify(v)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const token = encode({ alg:'HS256', typ:'JWT' }) + '.' + encode({
    iss:'yanxue-spawner', aud:'yanxue-study-backend', sub,
    iat:now, nbf:now, exp:now + 3600, scope:'study:read study:write',
  });
  const sig = createHmac('sha256', secret.toString('hex')).update(token).digest('base64url');
  return { authorization: 'Bearer ' + token + '.' + sig };
}

export async function freshDesk(t, options = {}) {
  const dir = mkdtempSync(join(root, 'app-'));
  const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'));
  const assetStore = new JsonlAssetStore(join(dir, 'assets.jsonl'));
  const storage = new LocalStorageDriver();
  const workspaceStore = new JsonlWorkspaceStore(join(dir, 'workspaces.jsonl'));
  const deps = {
    workspaceStore, contextStore:options.contextStore, learningLlm:null, learningWorker:false,
    planningStore: new JsonlPlanningStore(join(dir,'planning.jsonl')),
    projectStore, assetStore, storage, authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(), drivers: { storage:'local', authStore:'memory' },
  };
  function open(enabled = true) {
    process.env.YX_DESK_DB = enabled ? join(dir,'desk.sqlite') : '';
    const app = buildApp(deps);
    t.after(() => app.close());
    return app;
  }
  const app = open();
  let A = headers('t_aaaaaaaaaaaaaaaa'), B = headers('t_bbbbbbbbbbbbbbbb');
  let workspaceId, memberId;
  if (options.owner) {
    async function login(phone) {
      const code = '654321';
      await deps.authStore.createVerificationCode({phone, codeHash:hashCode(phone,code), expiresAt:Date.now()+60_000});
      const res = await app.inject({method:'POST',url:'/api/auth/login',payload:{phone,code}});
      assert.equal(res.statusCode,200,res.body);
      return {headers:{authorization:'Bearer '+res.json().token},id:res.json().user.id};
    }
    const owner = await login('13800001001'), member = await login('13800001002');
    A = owner.headers;
    B = member.headers;
    memberId = member.id;
    const team = await app.inject({method:'POST',url:'/api/workspaces',headers:A,payload:{name:'湿地研学团队'}});
    assert.equal(team.statusCode,201,team.body);
    workspaceId = team.json().workspace.id;
    if (options.memberRole) {
      const now = Date.now();
      await workspaceStore.putMember({workspaceId,userId:member.id,role:options.memberRole,status:'active',
        invitedBy:owner.id,joinedAt:now,createdAt:now,updatedAt:now});
    }
  }
  const created = await app.inject({
    method:'POST', url:'/api/projects', headers:A,
    payload:{ name:'湿地探索营', school:'阳光小学', headcount:120, workspaceId, ...options.project },
  });
  assert.equal(created.statusCode, 201, created.body);
  const projectId = created.json().project.projectId;
  const url = '/api/projects/' + projectId + '/studio/desk';
  const get = (headers=A) => app.inject({url,headers});
  const post = (revision,command,payload,headers=A) =>
    app.inject({method:'POST',url,headers,payload:{revision,command,payload}});
  return {app, projectId, url, A, B, get, post, open, projectStore, assetStore, storage, workspaceId, workspaceStore, memberId};
}
