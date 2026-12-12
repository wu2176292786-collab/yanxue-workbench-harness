/*
 * spike 专用副本（未做移植改造）
 * 来源：同事仓库 YanxueAgent（已获授权改编）lib/workbuddy/slideEditUtils.ts
 * 用途：验证「pptxgenjs 生成的 PPTX」能否被现有手术式编辑引擎直接操作
 * 说明：LLM 层与 Project 依赖用同目录桩文件替换，见 ../build-surgical.mjs
 */
/**
 * 研学方案 PPT 多页解析、语音错别字容错、场景/人物实拍分流、配色指令与底部色带硬开关工具集。
 * 供 pptxImageEditor、pptxSlideEditor、nyroImageClient、proposalPptStructure 统一复用，避免多处逻辑分叉。
 */

const CN_NUM_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  十一: 11,
  十二: 12,
  十三: 13,
  十四: 14,
  十五: 15,
  十六: 16,
  十七: 17,
  十八: 18,
  十九: 19,
  二十: 20,
};

export function parseSlideNumToken(raw: string): number | null {
  const t = raw.trim();
  if (/^\d+$/.test(t)) return parseInt(t, 10);
  return CN_NUM_MAP[t] ?? null;
}

/**
 * 语音输入常见同音错别字归一化，确保「场警示实拍」「任务实拍」等真实口语指令能被精准理解。
 */
export function normalizePhotoIntentText(text: string): string {
  return (text || "")
    .replace(/场警示实拍|场境实拍|场井实拍|场景是实拍|场警实拍/g, "场景实拍")
    .replace(/任务实拍|人屋实拍|人物是实拍|人务实拍/g, "人物实拍")
    .replace(/不要任务|不是任务|别用任务|而非任务/g, "不要人物")
    .replace(/首尾页|封面封底|封面和封底|封面与封底|首页尾页|首页和尾页|首页与尾页/g, "首页和尾页");
}

/**
 * 从用户指令中提取全部目标页码（按出现顺序去重）：
 * - 正整数 N：第 N 页（1-based）
 * - -1：末页 / 封底 / 尾页
 * - -2：全部内页（第 2 页至倒数第 2 页）
 * - -3：整份 PPT 全部页面（第 1 页至末页）
 *
 * 全面支持省略「第」字的口语写法：
 * 「2-7张」「2到7页」「2、3、4张」「首页和尾页」「所有内页」「全部页面」「P2-P7」「第7张」等！
 */
export function extractSlideNumbersFromText(rawText: string): number[] {
  const text = normalizePhotoIntentText(rawText);
  const found: Array<{ index: number; num: number }> = [];

  // 0. 群体指代：全部内页 / 中间几页 / 其余页 (-2) 与 整份PPT / 全部页 (-3)
  for (const m of Array.from(
    text.matchAll(/(全部内页|所有内页|内页|中间几页|中间页|其余页|其余几页|其他页|其他几页|剩下几页|剩下的页)/g)
  )) {
    found.push({ index: m.index ?? 0, num: -2 });
  }
  for (const m of Array.from(
    text.matchAll(/(全部页|所有页|每一页|每页|所有页面|全部页面|全部幻灯片|整份\s*ppt|全部\s*ppt)/gi)
  )) {
    found.push({ index: m.index ?? 0, num: -3 });
  }

  // 1. 首页 / 封面 / 首图
  for (const m of Array.from(text.matchAll(/(封面|首页|首图)/g))) {
    found.push({ index: m.index ?? 0, num: 1 });
  }

  // 2. 尾页 / 封底 / 最后一页
  for (const m of Array.from(text.matchAll(/(封底|尾页|最后一张|最后一页|末页)/g))) {
    found.push({ index: m.index ?? 0, num: -1 });
  }

  // 3. 范围表达式（支持省略「第」字）：2-7张 / 2到7页 / 第2-7张 / 第3至5页 / P2-P7 / P2-7
  for (const m of Array.from(
    text.matchAll(
      /(?:第\s*)?([一二三四五六七八九十\d]+)\s*(?:到|至|-|~|—|–)\s*(?:第\s*)?([一二三四五六七八九十\d]+)\s*[页张幅]/g
    )
  )) {
    const start = parseSlideNumToken(m[1]);
    const end = parseSlideNumToken(m[2]);
    if (start && end && start >= 1 && end >= start && end - start <= 20) {
      for (let k = start; k <= end; k++) {
        found.push({ index: (m.index ?? 0) + (k - start) * 0.01, num: k });
      }
    }
  }
  for (const m of Array.from(text.matchAll(/\bP\s*0?(\d{1,2})\s*(?:到|至|-|~|—)\s*P?\s*0?(\d{1,2})\b/gi))) {
    const start = parseInt(m[1], 10);
    const end = parseInt(m[2], 10);
    if (start >= 1 && end >= start && end - start <= 20) {
      for (let k = start; k <= end; k++) {
        found.push({ index: (m.index ?? 0) + (k - start) * 0.01, num: k });
      }
    }
  }

  // 4. 列表/单页表达式（支持省略「第」字，但排除范围后半截）：第1、7、8页 / 2、3、4张 / 第7张 / 7张
  for (const m of Array.from(
    text.matchAll(
      /(?<![\d一二三四五六七八九十\-~—–到至])(?:第\s*)?([一二三四五六七八九十\d]+(?:\s*[、,，和与及]\s*(?:第\s*)?[一二三四五六七八九十\d]+)*)\s*[页张幅]/g
    )
  )) {
    const tokens = m[1].split(/[、,，和与及]+/).map((s: string) => s.replace(/第/g, "").trim());
    tokens.forEach((tok: string, idx: number) => {
      const n = parseSlideNumToken(tok);
      if (n && n >= 1 && n <= 30) {
        found.push({ index: (m.index ?? 0) + idx * 0.01, num: n });
      }
    });
  }

  // 5. 单独 P1 / P08 写法
  for (const m of Array.from(text.matchAll(/\bP\s*0?(\d{1,2})\b/gi))) {
    const n = parseInt(m[1], 10);
    if (n >= 1 && n <= 30) {
      found.push({ index: m.index ?? 0, num: n });
    }
  }

  found.sort((a, b) => a.index - b.index);

  const unique: number[] = [];
  for (const item of found) {
    if (!unique.includes(item.num)) {
      unique.push(item.num);
    }
  }
  return unique;
}

/**
 * 将 slideNumbers 中的特殊标记解析为实际 1-based 页码并去重：
 * - -1 -> 末页 (totalSlides)
 * - -2 -> 全部内页 (2 .. totalSlides - 1)
 * - -3 -> 全部页面 (1 .. totalSlides)
 */
export function resolveSlideIndices(slideNumbers: number[], totalSlides: number): number[] {
  const out: number[] = [];
  const pushUnique = (n: number) => {
    const clamped = Math.max(1, Math.min(totalSlides, n));
    if (!out.includes(clamped)) out.push(clamped);
  };

  for (const raw of slideNumbers) {
    if (raw === -1) {
      pushUnique(totalSlides);
    } else if (raw === -2) {
      if (totalSlides <= 2) {
        for (let i = 1; i <= totalSlides; i++) pushUnique(i);
      } else {
        for (let i = 2; i <= totalSlides - 1; i++) pushUnique(i);
      }
    } else if (raw === -3) {
      for (let i = 1; i <= totalSlides; i++) pushUnique(i);
    } else {
      pushUnique(raw);
    }
  }
  return out;
}

export interface BackgroundColorSpec {
  label: string;
  bgHex: string;
  borderHex: string;
  accentPrimary?: string;
  accentSecondary?: string;
}

/**
 * 解析用户指定的内页背景色 / 底色（支持中文自然色名与 #RRGGBB 色号）。
 */
export function detectBackgroundColorHex(rawText: string): BackgroundColorSpec | null {
  const text = normalizePhotoIntentText(rawText);

  const hexMatch = text.match(/#([0-9A-Fa-f]{6})\b/);
  if (hexMatch) {
    const hex = hexMatch[1].toUpperCase();
    return {
      label: `#${hex}`,
      bgHex: hex,
      borderHex: "D6DEE8",
    };
  }

  if (/(淡蓝|浅蓝|天蓝|冰蓝|雾蓝|浅天蓝|淡天蓝)/.test(text)) {
    return {
      label: "淡蓝色",
      bgHex: "EBF4FC",
      borderHex: "C8DEF5",
      accentPrimary: "1D4E7A",
      accentSecondary: "2563EB",
    };
  }
  if (/(深蓝|科技蓝|蓝色|宝蓝|海蓝)/.test(text)) {
    return {
      label: "清透科技蓝",
      bgHex: "E4F0FB",
      borderHex: "BCD7F5",
      accentPrimary: "1D4ED8",
      accentSecondary: "0284C7",
    };
  }
  if (/(淡绿|浅绿|薄荷绿|青绿|生态绿|浅青|绿色)/.test(text)) {
    return {
      label: "淡生态绿",
      bgHex: "ECF7F2",
      borderHex: "C5E5D6",
      accentPrimary: "1F5E4B",
      accentSecondary: "10B981",
    };
  }
  if (/(浅红|淡红|粉红|暖粉|淡粉|中国红|红色)/.test(text)) {
    return {
      label: "淡暖红",
      bgHex: "FCF1F1",
      borderHex: "F2D0D0",
      accentPrimary: "9E2A2B",
      accentSecondary: "C88A2E",
    };
  }
  if (/(淡紫|浅紫|薰衣草|紫色)/.test(text)) {
    return {
      label: "淡科技紫",
      bgHex: "F3F0FF",
      borderHex: "DDD6FE",
      accentPrimary: "6D28D9",
      accentSecondary: "8B5CF6",
    };
  }
  if (/(暖白|米白|暖纸白|米色|沙漠|暖沙|浅黄|淡黄|奶白)/.test(text)) {
    return {
      label: "暖沙米白",
      bgHex: "F8F5F0",
      borderHex: "E5E3DD",
      accentPrimary: "B45309",
      accentSecondary: "C88A2E",
    };
  }
  if (/(纯白|白色|白底)/.test(text)) {
    return {
      label: "纯白",
      bgHex: "FFFFFF",
      borderHex: "E5E7EB",
    };
  }
  if (/(浅灰|淡灰|高级灰|灰色)/.test(text)) {
    return {
      label: "高级浅灰",
      bgHex: "F3F4F6",
      borderHex: "D1D5DB",
    };
  }
  return null;
}

/**
 * 判断用户是否明确要求「纯场景/建筑/场馆/科技空镜实拍，不要人物/学生」。
 */
export function wantsSceneOnlyPhotography(rawText: string): boolean {
  const text = normalizePhotoIntentText(rawText);
  if (/(不要|别放|别拍|不用|去掉|去除|而不是|不是|非|无|别出现|不含|不放).{0,8}(人物|人像|学生|孩子|小孩|同学|人群|人脸)/.test(text)) {
    return true;
  }
  if (/(纯场景|无人物|空镜|场景实拍|建筑实拍|场馆实拍|展馆实拍|风景实拍|环境实拍|空间实拍|实景空镜)/.test(text)) {
    // 除非用户同时正向要求「人物实拍」且没有否定人物
    const positivePeople =
      /(加|带|含|拍|要).{0,4}(人物|学生|孩子)/.test(text) &&
      !/(不要|而不是|不是|无|别).{0,6}(人物|学生|孩子)/.test(text);
    return !positivePeople;
  }
  return false;
}

/**
 * 判断用户是否显式要求改为漫画/插画/手绘风格（默认锁死真实单反摄影，除非用户明确提出）。
 */
export function wantsIllustrationStyle(rawText: string): boolean {
  return /(漫画|动漫|插画|卡通|手绘|水彩|二次元|矢量插画)/.test(rawText || "");
}

/**
 * 判断用户是否要求「删掉底部红条/蓝条/色带/白字/页脚」。
 */
export function wantsDeleteBottomRibbon(rawText: string): boolean {
  const text = rawText || "";
  return /(删|去掉|去除|移除|不要|取消|清除|别要).{0,16}(底部|下面|下方|底端|最下面|页脚|底栏)?(红条|蓝条|色带|横条|色条|底条|白字|底栏|页脚)/.test(
    text
  );
}

/**
 * 判断用户是否只是在修改原图中的某个具体局部物件/细节（如「改成蓝衣服」「把黄色外套换蓝色」「把帽子去掉」「书包换绿色」），
 * 而非要更换整页背景色/整套主题风格或彻底重画一张全新画面。
 */
export function isLocalizedObjectImageEdit(rawText: string): boolean {
  const text = normalizePhotoIntentText(rawText || "");
  if (!text) return false;
  if (/(重新生成|重画|换一张|换成全新|彻底换|不要原图|重拍|整页|全套|全部|主题色|主题风格|整体色调|页面背景|底色)/.test(text)) {
    return false;
  }
  return /(衣服|外套|雨衣|冲锋衣|上衣|卫衣|夹克|校服|T恤|裤子|裙子|帽子|草帽|渔夫帽|书包|背包|水杯|水壶|笔记本|本子|彩笔|画笔|笔|挂绳|工牌|鞋子|雨伞|旗帜|花朵|树叶|大巴|车身|头发|表情|细节|局部|这件|这个物品)/.test(
    text
  );
}

/**
 * 判断是否要求彻底替换画面主体（如从人物照换成纯场景空镜），此时应直接文生图而不是在旧人物图上做 img2img edit。
 */
export function wantsFreshImageOverEdit(rawText: string): boolean {
  const text = normalizePhotoIntentText(rawText);
  if (isLocalizedObjectImageEdit(text)) return false;
  return (
    wantsSceneOnlyPhotography(text) ||
    /(重新生成|重画|换一张|换掉|换成全新|彻底换|不要原图|重拍)/.test(text)
  );
}

export interface ColorThemeOverride {
  matched: boolean;
  label: string;
  primaryHex: string;
  secondaryHex: string;
  coverScrimHex: string;
  promptStyle: string;
}

export function detectColorPaletteOverride(rawText: string): ColorThemeOverride {
  const instruction = normalizePhotoIntentText(rawText);

  // 局部改某个物体的颜色（如「改成蓝衣服」「绿水杯」「红帽子」）绝不能触发整页主题配色覆盖！
  if (isLocalizedObjectImageEdit(instruction)) {
    return {
      matched: false,
      label: "保持原图配色",
      primaryHex: "1D4ED8",
      secondaryHex: "C88A2E",
      coverScrimHex: "0B1F3A",
      promptStyle: "",
    };
  }

  if (/(蓝色|科技蓝|天蓝|深蓝|蓝底|蓝金|蓝色科技)/.test(instruction)) {
    const wantsSciTech = /(科技|未来|航天|人工智能|AI|机器人|赛博|创新|科博|数字)/i.test(instruction);
    return {
      matched: true,
      label: wantsSciTech ? "蓝色科技" : "清透蓝色",
      primaryHex: "1D4ED8",
      secondaryHex: "0EA5E9",
      coverScrimHex: "071936",
      promptStyle: wantsSciTech
        ? "Modern crisp deep cobalt-blue and luminous cyan sci-tech visual atmosphere, sleek architectural glass & glowing sapphire light reflections, authentic high-tech science museum & innovation aesthetic, strictly blue sci-tech dominant palette (NO red background)"
        : "Clean, refined cobalt-blue and clear sky-blue color palette, balanced natural lighting, harmonious blue accents (NO unrelated sci-fi or space elements)",
    };
  }
  if (/(中国红|红底|红色|喜庆红|赤红|朱红|红金|暖红)/.test(instruction)) {
    return {
      matched: true,
      label: "中国红",
      primaryHex: "9E2A2B",
      secondaryHex: "C88A2E",
      coverScrimHex: "4A080D",
      promptStyle:
        "Bold dignified Chinese crimson-red and warm golden-amber lighting accents, refined architectural and ceremonial warmth, strictly red-dominant palette (NO blue background)",
    };
  }
  if (/(绿色|生态|森林|青绿|自然绿|翠绿)/.test(instruction)) {
    return {
      matched: true,
      label: "生态绿",
      primaryHex: "1F5E4B",
      secondaryHex: "D97706",
      coverScrimHex: "0B2B21",
      promptStyle:
        "Lush emerald green and fresh botanical natural daylight atmosphere, crisp ecological architectural tones",
    };
  }
  if (/(暖金|金色|琥珀|沙漠|暖沙|暖色调|日落|橙色)/.test(instruction)) {
    return {
      matched: true,
      label: "暖沙金",
      primaryHex: "B45309",
      secondaryHex: "D97706",
      coverScrimHex: "381D08",
      promptStyle:
        "Warm golden-hour amber and sunlit sand-terracotta editorial photography lighting, refined warm highlights",
    };
  }
  if (/(紫色|星云|赛博|未来紫)/.test(instruction)) {
    return {
      matched: true,
      label: "星云紫",
      primaryHex: "6D28D9",
      secondaryHex: "A855F7",
      coverScrimHex: "210F3A",
      promptStyle:
        "Deep royal indigo-violet and luminous sci-tech ambient lighting, sleek modern architectural night glow",
    };
  }
  return {
    matched: false,
    label: "默认暖纸白",
    primaryHex: "1D4ED8",
    secondaryHex: "C88A2E",
    coverScrimHex: "0B1F3A",
    promptStyle:
      "Clean natural documentary lighting and authentic high-end editorial photography color grading",
  };
}

/**
 * 后台写死铁律判定：研学手册默认严禁生成任何价格、预算、费用或供应商信息，
 * 除非用户在左侧对话框（userDirectives）或本次补充要求中明确主动提出要求加入！
 */
export function userExplicitlyRequestedHandbookPriceOrSupplier(
  userDirectives: string[] = [],
  extraText = ""
): boolean {
  const hay = [...userDirectives, extraText].join("\n").trim();
  if (!hay) return false;

  const asksForPriceOrSupplier =
    /(加上|加入|包含|写上|列出|保留|附带|显示|放进|展示|写入).{0,18}(价格|报价|费用|预算|单价|金额|供应商|旅行社|车队|合作单位|收款)|(手册|学生手册|教师手册|小册子).{0,18}(要|加|含|写|附|带|显示|列).{0,12}(价格|报价|费用|预算|单价|金额|供应商|合作单位)/.test(
      hay
    );
  const forbidsIt =
    /(不要|严禁|不写|去掉|删掉|删除|不含|禁止|去除).{0,12}(价格|报价|费用|预算|单价|金额|供应商)/.test(
      hay
    );
  return asksForPriceOrSupplier && !forbidsIt;
}

/**
 * 过滤掉方案正文中涉及「预算/报价/费用/供应商」的章节，防止生成研学手册时从上下文泄露出价格或供应商信息。
 */
export function sanitizeProposalMarkdownForHandbook(markdown: string): string {
  if (!markdown) return "";
  const sections = markdown.split(/\n(?=##\s)/);
  const kept = sections.filter(
    (sec) => !/^##\s*[^\n]*(预算|报价|费用|经费|价格|供应商|合作单位|收款)/i.test(sec.trim())
  );
  return kept
    .join("\n")
    .replace(/¥\s*\d[\d,.]*/g, "")
    .replace(/\d[\d,.]*\s*元\/人/g, "");
}

export const HANDBOOK_NO_PRICE_NO_SUPPLIER_RULE =
  "【后台写死铁律 · 研学手册零价格零供应商】：本《研学手册》面向学生与随队探究使用，**严禁出现任何价格、报价、单价、总预算、人均费用、减免政策（严禁出现 ¥ / 元 / 费用明细 / 预算表）以及任何合作供应商、旅行社、车队、餐企、采购单位的商业名称、联系人或收款信息**！（仅当用户在左侧对话框明确主动要求时方可破例加入。）";

export type PhotoModeHint = "auto" | "scene_only" | "documentary_people" | "illustration";

/**
 * 构建统一摄影基因 DNA：
 * - 优先服从语义路由器传入的 photoModeOverride（scene_only / illustration / documentary_people）；
 * - 若未传入则回退到自然语言语义检测。
 */
export function buildDocumentaryPhotoDna(
  instruction: string,
  photoModeOverride: PhotoModeHint = "auto"
): string {
  const isIllus =
    photoModeOverride === "illustration" ||
    (photoModeOverride === "auto" && wantsIllustrationStyle(instruction));
  if (isIllus) {
    return "High-resolution clean contemporary editorial illustration, refined composition, strictly NO text, NO letters, NO numbers, NO watermarks.";
  }

  const isSceneOnly =
    photoModeOverride === "scene_only" ||
    (photoModeOverride === "auto" && wantsSceneOnlyPhotography(instruction));
  if (isSceneOnly) {
    return [
      "Authentic architectural and real-world venue documentary photograph captured on a Canon EOS R5 with 24mm f/2.8 wide-angle DSLR lens.",
      "Crisp real-world modern science museum architecture, futuristic interactive exhibition hall interior, luminous blue sci-tech light installations, glass atrium, metallic and concrete architectural textures, natural depth of field.",
      "STRICTLY real-world architectural & scene photography — ABSOLUTELY NO people, NO students, NO children, NO human figures, NO faces, NO silhouettes, NO crowd.",
      "STRICTLY NO cartoon, NO anime, NO illustration, NO digital painting, NO 3D render, NO CGI, NO text, NO Chinese characters, NO English letters, NO numbers, NO watermarks, NO logos.",
    ].join(" ");
  }

  return [
    "Authentic candid documentary photograph captured on a Canon EOS R5 with 35mm f/2.8 DSLR lens, genuine real-world lighting, realistic textures and natural depth of field.",
    "STRICTLY photorealistic real-world photography — NO cartoon, NO anime, NO illustration, NO digital painting, NO gouache, NO 3D render, NO CGI, NO text, NO Chinese characters, NO English letters, NO numbers, NO watermarks.",
  ].join(" ");
}
