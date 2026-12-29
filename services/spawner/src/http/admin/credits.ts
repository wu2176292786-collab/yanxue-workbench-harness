/**
 * Admin credits, wallets, redemptions, and pricing pages.
 */
import type {
  AdminCreditWalletView,
  CreditPricingView,
  CreditSettingsView,
  CreditTotals,
  CreatedRedemptionBatch,
  LedgerEntryView,
  ReconcileMismatch,
  RedemptionView,
} from "../../credits/service.ts";
import { escapeHtml } from "../pages.ts";
import { ledgerKindLabel, ledgerSourceLabel, SYNC_STATUS_LABELS } from "../labels.ts";
import { layout, fmtTime } from "./layout.ts";

// ── 积分与定价（薄积分层 v1） ───────────────────────────────────

export function fmtCredits(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

export function fmtCnyExact(value: number): string {
  return `¥${value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
}

function syncBadge(settings: CreditSettingsView): string {
  const kindMap: Record<string, string> = {
    not_configured: "off",
    staged: "warn",
    written: "warn",
    applied: "ok",
    failed: "off",
  };
  const kind = kindMap[settings.litellmSyncStatus] ?? "off";
  const label = SYNC_STATUS_LABELS[settings.litellmSyncStatus] ?? settings.litellmSyncStatus;
  return `<span class="pill ${kind}">${escapeHtml(label)}</span>`;
}

function walletTable(wallets: AdminCreditWalletView[]): string {
  if (wallets.length === 0) {
    return `<tr><td colspan="7"><span class="muted">还没有用户钱包（每日任务会自动创建）。</span></td></tr>`;
  }
  return wallets
    .map((wallet) => `<tr>
      <td><span class="uname">${escapeHtml(wallet.username ?? "已删除用户")}</span><span class="sub">${escapeHtml(wallet.displayName ?? "")}</span></td>
      <td class="num">${fmtCredits(wallet.availableCredits)}</td>
      <td class="num">${fmtCredits(wallet.balanceCredits)}</td>
      <td class="num">${fmtCredits(wallet.freeRemaining)}</td>
      <td class="num">${wallet.arrearsCredits > 0 ? `<span class="pill warn">欠费 ${fmtCredits(wallet.arrearsCredits)}</span>` : "0"}</td>
      <td class="num">${fmtCredits(wallet.todayConsumedCredits)}</td>
      <td class="num">${fmtCnyExact(wallet.todayCostCny)}</td>
    </tr>`)
    .join("");
}

function adminLedgerRows(entries: LedgerEntryView[]): string {
  if (entries.length === 0) return `<tr><td colspan="8"><span class="muted">还没有流水。</span></td></tr>`;
  return entries
    .map((entry) => `<tr>
      <td><span class="sub t-time">${fmtTime(entry.createdAt)}</span></td>
      <td>${escapeHtml(ledgerKindLabel(entry.kind))}<span class="sub">${escapeHtml(ledgerSourceLabel(entry.source))}</span></td>
      <td class="num">${fmtCredits(entry.priceCredits)}</td>
      <td class="num">${fmtCnyExact(entry.costCny ?? 0)}</td>
      <td class="num">${fmtCredits(entry.freeCredits)}</td>
      <td class="num">${fmtCredits(entry.paidCredits)}</td>
      <td class="num">${entry.uncoveredCredits > 0 ? `<span class="pill warn">${fmtCredits(entry.uncoveredCredits)}</span>` : "0"}</td>
      <td><span class="sub">${escapeHtml(entry.model ?? "—")}${entry.imageCount ? ` · ${entry.imageCount} 张` : ""}${entry.inputTokens || entry.outputTokens ? ` · ${(entry.inputTokens ?? 0) + (entry.outputTokens ?? 0)} tok` : ""}</span></td>
    </tr>`)
    .join("");
}

function redemptionRows(rows: RedemptionView[]): string {
  if (rows.length === 0) return `<tr><td colspan="6"><span class="muted">还没有兑换码。</span></td></tr>`;
  return rows
    .map((row) => {
      const stateMap: Record<RedemptionView["state"], [string, string]> = {
        active: ["ok", "可使用"],
        redeemed: ["off", "已兑换"],
        revoked: ["off", "已撤销"],
        expired: ["off", "已过期"],
      };
      const [kind, label] = stateMap[row.state];
      const revoke = row.state === "active"
        ? `<form class="inline" method="post" action="/admin/credits/redemptions/${encodeURIComponent(row.id)}/revoke" data-confirm="撤销后该兑换码不能再使用。确定撤销？"><button class="small danger" type="submit">撤销兑换码</button></form>`
        : `<span class="muted">—</span>`;
      return `<tr>
        <td>${row.codePlain
          ? `<code class="redcode">${escapeHtml(row.codePlain)}</code>`
          : `<span class="uname">尾号 ${escapeHtml(row.codeHint)}</span>`}<span class="sub">${escapeHtml(row.note ?? "无备注")}</span></td>
        <td class="num">${fmtCredits(row.credits)}</td>
        <td><span class="pill ${kind}">${label}</span></td>
        <td><span class="sub">${row.redeemedByUsername ? escapeHtml(row.redeemedByUsername) : "—"}</span></td>
        <td><span class="sub t-time">创建 ${fmtTime(row.createdAt)}<br>到期 ${fmtTime(row.expiresAt)}</span></td>
        <td style="text-align:right">${revoke}</td>
      </tr>`;
    })
    .join("");
}

function pricingInputs(rows: CreditPricingView[]): string {
  const textRows = rows.filter((row) => row.kind === "text");
  const imageRows = rows.filter((row) => row.kind === "image");
  return `<h2>文字：每百万字收多少积分</h2>
  <p class="muted">左边填技术同事给的成本，右边「用户付」会立刻变。用户价 = 成本 × 加价倍率 ÷ 1 积分折合的钱。</p>
  <div class="table-scroll">
    <table>
      <thead><tr><th>模型</th><th>成本：每百万字输入（¥，问技术）</th><th>成本：每百万字输出（¥，问技术）</th><th>用户付：输入（积分/百万字）</th><th>用户付：输出（积分/百万字）</th></tr></thead>
      <tbody>${textRows.map((row, index) => `<tr data-price-row>
        <td><span class="uname">${escapeHtml(row.model)}</span><input type="hidden" name="text_model_${index}" value="${escapeHtml(row.model)}"></td>
        <td><input data-cost-input name="text_cost_input_${index}" type="number" min="0" step="0.0001" value="${row.costInputCnyPerMtok ?? 0}" style="min-width:120px"></td>
        <td><input data-cost-output name="text_cost_output_${index}" type="number" min="0" step="0.0001" value="${row.costOutputCnyPerMtok ?? 0}" style="min-width:120px"></td>
        <td class="num"><b data-preview-input>${fmtCredits(row.inputCreditsPerMtok ?? 0)}</b></td>
        <td class="num"><b data-preview-output>${fmtCredits(row.outputCreditsPerMtok ?? 0)}</b></td>
      </tr>`).join("")}</tbody>
    </table>
  </div>
  <h2 style="margin-top:20px">生图：每张收多少积分</h2>
  <p class="muted">「用户付」按 1 积分折合的钱自动换算成人民币，方便当场判断一张海报收多少。</p>
  <div class="table-scroll">
    <table>
      <thead><tr><th>模型</th><th>成本：单张（¥，问技术）</th><th>用户付：单张（积分）</th><th>用户实付</th></tr></thead>
      <tbody>${imageRows.map((row, index) => `<tr data-image-row>
        <td><span class="uname">${escapeHtml(row.model)}</span><input type="hidden" name="image_model_${index}" value="${escapeHtml(row.model)}"></td>
        <td><input data-image-cost name="image_cost_${index}" type="number" min="0" step="0.0001" value="${row.costImageCny ?? 0}" style="min-width:120px">
            <span class="sub">成本 <b data-image-cost-yuan>¥${(row.costImageCny ?? 0).toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}</b></span></td>
        <td><input data-image-credits name="image_credits_${index}" type="number" min="0.0001" step="0.1" value="${row.imageCredits ?? 10}" style="min-width:120px"></td>
        <td class="num"><b data-image-user-yuan>—</b></td>
      </tr>`).join("")}</tbody>
    </table>
  </div>`;
}

export function renderAdminCreditsPage(options: {
  settings: CreditSettingsView;
  totals: CreditTotals;
  wallets: AdminCreditWalletView[];
  recentLedger: LedgerEntryView[];
  redemptions: RedemptionView[];
  mismatches: ReconcileMismatch[];
  pricing: CreditPricingView[];
  created?: CreatedRedemptionBatch | null;
  canRestartGateway: boolean;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const s = options.settings;
  const mismatchNote = options.mismatches.length > 0
    ? `<div class="warnbox" style="margin-bottom:16px">发现 ${options.mismatches.length} 个钱包对账不一致。流水不可修改，请先排查原因，再进行人工调整。</div>`
    : "";
  const firstImage = options.pricing.find((row) => row.kind === "image");
  const firstText = options.pricing.find((row) => row.kind === "text");
  const imageCredits = firstImage?.imageCredits ?? null;
  const textInputCredits = firstText?.inputCreditsPerMtok ?? null;
  const imageUserYuan = imageCredits === null ? null : imageCredits * s.cnyPerCredit;
  const restartForm = options.canRestartGateway
    ? `<form method="post" action="/admin/credits/apply-gateway" style="margin-top:10px"
             data-confirm="应用期间模型网关会重启约 10–20 秒，老师可能看到一两次连接中断。确认现在应用？">
         <label style="display:flex;gap:8px;align-items:center;font-weight:500">
           <input type="checkbox" name="confirmRestart" value="on" required style="width:auto">
           我知道应用期间老师可能中断一两次
         </label>
         <button class="danger" type="submit" style="margin-top:10px">应用到模型网关（约 10–20 秒）</button>
       </form>`
    : `<p class="muted" style="margin-top:8px">当前部署没有可自动重启的网关容器；成本配置需运维在云上应用。</p>`;
  const card = (label: string, value: string, hint = "") =>
    `<div class="stat glass"><span class="muted">${label}</span><b>${value}</b>${hint ? `<span class="sub">${hint}</span>` : ""}</div>`;
  return layout(
    "积分与定价",
    `<h1>积分与定价</h1>
     <p class="muted">这一页决定老师用一次要付多少积分。改动会记进流水，老师端「我的积分」按同一本账显示。流水只增不改，余额不足记欠费、不会出现负余额。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     ${options.created ? `<div class="redbanner"><div class="redbanner-title">兑换码已生成——请立即复制发给用户</div><div class="redbanner-codes">${options.created.codes.map((code) => escapeHtml(code)).join("\n")}</div><div class="redbanner-meta">共 ${options.created.count} 个 · 每个 ${fmtCredits(options.created.credits)} 积分 · 完整码同时已存入下方列表，之后可随时回来查看</div></div>` : ""}
     ${mismatchNote}
     <div class="stats six">
       ${card("每日免费", `${fmtCredits(s.dailyFreeCredits)} 积分`, `约 ¥${(s.dailyFreeCredits * s.cnyPerCredit).toFixed(2)}，每天自动发放`)}
       ${card("1 积分折合成本", `¥${fmtCredits(s.cnyPerCredit)}`, "用户充值的计价基础")}
       ${card("生图每张", imageCredits === null ? "未配置" : `${fmtCredits(imageCredits)} 积分`,
         imageCredits === null ? "先在下方定价表添加" : `用户约 ¥${(imageUserYuan ?? 0).toFixed(2)} · 上游 ${fmtCnyExact(firstImage?.costImageCny ?? 0)}`)}
       ${card("文字每百万字", textInputCredits === null ? "未配置" : `${fmtCredits(textInputCredits)} 积分`,
         firstText ? `${escapeHtml(firstText.model)} · 输出 ${fmtCredits(firstText.outputCreditsPerMtok ?? 0)} 积分` : "先在下方定价表添加")}
       ${card("今日已收", `${fmtCredits(options.totals.todayPriceCredits)} 积分`, `上游成本 ${fmtCnyExact(options.totals.todayCostCny)}`)}
       ${card("今日欠费", `${fmtCredits(options.totals.todayUncoveredCredits)} 积分`, options.totals.todayUncoveredCredits > 0 ? "余额不足仍在用的部分" : "没有欠费")}
     </div>

     <section class="glass card" style="margin-top:18px">
       <h2>改价格</h2>
       <p class="muted">改完点「保存价格」，老师下一句话就按新价扣积分；已经发生的消费不改。只有需要更新网关自己的成本显示时，才动下面的「技术同事」区。</p>
       <form method="post" action="/admin/credits/pricing">
         <input type="hidden" name="confirmDualWrite" value="on">
         <div class="grid" style="grid-template-columns:repeat(3,1fr);gap:14px">
           <div><label for="cnyPerCredit">1 积分折合成本（¥）</label><input id="cnyPerCredit" name="cnyPerCredit" type="number" min="0.0001" step="0.0001" value="${s.cnyPerCredit}" required></div>
           <div><label for="textMarkup">文字加价倍率</label><input id="textMarkup" name="textMarkup" type="number" min="1" step="0.01" value="${s.textMarkup}" required></div>
           <div><label for="dailyFreeCredits">每日免费积分</label><input id="dailyFreeCredits" name="dailyFreeCredits" type="number" min="0" step="0.01" value="${s.dailyFreeCredits}" required></div>
         </div>
         <div style="margin-top:18px">${pricingInputs(options.pricing)}</div>
         <details style="margin-top:16px">
           <summary>技术同事：同时写入模型网关的成本配置（可选）</summary>
           <p class="muted">勾选后保存时会把成本写进网关的 YAML；写完还需要在下面点「应用到模型网关」才会生效。不勾选只改积分库，老师端的扣费不受影响。</p>
           <label style="display:flex;gap:8px;align-items:center;font-weight:500">
             <input type="checkbox" name="syncLitellm" value="on" style="width:auto"> 保存时同时写入网关成本配置
           </label>
           <p class="muted">网关成本配置状态：${syncBadge(s)}${s.litellmSyncDetail ? `<span class="muted" style="margin-left:8px">${escapeHtml(s.litellmSyncDetail)}</span>` : ""}</p>
           ${restartForm}
         </details>
         <button class="primary" type="submit" style="margin-top:16px">保存价格</button>
       </form>
     </section>

     <section class="glass card" style="margin-top:18px">
       <h2>累计与今日</h2>
       <div class="stats six">
         <div class="stat glass"><span class="muted">今日用户价合计</span><b>${fmtCredits(options.totals.todayPriceCredits)} <small>积分</small></b></div>
         <div class="stat glass"><span class="muted">今日上游成本</span><b>${fmtCnyExact(options.totals.todayCostCny)}</b></div>
         <div class="stat glass"><span class="muted">累计用户价</span><b>${fmtCredits(options.totals.totalPriceCredits)} <small>积分</small></b></div>
         <div class="stat glass"><span class="muted">累计上游成本</span><b>${fmtCnyExact(options.totals.totalCostCny)}</b></div>
         <div class="stat glass"><span class="muted">累计消费事件</span><b>${options.totals.consumeEventsTotal}</b></div>
         <div class="stat glass"><span class="muted">今日欠费</span><b>${fmtCredits(options.totals.todayUncoveredCredits)} <small>积分</small></b></div>
       </div>
     </section>

     <div class="grid">
       <section class="glass card">
         <h2>余额调整（带审计）</h2>
         <p class="muted">正数加分、负数扣分；扣到负数会被拒绝。原因会写入审计。</p>
         <form method="post" action="/admin/credits/adjust">
           <label for="userId">用户</label>
           <select id="userId" name="userId" style="width:100%;padding:10px;border-radius:11px;border:1px solid var(--st-glass-border);background:rgba(255,255,255,.72)">
             ${options.wallets.map((wallet) => `<option value="${escapeHtml(wallet.userId)}">${escapeHtml(wallet.username ?? wallet.userId)}（可用 ${fmtCredits(wallet.availableCredits)}）</option>`).join("")}
           </select>
           <label for="deltaCredits">调整积分</label>
           <input id="deltaCredits" name="deltaCredits" type="number" step="0.01" required placeholder="例如 100 或 -50">
           <label for="reason">原因</label>
           <input id="reason" name="reason" maxlength="200" required placeholder="例如：内测补偿 / 退款">
           <button class="primary" type="submit" style="margin-top:16px;width:100%">提交调整</button>
         </form>
       </section>
       <section class="glass card">
         <h2>生成兑换码</h2>
         <p class="muted">生成后完整码会显示在页面顶部，也会留在下方列表里。每个码只能使用一次。</p>
         <form method="post" action="/admin/credits/redemptions">
           <label for="redeemCredits">每个码的积分</label>
           <input id="redeemCredits" name="credits" type="number" min="0.01" step="0.01" value="50" required>
           <label for="redeemCount">数量（1–50）</label>
           <input id="redeemCount" name="count" type="number" min="1" max="50" value="1" required>
           <label for="redeemNote">备注（仅管理员可见）</label>
           <input id="redeemNote" name="note" maxlength="120" autocomplete="off">
           <label for="redeemDays">有效期（天，留空表示不限）</label>
           <input id="redeemDays" name="expiresDays" type="number" min="1" max="365">
           <button class="primary" type="submit" style="margin-top:16px;width:100%">生成兑换码</button>
         </form>

       </section>
     </div>

     <section class="glass card" style="margin-top:18px">
       <h2>用户钱包（${options.wallets.length}）</h2>
       <div class="table-scroll"><table>
         <thead><tr><th>用户</th><th>可用积分</th><th>付费余额</th><th>免费剩余</th><th>欠费</th><th>今日消耗</th><th>今日成本</th></tr></thead>
         <tbody>${walletTable(options.wallets)}</tbody>
       </table></div>
     </section>

     <section class="glass card" style="margin-top:18px">
       <h2>兑换码（最近 100 个）</h2>
       <div class="table-scroll"><table>
         <thead><tr><th>兑换码</th><th>积分</th><th>状态</th><th>兑换人</th><th>时间</th><th style="text-align:right">操作</th></tr></thead>
         <tbody>${redemptionRows(options.redemptions)}</tbody>
       </table></div>
     </section>

     <section class="glass card" style="margin-top:18px">
       <h2>最近流水（成本 / 售价分离）</h2>
       <div class="table-scroll"><table>
         <thead><tr><th>时间</th><th>类型</th><th>用户价</th><th>成本</th><th>免费</th><th>付费</th><th>欠费</th><th>明细</th></tr></thead>
         <tbody>${adminLedgerRows(options.recentLedger)}</tbody>
       </table></div>
     </section>`,
    "credits",
  );
}
