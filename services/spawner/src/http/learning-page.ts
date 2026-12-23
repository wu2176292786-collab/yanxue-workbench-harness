/** 复用平台账号页的会话和服务，表单不接收 tenantId、授权人或原始学习内容。 */
import { randomUUID } from 'node:crypto';
import { AppError } from '../errors.ts';
import { escapeHtml } from './pages.ts';
import { layout } from './admin-pages.ts';

const labels = { off: '关闭', manual: '手动', shadow: '观察', auto: '自动' };
const types = { preference: '偏好', insight: '经验', method: '方法' };
const mode = (value: unknown) => labels[value as keyof typeof labels] ?? '未配置';
const escape = (value: unknown) => escapeHtml(String(value ?? ''));
const when = (value: unknown) =>
  typeof value === 'number' ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '未设置';
const hidden = (action: string, version: unknown) =>
  '<input type="hidden" name="action" value="' +
  action +
  '"><input type="hidden" name="requestId" value="' +
  randomUUID() +
  '">' +
  '<input type="hidden" name="expectedRevision" value="' +
  escape(version) +
  '">';
const reason =
  '<label>变更理由<input name="reason" required maxlength="256" placeholder="只填写操作目的，勿填对话或学习正文"></label>';

export function learningForm(userId: string, form: URLSearchParams) {
  const action = form.get('action');
  const version = form.get('expectedRevision');
  if (!['policy', 'member', 'pause', 'resume'].includes(action ?? '') || !version || !/^[0-9]+$/.test(version))
    throw new AppError('invalid_request');
  const params: Record<string, unknown> = {
    action,
    userId,
    expectedRevision: Number(version),
    requestId: form.get('requestId'),
    reason: form.get('reason'),
  };
  if (action === 'member') {
    params.orgUserId = form.get('orgUserId');
    params.role = form.get('role');
  }
  if (action === 'policy') {
    params.maxMode = form.get('maxMode');
    params.allowedTypes = form.getAll('allowedTypes');
    for (const field of ['startsAt', 'expiresAt']) {
      const value = form.get(field);
      if (!value) continue;
      if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$/.test(value)) throw new AppError('invalid_request');
      params[field] = Date.parse(value + ':00+08:00');
    }
  }
  return params;
}

export function learningPage(
  user: { id: string; username: string },
  data: Record<string, unknown>,
  receipt: string | null,
) {
  const p = data.policy as Record<string, unknown> | null;
  const allowed = Array.isArray(p?.allowedTypes) ? p.allowedTypes : Object.keys(types);
  const url = '/admin/users/' + encodeURIComponent(user.id) + '/learning';
  const detail = Array.isArray(data.reasonCodes) ? data.reasonCodes.map(escape).join('、') : '';
  const choice = Object.entries(labels)
    .map(
      ([k, v]) =>
        '<option value="' + k + '" ' + (k === (p?.maxMode ?? 'shadow') ? 'selected' : '') + '>' + v + '</option>',
    )
    .join('');
  const boxes = Object.entries(types)
    .map(
      ([k, v]) =>
        '<label class="inline"><input style="height:auto;width:auto" type="checkbox" name="allowedTypes" value="' +
        k +
        '" ' +
        (allowed.includes(k) ? 'checked' : '') +
        '> ' +
        v +
        '　</label>',
    )
    .join('');
  const own = data.orgTenantId === data.tenantId;
  const header =
    '<p><a href="/admin">← 返回用户管理</a></p><h1>企业学习试点 · ' +
    escape(user.username) +
    '</h1>' +
    '<p class="muted">账号编号 ' +
    escape(user.id) +
    '　所属企业 ' +
    escape(data.orgTenantId) +
    '　角色 ' +
    escape(data.role) +
    '</p>' +
    (receipt ? '<div class="flash ok">已处理申请 ' + escape(receipt) + '</div>' : '') +
    '<div class="stats"><div class="stat">当前生效<b>' +
    escape(mode(data.effectiveMode)) +
    '</b></div><div class="stat">企业选择<b>' +
    escape(mode(data.orgMode)) +
    '</b></div><div class="stat">成员选择<b>' +
    escape(mode(data.memberMode)) +
    '</b></div></div>' +
    '<p>平台上限 ' +
    (p ? escape(mode(p.maxMode)) : '未入选') +
    '　生效 ' +
    when(p?.startsAt) +
    '　到期 ' +
    when(p?.expiresAt) +
    '　策略版本 ' +
    escape(data.revision) +
    '</p>' +
    (detail ? '<p class="muted">生效原因代码　' + detail + '</p>' : '') +
    '<p><a href="' +
    url +
    '?report=metrics">今日用量及质量汇总</a>　<a href="' +
    url +
    '?report=expiring">七天内到期的企业</a>　<a href="/api/admin/learning/tasks">待同步的账号任务</a></p>';
  const pause =
    p && own
      ? '<form class="card" method="post" action="' +
        url +
        '">' +
        hidden(p.paused ? 'resume' : 'pause', data.revision) +
        '<h2>企业总开关</h2>' +
        reason +
        '<button type="submit" class="' +
        (p.paused ? 'primary' : 'danger') +
        '">' +
        (p.paused ? '恢复原授权上限' : '暂停全企业学习') +
        '</button></form>'
      : '';
  const policy = own
    ? '<form class="card" method="post" action="' +
      url +
      '" data-confirm="确认修改该企业的学习上限？">' +
      hidden('policy', data.revision) +
      '<h2>企业授权上限</h2><p>首次建议选择观察模式。企业与成员仍须在企业空间分别同意。</p>' +
      '<label>允许的最高模式<select name="maxMode">' +
      choice +
      '</select></label>' +
      boxes +
      '<label>生效时间<input name="startsAt" type="datetime-local"></label><label>到期时间<input name="expiresAt" type="datetime-local"></label>' +
      '<p class="muted">按北京时间填写。留空沿用已有时间，首次留空表示立即开始且无固定到期日。</p>' +
      reason +
      '<button type="submit" class="primary">保存授权上限</button></form>'
    : '<p>请在所属企业的所有者账号下管理授权上限。</p>';
  const member =
    !own || !p
      ? '<form class="card" method="post" action="' +
        url +
        '" data-confirm="确认变更该账号的企业归属或角色？旧会话将失效。">' +
        hidden('member', data.membershipRevision) +
        '<h2>成员归属</h2><p>请从目标企业所有者的试点页复制账号编号。离职时填写原企业所有者编号，回到个人空间时填写当前账号编号。</p>' +
        '<label>企业所有者账号编号<input required name="orgUserId"></label><label>角色<select name="role" required><option value="">选择角色</option><option value="viewer">查看</option><option value="editor">编辑</option><option value="admin">企业管理员</option><option value="removed">离职撤权</option><option value="owner">返回个人空间</option></select></label>' +
        reason +
        '<button type="submit">更新成员关系</button></form>'
      : '';
  return layout('企业学习试点', header + pause + policy + member, 'users');
}
