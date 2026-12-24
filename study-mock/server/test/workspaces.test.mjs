/**
 * Team collaboration v1 tests (JSONL driver): personal-space bootstrap,
 * anonymous adoption, phone invitations, role matrix, cross-space 404s and
 * asset sharing.
 *
 * DEV_MODE makes send-code return the code, so the real SMS login flow runs.
 */
process.env.AUTH_DEV_MODE = 'true';
import './suite-env.mjs';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { buildApp } = await import('../src/app.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlTemplateStore } = await import('../src/templates/store.ts');
const { JsonlAssetStore } = await import('../src/assets/store.ts');
const { JsonlWorkspaceStore } = await import('../src/workspaces/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');
const { hashCode } = await import('../src/auth/service.ts');

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=',
  'base64',
);

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'yxws-team-'));
  const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'));
  const templateStore = new JsonlTemplateStore(join(dir, 'templates.jsonl'));
  const assetStore = new JsonlAssetStore(join(dir, 'assets.jsonl'));
  const workspaceStore = new JsonlWorkspaceStore(join(dir, 'workspaces.jsonl'));
  const authStore = new MemoryAuthStore();
  await templateStore.init();
  const app = buildApp({
    storage: new LocalStorageDriver(),
    authStore,
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
    planningStore: new JsonlPlanningStore(join(dir, 'planning.jsonl')),
    projectStore,
    templateStore,
    assetStore,
    workspaceStore,
  });

  const req = (method, url, payload, token, headers = {}) =>
    app.inject({
      method,
      url,
      ...(payload !== undefined ? { payload } : {}),
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    });

  const login = async (phone, extra = {}) => {
    const send = await req('POST', '/api/auth/send-code', { phone });
    assert.equal(send.statusCode, 200, send.body);
    const code = send.json().devCode;
    const res = await req('POST', '/api/auth/login', { phone, code, ...extra });
    assert.equal(res.statusCode, 200, res.body);
    return res.json();
  };

  /** Second login for the same phone inside a minute: inject the code directly (SMS is rate-limited). */
  const loginDirect = async (phone, extra = {}) => {
    await authStore.createVerificationCode({
      phone,
      codeHash: hashCode(phone, '123456'),
      expiresAt: Date.now() + 60_000,
    });
    const res = await req('POST', '/api/auth/login', { phone, code: '123456', ...extra });
    assert.equal(res.statusCode, 200, res.body);
    return res.json();
  };

  const upload = async (token, headers = {}) => {
    const form = new FormData();
    form.set('file', new Blob([png], { type: 'image/png' }), '共享素材.png');
    const request = new Request('http://localhost', { method: 'POST', body: form });
    return req('POST', '/api/assets/upload', Buffer.from(await request.arrayBuffer()), token, {
      'content-type': request.headers.get('content-type'),
      ...headers,
    });
  };

  const checked = (response, status) => {
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  };

  return { app, req, login, loginDirect, upload, checked, projectStore, templateStore, assetStore, workspaceStore, authStore };
}

test('first login creates a personal workspace and backfills legacy user rows', async () => {
  const f = await fixture();
  const phone = '13800001001';
  const first = await f.login(phone, { name: '王老师' });
  assert.ok(first.personalWorkspace?.id, 'login must bootstrap a personal workspace');
  assert.equal(first.personalWorkspace.created, true);
  assert.equal(first.personalWorkspace.backfilled.projects, 0);

  const token = first.token;
  const userId = first.user.id;
  // Simulate a row created before the workspace feature existed.
  await f.projectStore.createProject({
    projectId: 'p_legacy000000000000001',
    userId,
    workspaceId: null,
    anonKey: null,
    name: '历史研学项目',
    school: null,
    theme: null,
    activityDate: null,
    location: null,
    audience: null,
    headcount: null,
    courses: [],
    logoUploadId: null,
    brandColor: null,
    extra: {},
    status: 'active',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  const second = await f.loginDirect(phone);
  assert.equal(second.personalWorkspace.created, false);
  assert.equal(second.personalWorkspace.backfilled.projects, 1);

  const list = f.checked(await f.req('GET', '/api/projects', undefined, second.token), 200);
  assert.equal(list.projects.length, 1);
  assert.equal(list.projects[0].workspaceId, first.personalWorkspace.id);

  const personal = f.checked(await f.req('GET', '/api/workspaces', undefined, token), 200).workspaces[0];
  assert.equal(personal.kind, 'personal');
  assert.equal(personal.permissions.canDeleteWorkspace, true);
});

test('anonymous rows created with the same anonKey are adopted at login', async () => {
  const f = await fixture();
  const anonKey = 'anon-key-tester-0001';
  const headers = { 'x-anon-key': anonKey };

  const project = f.checked(
    await f.req('POST', '/api/projects', { name: '匿名筹备的项目' }, undefined, headers),
    201,
  ).project;
  const template = f.checked(
    await f.req(
      'POST',
      '/api/templates',
      { title: '匿名模板', materialId: 'poster', textSlots: [{ key: 'title', label: '标题', maxChars: 20 }] },
      undefined,
      headers,
    ),
    201,
  ).template;
  const asset = f.checked(await f.upload(undefined, headers), 201).asset;

  const login = await f.login('13800001002', { name: '李老师', anonKey });
  assert.deepEqual(login.personalWorkspace.adopted, { projects: 1, assets: 1, templates: 1 });

  const token = login.token;
  const detail = f.checked(await f.req('GET', `/api/projects/${project.projectId}`, undefined, token), 200);
  assert.equal(detail.project.userId, login.user.id);
  assert.equal(detail.project.workspaceId, login.personalWorkspace.id);

  const assets = f.checked(await f.req('GET', '/api/assets', undefined, token), 200);
  assert.equal(assets.assets.find((a) => a.id === asset.id)?.workspaceId, login.personalWorkspace.id);

  const templates = f.checked(await f.req('GET', '/api/templates', undefined, token), 200);
  assert.equal(templates.templates.find((t) => t.id === template.id)?.workspaceId, login.personalWorkspace.id);
});

test('invite → accept: B joins the team space and sees shared assets; C gets 404', async () => {
  const f = await fixture();
  const a = await f.login('13800002001', { name: '空间所有者' });
  const team = f.checked(
    await f.req('POST', '/api/workspaces', { name: '阳光研学团队' }, a.token),
    201,
  ).workspace;
  assert.equal(team.kind, 'team');
  assert.equal(team.permissions.canManageMembers, true);

  // Personal spaces are not shareable.
  const personalId = a.personalWorkspace.id;
  const personalInvite = await f.req(
    'POST',
    `/api/workspaces/${personalId}/invites`,
    { phone: '13800002002', role: 'editor' },
    a.token,
  );
  assert.equal(personalInvite.statusCode, 409);

  const invite = f.checked(
    await f.req('POST', `/api/workspaces/${team.id}/invites`, { phone: '13800002002', role: 'editor' }, a.token),
    201,
  );
  assert.match(invite.token, /^[0-9a-f]{48}$/);
  // The server persists only a hash, never the plaintext token.
  const pendingRows = await f.workspaceStore.listPendingInvites(team.id);
  assert.equal(pendingRows.length, 1);
  assert.notEqual(pendingRows[0].tokenHash, invite.token);
  assert.match(pendingRows[0].tokenHash, /^[0-9a-f]{64}$/);

  // Duplicate pending invite is rejected.
  const dup = await f.req('POST', `/api/workspaces/${team.id}/invites`, { phone: '13800002002', role: 'viewer' }, a.token);
  assert.equal(dup.statusCode, 409);
  assert.equal(dup.json().error, 'invite_exists');

  // B logs in with the invited phone and sees the pending invite.
  const b = await f.login('13800002002', { name: '成员乙' });
  const pending = f.checked(await f.req('GET', '/api/workspaces/invites', undefined, b.token), 200).invites;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].workspaceId, team.id);

  // Wrong token and wrong phone are both refused.
  const badToken = await f.req('POST', '/api/workspaces/invites/deadbeef/accept', {}, b.token);
  assert.equal(badToken.statusCode, 404);
  const c = await f.login('13800002003', { name: '非成员丙' });
  const wrongPhone = await f.req('POST', `/api/workspaces/invites/${invite.token}/accept`, {}, c.token);
  assert.equal(wrongPhone.statusCode, 403);
  assert.equal(wrongPhone.json().error, 'invite_phone_mismatch');

  const accepted = f.checked(
    await f.req('POST', `/api/workspaces/invites/${invite.token}/accept`, {}, b.token),
    200,
  );
  assert.equal(accepted.member.role, 'editor');
  assert.equal(accepted.workspace.id, team.id);

  // Single-use token.
  const reused = await f.req('POST', `/api/workspaces/invites/${invite.token}/accept`, {}, c.token);
  assert.equal(reused.statusCode, 404);

  // A shares an asset; B sees it, C does not even know the workspace exists.
  const asset = f.checked(await f.upload(a.token), 201).asset;
  const shared = f.checked(
    await f.req('POST', `/api/assets/${asset.id}/share`, { workspaceId: team.id }, a.token),
    200,
  );
  assert.equal(shared.asset.workspaceId, team.id);
  assert.equal(shared.sharedTo.name, '阳光研学团队');

  const bAssets = f.checked(await f.req('GET', `/api/assets?workspaceId=${team.id}`, undefined, b.token), 200);
  assert.deepEqual(bAssets.assets.map((x) => x.id), [asset.id]);

  const cWorkspace = await f.req('GET', `/api/workspaces/${team.id}`, undefined, c.token);
  assert.equal(cWorkspace.statusCode, 404);
  const cMembers = await f.req('GET', `/api/workspaces/${team.id}/members`, undefined, c.token);
  assert.equal(cMembers.statusCode, 404);
  const cAssets = await f.req('GET', `/api/assets?workspaceId=${team.id}`, undefined, c.token);
  assert.equal(cAssets.statusCode, 404);
  const cFile = await f.req('GET', `/api/files/uploads-assets/${asset.id}.png`, undefined, c.token);
  assert.equal(cFile.statusCode, 404);
  const bFile = await f.req('GET', `/api/files/uploads-assets/${asset.id}.png`, undefined, b.token);
  assert.equal(bFile.statusCode, 200);

  // Team asset images are loaded by <img>, which cannot send Authorization:
  // the same-site `study_token` cookie must authenticate the file request too.
  const bCookieFile = await f.req(
    'GET',
    `/api/files/uploads-assets/${asset.id}.png`,
    undefined,
    undefined,
    { cookie: `other=1; study_token=${b.token}` },
  );
  assert.equal(bCookieFile.statusCode, 200);
  const cCookieFile = await f.req(
    'GET',
    `/api/files/uploads-assets/${asset.id}.png`,
    undefined,
    undefined,
    { cookie: `study_token=${c.token}` },
  );
  assert.equal(cCookieFile.statusCode, 404);
});

test('role matrix: viewer is read-only, editors cannot manage members, owner is protected', async () => {
  const f = await fixture();
  const a = await f.login('13800003001', { name: '管理员甲' });
  const team = f.checked(await f.req('POST', '/api/workspaces', { name: '只读测试团队' }, a.token), 201).workspace;
  const invite = f.checked(
    await f.req('POST', `/api/workspaces/${team.id}/invites`, { phone: '13800003002', role: 'viewer' }, a.token),
    201,
  );
  const b = await f.login('13800003002', { name: '只读乙' });
  f.checked(await f.req('POST', `/api/workspaces/invites/${invite.token}/accept`, {}, b.token), 200);

  // Viewer can read but not write.
  const project = f.checked(
    await f.req('POST', '/api/projects', { name: '团队项目', workspaceId: team.id }, a.token),
    201,
  ).project;
  assert.equal(project.workspaceId, team.id);
  f.checked(await f.req('GET', `/api/projects/${project.projectId}`, undefined, b.token), 200);
  const denied = await f.req('PATCH', `/api/projects/${project.projectId}`, { name: '改名' }, b.token);
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().error, 'role_not_permitted');

  // Viewer cannot invite.
  const viewerInvite = await f.req(
    'POST',
    `/api/workspaces/${team.id}/invites`,
    { phone: '13800003003', role: 'viewer' },
    b.token,
  );
  assert.equal(viewerInvite.statusCode, 403);

  // Owner promotes B to admin; B then cannot touch the owner.
  f.checked(
    await f.req('PATCH', `/api/workspaces/${team.id}/members/${b.user.id}`, { role: 'admin' }, a.token),
    200,
  );
  const demoteOwner = await f.req(
    'PATCH',
    `/api/workspaces/${team.id}/members/${a.user.id}`,
    { role: 'viewer' },
    b.token,
  );
  assert.equal(demoteOwner.statusCode, 409);
  assert.equal(demoteOwner.json().error, 'cannot_change_owner');

  // Admin cannot create another admin (owner-only elevation).
  const adminInvite = await f.req(
    'POST',
    `/api/workspaces/${team.id}/invites`,
    { phone: '13800003004', role: 'admin' },
    b.token,
  );
  assert.equal(adminInvite.statusCode, 403);

  // Removing B revokes access immediately.
  f.checked(await f.req('DELETE', `/api/workspaces/${team.id}/members/${b.user.id}`, undefined, a.token), 200);
  const afterRemoval = await f.req('GET', `/api/workspaces/${team.id}`, undefined, b.token);
  assert.equal(afterRemoval.statusCode, 404);
});

test('invite rate limit: 20 per hour', async () => {
  const f = await fixture();
  const a = await f.login('13800004001', { name: '群发测试' });
  const team = f.checked(await f.req('POST', '/api/workspaces', { name: '限流团队' }, a.token), 201).workspace;
  for (let i = 0; i < 20; i += 1) {
    const phone = `1390000${String(1000 + i)}`;
    const res = await f.req('POST', `/api/workspaces/${team.id}/invites`, { phone, role: 'viewer' }, a.token);
    assert.equal(res.statusCode, 201, res.body);
  }
  const blocked = await f.req(
    'POST',
    `/api/workspaces/${team.id}/invites`,
    { phone: '13900009999', role: 'viewer' },
    a.token,
  );
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.json().error, 'invite_rate_limited');
});

test('workspace routes require a session even when AUTH_REQUIRED=false', async () => {
  const f = await fixture();
  const anon = await f.req('GET', '/api/workspaces');
  assert.equal(anon.statusCode, 401);
  const create = await f.req('POST', '/api/workspaces', { name: '匿名团队' });
  assert.equal(create.statusCode, 401);
});

test('deleting a team workspace requires owner; personal space is protected', async () => {
  const f = await fixture();
  const a = await f.login('13800005001', { name: '所有者' });
  const team = f.checked(await f.req('POST', '/api/workspaces', { name: '待删除团队' }, a.token), 201).workspace;
  const personal = a.personalWorkspace.id;
  const personalDelete = await f.req('DELETE', `/api/workspaces/${personal}`, undefined, a.token);
  assert.equal(personalDelete.statusCode, 409);
  f.checked(await f.req('DELETE', `/api/workspaces/${team.id}`, undefined, a.token), 200);
  const gone = await f.req('GET', `/api/workspaces/${team.id}`, undefined, a.token);
  assert.equal(gone.statusCode, 404);
});

test('整课锁定保护专家目标和删除，申请不改课，撤权后由项目负责人或本企业管理员处理', async t => {
  const { app, req, checked, login } = await fixture();
  t.after(() => app.close());
  const owner = await login('13800006001');
  const team = checked(await req('POST', '/api/workspaces', { name: '研学团队' }, owner.token), 201).workspace;
  const member = async (phone, role) => {
    const invite = checked(await req('POST', `/api/workspaces/${team.id}/invites`, { phone, role }, owner.token), 201);
    const account = await login(phone);
    checked(await req('POST', `/api/workspaces/invites/${invite.token}/accept`, {}, account.token), 200);
    return account;
  };
  const manager = await member('13800006002', 'editor');
  const locker = await member('13800006003', 'editor');
  const editor = await member('13800006004', 'editor');
  const admin = await member('13800006005', 'admin');
  const outside = await login('13800006006');
  checked(await req('POST', '/api/workspaces', { name: '其他企业' }, outside.token), 201);
  const { project } = checked(await req('POST', '/api/projects', { name: '观察课', workspaceId: team.id }, manager.token), 201);
  const path = `/api/projects/${project.projectId}/planning`;
  const agent = { 'x-yx-actor': 'agent' };
  const read = async () => checked(await req('GET', path, undefined, manager.token), 200);
  const send = async (user, suffix, body, status = 200, headers) => checked(await req(suffix ? 'POST' : 'PATCH',
    path + suffix, { expectedRevision: (await read()).revision, ...body }, user.token, headers), status);
  const browser = async action => {
    const prior = { NODE_ENV: process.env.NODE_ENV, YX_LOCAL_TRUST_BROWSER: process.env.YX_LOCAL_TRUST_BROWSER };
    try {
      Object.assign(process.env, { NODE_ENV: 'test', YX_LOCAL_TRUST_BROWSER: '1' });
      return await action();
    } finally {
      for (const [k, v] of Object.entries(prior)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };
  await browser(() => send(manager, '/ahead', { through: 'curriculum' }));
  const { itinerary } = await send(manager, '', { itinerary: { upsert: [
    { day: 1, title: '观鸟', startAt: '09:00', endAt: '10:00', objective: '观察' },
  ] } }, 200, agent);
  const { itemId } = itinerary[0];
  const command = (user, action, status, headers) => send(user, '/course-lock', {
    itemId, action, role: 'admin', actor: 'user', userId: manager.user.id,
  }, status, headers);
  await command(locker, 'lock');
  for (const op of [{ upsert: [{ itemId, objective: '覆盖' }] }, { remove: [itemId] }]) {
    assert.equal((await send(manager, '', { itinerary: op }, 409, agent)).error, 'course_locked');
  }
  await command(manager, 'request', 200, agent);
  await browser(() => send(editor, '/restore', { revision: 1 }, 409));
  await command(manager, 'unlock', 403, agent);
  await command(editor, 'unlock', 403, { 'x-platform-role': 'admin' });
  await command(outside, 'unlock', 404);
  checked(await req('DELETE', `/api/workspaces/${team.id}/members/${locker.user.id}`, undefined, owner.token), 200);
  await command(locker, 'unlock', 404);
  assert.equal((await read()).courseLocks[itemId].status, 'pending');
  await command(manager, 'reject');
  assert.equal((await read()).courseLocks[itemId].status, 'rejected');
  await command(manager, 'request', 200, agent);
  await command(manager, 'unlock');
  await command(editor, 'lock');
  await command(editor, 'unlock');
  await command(editor, 'lock');
  await command(admin, 'unlock');
  const latest = await read();
  assert.deepEqual(latest.itinerary, itinerary);
  const { status, history } = latest.courseLocks[itemId];
  assert.equal(status, 'unlocked');
  assert.deepEqual(history.map(e => e.action), ['lock', 'request', 'reject', 'request', 'unlock', 'lock', 'unlock', 'lock', 'unlock']);
  assert.equal(history[0].by, 'user:' + locker.user.id);
  assert.equal(history[1].actor, 'agent');
  assert.equal(history.at(-1).by, 'user:' + admin.user.id);
  assert.ok(history.every(e => e.at > 0 && e.itemId === itemId));
});

test('私有课程草稿仅同一成员可见，旧版本不能覆盖，撤权后旧入口失效', async t => {
  const f = await fixture();
  t.after(() => f.app.close());
  const a = await f.login('13800009001');
  const team = f.checked(await f.req('POST', '/api/workspaces', { name: '合作组' }, a.token), 201).workspace;
  const invite = f.checked(await f.req('POST', `/api/workspaces/${team.id}/invites`,
    { phone: '13800009002', role: 'editor' }, a.token), 201);
  const b = await f.login('13800009002');
  f.checked(await f.req('POST', `/api/workspaces/invites/${invite.token}/accept`, {}, b.token), 200);
  const project = f.checked(await f.req('POST', '/api/projects', { name: '湿地', workspaceId: team.id }, a.token), 201).project;
  const path = `/api/projects/${project.projectId}/planning/course-drafts`;
  const body = { values: { kind: 'course', title: '试拟' }, day: 1, baseRevision: 0 };
  const { draft } = f.checked(await f.req('POST', path, body, b.token), 200);
  const device = await f.loginDirect('13800009002');
  const read = token => f.req('GET', path, undefined, token);
  assert.deepEqual(f.checked(await read(a.token), 200).drafts, []);
  assert.deepEqual(f.checked(await read(device.token), 200).drafts, [draft]);
  const ref = { version: draft.version, taskId: draft.taskId };
  f.checked(await f.req('POST', path + '/discard', ref, a.token), 404);
  const update = (title, token) => f.req('POST', path, { ...body, ...ref, values: { kind: 'course', title } }, token);
  const results = await Promise.all([update('鸟类', device.token), update('昆虫', b.token)]);
  assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]);
  f.checked(await f.req('POST', path + '/discard', ref, b.token), 409);
  f.checked(await f.req('DELETE', `/api/workspaces/${team.id}/members/${b.user.id}`, undefined, a.token), 200);
  f.checked(await read(device.token), 404);
  f.checked(await update('哺乳动物', device.token), 404);
});

async function openCurriculum(f, path, token) {
  const before = { NODE_ENV: process.env.NODE_ENV, YX_LOCAL_TRUST_BROWSER: process.env.YX_LOCAL_TRUST_BROWSER };
  try {
    Object.assign(process.env, { NODE_ENV: 'test', YX_LOCAL_TRUST_BROWSER: '1' });
    f.checked(await f.req('POST', path + '/ahead', { expectedRevision: 0, through: 'curriculum' }, token), 200);
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('课程回执只允许原主体核对，降为只读后停止返回结果', async t => {
  const f = await fixture();
  t.after(() => f.app.close());
  const owner = await f.login('13800006001');
  const team = f.checked(await f.req('POST', '/api/workspaces', { name: '课程团队' }, owner.token), 201).workspace;
  const invite = f.checked(await f.req('POST', `/api/workspaces/${team.id}/invites`,
    { phone: '13800006002', role: 'editor' }, owner.token), 201);
  const editor = await f.login('13800006002');
  f.checked(await f.req('POST', `/api/workspaces/invites/${invite.token}/accept`, {}, editor.token), 200);
  const { projectId } = f.checked(await f.req('POST', '/api/projects',
    { name: '湿地观察', workspaceId: team.id }, owner.token), 201).project;
  const path = `/api/projects/${projectId}/planning`;
  await openCurriculum(f, path, owner.token);
  const save = token => f.req('PATCH', path, {
    courseDraft: true, courseProjectId: projectId, expectedRevision: 1, idempotencyKey: 'course-identity',
    itinerary: { upsert: [{ day: 1, startAt: '09:00', endAt: '10:00', title: '观察候鸟' }] },
  }, token, { 'x-yx-actor': 'agent' });
  assert.equal(f.checked(await save(editor.token), 200).savedRevision, 2);
  assert.equal(f.checked(await save(owner.token), 409).savedRevision, undefined);
  const check = token => f.req('GET', path + '/course-check/course-identity', undefined, token);
  assert.equal(f.checked(await check(editor.token), 200).savedRevision, 2);
  const wrongOwner = await check(owner.token);
  assert.equal(wrongOwner.statusCode, 409);
  assert.doesNotMatch(wrongOwner.body, /观察候鸟|savedRevision/);
  f.checked(await f.req('PATCH', `/api/workspaces/${team.id}/members/${editor.user.id}`, { role: 'viewer' }, owner.token), 200);
  assert.equal(f.checked(await save(editor.token), 403).savedRevision, undefined);
  const revoked = await check(editor.token);
  assert.equal(revoked.statusCode, 403);
  assert.doesNotMatch(revoked.body, /观察候鸟|savedRevision/);
  assert.equal(f.checked(await f.req('GET', path, undefined, owner.token), 200).revision, 2);
});

test('创建者仅向指定在职编辑开放只读差异，撤销和撤权立即阻断旧入口', async t => {
  const { app, req, checked, login, loginDirect } = await fixture();
  t.after(() => app.close());
  const admin = await login('13800008001');
  const team = checked(await req('POST', '/api/workspaces', { name: '课程组' }, admin.token), 201).workspace;
  const member = async phone => {
    const invite = checked(await req('POST', `/api/workspaces/${team.id}/invites`, { phone, role: 'editor' }, admin.token), 201);
    const account = await login(phone);
    checked(await req('POST', `/api/workspaces/invites/${invite.token}/accept`, {}, account.token), 200);
    return account;
  };
  const creator = await member('13800008002');
  const recipient = await member('13800008003');
  const device = await loginDirect('13800008003');
  const outsider = await login('13800008004');
  checked(await req('POST', '/api/workspaces', { name: '其他企业' }, outsider.token), 201);
  const project = checked(await req('POST', '/api/projects', { name: '试课', workspaceId: team.id }, admin.token), 201).project;
  const root = `/api/projects/${project.projectId}/planning`;
  const path = root + '/course-drafts';
  await openCurriculum({ checked, req }, root, admin.token);
  const agent = { 'x-yx-actor': 'agent' };
  const saved = checked(await req('PATCH', root, { expectedRevision: 1, itinerary: { upsert: [
    { day: 1, title: '项目原课', startAt: '09:00', endAt: '10:00' },
  ] } }, admin.token, agent), 200);
  const { itemId } = saved.itinerary[0];
  const pending = await req('PATCH', root, { expectedRevision: 2, courseDraft: true, courseProjectId: project.projectId,
    idempotencyKey: 'share-test', itinerary: { upsert: [{ itemId, endAt: '10:30' }] } }, creator.token, agent);
  assert.equal(pending.json().error, 'course_confirmation_required');
  const [suggestion] = checked(await req('GET', path + '/suggestions', undefined, creator.token), 200).suggestions;
  const viewSuggestion = (user, headers) => req('GET', path + '/shared/' + suggestion.taskId, undefined, user.token, headers);
  const shareSuggestion = (version, grant) => req('POST', path + '/share', { taskId: suggestion.taskId, version,
    userId: recipient.user.id, grant }, creator.token);
  checked(await viewSuggestion(recipient), 404);
  const granted = checked(await shareSuggestion(suggestion.version, true), 200).draft;
  assert.equal(granted.expiresAt, suggestion.expiresAt);
  assert.equal(granted.digest, undefined);
  const readOnly = checked(await viewSuggestion(device), 200).draft;
  assert.equal(readOnly.changes[0].proposed, '10:30');
  assert.doesNotMatch(JSON.stringify(readOnly), /"version"|"digest"|"shares"|"id"/);
  const inboxBeforeRevoke = checked(await req('GET', path, undefined, device.token), 200).shared;
  assert.deepEqual(inboxBeforeRevoke, [{ taskId: suggestion.taskId, kind: 'suggestion', expiresAt: suggestion.expiresAt }]);
  checked(await viewSuggestion(admin), 404);
  checked(await viewSuggestion(device, agent), 403);
  checked(await req('POST', path + '/share', { taskId: granted.taskId, version: granted.version,
    userId: admin.user.id, grant: true }, recipient.token), 404);
  for (const action of ['accept', 'reject']) checked(await req('POST', path + '/suggestions',
    { taskId: granted.taskId, version: granted.version, expectedRevision: 2, action }, recipient.token), 404);
  const revoked = checked(await shareSuggestion(granted.version, false), 200).draft;
  checked(await viewSuggestion(device), 404);
  const body = { day: 1, baseRevision: 2, itemId, values: { kind: 'course', title: '私有目标' }, shares: [recipient.user.id] };
  let { draft } = checked(await req('POST', path, body, creator.token), 200);
  const list = async account => checked(await req('GET', path, undefined, account.token), 200);
  const open = (account, headers) => req('GET', path + '/shared/' + draft.taskId, undefined, account.token, headers);
  const share = (account, grant, userId = recipient.user.id) => req('POST', path + '/share',
    { taskId: draft.taskId, version: draft.version, userId, grant, owner: creator.user.id }, account.token);
  assert.deepEqual((await list(recipient)).shared, []);
  checked(await open(recipient), 404);
  const { members } = checked(await req('GET', path + '/share?taskId=' + draft.taskId, undefined, creator.token), 200);
  assert.deepEqual(members.map(m => m.userId).sort(), [recipient.user.id, admin.user.id].sort());
  checked(await share(creator, true, outsider.user.id), 400);
  checked(await share(admin, true), 404);
  const original = draft;
  draft = checked(await share(creator, true), 200).draft;
  assert.equal(draft.expiresAt, original.expiresAt);
  assert.equal(draft.editedAt, original.editedAt);
  assert.deepEqual((await list(admin)).shared, []);
  const inbox = await list(device);
  assert.deepEqual(inbox.drafts, []);
  assert.deepEqual(inbox.shared.map(d => d.taskId), [draft.taskId]);
  assert.deepEqual(checked(await req('GET', path + '/suggestions', undefined, device.token), 200).suggestions, []);
  assert.doesNotMatch(JSON.stringify(inbox), /私有目标/);
  assert.equal(checked(await open(device), 200).draft.values.title, '私有目标');
  checked(await open(admin), 404);
  checked(await open(outsider), 404);
  checked(await open(device, { 'x-yx-actor': 'agent' }), 403);
  checked(await share(recipient, true, admin.user.id), 404);
  checked(await req('POST', path, draft, recipient.token), 404);
  checked(await req('POST', path + '/discard', draft, recipient.token), 404);
  draft = checked(await share(creator, false), 200).draft;
  checked(await open(device), 404);
  assert.deepEqual((await list(recipient)).shared, []);
  draft = checked(await share(creator, true), 200).draft;
  checked(await shareSuggestion(revoked.version, true), 200);
  const changeRole = role => req('PATCH', `/api/workspaces/${team.id}/members/${recipient.user.id}`, { role }, admin.token);
  checked(await changeRole('viewer'), 200);
  checked(await open(device), 403);
  assert.deepEqual((await list(creator)).drafts[0].shares, []);
  checked(await share(creator, true), 400);
  checked(await changeRole('editor'), 200);
  checked(await viewSuggestion(device), 404);
  checked(await open(device), 404);
  draft = checked(await share(creator, true), 200).draft;
  checked(await req('DELETE', `/api/workspaces/${team.id}/members/${recipient.user.id}`, undefined, admin.token), 200);
  checked(await open(device), 404);
  draft = checked(await share(creator, true, admin.user.id), 200).draft;
  checked(await open(admin), 200);
  t.mock.timers.enable({ apis: ['Date'], now: draft.expiresAt });
  checked(await open(admin), 404);
  assert.deepEqual((await list(admin)).shared, []);
  const current = checked(await req('GET', root, undefined, admin.token), 200);
  assert.equal(current.revision, 2);
  assert.deepEqual(current.itinerary, saved.itinerary);
});

test('草稿到期前 24 小时仅创建者的今日待办和站内消息各一条，编辑改期、放弃和撤权均撤回提醒', async t => {
  const { app, req, checked, login, loginDirect } = await fixture();
  t.after(() => app.close());
  const admin = await login('13800007001');
  const team = checked(await req('POST', '/api/workspaces', { name: '课程组' }, admin.token), 201).workspace;
  const invite = checked(await req('POST', `/api/workspaces/${team.id}/invites`,
    { phone: '13800007002', role: 'editor' }, admin.token), 201);
  const creator = await login('13800007002');
  const device = await loginDirect('13800007002');
  const outsider = await login('13800007004');
  checked(await req('POST', '/api/workspaces', { name: '其他企业' }, outsider.token), 201);
  checked(await req('POST', `/api/workspaces/invites/${invite.token}/accept`, {}, creator.token), 200);
  const { projectId } = checked(await req('POST', '/api/projects', { name: '湿地', workspaceId: team.id }, admin.token), 201).project;
  const path = `/api/projects/${projectId}/planning/course-drafts`;
  const inbox = '/api/workspace/draft-reminders';
  const read = async account => checked(await req('GET', inbox, undefined, account.token), 200);
  const empty = { todos: [], messages: [] };
  const write = async (title, ref = {}) => checked(await req('POST', path,
    { ...ref, day: 1, baseRevision: 0, values: { kind: 'course', title } }, creator.token), 200).draft;
  const draft = await write('保密标题');
  const shared = checked(await req('POST', path + '/share',
    { taskId: draft.taskId, version: draft.version, userId: admin.user.id, grant: true }, creator.token), 200).draft;
  t.mock.timers.enable({ apis: ['Date'], now: draft.expiresAt - 86400001 });
  assert.deepEqual(await read(device), empty);
  t.mock.timers.tick(1);
  const first = await read(device);
  assert.equal(first.todos.length, 1);
  assert.equal(first.messages.length, 1);
  assert.notEqual(first.todos[0].id, first.messages[0].id);
  for (const { id, ...row } of [...first.todos, ...first.messages]) {
    assert.deepEqual(row, { projectId, projectName: '湿地', taskId: draft.taskId, expiresAt: draft.expiresAt, kind: 'course' });
  }
  assert.deepEqual(await read(creator), first);
  assert.deepEqual(await read(admin), empty);
  assert.deepEqual(await read(outsider), empty);
  assert.match((await req('GET', inbox, undefined, creator.token)).headers['cache-control'], /no-store/);
  checked(await req('GET', inbox, undefined, creator.token, { 'x-yx-actor': 'agent' }), 403);
  const updated = await write('改后标题', shared);
  assert.deepEqual(await read(device), empty);
  t.mock.timers.setTime(updated.expiresAt - 86400000);
  const next = await read(creator);
  assert.equal(next.todos[0].expiresAt, updated.expiresAt);
  assert.notEqual(next.messages[0].id, first.messages[0].id);
  checked(await req('POST', path + '/discard', updated, creator.token), 200);
  assert.deepEqual(await read(device), empty);
  const last = await write('第三次');
  t.mock.timers.setTime(last.expiresAt - 1);
  assert.equal((await read(device)).todos.length, 1);
  checked(await req('DELETE', `/api/workspaces/${team.id}/members/${creator.user.id}`, undefined, admin.token), 200);
  assert.deepEqual(await read(device), empty);
});

test('待采纳建议仅提醒创建者，到期或处理完成不再提醒', async t => {
  const { app, req, checked, login } = await fixture();
  t.after(() => app.close());
  const { token } = await login('13800007003');
  const { projectId } = checked(await req('POST', '/api/projects', { name: '湿地' }, token), 201).project;
  const root = `/api/projects/${projectId}/planning`;
  await openCurriculum({ req, checked }, root, token);
  const agent = { 'x-yx-actor': 'agent' };
  const saved = checked(await req('PATCH', root, { expectedRevision: 1, itinerary: { upsert: [
    { day: 1, title: '项目原课', startAt: '09:00', endAt: '10:00' },
  ] } }, token, agent), 200);
  for (const endAt of ['10:30', '11:00', '11:30']) {
    const pending = await req('PATCH', root, { expectedRevision: 2, courseDraft: true, courseProjectId: projectId,
      idempotencyKey: 'due-' + endAt, itinerary: { upsert: [{ itemId: saved.itinerary[0].itemId, endAt }] } }, token, agent);
    assert.equal(pending.json().error, 'course_confirmation_required');
  }
  const path = root + '/course-drafts/suggestions';
  const { suggestions } = checked(await req('GET', path, undefined, token), 200);
  const [first, second, last] = suggestions.sort((a, b) => a.expiresAt - b.expiresAt);
  t.mock.timers.enable({ apis: ['Date'], now: last.expiresAt - 86400000 });
  const read = async () => checked(await req('GET', '/api/workspace/draft-reminders', undefined, token), 200);
  const due = await read();
  assert.deepEqual(due.messages.map(d => d.kind), ['suggestion', 'suggestion', 'suggestion']);
  assert.doesNotMatch(JSON.stringify(due), /项目原课|10:30|11:00|changes|digest|reason/);
  checked(await req('POST', path, { taskId: first.taskId, version: first.version, expectedRevision: 2, action: 'reject' }, token), 200);
  checked(await req('POST', path, { taskId: second.taskId, version: second.version, expectedRevision: 2, action: 'accept' }, token), 200);
  assert.deepEqual((await read()).todos.map(d => d.taskId), [last.taskId]);
  t.mock.timers.setTime(last.expiresAt);
  assert.deepEqual(await read(), { todos: [], messages: [] });
  assert.equal(checked(await req('GET', root, undefined, token), 200).revision, 3);
});
