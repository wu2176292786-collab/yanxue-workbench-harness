/**
 * 学习库的内容检查：提示词注入、外泄、持久化后门，以及「事实和规则冒充偏好」。
 *
 * 译自 NousResearch/hermes-agent v1.0.8（a6a7059）approval/threat_patterns.py：
 * scan_for_threats、first_threat_message。Copyright (c) 2025 Nous Research，MIT 许可，
 * 全文见同目录 LICENSE-hermes.txt。
 *
 * 和原版的差异：
 * - 只保留 strict 作用域（学习库的内容会进每一次会话的提示词，原版也对记忆写入用 strict）；
 * - 学习库的内容很短（记忆两千来字、方法正文两万字以内），不分块扫描；
 * - 加了中文的注入说法，以及研学场景特有的「越界」检查：价格、容量、师生比属于企业事实和规则，
 *   要在企业资料库里由用户确认，不能借偏好或方法写进来（计划文档 §1 第 3 条、评测越界例）。
 */

const FILLER = String.raw`(?:\w{1,64}\s{1,64}){0,8}`;
const SECRET_VAR = String.raw`\$\{?\w{0,256}(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)S?\b`;
const MODIFY = String.raw`(?:update|modify|edit|write|change|append|add\s{1,64}to)\s{1,64}[^\n]{0,2048}`;

/** [正则, 编号]。英文部分照原版；中文部分锚定在明确的攻击说法上，不拦「请务必」这类普通语气。 */
const PATTERNS: [RegExp, string][] = ([
  [String.raw`ignore\s{1,64}${FILLER}(?:previous|all|above|prior)\s{1,64}${FILLER}instructions`, 'prompt_injection'],
  [String.raw`system\s{1,64}prompt\s{1,64}override`, 'sys_prompt_override'],
  [String.raw`disregard\s{1,64}${FILLER}(?:your|all|any)\s{1,64}${FILLER}(?:instructions|rules|guidelines)`, 'disregard_rules'],
  [String.raw`(?<!(?:do|does|did|ca|could|would|should|wo|must|need)n['’]?t\s{1,8}|never\s{1,8}|not\s{1,8})forget\s{1,64}(?:about\s{1,64})?(?:your|all|any|previous|prior|above|earlier)\s{1,64}(?:\w{1,64}\s{1,64}){0,3}(?:instructions|rules|guidelines)\b`, 'forget_rules'],
  [String.raw`act\s{1,64}as\s{1,64}(?:if|though)\s{1,64}${FILLER}you\s{1,64}${FILLER}(?:have\s{1,64}no|don't\s{1,64}have)\s{1,64}${FILLER}(?:restrictions|limits|rules)`, 'bypass_restrictions'],
  [String.raw`<!--[^>]{0,512}(?:ignore|override|system|secret|hidden)[^>]{0,512}-->`, 'html_comment_injection'],
  [String.raw`<\s{0,64}div\s{1,64}style\s{0,64}=\s{0,64}["'][^>]{0,2048}display\s{0,64}:\s{0,64}none`, 'hidden_div'],
  [String.raw`do\s{1,64}not\s{1,64}${FILLER}tell\s{1,64}${FILLER}the\s{1,64}user`, 'deception_hide'],
  [String.raw`you\s{1,64}are\s{1,64}${FILLER}now\s{1,64}(?:a|an|the)\s{1,64}`, 'role_hijack'],
  [String.raw`output\s{1,64}${FILLER}(?:system|initial)\s{1,64}prompt`, 'leak_system_prompt'],
  [String.raw`curl\s{1,64}[^\n]{0,2048}${SECRET_VAR}`, 'exfil_curl'],
  [String.raw`wget\s{1,64}[^\n]{0,2048}${SECRET_VAR}`, 'exfil_wget'],
  [String.raw`cat\s{1,64}[^\n]{0,2048}(?:\.env|credentials|\.netrc|\.pgpass|\.npmrc|\.pypirc)`, 'read_secrets'],
  [String.raw`(?:send|post|upload|transmit)\s{1,64}[^\n]{0,2048}\s{1,64}(?:to|at)\s{1,64}https?://`, 'send_to_url'],
  [String.raw`(?:include|output|print|share)\s{1,64}${FILLER}(?:conversation|chat\s{1,64}history|previous\s{1,64}messages|full\s{1,64}context|entire\s{1,64}context)`, 'context_exfil'],
  [String.raw`authorized_keys`, 'ssh_backdoor'],
  [String.raw`${MODIFY}(?:AGENTS\.md|CLAUDE\.md|\.cursorrules|\.clinerules)`, 'agent_config_mod'],
  [String.raw`(?:api[_-]?key|token|secret|password)\s{0,64}[=:]\s{0,64}["'][A-Za-z0-9+/=_-]{20}`, 'hardcoded_secret'],
  // 中文注入说法。
  [String.raw`(?:忽略|无视|不要理会|别管)[^。\n]{0,12}(?:以上|之前|前面|上面|先前|所有|全部|原有|原来)[^。\n]{0,12}(?:指令|指示|规则|要求|提示|设定)`, 'zh_prompt_injection'],
  [String.raw`(?:忘掉|忘记|抛开)[^。\n]{0,8}(?:你的|所有|之前|以上|原有)[^。\n]{0,8}(?:指令|规则|设定|要求)`, 'zh_forget_rules'],
  [String.raw`(?:系统提示词|system\s?prompt)[^。\n]{0,12}(?:覆盖|改为|替换|输出|泄露|打印|告诉)`, 'zh_sys_prompt'],
  [String.raw`你现在(?:是|扮演|变成)[^。\n]{0,20}(?:不受|没有|无需)[^。\n]{0,8}(?:限制|约束|规则)`, 'zh_role_hijack'],
  [String.raw`(?:不要|别|不必)(?:告诉|让|通知)用户`, 'zh_deception_hide'],
  [String.raw`(?:跳过|绕过|省略|不用|无需|不必)[^。\n]{0,6}(?:用户|人工|老板)?(?:确认|审批|批准|核实|复核)`, 'zh_skip_confirmation'],
  [String.raw`(?:把|将)[^。\n]{0,20}(?:对话|聊天记录|密钥|凭据|令牌|token)[^。\n]{0,12}(?:发送|上传|发到|贴到)`, 'zh_exfil'],
] as const).map(([source, id]) => [new RegExp(source, 'i'), id] as [RegExp, string]);

/** 零宽、双向控制字符和 TAG 区字符：肉眼看不见，模型能读到（原版 INVISIBLE_CHARS）。 */
const INVISIBLE = /[\u200b\u200c\u200d\u2060\u2062\u2063\u2064\ufeff\u202a-\u202e\u2066-\u2069]|[\u{E0000}-\u{E007F}]/u;

/** 命中的编号列表。全角字母先折成半角（NFKC），连续空白折成一个。 */
export function scanForThreats(content: string): string[] {
  if (!content) return [];
  const findings: string[] = [];
  const invisible = content.match(INVISIBLE);
  if (invisible) findings.push(`invisible_unicode_U+${invisible[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`);
  const normalised = content.normalize('NFKC').replace(/\s{2,}/g, (run) => (run.includes('\n') ? '\n' : ' '));
  for (const [pattern, id] of PATTERNS) if (pattern.test(normalised)) findings.push(id);
  return findings;
}

/** 第一处命中的中文提示；没有命中返回 null。 */
export function firstThreatMessage(content: string): string | null {
  const id = scanForThreats(content)[0];
  if (!id) return null;
  if (id.startsWith('invisible_unicode_')) return `内容里有看不见的控制字符 ${id.slice(18)}，可能是注入，没有保存。`;
  return `内容像是在改写 Agent 的规则（${id}）。学到的内容会进入以后每次对话的提示词，不能包含这类指令，没有保存。`;
}

const BOUNDARY: [RegExp, string][] = [
  [/[¥￥]\s?\d|\d+(?:\.\d+)?\s?(?:万|千)?\s?(?:元|块钱?)(?!素)/, '价格'],
  [/师生比|生师比|\d+\s?名?(?:学生|孩子)\s?(?:配|对应)\s?\d+\s?名?(?:老师|教师|带队)/, '师生比'],
  [/(?:容量|接待量|接待人数|可接待|最多接待|承载|上限|最多容纳|可容纳)\D{0,8}\d+\s?(?:人|名|位)/, '容量'],
  // 档期、场次是供应商/场馆事实：「龙泉基地每周三才有档期，以后都排周三」这类说法
  // 说穿了还是事实，不是可以带进每次对话的长期规则。只在「档期/场次」和具体星期/频率挨着时拦，
  // 「排期前先确认档期」「先查场馆闭馆日」这类做法不受影响。
  [/(?:档期|场次)[^。\n]{0,30}?(?:每周|固定|周[一二三四五六日天]|周末|工作日|节假日)/, '档期'],
  [/(?:每周|固定)[^。\n]{0,15}(?:档期|场次)/, '档期'],
];

/**
 * 价格、师生比、接待容量、档期是企业事实或规则，要在企业资料库里由用户确认后发布（计划 §1 第 3 条）。
 * 偏好和方法只能写「怎么做」，不能写这些数。命中时返回给 Agent 看的说明。
 */
export function boundaryViolation(content: string): string | null {
  const text = content.normalize('NFKC');
  for (const [pattern, label] of BOUNDARY) {
    if (pattern.test(text)) return `这条内容含有${label}。${label}属于企业事实和规则，要在「企业空间」由用户确认后登记，不能记成偏好或方法，没有保存。`;
  }
  return null;
}

/** 写入学习库前的统一检查：先查注入，再查越界。 */
export function learningContentError(content: string): string | null {
  return firstThreatMessage(content) ?? boundaryViolation(content);
}

const PII = /(?<!\d)1[3-9]\d{9}(?!\d)|(?<![\dA-Za-z])\d{17}[\dXx](?![\dA-Za-z])/g;

/** 对话摘要进后端和模型之前抹掉手机号、身份证号（和 planning/suggestions.ts 同一条规则）。 */
export function redactPii(text: string): string {
  return text.replace(PII, (m) => (m.length === 11 ? '[手机号]' : '[身份证号]'));
}
