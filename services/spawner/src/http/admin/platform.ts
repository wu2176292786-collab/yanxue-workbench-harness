/**
 * Admin models, route groups, and plugin pages.
 */
import type { PlatformModelHealthRow, PlatformModelRow, PlatformPluginRow, RouteGroupRow } from "../../platform/types.ts";
import type { PluginCenterView } from "../../platform/service.ts";
import type { PluginPackageDetails } from "../../platform/plugin-package.ts";
import { escapeHtml } from "../pages.ts";
import { layout, fmtTime, fmtBytes } from "./layout.ts";

// ── 模型管理（2026-12-04；2026-12-18 加入服务商预设、获取可用模型、测试连接、调整模型） ──

/** 常用服务商预设（均为 OpenAI 兼容接口，与网关 addModel 的 openai/ 前缀匹配）。地址仅是缺省值，可随时改。 */
export type VendorPresetGroup = "cn" | "relay" | "global";

export interface VendorPreset {
  id: string;
  label: string;
  apiBase: string;
  group: VendorPresetGroup;
  /** 服务商后台的 API Key 页面（取自 magpie internal/provider/presets.go 的 KeysURL，去掉其推广参数）。 */
  keysUrl?: string;
  /** 套餐 / 区域备注。 */
  note?: string;
}

/**
 * 常用服务商预设：数据直接对照开源项目 magpie（github.com/yetone/magpie，MIT）
 * 的 internal/provider/presets.go（main 分支，2026-12）。地址均是 OpenAI 兼容入口（与网关 addModel 的
 * openai/ 前缀匹配），选预设只填接口地址，密钥仍需管理员自己到服务商后台获取。
 * 同一家厂商的「按量付费 / 套餐」地址不同（magpie 里是 Region），这里拆成独立选项。
 */
export const VENDOR_PRESETS: VendorPreset[] = [
  { id: "deepseek", label: "DeepSeek 深度求索", apiBase: "https://api.deepseek.com/v1", group: "cn", keysUrl: "https://platform.deepseek.com/api_keys" },
  { id: "moonshot-cn", label: "月之暗面 Kimi（国内站）", apiBase: "https://api.moonshot.cn/v1", group: "cn", keysUrl: "https://platform.kimi.com/console/api-keys" },
  { id: "minimax-cn", label: "MiniMax（国内站）", apiBase: "https://api.minimaxi.com/v1", group: "cn", keysUrl: "https://platform.minimaxi.com/user-center/basic-information/interface-key" },
  { id: "zhipu", label: "智谱 BigModel（GLM 按量付费）", apiBase: "https://open.bigmodel.cn/api/paas/v4", group: "cn", keysUrl: "https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys" },
  { id: "zhipu-coding", label: "智谱 BigModel（GLM Coding Plan 套餐）", apiBase: "https://open.bigmodel.cn/api/coding/paas/v4", group: "cn", keysUrl: "https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys", note: "套餐专用地址" },
  { id: "dashscope", label: "阿里云百炼（通义千问）", apiBase: "https://dashscope.aliyuncs.com/compatible-mode/v1", group: "cn", keysUrl: "https://bailian.console.aliyun.com/?tab=model#/api-key" },
  { id: "volcengine", label: "火山方舟（按量付费）", apiBase: "https://ark.cn-beijing.volces.com/api/v3", group: "cn", keysUrl: "https://ark.volcengine.com/region:cn-beijing/apikey" },
  { id: "volcengine-coding", label: "火山方舟（Coding Plan 套餐）", apiBase: "https://ark.cn-beijing.volces.com/api/coding/v3", group: "cn", keysUrl: "https://ark.volcengine.com/region:cn-beijing/apikey", note: "套餐专用地址" },
  { id: "volcengine-agent", label: "火山方舟（Agent Plan 套餐）", apiBase: "https://ark.cn-beijing.volces.com/api/plan/v3", group: "cn", keysUrl: "https://ark.volcengine.com/region:cn-beijing/apikey", note: "套餐专用地址" },
  { id: "stepfun", label: "阶跃星辰 StepFun", apiBase: "https://api.stepfun.com/v1", group: "cn", keysUrl: "https://platform.stepfun.com/interface-key" },
  { id: "tencent", label: "腾讯云 TokenHub（按量付费）", apiBase: "https://tokenhub.tencentmaas.com/v1", group: "cn", keysUrl: "https://console.cloud.tencent.com/tokenhub/apikey" },
  { id: "qianfan", label: "百度千帆（按量付费）", apiBase: "https://qianfan.baidubce.com/v2", group: "cn", keysUrl: "https://console.bce.baidu.com/iam/#/iam/apikey/list" },
  { id: "siliconflow", label: "硅基流动 SiliconFlow（国内站）", apiBase: "https://api.siliconflow.cn/v1", group: "relay", keysUrl: "https://cloud.siliconflow.cn/account/ak" },
  { id: "siliconflow-intl", label: "硅基流动 SiliconFlow（国际站）", apiBase: "https://api.siliconflow.com/v1", group: "relay", keysUrl: "https://cloud.siliconflow.com/account/ak", note: "国际站另注册账号、余额按美元计" },
  { id: "openrouter", label: "OpenRouter（聚合渠道）", apiBase: "https://openrouter.ai/api/v1", group: "relay", keysUrl: "https://openrouter.ai/keys" },
  { id: "openai", label: "OpenAI", apiBase: "https://api.openai.com/v1", group: "global", keysUrl: "https://platform.openai.com/api-keys" },
  { id: "gemini", label: "Google Gemini（OpenAI 兼容）", apiBase: "https://generativelanguage.googleapis.com/v1beta/openai", group: "global", keysUrl: "https://aistudio.google.com/apikey", note: "Gemini Developer API" },
  { id: "moonshot", label: "月之暗面 Kimi（国际站）", apiBase: "https://api.moonshot.ai/v1", group: "global", keysUrl: "https://platform.kimi.ai/console/api-keys" },
  { id: "minimax", label: "MiniMax（国际站）", apiBase: "https://api.minimax.io/v1", group: "global", keysUrl: "https://platform.minimax.io/user-center/basic-information/interface-key" },
];

export const VENDOR_GROUP_LABELS: Record<VendorPresetGroup, string> = {
  cn: "国内服务商（厂商直连）",
  relay: "聚合 / 中转渠道（一个密钥用多家模型）",
  global: "海外服务商",
};

interface ModelFormValues {
  modelName: string;
  kind: "text" | "image";
  apiBase: string;
  upstreamModel: string;
  displayPrice: string;
  inputPrice: string;
  outputPrice: string;
  contextWindow: string;
  maxTokens: string;
}

const EMPTY_MODEL_FORM: ModelFormValues = {
  modelName: "",
  kind: "text",
  apiBase: "",
  upstreamModel: "",
  displayPrice: "",
  inputPrice: "",
  outputPrice: "",
  contextWindow: "",
  maxTokens: "",
};

function vendorOptions(apiBase: string): string {
  const normalized = apiBase.trim().replace(/\/+$/, "");
  const matched = VENDOR_PRESETS.find((preset) => preset.apiBase === normalized);
  const custom = `<option value="custom" data-base=""${matched ? "" : " selected"}>自定义（OpenAI 兼容接口，手动填地址）</option>`;
  const groups: VendorPresetGroup[] = ["cn", "relay", "global"];
  const grouped = groups
    .map((group) => {
      const items = VENDOR_PRESETS.filter((preset) => preset.group === group)
        .map((preset) => {
          // 属性顺序保持 value → data-base → selected → data-keys-url（测试与脚本都按这个读）。
          const selected = matched?.id === preset.id ? " selected" : "";
          const keys = preset.keysUrl ? ` data-keys-url="${escapeHtml(preset.keysUrl)}"` : "";
          const title = preset.note ? ` title="${escapeHtml(preset.note)}"` : "";
          return `<option value="${escapeHtml(preset.id)}" data-base="${escapeHtml(preset.apiBase)}"${selected}${keys}${title}>${escapeHtml(preset.label)}</option>`;
        })
        .join("");
      return `<optgroup label="${escapeHtml(VENDOR_GROUP_LABELS[group])}">${items}</optgroup>`;
    })
    .join("");
  return custom + grouped;
}

/**
 * 「添加模型」与「调整模型」共用的表单：服务商 → 接口地址 → 密钥 → 获取可用模型 → 测试连接 → 保存。
 * 字段名与 POST /admin/models、POST /admin/models/:id/update 的解析一一对应。
 */
function renderModelForm(opts: { mode: "add" | "edit"; modelId?: string; values: ModelFormValues; publishConfirm: string }): string {
  const v = opts.values;
  const isEdit = opts.mode === "edit";
  const idAttr = opts.modelId ? ` data-model-id="${escapeHtml(opts.modelId)}"` : "";
  const action = isEdit ? `/admin/models/${encodeURIComponent(opts.modelId ?? "")}/update` : "/admin/models";
  const keyPlaceholder = isEdit
    ? "原地址可留空，换地址请填写新密钥"
    : "粘贴服务商给你的密钥（通常以 sk- 开头）；保存后不再显示";
  const textPricingHidden = v.kind === "image" ? " hidden" : "";
  return `<form method="post" action="${action}" data-confirm="${escapeHtml(opts.publishConfirm)}">
    <div class="model-flow" data-model-flow${idAttr}>
      <label for="vendor">服务商</label>
      <select id="vendor" data-vendor>${vendorOptions(v.apiBase)}</select>
      <p class="muted">选服务商会自动填好接口地址；列表里没有就选「自定义」直接填。同一家厂商的「按量付费」和「套餐」地址不同，按你买的选。</p>

      <label for="apiBase">接口地址（URL）</label>
      <input id="apiBase" name="apiBase" required value="${escapeHtml(v.apiBase)}" placeholder="https://api.example.com/v1" data-apibase autocomplete="off">
      <p class="muted">通常以 /v1 结尾。填错时「获取可用模型」会提示原因。</p>

      <div class="field-head">
        <label for="apiKey">API Key（渠道密钥）</label>
        <span class="field-tools">
          <a class="btnlink" data-keys-link target="_blank" rel="noopener noreferrer" hidden>去服务商后台获取密钥 ↗</a>
          <button type="button" class="btnlink" data-key-eye aria-pressed="false" title="显示刚填的密钥">显示</button>
        </span>
      </div>
      <input id="apiKey" name="apiKey" type="password"${isEdit ? "" : " required"} autocomplete="new-password" placeholder="${escapeHtml(keyPlaceholder)}" data-apikey>
      <p class="muted">密钥只保存在服务器上，不进数据库明文，也不会再显示在页面上。支持把服务商的 curl 示例命令、环境变量行或「接口地址 + Key」两行文字，直接粘贴到接口地址或 API Key 输入框里，会自动拆开填好。</p>

      <div class="probe-row">
        <button type="button" data-probe-models>获取可用模型</button>
        <button type="button" data-probe-test>测试连接</button>
      </div>
      <p class="muted">「获取可用模型」只是拿上面的地址和密钥向服务商查询列表，不会保存任何设置；点一下模型名就填入「渠道里的模型名」。</p>
      <div class="probe-status" data-probe-status role="status" aria-live="polite"></div>
      <div class="pick-box" data-model-pick-box hidden>
        <div class="pick-head">
          <label for="modelFilter" style="margin:0">从服务商返回的模型里选一个</label>
          <span class="sub" data-model-count></span>
        </div>
        <input id="modelFilter" class="model-filter" type="search" data-model-filter placeholder="输入关键词筛选模型，例如 deepseek" autocomplete="off" hidden>
        <div class="mchips" data-model-chips role="listbox" aria-label="服务商可用模型"></div>
        <p class="sub" data-model-more hidden></p>
      </div>

      <label for="upstreamModel">渠道里的模型名</label>
      <input id="upstreamModel" name="upstreamModel" value="${escapeHtml(v.upstreamModel)}" placeholder="先点「获取可用模型」再选，或手动填写，例如 deepseek-chat" data-upstream autocomplete="off">
      <p class="muted">这是发给服务商的模型标识，会原样传给上游。</p>

      <label for="modelName">老师看到的名字（模型名）</label>
      <input id="modelName" name="modelName" required value="${escapeHtml(v.modelName)}" placeholder="例如 deepseek-chat" data-modelname autocomplete="off">
      <p class="muted">选了模型会自动填好，可以改成好记的名字。只能用字母、数字、点、下划线、冒号、连字符，不超过 64 个字符。</p>

      <label for="kind">模型用途</label>
      <select id="kind" name="kind" data-kind>
        <option value="text"${v.kind !== "image" ? " selected" : ""}>文字对话（写方案、改文案）</option>
        <option value="image"${v.kind === "image" ? " selected" : ""}>生图（做海报、插图）</option>
      </select>

      <label for="displayPrice">显示价格（人民币）</label>
      <input id="displayPrice" name="displayPrice" required inputmode="decimal" value="${escapeHtml(v.displayPrice)}" placeholder="文字：元/百万字；生图：元/张">

      <details style="margin-top:14px"${isEdit ? " open" : ""}>
        <summary>更多设置（分开的输入/输出单价、上下文长度，可不填）</summary>
        <div data-text-pricing${textPricingHidden}>
          <label for="inputPrice">文字输入单价（元/百万字）</label>
          <input id="inputPrice" name="inputPrice" inputmode="decimal" value="${escapeHtml(v.inputPrice)}" placeholder="留空等于上面的统一单价">
          <label for="outputPrice">文字输出单价（元/百万字）</label>
          <input id="outputPrice" name="outputPrice" inputmode="decimal" value="${escapeHtml(v.outputPrice)}" placeholder="留空等于上面的统一单价">
        </div>
        <label for="contextWindow">一次能读多少字（token，可选）</label>
        <input id="contextWindow" name="contextWindow" inputmode="numeric" value="${escapeHtml(v.contextWindow)}" placeholder="默认 128000">
        <label for="maxTokens">一次最多写多少字（token，可选）</label>
        <input id="maxTokens" name="maxTokens" inputmode="numeric" value="${escapeHtml(v.maxTokens)}" placeholder="默认 8192">
      </details>
      <p class="muted">「测试连接」会用上面的地址、密钥和模型名向服务商真实发一次请求：文字模型会发一句很短的话（产生极少量费用），生图模型只核对模型列表、不会出图。</p>
      <button class="primary" type="submit">${isEdit ? "保存修改并发布" : "添加并发布模型"}</button>
    </div>
  </form>`;
}

function publishConfirmText(live: number | null | undefined, edit = false): string {
  const lead = edit ? "保存后会重建网关里的模型配置" : "发布后会把模型写进模型网关";
  if (live === null || live === undefined) {
    return `${lead}，空闲工作台将滚动重启，使用中的工作台在下次重启时更新。继续？`;
  }
  return `${lead}，当前在线 ${live} 个工作台。空闲工作台将滚动重启，使用中的工作台在下次重启时更新。继续？`;
}

export function renderAdminModelsPage(options: {
  models: PlatformModelRow[];
  builtinText: string[];
  builtinImage: string[];
  /** 当前在线的工作台数量；发布时仅重启空闲实例，确认框要说清影响面。 */
  liveInstances?: number | null;
  /** 最近一次发布/刷新实例的结果，如实展示。 */
  publishNote?: string | null;
  /** 各模型最近一次体检结果（按 model_name 对应）；未体检的不显示。 */
  health?: PlatformModelHealthRow[];
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const healthByName = new Map((options.health ?? []).map((row) => [row.model_name, row]));
  const builtins = [
    ...options.builtinText.map((id) => ({ id, kind: "文本" })),
    ...options.builtinImage.map((id) => ({ id, kind: "生图" })),
  ]
    .map(
      (row) => `<tr>
        <td><span class="uname">${escapeHtml(row.id)}</span></td>
        <td><span class="pill off">${row.kind}</span></td>
        <td><span class="pill ok">内置</span></td>
        <td><span class="muted">由部署配置提供</span></td>
        <td></td>
      </tr>`,
    )
    .join("");

  // 借鉴 magpie 添加成功后的「把新行亮出来」：列表末尾刚添加的那一行闪一下底色。
  const flashNew = options.flash?.kind === "ok" && options.flash.text.includes("已添加");
  const added = options.models
    .map(
      (row, index) => `<tr${flashNew && index === options.models.length - 1 ? ' class="row-new"' : ""}>
        <td><span class="uname">${escapeHtml(row.model_name)}</span><span class="sub">上游 ${escapeHtml(row.upstream_model)}</span></td>
        <td><span class="pill ${row.kind === "image" ? "warn" : "off"}">${row.kind === "image" ? "生图" : "文本"}</span></td>
        <td><span class="pill ${row.enabled ? "ok" : "off"}">${row.enabled ? "已启用" : "已停用"}</span></td>
        <td><span class="sub">¥${row.display_price_cny}${row.display_price_unit === "per_image" ? " / 张" : " / 百万字"}</span>
            <details><summary>连接信息（技术）</summary><span class="sub">${escapeHtml(row.api_base)}</span></details>
            ${healthByName.get(row.model_name) ? `<span class="sub">上次体检：${healthByName.get(row.model_name)!.status === "ok" ? `<span class="pill ok">正常</span>` : `<span class="pill err">异常</span>`} ${fmtTime(healthByName.get(row.model_name)!.checked_at instanceof Date ? healthByName.get(row.model_name)!.checked_at : new Date(healthByName.get(row.model_name)!.checked_at))}</span>` : ""}</td>
        <td><div class="row-actions">
          <a class="btnlink" href="/admin/models/${encodeURIComponent(row.id)}/edit">调整</a>
          <form class="inline" method="post" action="/admin/models/${encodeURIComponent(row.id)}/delete"
                data-confirm="删除后老师的工作台里将不再出现「${escapeHtml(row.model_name)}」。已经开始的对话不受影响。继续删除？">
            <button class="small danger" type="submit">删除模型</button>
          </form>
        </div></td>
      </tr>`,
    )
    .join("");

  const publishConfirm = publishConfirmText(options.liveInstances);
  return layout(
    "模型管理",
    `<h1>模型管理</h1>
     <p class="muted">配置老师可以使用的文字和生图模型。选服务商、粘贴密钥，就能获取模型列表并测试连接。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     ${options.publishNote ? `<div class="flash ok">${escapeHtml(options.publishNote)}</div>` : ""}
     <div class="grid">
       <section class="glass card">
         <h2>添加模型</h2>
         ${renderModelForm({ mode: "add", values: EMPTY_MODEL_FORM, publishConfirm })}
       </section>
       <section class="glass card">
         <h2>已配置模型</h2>
         <form method="post" action="/admin/models/republish" style="margin:0 0 10px"
               data-confirm="${escapeHtml(publishConfirm)}">
           <button class="small" type="submit">重新发布配置</button>
         </form>
         <div class="table-scroll">
         <table>
           <thead><tr><th>模型</th><th>类型</th><th>来源</th><th>说明</th><th style="text-align:right">操作</th></tr></thead>
           <tbody>${builtins}${added}</tbody>
         </table>
         </div>
       </section>
     </div>`,
    "models",
  );
}

/** 调整已添加的模型（改地址/密钥/上游模型名/价格/上限）。密钥不回显，留空即不改。 */
export function renderAdminModelEditPage(options: {
  model: PlatformModelRow;
  /** 人民币 → 成本的换算系数，用来把已存成本还原成页面上的元/百万字。 */
  usdPerCny: number;
  liveInstances?: number | null;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const row = options.model;
  const kind: "text" | "image" = row.kind === "image" ? "image" : "text";
  const rate = options.usdPerCny;
  const toCnyPerMillion = (costPerToken: number): string => {
    if (!(rate > 0) || !Number.isFinite(costPerToken)) return "";
    return String(Number(((costPerToken * 1_000_000) / rate).toFixed(6)));
  };
  const values: ModelFormValues = {
    modelName: row.model_name,
    kind,
    apiBase: row.api_base,
    upstreamModel: row.upstream_model,
    displayPrice: String(row.display_price_cny),
    inputPrice: kind === "text" ? toCnyPerMillion(Number(row.input_cost_per_token)) : "",
    outputPrice: kind === "text" ? toCnyPerMillion(Number(row.output_cost_per_token)) : "",
    contextWindow: String(row.context_window),
    maxTokens: String(row.max_tokens),
  };
  const publishConfirm = publishConfirmText(options.liveInstances, true);
  return layout(
    "调整模型",
    `<h1>调整模型：${escapeHtml(row.model_name)}</h1>
     <p class="muted"><a href="/admin/models">← 返回模型管理</a></p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <div class="grid">
       <section class="glass card">
         <h2>修改配置</h2>
         <p class="muted">改完地址、密钥或模型名后，先点「测试连接」确认能用，再保存。</p>
         ${renderModelForm({ mode: "edit", modelId: row.id, values, publishConfirm })}
       </section>
       <section class="glass card">
         <h2>这个模型现在的情况</h2>
         <dl class="kv">
           <dt>展示名</dt><dd>${escapeHtml(row.model_name)}</dd>
           <dt>用途</dt><dd>${kind === "image" ? "生图" : "文字对话"}</dd>
           <dt>接口地址</dt><dd>${escapeHtml(row.api_base)}</dd>
           <dt>上游模型</dt><dd>${escapeHtml(row.upstream_model)}</dd>
           <dt>密钥</dt><dd>已保存（不回显），原地址留空表示不改，更换地址请重新填写</dd>
           <dt>添加时间</dt><dd>${fmtTime(row.created_at instanceof Date ? row.created_at : new Date(row.created_at))}</dd>
         </dl>
         <p class="muted" style="margin-top:14px">保存会重建网关里的模型配置并发布；已经开始的对话不受影响。要删除这个模型，请回到模型管理列表操作。</p>
       </section>
     </div>`,
    "models",
  );
}

// ── 路由组（主备 / 渠道池）与渠道体检（2026-12-18） ─────────────

function routeHealthCell(row: PlatformModelHealthRow | undefined): string {
  if (!row) return `<span class="pill off">未体检</span>`;
  const at = fmtTime(row.checked_at instanceof Date ? row.checked_at : new Date(row.checked_at));
  const msg = row.message ? row.message.slice(0, 120) : "";
  if (row.status === "ok") {
    return `<span class="pill ok">正常</span><span class="sub">${at}${row.latency_ms !== null ? ` · ${row.latency_ms} 毫秒` : ""}</span>`;
  }
  return `<span class="pill err" title="${escapeHtml(msg)}">异常</span><span class="sub">${at}${row.consecutive_failures > 1 ? ` · 连续 ${row.consecutive_failures} 次` : ""}</span><span class="sub">${escapeHtml(msg)}</span>`;
}

function routePublishConfirmText(live: number | null | undefined): string {
  const lead = "保存后会把路由组写进模型网关";
  if (live === null || live === undefined) {
    return `${lead}，空闲工作台将滚动重启，使用中的工作台在下次重启时更新。继续？`;
  }
  return `${lead}，当前在线 ${live} 个工作台。空闲工作台将滚动重启，使用中的工作台在下次重启时更新。继续？`;
}

export function renderAdminRoutesPage(options: {
  groups: RouteGroupRow[];
  models: PlatformModelRow[];
  builtinText: string[];
  builtinImage: string[];
  health: PlatformModelHealthRow[];
  liveInstances?: number | null;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const healthByName = new Map(options.health.map((row) => [row.model_name, row]));
  const addedText = options.models.filter((m) => m.enabled && m.kind === "text");
  const candidates: Array<{ name: string; source: "内置" | "已添加"; health?: PlatformModelHealthRow }> = [
    ...options.builtinText.map((name) => ({ name, source: "内置" as const, health: undefined })),
    ...addedText.map((m) => ({ name: m.model_name, source: "已添加" as const, health: healthByName.get(m.model_name) })),
  ];
  const publishConfirm = routePublishConfirmText(options.liveInstances);

  const pickRow = (
    c: { name: string; source: "内置" | "已添加"; health?: PlatformModelHealthRow },
    prefix: string,
    index: number,
    checked: boolean,
    priority: number,
  ): string => `<tr>
      <td><input type="checkbox" id="${prefix}-${index}" name="member" value="${escapeHtml(c.name)}"${checked ? " checked" : ""}></td>
      <td><label for="${prefix}-${index}"><span class="uname">${escapeHtml(c.name)}</span></label><span class="sub">${c.source}</span></td>
      <td>${c.source === "内置" ? `<span class="pill off">由部署配置提供</span>` : routeHealthCell(c.health)}</td>
      <td><input type="number" name="priority:${escapeHtml(c.name)}" min="1" max="999" step="1" value="${priority}" required style="width:88px" aria-label="${escapeHtml(c.name)} 的优先级"></td>
    </tr>`;

  const candidateHead = `<thead><tr><th>选用</th><th>文字模型</th><th>上次体检</th><th>优先级（1 先试）</th></tr></thead>`;

  const addForm = candidates.length >= 2
    ? `<form method="post" action="/admin/routes" data-confirm="${escapeHtml(publishConfirm)}">
        <label for="routeName">路由组名称（老师看到的模型名）</label>
        <input id="routeName" name="name" required autocomplete="off" placeholder="例如 deepseek-主备" pattern="[A-Za-z0-9][A-Za-z0-9._:-]{0,63}" title="字母、数字、点、下划线、冒号、连字符，不超过 64 个字符">
        <p class="muted">只能用字母、数字、点、下划线、冒号、连字符，不超过 64 个字符；不能和已有模型或其他路由组重名。</p>
        <p class="muted">在下面的列表里勾选至少两个文字模型，并给每个成员填一个优先级：数字越小越先被使用；相同的数字会分摊请求。</p>
        <div class="table-scroll"><table>${candidateHead}<tbody>${candidates.map((c, i) => pickRow(c, "add", i, false, 1)).join("")}</tbody></table></div>
        <button class="primary" type="submit" style="margin-top:12px">保存并发布</button>
      </form>`
    : `<p class="muted">目前可用的文字模型不到两个，还不能创建路由组。请先到 <a href="/admin/models">模型管理</a> 添加至少一个文字模型（内置的只有 ${candidates.length} 个可用）。</p>`;

  const groups = options.groups.length === 0
    ? `<section class="glass card"><p class="muted" style="margin:0">还没有路由组。在上面勾选两个以上文字模型，就能建一个「主力 + 备用」的路由组。</p></section>`
    : options.groups.map((group, gi) => {
        const memberByName = new Map(group.members.map((m) => [m.model_name, m]));
        const rows = group.members.map((member, mi) => {
          const h = healthByName.get(member.model_name);
          const first = mi === 0;
          // 相同优先级的成员是分摊请求，不是「第几个尝试」：别把并列写成先后顺序。
          const samePriority = group.members.filter((m) => Number(m.priority) === Number(member.priority)).length;
          const pillClass = samePriority > 1 ? "mock" : first ? "ok" : "off";
          const orderLabel = samePriority > 1
            ? `优先级 ${member.priority} · 同优先级分摊`
            : `优先级 ${member.priority}${first ? " · 先试" : ""}`;
          const orderSub = samePriority > 1 ? `${samePriority} 个成员分摊请求` : `第 ${mi + 1} 个尝试`;
          return `<tr>
            <td><span class="pill ${pillClass}">${orderLabel}</span><span class="sub">${orderSub}</span></td>
            <td><span class="uname">${escapeHtml(member.model_name)}</span><span class="sub">${member.platform_model_id ? "已添加" : "内置"}</span></td>
            <td>${member.platform_model_id ? routeHealthCell(h) : `<span class="pill off">由部署配置提供</span>`}</td>
          </tr>`;
        }).join("");
        const editRows = candidates.map((c, i) => {
          const current = memberByName.get(c.name);
          return pickRow(c, `edit-${gi}`, i, Boolean(current), current ? current.priority : 1);
        }).join("");
        return `<section class="glass card">
          <div class="field-head" style="margin-top:0">
            <h2 style="margin:0">${escapeHtml(group.name)}</h2>
            <span class="pill mock">老师看到的模型名就是它</span>
          </div>
          <p class="muted">老师选「${escapeHtml(group.name)}」时，网关按下面的顺序使用成员：前一个报错或不可用，就自动换下一个；相同优先级的成员分摊请求（可用来放同一模型的多把密钥）。</p>
          <div class="table-scroll"><table><thead><tr><th>尝试顺序</th><th>成员模型</th><th>上次体检</th></tr></thead><tbody>${rows}</tbody></table></div>
          <details style="margin-top:12px">
            <summary>调整成员与优先级</summary>
            <form method="post" action="/admin/routes/${encodeURIComponent(group.id)}/update" data-confirm="${escapeHtml(publishConfirm)}">
              <p class="muted">勾选要保留或加入的成员，并改好优先级；取消勾选的成员会被移出这个路由组（模型本身不会被删除）。组名不能改。</p>
              <div class="table-scroll"><table>${candidateHead}<tbody>${editRows}</tbody></table></div>
              <button class="primary" type="submit">保存修改并发布</button>
            </form>
          </details>
          <form class="inline" method="post" action="/admin/routes/${encodeURIComponent(group.id)}/delete" style="margin-top:10px"
                data-confirm="删除后老师将不能再选择「${escapeHtml(group.name)}」；成员模型本身不受影响。继续删除？">
            <button class="small danger" type="submit">删除这个路由组</button>
          </form>
        </section>`;
      }).join("");

  return layout(
    "路由组（主备）",
    `<h1>路由组（主备与渠道池）</h1>
     <p class="muted">把两个或更多文字模型编成一个组，组名会作为一个新的模型出现在老师的选择列表里。调用时先走优先级数字最小的成员；它报错或不可用时，网关会自动换下一个。优先级相同的成员分摊请求，相当于同一个模型的多把密钥轮换。</p>
     <p class="muted">说明：目前只支持文字模型（生图失败自动重试可能重复扣费，所以不参与自动切换）。成员模型本身仍然可以单独使用；路由组删除或调整成员都不会删除成员模型。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <section class="glass card">
       <h2>新建路由组</h2>
       ${addForm}
     </section>
     <section class="glass card">
       <h2>渠道体检</h2>
       <p class="muted">体检会用每个已添加模型自己的地址与密钥，向服务商发一次极短的真实请求：文字模型会真的说一句话（产生极少量费用），生图模型只核对模型列表、不出图。内置模型由部署配置提供，这里不体检。</p>
       <form method="post" action="/admin/routes/health"
             data-confirm="体检会向每个已添加的模型发一次极短的请求（文字模型会产生极少量费用，生图不出图）。继续？">
         <button class="small" type="submit">给已添加模型体检</button>
       </form>
       <p class="sub" style="margin-top:10px">体检只代表点按钮那一刻能不能连通，不会定时自动执行；实际调用失败时由模型网关自动切换到下一个成员，并短暂冷却出错的成员。</p>
     </section>
     <h2 style="margin:20px 0 12px">已有路由组</h2>
     ${groups}`,
    "routes",
  );
}

// ── 插件管理（2026-12-04；已安装插件总览 2026-12-08） ─────────────

type PluginCenterBuiltinState = PluginCenterView["builtin"][number];
type PluginReviewFile = { path: string; size: number; kind: "text" | "binary" | "data"; content?: string };

function builtinStatus(state: PluginCenterBuiltinState): string {
  if (state.status === "disabled") return `<span class="pill off">已下线</span>`;
  if (state.status === "replaced") {
    const suffix = state.replacementEnabled === false ? " · 替代包已停用" : "";
    return `<span class="pill warn">已被替换${suffix}</span>`;
  }
  return `<span class="pill ok">运行中</span>`;
}

function uploadedStatus(row: PlatformPluginRow): string {
  return `<span class="pill ${row.enabled ? "ok" : "off"}">${row.enabled ? "已启用" : "已停用"}</span>`;
}

function fileRows(files: PluginReviewFile[], baseHref: string): string {
  return files.map((file) => {
    const href = `${baseHref}/file?path=${encodeURIComponent(file.path)}`;
    const name = file.kind === "text"
      ? `<a class="mono" href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(file.path)}</a>`
      : `<span class="mono">${escapeHtml(file.path)}</span>`;
    const kind = file.kind === "text" ? "文本" : file.kind === "binary" ? "二进制" : "数据";
    return `<tr><td>${name}</td><td>${kind}</td><td class="num">${fmtBytes(file.size)}</td></tr>`;
  }).join("");
}

function keyDocumentBlocks(files: PluginReviewFile[]): string {
  const wanted = ["package.json", "cordis.patch.yml", "README.md"];
  return wanted.map((path) => {
    const file = files.find((item) => item.path === path && item.kind === "text" && item.content !== undefined);
    if (!file) return "";
    return `<details ${path !== "README.md" ? "open" : ""}><summary>${escapeHtml(path)}</summary><pre class="codeblock">${escapeHtml(file.content ?? "")}</pre></details>`;
  }).join("");
}

export function renderAdminPluginsPage(options: {
  center: PluginCenterView;
  flash?: { kind: "ok" | "err"; text: string } | null;
  publishNote?: string | null;
}): string {
  const activeBuiltin = options.center.builtin.filter((state) => !state.disabledInInstances).length;
  const replacementCount = options.center.builtin.filter((state) => state.replacedBy).length;
  const builtinRows = options.center.builtin.map((state) => {
    const plugin = state.inventory;
    const detailHref = `/admin/plugins/builtin/${encodeURIComponent(state.packageName)}`;
    const disabled = state.override?.enabled === false;
    const action = disabled
      ? `<form class="inline" method="post" action="/admin/plugins/builtin/${encodeURIComponent(state.packageName)}/enable"
          data-confirm="恢复后所有在线工作台会随发布重新获得这个功能。确定恢复？">
          <button class="small" type="submit">恢复插件</button>
        </form>`
      : `<form class="inline" method="post" action="/admin/plugins/builtin/${encodeURIComponent(state.packageName)}/disable"
          data-confirm="删除内置插件的平台语义是下线：发布后所有工作台都会失去这个功能；源码仍留在镜像中，之后可恢复。确定下线？">
          <button class="small danger" type="submit">下线插件</button>
        </form>`;
    return `<tr>
      <td><a href="${detailHref}" class="uname">${escapeHtml(state.packageName)}</a><span class="sub">${escapeHtml(state.version)} · 镜像内置</span></td>
      <td><div class="plugin-desc">${escapeHtml(plugin.description)}</div>${plugin.core ? `<span class="pill mock">核心界面</span>` : ""}</td>
      <td>${builtinStatus(state)}${state.replacedBy ? `<span class="sub">替代包：${escapeHtml(state.replacedBy)}</span>` : ""}</td>
      <td><div class="row-actions"><a href="${detailHref}"><button class="small" type="button">查看内容</button></a>${action}</div></td>
    </tr>`;
  }).join("");

  const uploadedRows = options.center.uploaded.map((row) => {
    const detailHref = `/admin/plugins/uploaded/${encodeURIComponent(row.id)}`;
    return `<tr>
      <td><a href="${detailHref}" class="uname">${escapeHtml(row.package_name)}</a><span class="sub">${escapeHtml(row.version)} · 后台上传${row.replaces_builtin ? ` · 替换 ${escapeHtml(row.replaces_builtin)}` : ""}</span></td>
      <td><span class="sub">上传时间：</span><span class="sub t-time">${fmtTime(row.created_at)}</span></td>
      <td>${uploadedStatus(row)}</td>
      <td><div class="row-actions">
        <a href="${detailHref}"><button class="small" type="button">查看内容</button></a>
        <form class="inline" method="post" action="/admin/plugins/${encodeURIComponent(row.id)}/${row.enabled ? "disable" : "enable"}"
              data-confirm="${row.enabled ? "停用后所有老师的工作台会立即失去这个功能。确定停用？" : "启用后这个功能会分发到所有在线工作台。确定启用？"}">
          <button class="small" type="submit">${row.enabled ? "停用插件" : "启用插件"}</button>
        </form>
        <form class="inline" method="post" action="/admin/plugins/${encodeURIComponent(row.id)}/delete"
              data-confirm="${row.replaces_builtin ? "删除这个替代包后，镜像内置版本会在下一次发布恢复。确定删除？" : "删除插件包后无法恢复，已启用的话会先从所有工作台移除。确定删除？"}">
          <button class="small danger" type="submit">删除插件</button>
        </form>
      </div></td>
    </tr>`;
  }).join("");

  const replaceOptions = options.center.builtin.map((state) =>
    `<option value="${escapeHtml(state.packageName)}">替换：${escapeHtml(state.packageName)}</option>`,
  ).join("");

  return layout(
    "插件管理",
    `<h1>插件管理</h1>
     <p class="muted">这里统一查看所有工作台上安装的插件：镜像内置插件与后台上传插件。删除或替换都是一次平台发布，会让在线工作台滚动重建；不会直接在运行中的容器里改文件。</p>
     <p class="muted" style="margin-top:-6px;font-size:12px">基础运行组件（@deepseek-ai/dsh-base、dsh-web-app）与上游生图组件 dsh-image-gen 属于工作台底座，不提供下线/替换；本页管理的是 8 个研学业务插件。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     ${options.publishNote ? `<div class="flash ok">${escapeHtml(options.publishNote)}</div>` : ""}
     <div class="stats">
       <div class="stat"><div class="num">${options.center.builtin.length}</div><div class="muted">镜像内置插件</div></div>
       <div class="stat"><div class="num">${activeBuiltin}</div><div class="muted">内置插件运行中</div></div>
       <div class="stat"><div class="num">${options.center.uploaded.length} / ${replacementCount}</div><div class="muted">后台上传 / 替代关系</div></div>
     </div>
     <section class="glass card">
       <h2>已安装插件（${options.center.builtin.length + options.center.uploaded.length}）</h2>
       <div class="table-scroll"><table>
         <thead><tr><th>插件</th><th>功能</th><th>状态</th><th style="text-align:right">操作</th></tr></thead>
         <tbody>${builtinRows}${uploadedRows}</tbody>
       </table></div>
     </section>
     <section class="glass card">
       <h2>上传插件</h2>
       <form method="post" action="/admin/plugins" enctype="multipart/form-data"
             data-confirm="上传并启用后，所有在线工作台会收到这个功能。确认继续？">
         <label for="package">插件包（.tgz）</label>
         <input id="package" name="package" type="file" accept=".tgz,.tar.gz,application/gzip" required>
         <label for="replacesBuiltin">安装方式</label>
         <select id="replacesBuiltin" name="replacesBuiltin">
           <option value="">作为新插件安装</option>
           ${replaceOptions}
         </select>
         <p class="muted">单个包不超过 20 MB。选择「替换」后，上传包会作为该内置插件的新版本发布；同名包直接覆盖运行链接，异名包会同时下线旧内置插件。每次上传都是一次全平台发布。</p>
         <details><summary>插件包格式（技术细节）</summary>
           <p class="muted">由 <code>npm pack</code> 生成，包内 package.json 需带 dsh.bundle 字段。</p>
         </details>
         <button class="primary" type="submit">上传并发布插件</button>
       </form>
     </section>`,
    "plugins",
  );
}

export function renderAdminBuiltinPluginPage(options: {
  state: PluginCenterBuiltinState;
  replacement: PlatformPluginRow | null;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const { state } = options;
  const plugin = state.inventory;
  const baseHref = `/admin/plugins/builtin/${encodeURIComponent(state.packageName)}`;
  const disabled = state.override?.enabled === false;
  const toggle = disabled
    ? `<form method="post" action="${baseHref}/enable" data-confirm="恢复后所有在线工作台会随发布重新获得这个功能。确定恢复？"><button class="small" type="submit">恢复插件</button></form>`
    : `<form method="post" action="${baseHref}/disable" data-confirm="下线后所有工作台会失去这个功能；源码仍留在镜像中，之后可恢复。确定下线？"><button class="small danger" type="submit">下线插件</button></form>`;
  const replacementNote = state.replacedBy
    ? `<div class="flash ${state.replacementEnabled === false ? "err" : "ok"}">当前由上传包 <span class="mono">${escapeHtml(state.replacedBy)}</span> 替换。${state.replacementEnabled === false ? "替代包已停用，因此这个功能现在不会运行。" : "镜像内旧版本不再作为运行版本。"}</div>`
    : "";
  return layout(
    `插件：${state.packageName}`,
    `<p><a href="/admin/plugins">← 返回插件管理</a></p>
     <h1>${escapeHtml(state.packageName)}</h1>
     <p class="muted">${escapeHtml(plugin.description)}</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     ${replacementNote}
     <div class="detail-grid">
       <section class="glass card">
         <h2>安装状态</h2>
         <dl class="kv">
           <dt>来源</dt><dd>实例镜像内置（${escapeHtml(plugin.sourceDir)}）</dd>
           <dt>版本</dt><dd class="mono">${escapeHtml(state.version)}</dd>
           <dt>状态</dt><dd>${builtinStatus(state)}</dd>
           <dt>入口</dt><dd class="mono">${escapeHtml(plugin.entrypoints.host ?? "—")}</dd>
           <dt>界面入口</dt><dd class="mono">${escapeHtml(plugin.entrypoints.client ?? "—")}</dd>
           <dt>文件数</dt><dd class="num">${plugin.files.length}</dd>
         </dl>
         <h2 style="margin-top:18px">功能</h2>
         <ul>${plugin.capabilities.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
         <div class="row-actions" style="justify-content:flex-start;margin-top:14px">${toggle}</div>
       </section>
       <section class="glass card">
         <h2>替换插件</h2>
         <p class="muted">上传同名包会直接替代内置运行版本；上传异名包会作为新插件运行，同时下线这个内置插件。发布会滚动重建在线工作台。</p>
         <form method="post" action="${baseHref}/replace" enctype="multipart/form-data"
               data-confirm="替换插件会影响所有工作台。确认上传并发布？">
           <input name="package" type="file" accept=".tgz,.tar.gz,application/gzip" required>
           <button class="primary" type="submit">上传替代版本并发布</button>
         </form>
         ${options.replacement ? `<p class="muted">当前替代包：<a href="/admin/plugins/uploaded/${encodeURIComponent(options.replacement.id)}">${escapeHtml(options.replacement.package_name)} ${escapeHtml(options.replacement.version)}</a></p>` : ""}
       </section>
     </div>
     <section class="glass card">
       <h2>关键内容</h2>
       ${keyDocumentBlocks(plugin.files)}
     </section>
     <section class="glass card">
       <h2>插件自身文件（${plugin.files.length}）</h2>
       <p class="muted">文本文件可点开查看完整内容；包含 lib/ 运行时产物，不含 node_modules 依赖。二进制资源只显示文件名、类型、大小和哈希，不在浏览器里展开。</p>
       <div class="table-scroll"><table class="plugin-files">
         <thead><tr><th>文件</th><th>类型</th><th>大小</th></tr></thead>
         <tbody>${fileRows(plugin.files, baseHref)}</tbody>
       </table></div>
     </section>`,
    "plugins",
  );
}

export function renderAdminUploadedPluginPage(options: {
  row: PlatformPluginRow;
  details: PluginPackageDetails;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const { row, details } = options;
  const baseHref = `/admin/plugins/uploaded/${encodeURIComponent(row.id)}`;
  return layout(
    `插件：${row.package_name}`,
    `<p><a href="/admin/plugins">← 返回插件管理</a></p>
     <h1>${escapeHtml(row.package_name)}</h1>
     <p class="muted">后台上传插件包。${row.replaces_builtin ? `用于替换镜像内置插件 ${escapeHtml(row.replaces_builtin)}。` : "作为新插件分发到全部工作台。"}</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <div class="detail-grid">
       <section class="glass card">
         <h2>安装状态</h2>
         <dl class="kv">
           <dt>来源</dt><dd>后台上传</dd>
           <dt>版本</dt><dd class="mono">${escapeHtml(row.version)}</dd>
           <dt>状态</dt><dd>${uploadedStatus(row)}</dd>
           <dt>上传时间</dt><dd>${fmtTime(row.created_at)}</dd>
           <dt>替换对象</dt><dd>${row.replaces_builtin ? `<span class="mono">${escapeHtml(row.replaces_builtin)}</span>` : "—"}</dd>
           <dt>文件数</dt><dd class="num">${details.files.length}</dd>
         </dl>
         <div class="row-actions" style="justify-content:flex-start;margin-top:14px">
           <form method="post" action="/admin/plugins/${encodeURIComponent(row.id)}/${row.enabled ? "disable" : "enable"}"
                 data-confirm="${row.enabled ? "停用后所有老师的工作台会立即失去这个功能。确定停用？" : "启用后这个功能会分发到所有在线工作台。确定启用？"}">
             <button class="small" type="submit">${row.enabled ? "停用插件" : "启用插件"}</button>
           </form>
           <form method="post" action="/admin/plugins/${encodeURIComponent(row.id)}/delete"
                 data-confirm="${row.replaces_builtin ? "删除这个替代包后，镜像内置版本会在下一次发布恢复。确定删除？" : "删除插件包后无法恢复。确定删除？"}">
             <button class="small danger" type="submit">删除插件</button>
           </form>
         </div>
       </section>
       <section class="glass card">
         <h2>关键内容</h2>
         ${keyDocumentBlocks(details.files)}
       </section>
     </div>
     <section class="glass card">
       <h2>插件自身文件（${details.files.length}）</h2>
       <div class="table-scroll"><table class="plugin-files">
         <thead><tr><th>文件</th><th>类型</th><th>大小</th></tr></thead>
         <tbody>${fileRows(details.files, baseHref)}</tbody>
       </table></div>
     </section>`,
    "plugins",
  );
}
