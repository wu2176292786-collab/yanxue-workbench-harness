/**
 * Admin shared error, delete-confirm, and flash pages.
 */
import { escapeHtml } from "../pages.ts";
import { layout } from "./layout.ts";

// ── 删除确认与错误页（TASK-3.5/3.6 既有） ─────────────────────────

export function renderDeleteConfirmPage(options: {
  target: { id: string; username: string; displayName: string | null };
  self: boolean;
}): string {
  const action = options.self
    ? "/account/delete"
    : `/admin/users/${encodeURIComponent(options.target.id)}/delete`;
  return layout(
    options.self ? "删除我的账号" : "删除账号与数据",
    `<div class="glass card" style="max-width:620px;margin:40px auto">
      <h1>${options.self ? "删除我的账号" : "删除账号与数据"}</h1>
      <p class="muted">${options.self
        ? "你正在删除自己的账号，以及工作台里的全部文件和记录。"
        : `你正在删除 <strong>${escapeHtml(options.target.username)}</strong>${options.target.displayName ? `（${escapeHtml(options.target.displayName)}）` : ""} 的账号与数据。`}</p>
      <div class="warnbox">
        删除后，工作台、文件、账号都会消失，不能恢复。个人学习数据由学习服务单独清理，企业共享资料保留。清理完成前保留必要的任务标识，完成后仅保留脱敏审计。
      </div>
      <form method="post" action="${action}" data-confirm="删除会立即执行且不能恢复。确认现在删除？">
        <label style="display:flex;gap:8px;align-items:flex-start;font-weight:600;margin:12px 0;color:#7d2a18">
          <input type="checkbox" required style="width:auto;margin-top:3px">
          <span>我知道这是立即永久删除，不能恢复。</span>
        </label>
        <div class="confirm-actions">
          <button class="danger" type="submit">${options.self ? "立即永久删除" : "确认删除"}</button>
          <a class="linkish" href="${options.self ? "/" : "/admin"}">取消</a>
        </div>
      </form>
    </div>`,
    "none",
    options.self ? "" : "管理台",
    options.self ? "account" : "admin",
  );
}

export function renderAdminForbidden(): string {
  return layout(
    "无权访问",
    `<div class="glass card" style="max-width:520px;margin:48px auto;text-align:center">
      <h1>只有管理员可以打开管理台</h1>
      <p class="muted">当前账号没有管理权限。如需协助，请联系管理员。</p>
      <p><a href="/">返回我的账号</a></p>
    </div>`,
    "none",
    "",
    "account",
  );
}

export function renderAccountDeletedPage(learningPending = false): string {
  return layout(
    "账号已删除",
    `<div class="glass card" style="max-width:520px;margin:48px auto;text-align:center">
      <h1>工作台账号与数据已删除</h1>
      <p>${learningPending ? "学习数据清理待重试，请联系管理员核对进度。" : "学习服务已确认个人退出。"}企业共享资料不随个人注销删除。</p>
      <p class="muted">数据卷与密钥已清除，审计记录已脱敏保留。如需再次使用，请向管理员索取新的邀请码。</p>
      <p><a href="/login">返回登录</a></p>
    </div>`,
    "none",
    "",
    "account",
  );
}

export function adminFlash(code: string | null): { kind: "ok" | "err"; text: string } | null {
  if (!code) return null;
  const ok: Record<string, string> = {
    invite: "邀请码已生成，请立刻记录。",
    invite_revoked: "邀请码已撤销，不能再用于注册。",
    disabled: "账号已停用，现有会话已失效。",
    disabled_pending: "账号已停用，现有会话已失效。学习服务停用待重试。",
    enabled: "账号已恢复使用。",
    enabled_pending: "账号已恢复登录，学习服务恢复待重试。",
    deleted: "账号与工作台数据已删除，审计记录已脱敏保留。",
    deleted_pending: "账号和工作台数据已删除，学习服务退出清理待重试。",
    promoted: "已设为管理员，该账号现在可以打开管理后台。",
    demoted: "已取消管理员，该账号不能再打开管理后台。",
    reclaimed: "实例已强制回收，用户数据保留，下次访问自动重启。",
    prewarm_destroyed: "预热实例已销毁，预热池会自动补齐。",
    model_added: "模型已添加并发布：密钥白名单即时生效；使用中的实例在其下次重启时完全生效，不会被打断。",
    model_deleted: "模型已删除并发布：密钥白名单即时生效；使用中的实例在其下次重启时完全生效。",
    model_updated: "模型已调整并发布，使用中的实例在下次重启时完全生效。",
    route_added: "路由组已创建并发布：使用中的工作台在下次重启后可选择此组。",
    route_updated: "路由组已调整并发布：成员与优先级已生效。",
    route_deleted: "路由组已删除并发布；成员模型本身不受影响，仍可单独使用。",
    plugin_added: "插件已上传并发布。",
    plugin_enabled: "插件已启用并发布。",
    plugin_disabled: "插件已停用并发布。",
    plugin_deleted: "插件已删除并发布。",
    plugin_builtin_disabled: "内置插件已下线并发布；空闲工作台已滚动重建，使用中的工作台在其下次重启时更新。",
    plugin_builtin_enabled: "内置插件已恢复并发布；空闲工作台已滚动重建，使用中的工作台在其下次重启时更新。",
    plugin_builtin_replaced: "替代插件已上传并发布；空闲工作台已滚动重建，使用中的工作台在其下次重启时更新，不会被打断。",
    republished: "配置已重新发布：目录与密钥已刷新；使用中的实例在其下次重启时更新，不会被打断。",
    credits_adjusted: "余额调整已记账并写入审计。",
    redemption_batch: "兑换码已生成。",
    redemption_revoked: "兑换码已撤销。",
    pricing_saved: "已保存。新的文字价格从下一句话开始；生图价格从下一张开始。已经发生的消费不变。",
    gateway_applied: "已应用到模型网关并通过健康检查；网关自己的成本显示从下一笔开始按新配置。",
    radar_key_saved: "剑鱼密钥已保存（只显示尾号）。请点「测试连接」确认可用。",
    radar_test_ok: "连接成功，以下是剑鱼返回的余额信息。",
    radar_enabled: "已启用：监测任务将按周期调用剑鱼检索。",
    radar_disabled: "已停用：监测任务不再调用剑鱼，不再消耗剑鱼币。",
  };
  const err: Record<string, string> = {
    invalid_request: "填写的内容不符合要求，请检查后重试。",
    forbidden: "没有权限执行这个操作。",
    not_found: "对象不存在或已被删除。",
    not_live: "实例当前不在运行状态，无需回收。",
    service_unavailable: "操作没有完成，数据仍保留；请稍后重试。",
    platform_disabled: "当前部署没有接入模型网关，暂不能管理模型。",
    invalid_model: "模型信息不符合要求，或写入模型网关失败；请检查名称、地址、密钥与价格后重试。",
    model_in_use: "这个模型正在被路由组使用，请先到「路由组（主备）」里把它移除，再删除或改用途。",
    invalid_route: "路由组没有保存：至少要选两个不同的文字模型，优先级填 1–999 的整数，组名不能和已有模型或其他路由组重名。",
    route_name_taken: "这个组名已经被已有模型或其他路由组使用了，请换一个名字。",
    route_gateway_failed: "写入模型网关没有成功：当前网关可能不支持路由组，或组名与网关里的模型冲突。请确认网关已升级，或换一个组名再试。",
    too_many_probes: "操作太频繁了，请等一分钟再试。",
    plugin_invalid: "插件包不合法：需要 npm pack 生成的 .tgz，且包内 package.json 带 dsh 字段。",
    key_sync_failed: "配置已保存，但同步现有用户密钥时网关没有响应；请点「重新发布配置」重试。",
    credits_negative: "调整后余额不能为负数。",
    gateway_failed: "网关重启未通过健康检查，请人工确认。",
    pricing_sync_failed: "积分库已保存，但 LiteLLM 成本配置写入失败；请查看同步状态。",
    radar_test_failed: "连接测试失败。",
    radar_provider_failed: "操作没有完成。",
  };
  if (ok[code]) return { kind: "ok", text: ok[code]! };
  if (err[code]) return { kind: "err", text: err[code]! };
  return null;
}
