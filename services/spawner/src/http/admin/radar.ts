/**
 * Admin radar / ops page.
 */
import { escapeHtml } from "../pages.ts";
import { layout, fmtTime } from "./layout.ts";

// ── 商机服务管理（Study-Radar §12） ────────────────────────────

const RUN_STATUS: Record<string, [string, string]> = {
  succeeded: ["ok", "成功"],
  partial: ["warn", "部分完成"],
  failed: ["err", "失败"],
  skipped: ["off", "跳过"],
  running: ["warn", "执行中"],
};

export interface AdminRadarView {
  provider: { id: string; label: string; configured: boolean; demo: boolean };
  schedulerEnabled: boolean;
  lastSuccessAt: Date | null;
  pendingCursors: number;
  limits: { tickMs: number; maxRulesPerUser: number; minIntervalHours: number; manualRunsPerDay: number; platformDailyCallLimit: number; platformDailyCoinLimit: number; maxPagesPerRun: number; minFetchGapMinutes: number };
  rules: number; enabledRules: number; owners: number; notices: number;
  coinsToday: number; coinRates: { search: number; detail: number };
  callsToday: number; runsToday: number; failedToday: number; notificationsToday: number; running: number;
  recentRuns: Array<Record<string, any>>;
}

export interface AdminRadarProviderView {
  kind: "jianyu" | "fixture" | "none";
  hasKey: boolean;
  keyHint: string | null;
  enabled: boolean;
  adapterReady: boolean;
  updatedAt: string | null;
  lastTest: { at: string; ok: boolean; message: string } | null;
}

function radarProviderSection(p: AdminRadarProviderView | null, detail: string | null): string {
  if (!p) return "";
  if (p.kind === "fixture") return `<section class="glass card"><h2>数据源配置</h2><p class="muted">当前为演示数据源（YX_RADAR_PROVIDER=fixture，仅限非生产环境）。</p></section>`;
  const state = !p.hasKey ? `<span class="pill warn">未填写密钥</span>`
    : p.enabled ? `<span class="pill ok">监测已启用</span>` : `<span class="pill off">已保存密钥 · 未启用</span>`;
  const test = p.lastTest
    ? `<span class="pill ${p.lastTest.ok ? "ok" : "err"}">${p.lastTest.ok ? "连接正常" : "连接失败"}</span> <span class="sub t-time">${escapeHtml(p.lastTest.at.slice(0, 16).replace("T", " "))} UTC</span>`
    : `<span class="muted">未测试</span>`;
  return `<section class="glass card">
    <h2>数据源配置 · 剑鱼标讯 AI 开放平台</h2>
    <p class="muted">密钥在 <a href="https://www.jianyu360.cn/page_workDesktop/work-bench/app/big/ai/platform/console" target="_blank" rel="noopener noreferrer">剑鱼 AI 开放平台控制台</a> 获取。保存后只显示尾号；存放在服务端平台配置目录（0600），不进浏览器、不进工作台实例、不写日志。</p>
    ${detail ? `<div class="flash ${p.lastTest?.ok ? "ok" : "err"}" style="white-space:pre-wrap">${escapeHtml(detail)}</div>` : ""}
    <div class="table-scroll"><table><tbody>
      <tr><td>状态</td><td>${state}</td></tr>
      <tr><td>密钥</td><td>${p.hasKey ? `已配置 <span class="num">${escapeHtml(p.keyHint ?? "")}</span>` : "—"}</td></tr>
      <tr><td>连接测试（免费，查询剑鱼币余额）</td><td>${test}</td></tr>
      <tr><td>检索适配器</td><td>${p.adapterReady ? `<span class="pill ok">已联调</span>` : `<span class="pill warn">待联调</span> <span class="sub">需用真实密钥确认返回格式后才可启用付费检索</span>`}</td></tr>
    </tbody></table></div>
    <form method="post" action="/admin/radar/provider" style="margin-top:12px" data-confirm="保存新密钥后监测会回到「未启用」，需要重新测试连接。确定保存？">
      <label for="apiKey">${p.hasKey ? "更换密钥" : "剑鱼 API Key"}</label>
      <input id="apiKey" name="apiKey" type="password" autocomplete="off" spellcheck="false" required minlength="8" maxlength="512" placeholder="粘贴剑鱼 AI 开放平台的 API Key" style="max-width:460px">
      <button class="primary" type="submit">保存密钥</button>
    </form>
    <div class="row-actions" style="justify-content:flex-start;margin-top:10px">
      <form class="inline" method="post" action="/admin/radar/provider/test"><button class="small" type="submit" ${p.hasKey ? "" : "disabled"}>测试连接（免费）</button></form>
      ${p.enabled
        ? `<form class="inline" method="post" action="/admin/radar/provider/disable" data-confirm="停用后所有监测任务会以「数据源未配置」跳过，不再消耗剑鱼币。确定停用？"><button class="small danger" type="submit">停用监测</button></form>`
        : `<form class="inline" method="post" action="/admin/radar/provider/enable" data-confirm="启用后所有用户的监测任务会按周期调用剑鱼检索，每次调用消耗剑鱼币（受平台每日调用次数和预算约束）。确定启用？"><button class="small" type="submit" ${p.hasKey && p.adapterReady && p.lastTest?.ok ? "" : "disabled"}>启用监测（开始计费）</button></form>`}
    </div>
  </section>`;
}

export function renderAdminRadarPage(
  view: AdminRadarView | null,
  providerConfig: AdminRadarProviderView | null = null,
  flash: { kind: "ok" | "err"; text: string } | null = null,
  detail: string | null = null,
): string {
  if (!view) {
    return layout("商机服务管理", `<h1>商机服务管理</h1><div class="flash err">商机雷达服务当前未启用或数据库不可用。</div>`, "radar");
  }
  const provider = view.provider.configured
    ? `<span class="pill ${view.provider.demo ? "mock" : "ok"}">${escapeHtml(view.provider.label)}${view.provider.demo ? "（演示数据）" : ""}</span>`
    : `<span class="pill warn">未配置</span>`;
  const runs = view.recentRuns.map((r) => {
    const [cls, label] = RUN_STATUS[r.status] ?? ["off", String(r.status)];
    return `<tr>
      <td><span class="uname">${escapeHtml(String(r.name ?? ""))}</span><span class="sub">${escapeHtml(String(r.username ?? "已删除用户"))} · ${r.trigger === "manual" ? "手动" : "定时"}</span></td>
      <td><span class="pill ${cls}">${label}</span></td>
      <td><span class="num">${Number(r.api_calls ?? 0)}</span> / <span class="num">${Number(r.fetched ?? 0)}</span> / <span class="num">${Number(r.new_matches ?? 0)}</span></td>
      <td><span class="sub">${escapeHtml(String(r.error_summary ?? "—"))}</span></td>
      <td><span class="sub t-time">${fmtTime(r.started_at ?? null)}</span></td>
    </tr>`;
  }).join("");
  const l = view.limits;
  return layout(
    "商机服务管理",
    `<h1>商机服务管理</h1>
     <p class="muted">商机雷达的平台后台：招投标数据源、定时监测调度、调用量与失败任务。监测在控制面运行，与老师的工作台是否在线无关。</p>
     ${flash ? `<div class="flash ${flash.kind}">${escapeHtml(flash.text)}</div>` : ""}
     ${view.provider.configured ? "" : `<div class="flash err">招投标数据源尚未启用：监测任务会照常排期，但每次执行都会以「数据源未配置」跳过，不产生费用，也不会生成任何公告。</div>`}
     <div class="stats">
       <div class="stat glass"><span class="muted">数据源</span><b style="font-size:16px">${provider}</b></div>
       <div class="stat glass"><span class="muted">调度器</span><b style="font-size:16px"><span class="pill ${view.schedulerEnabled ? "ok" : "off"}">${view.schedulerEnabled ? "运行中" : "已停用"}</span></b></div>
       <div class="stat glass"><span class="muted">最后成功同步</span><b style="font-size:16px">${view.lastSuccessAt ? fmtTime(view.lastSuccessAt) : "暂无"}</b></div>
       <div class="stat glass"><span class="muted">今日数据源调用</span><b>${view.callsToday}<small class="muted" style="font-size:13px"> / ${l.platformDailyCallLimit}</small></b></div>
     </div>
     <div class="stats">
       <div class="stat glass"><span class="muted">监测规则（启用 / 全部）</span><b>${view.enabledRules} / ${view.rules}</b></div>
       <div class="stat glass"><span class="muted">使用用户</span><b>${view.owners}</b></div>
       <div class="stat glass"><span class="muted">公告库</span><b>${view.notices}</b></div>
       <div class="stat glass"><span class="muted">今日执行 / 失败</span><b>${view.runsToday} / ${view.failedToday}</b></div>
       <div class="stat glass"><span class="muted">今日站内推送</span><b>${view.notificationsToday}</b></div>
       <div class="stat glass"><span class="muted">执行中 / 续抓游标</span><b>${view.running} / ${view.pendingCursors}</b></div>
     </div>
     ${radarProviderSection(providerConfig, detail)}
     <section class="glass card">
       <h2>平台与租户额度</h2>
       <div class="table-scroll"><table>
         <tbody>
           <tr><td>每位用户最多监测任务</td><td><span class="num">${l.maxRulesPerUser}</span> 条</td></tr>
           <tr><td>最快执行频率</td><td>每 <span class="num">${l.minIntervalHours}</span> 小时</td></tr>
           <tr><td>每位用户每日手动执行</td><td><span class="num">${l.manualRunsPerDay}</span> 次</td></tr>
           <tr><td>平台每日数据源调用上限</td><td><span class="num">${l.platformDailyCallLimit}</span> 次</td></tr>
           <tr><td>今日预估成本 / 每日预算</td><td><span class="num">${view.coinsToday} / ${l.platformDailyCoinLimit} 剑鱼币</span><span class="sub">检索每页 ${view.coinRates.search} 币，详情每次 ${view.coinRates.detail} 币。按北京时间重置。失败和重试计入预算，缓存命中不消耗预算。实际扣费以供应商账单为准。</span></td></tr>
           <tr><td>单次执行最多抓取页数</td><td><span class="num">${l.maxPagesPerRun}</span> 页（超出部分下次续抓）</td></tr>
           <tr><td>相同查询的最小抓取间隔</td><td><span class="num">${l.minFetchGapMinutes}</span> 分钟（多条相同条件规则共享一次请求）</td></tr>
         </tbody>
       </table></div>
       <p class="muted">新查询需同时满足调用次数和预算限制。两项额度均由 Spawner 环境变量 <code>YX_RADAR_*</code> 配置。数据源密钥只存在服务端，本页不回显。</p>
     </section>
     <section class="glass card">
       <h2>最近执行记录（30）</h2>
       ${view.recentRuns.length === 0 ? `<p class="muted">还没有执行记录。</p>` : `<div class="table-scroll"><table>
         <thead><tr><th>监测任务</th><th>结果</th><th>调用 / 抓取 / 新命中</th><th>说明</th><th>开始时间（UTC）</th></tr></thead>
         <tbody>${runs}</tbody>
       </table></div>`}
     </section>`,
    "radar",
  );
}
