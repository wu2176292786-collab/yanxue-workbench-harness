/**
 * Admin instances and usage pages.
 */
import type { AdminInstanceView, AdminUserView, UsageTotals } from "../../admin/service.ts";
import type { UserUsageRow } from "../../admin/stats.ts";
import { escapeHtml } from "../pages.ts";
import { instanceStatusLabel } from "../labels.ts";
import { layout, fmtTime, fmtBytes, fmtIdle, fmtInt, fmtCny } from "./layout.ts";
import { fmtCredits, fmtCnyExact } from "./credits.ts";

// ── 实例监控 ────────────────────────────────────────────────────

function instanceRows(instances: AdminInstanceView[]): string {
  if (instances.length === 0) {
    return `<tr><td colspan="7"><span class="muted">当前没有运行中的实例。</span></td></tr>`;
  }
  return instances
    .map((view) => {
      const who = view.prewarm
        ? `<span class="pill mock">平台备用工作台</span>`
        : `<span class="uname">${escapeHtml(view.username ?? "未知用户")}</span><span class="sub">${escapeHtml(view.tenantId ?? "")}</span>`;
      const running = view.status === "ready" || view.status === "idle";
      return `<tr>
        <td>${who}</td>
        <td><span class="pill ${running ? "ok" : "off"}" title="${escapeHtml(view.status)}">${escapeHtml(instanceStatusLabel(view.status))}</span><span class="sub">${escapeHtml(view.host ?? "")}</span></td>
        <td><span class="sub t-time">${fmtTime(view.createdAt)}</span></td>
        <td><span class="num">${fmtIdle(view.idleMs)}</span>${view.activeConnections > 0 ? `<span class="sub">${view.activeConnections} 个活跃连接</span>` : ""}</td>
        <td><span class="num">${fmtBytes(view.memoryBytes)}</span></td>
        <td><span class="sub">${escapeHtml(view.id)}</span></td>
        <td style="text-align:right">
          <form class="inline" method="post" action="/admin/instances/${encodeURIComponent(view.id)}/reclaim"
                data-confirm="${view.prewarm ? "移除这个平台备用实例后系统会自动补回来。确定移除？" : "立即停止这个工作台（文件和数据保留，下次访问自动重启）。确定停止？"}">
            <button class="small danger" type="submit">${view.prewarm ? "移除备用工作台" : "停止工作台（数据保留）"}</button>
          </form>
        </td>
      </tr>`;
    })
    .join("");
}

export function renderAdminInstancesPage(options: {
  instances: AdminInstanceView[];
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  return layout(
    "实例监控",
    `<h1>工作台实例</h1>
     <p class="muted">查看正在运行的工作台。停止后会释放内存，文件和数据保留，老师下次访问时自动重启。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <section class="glass card">
       <h2>运行中的工作台（${options.instances.length}）</h2>
       <div class="table-scroll">
       <table>
         <thead><tr><th>用户</th><th>状态 / 地址</th><th>创建时间</th><th>闲置时长</th><th>内存占用</th><th>实例编号</th><th style="text-align:right">操作</th></tr></thead>
         <tbody>${instanceRows(options.instances)}</tbody>
       </table>
       </div>
     </section>`,
    "instances",
  );
}

// ── 用量面板 ────────────────────────────────────────────────────

function usageStat(row: UserUsageRow | null, key: keyof UserUsageRow, mock: boolean): string {
  if (!row || row[key] === null || row[key] === undefined) return `<span class="pill warn">不可用</span>`;
  const value = row[key]! as number;
  if (key.endsWith("SpendCny")) return fmtCny(value, mock);
  if (key.endsWith("Credits")) return `<span class="num">${fmtCredits(value)}</span>`;
  return fmtInt(value);
}

function usageRows(rows: AdminUserView[], mock: boolean): string {
  return rows
    .map((view) => `<tr>
      <td><span class="uname">${escapeHtml(view.username)}</span><span class="sub">${escapeHtml(view.displayName ?? "")}</span></td>
      <td>${usageStat(view.stats, "todayPriceCredits", mock)}</td>
      <td>${usageStat(view.stats, "todaySpendCny", mock)}</td>
      <td>${usageStat(view.stats, "todayEvents", mock)}</td>
      <td>${usageStat(view.stats, "todayTokens", mock)}</td>
      <td>${usageStat(view.stats, "todayImages", mock)}</td>
      <td>${usageStat(view.stats, "totalPriceCredits", mock)}</td>
    </tr>`)
    .join("");
}

export function renderAdminUsagePage(options: {
  rows: AdminUserView[];
  totals: UsageTotals;
  /** 1 积分折合人民币，用于把「今日消耗积分」换算成老板能读的钱。 */
  cnyPerCredit?: number | null;
  /** LiteLLM 原生 Dashboard 的地址（管理员会话门后）；空则不展示入口。 */
  litellmUiUrl?: string | null;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const totals = options.totals;
  const mock = totals.mock;
  const day = totals.day;
  const cnyPerCredit = options.cnyPerCredit ?? null;
  const approxYuan = totals.todayPriceCredits === null || cnyPerCredit === null
    ? null
    : totals.todayPriceCredits * cnyPerCredit;
  const sourceNote = totals.source === "ledger"
    ? `<p class="muted">本页与「积分与定价」同源：每次文本对话 / 生图记账时就写下了用户和自然日，不依赖会轮换的网关密钥。模型网关后台可能还包含技术测试流量，只作为原始旁证。</p>`
    : totals.source === "unavailable"
      ? `<p class="muted">积分账本暂时读不到（连接失败或尚未迁移）。这不是「今天没花钱」，请稍后刷新或查看「积分与定价」。</p>`
      : `<p class="muted">当前按模型网关账本统计；密钥轮换后历史归属可能不完整，建议启用积分账本口径。</p>`;
  const partialNote = totals.partial
    ? `<p class="muted">标记「不可用」的列是该数据源读不到（未配置或连接失败），不是 0；汇总是可用部分的如实相加。</p>`
    : "";
  const mockNote = mock
    ? `<p class="muted">当前是 mock 网关模式，数字为按账号派生的确定性示例值（标「示例」），不是真实账单。</p>`
    : "";
  // LiteLLM 根地址会落到英文 Swagger；真正的后台在 /ui/。
  const uiUrl = options.litellmUiUrl
    ? options.litellmUiUrl.replace(/\/+$/, "") + "/ui/"
    : null;
  const uiLink = uiUrl
    ? `<p><a href="${escapeHtml(uiUrl)}" target="_blank" rel="noopener noreferrer"><button class="small" type="button">查看模型网关后台（技术页面）↗</button></a>
       <span class="muted" style="margin-left:10px">该页面使用美元且统计口径不同，本页中文数据为运营口径。</span></p>`
    : "";
  // 周条：星期几为主读数（今天/昨天直译），日期为辅；选中态交给 CSS，不再用「所选」文字。
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const todayKey = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const yesterdayKey = new Date(Date.now() + 8 * 3600_000 - 24 * 3600_000).toISOString().slice(0, 10);
  const dayLinks = totals.days
    .map((d) => {
      const wd = d === todayKey ? "今天" : d === yesterdayKey ? "昨天" : weekdays[new Date(`${d}T00:00:00+08:00`).getDay()];
      return `<a class="day-chip${d === day ? " on" : ""}${d === todayKey ? " today" : ""}" href="/admin/usage?day=${encodeURIComponent(d)}"><span class="wd">${wd}</span><span class="dt">${d.slice(5)}</span></a>`;
    })
    .join("");
  const card = (label: string, value: string, hint = "") =>
    `<div class="stat glass"><span class="muted">${label}</span><b>${value}</b>${hint ? `<span class="sub">${hint}</span>` : ""}</div>`;
  return layout(
    "用量面板",
    `<h1>用量与成本</h1>
     <p class="muted">按北京时间查看老师的积分消耗、平台成本和使用次数。</p>
     ${sourceNote}
     ${uiLink}
     ${mockNote}${partialNote}
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <div class="day-strip" role="group" aria-label="选择日期">${dayLinks}</div>
     <div class="stats six">
       ${card("当日消耗（积分）", totals.todayPriceCredits === null ? "—" : fmtCredits(totals.todayPriceCredits),
         approxYuan === null ? "" : `约 ¥${approxYuan.toFixed(2)}`)}
       ${card("当日平台成本", totals.todaySpendCny === null ? "—" : fmtCnyExact(totals.todaySpendCny), "上游实际支出")}
       ${card("当日对话次数", totals.todayEvents === null ? "—" : totals.todayEvents.toLocaleString("en-US"), "文本 + 生图记账条数")}
       ${card("当日文本 token", totals.todayTokens === null ? "—" : totals.todayTokens.toLocaleString("en-US"))}
       ${card("当日生图张数", totals.todayImages === null ? "—" : String(totals.todayImages))}
       ${card("累计消耗（积分）", totals.totalPriceCredits === null ? "—" : fmtCredits(totals.totalPriceCredits))}
     </div>
     <section class="glass card">
       <h2>每位老师的用量（${escapeHtml(day)}）</h2>
       <div class="table-scroll">
       <table>
         <thead><tr><th>用户</th><th>当日消耗（积分）</th><th>当日成本</th><th>当日次数</th><th>当日 token</th><th>当日生图</th><th>累计消耗（积分）</th></tr></thead>
         <tbody>${usageRows(options.rows, mock)}</tbody>
       </table>
       </div>
     </section>`,
    "usage",
  );
}
