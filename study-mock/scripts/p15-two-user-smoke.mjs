#!/usr/bin/env node
/**
 * P15 live two-user smoke test against a running study backend.
 *
 * Usage:
 *   node scripts/p15-two-user-smoke.mjs [baseUrl]
 *
 * Requires the server to run with AUTH_DEV_MODE=true so send-code returns
 * `devCode` (no real SMS). It creates three throwaway phone accounts, a team
 * space, an invite, a shared asset, and asserts the cross-space 404 rules.
 * No image generation is involved.
 */
const base = process.argv[2] ?? 'http://127.0.0.1:8896';
const phoneA = process.env.SMOKE_PHONE_A ?? '13910000001';
const phoneB = process.env.SMOKE_PHONE_B ?? '13910000002';
const phoneC = process.env.SMOKE_PHONE_C ?? '13910000003';
let failures = 0;

function check(name, ok, detail) {
  if (ok) {
    console.log(`PASS ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function call(method, path, body, token, headers = {}) {
  const res = await fetch(new URL(path, base), {
    method,
    headers: {
      ...(body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON */
  }
  return { status: res.status, json, text };
}

async function login(phone, name) {
  const sent = await call('POST', '/api/auth/send-code', { phone });
  if (!sent.json?.devCode) throw new Error(`send-code did not return devCode (is AUTH_DEV_MODE=true?): ${sent.text}`);
  const res = await call('POST', '/api/auth/login', { phone, code: sent.json.devCode, name });
  if (res.status !== 200) throw new Error(`login ${phone} failed: ${res.status} ${res.text}`);
  return res.json;
}

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=',
  'base64',
);

const a = await login(phoneA, '实测甲');
const b = await login(phoneB, '实测乙');
const c = await login(phoneC, '实测丙');
check('A/B/C 登录并各自获得个人空间', !!a.personalWorkspace?.id && !!b.personalWorkspace?.id && !!c.personalWorkspace?.id);

const team = (await call('POST', '/api/workspaces', { name: `实测团队 ${Date.now()}` }, a.token)).json.workspace;
check('A 创建团队空间', team?.kind === 'team' && team?.permissions?.canManageMembers === true);

const invite = await call('POST', `/api/workspaces/${team.id}/invites`, { phone: phoneB, role: 'editor' }, a.token);
check('A 邀请 B 生成一次性 token', invite.status === 201 && /^[0-9a-f]{48}$/.test(invite.json.token));

const pending = await call('GET', '/api/workspaces/invites', undefined, b.token);
check('B 登录后看到待接受邀请', pending.status === 200 && pending.json.invites.length === 1);

const accepted = await call('POST', `/api/workspaces/invites/${invite.json.token}/accept`, {}, b.token);
check('B 接受邀请成为 editor', accepted.status === 200 && accepted.json.member.role === 'editor');

const form = new FormData();
form.set('file', new Blob([png], { type: 'image/png' }), '观鸟合影.png');
const uploaded = await call('POST', '/api/assets/upload', form, a.token);
const asset = uploaded.json?.asset;
check('A 上传个人素材', uploaded.status === 201 && asset.workspaceId === null);

const shared = await call('POST', `/api/assets/${asset.id}/share`, { workspaceId: team.id }, a.token);
check('A 将素材共享到团队', shared.status === 200 && shared.json.asset.workspaceId === team.id);

const bAssets = await call('GET', `/api/assets?workspaceId=${team.id}`, undefined, b.token);
check('B 在团队素材库看到共享素材', bAssets.status === 200 && bAssets.json.assets.some((x) => x.id === asset.id));

const bFile = await call('GET', `/api/files/uploads-assets/${asset.id}.png`, undefined, b.token);
check('B 能读取共享素材文件', bFile.status === 200);

const cSpace = await call('GET', `/api/workspaces/${team.id}`, undefined, c.token);
check('C 访问团队空间 → 404', cSpace.status === 404);
const cMembers = await call('GET', `/api/workspaces/${team.id}/members`, undefined, c.token);
check('C 访问成员列表 → 404', cMembers.status === 404);
const cAssets = await call('GET', `/api/assets?workspaceId=${team.id}`, undefined, c.token);
check('C 过滤团队素材 → 404', cAssets.status === 404);
const cFile = await call('GET', `/api/files/uploads-assets/${asset.id}.png`, undefined, c.token);
check('C 读取共享素材文件 → 404', cFile.status === 404);

const bEditTeam = await call('PATCH', `/api/workspaces/${team.id}`, { name: 'B 改的名字' }, b.token);
check('editor 不能修改空间设置 → 403', bEditTeam.status === 403);

const anon = await call('GET', '/api/workspaces');
check('匿名访问工作空间 → 401', anon.status === 401);

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
