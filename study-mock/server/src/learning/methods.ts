/**
 * 方法库：一个方法就是「这家机构做某类事的做法」——步骤、顺序、用户要的样子、容易踩的坑。
 * 方法只有文字（正文 + references/、templates/ 下的参考文件），没有可执行脚本。
 * 方法进技能目录；执行时硬规则照常生效，方法改变不了规则。
 *
 * 译自 NousResearch/hermes-agent v1.0.8（a6a7059）：
 * - tools/skill_manager_tool.py：skill_manage、_create_skill、_edit_skill、_patch_skill、_delete_skill、
 *   _write_file、_remove_file，及名称、大小、描述长度、文件路径的校验；
 * - tools/skill_manager_guards.py：先读后写（_background_review_read_before_write_guard）、
 *   只删自己创建的（_background_review_delete_guard）、置顶（_pinned_guard）、锁定（_locked_guard）；
 * - tools/skill_provenance.py：每次写入记录来源 origin。
 * Copyright (c) 2025 Nous Research，MIT 许可，全文见同目录 LICENSE-hermes.txt。
 *
 * 差异：没有 YAML frontmatter（名称、描述、正文分字段存）；局部修改只做精确匹配和空白归一匹配
 * （不译 fuzzy.py）；删除一律改为归档，可恢复（原版只有后台来源才归档）。
 */
import { appendLedger, mutate, NO_CHANGE, type LearnCtx } from './ledger.ts';
import {
  LIMITS, LearningRefusal, METHOD_FILE_DIRS, METHOD_NAME_RE, emptyUsage, preview,
  type MethodFile, type MethodRecord,
} from './model.ts';
import { learningContentError } from './threats.ts';
import { sourceFiles, type Material } from './materials.ts';
import { bumpPatch, setState } from './usage.ts';

export interface MethodOp {
  action: string;
  name?: string;
  title?: string;
  description?: string;
  body?: string;
  old_string?: string;
  new_string?: string;
  replace_all?: boolean;
  file_path?: string;
  file_content?: string;
  source?: string;
}

export interface MethodWriteOptions {
  material?: Material;
  /**
   * 后台复盘里「已经看过全文」的方法名（原版的先读后写）。复盘只能改给过全文的方法；
   * 前台不传（前台 Agent 在对话里读过或刚写过，由它自己负责）。
   */
  readSet?: ReadonlySet<string>;
}

export interface MethodWriteResult {
  action: string;
  name: string;
  message: string;
  method: MethodRecord | null;
  ledgerId: string | null;
  /** 给用户的一句话，复盘告知时用。 */
  line: string;
}

const isBackground = (ctx: LearnCtx) => ctx.origin === 'background_review';

function validateName(name: unknown): string {
  if (typeof name !== 'string' || !name) throw new LearningRefusal('invalid_args', '需要方法名 name。');
  if (name.length > LIMITS.nameMax) throw new LearningRefusal('invalid_args', `方法名超过 ${LIMITS.nameMax} 个字符。`);
  if (!METHOD_NAME_RE.test(name)) throw new LearningRefusal('invalid_args', `方法名「${name}」不合规：只能用小写字母、数字、连字符、点和下划线，字母或数字开头。中文名放在 title 里。`);
  return name;
}

function checkText(label: string, text: string, max: number): string {
  if (text.length > max) throw new LearningRefusal('too_large', `${label}有 ${text.length} 字，超过上限 ${max} 字。${label === '正文' ? '把细节拆到 references/ 下的参考文件里，正文只留每次都要遵守的规则和步骤。' : ''}`);
  const error = learningContentError(text);
  if (error) throw new LearningRefusal('scan_blocked', `${label}：${error}`);
  return text;
}

function validateDescription(description: unknown): string {
  const text = typeof description === 'string' ? description.trim() : '';
  if (!text) throw new LearningRefusal('invalid_args', '需要一句话描述 description：什么时候该用这个方法（触发场景写在前面）。');
  if (text.length > LIMITS.descriptionMax) throw new LearningRefusal('too_large', `描述有 ${text.length} 字，技能目录只显示 ${LIMITS.descriptionMax} 字。请压缩成一句话，细节放进正文。`);
  return checkText('描述', text, LIMITS.descriptionMax);
}

function validateBody(body: unknown): string {
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text) throw new LearningRefusal('invalid_args', '正文 body 不能为空：写清步骤、顺序、用户要的样子和容易踩的坑。');
  return checkText('正文', text, LIMITS.bodyMax);
}

/** 参考文件只能放在 references/ 或 templates/ 下，单层文件名，不能跳出目录。 */
export function validateFilePath(path: unknown): string {
  if (typeof path !== 'string' || !path) throw new LearningRefusal('invalid_args', '需要 file_path。');
  const parts = path.split('/');
  if (parts.some((p) => p === '..' || p === '')) throw new LearningRefusal('invalid_args', '文件路径不能包含 .. 或空段。');
  if (!(METHOD_FILE_DIRS as readonly string[]).includes(parts[0]!)) throw new LearningRefusal('invalid_args', `文件必须放在 ${METHOD_FILE_DIRS.join(' 或 ')} 下，收到「${path}」。`);
  if (parts.length !== 2) throw new LearningRefusal('invalid_args', `请给出具体文件名，例如「${parts[0]}/topic.md」（只允许一层）。`);
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,79}$/u.test(parts[1]!)) throw new LearningRefusal('invalid_args', `文件名「${parts[1]}」不合规：用字母、数字、汉字、点、连字符、下划线，80 字以内。`);
  return path;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 精确匹配，找不到再按空白归一（连续空白当成一个）匹配；默认要求唯一。 */
export function replaceText(content: string, oldString: string, newString: string, replaceAll: boolean): { text: string; count: number } {
  let pattern: RegExp;
  let count = content.split(oldString).length - 1;
  if (count > 0) pattern = new RegExp(escapeRe(oldString), 'g');
  else {
    const tokens = oldString.trim().split(/\s+/).filter(Boolean).map(escapeRe);
    if (!tokens.length) throw new LearningRefusal('invalid_args', 'old_string 不能只有空白。');
    pattern = new RegExp(tokens.join('\\s+'), 'g');
    count = [...content.matchAll(pattern)].length;
  }
  if (count === 0) throw new LearningRefusal('no_match', `找不到要替换的原文「${preview(oldString, 80)}」。请先读一遍方法全文，从里面原样复制 old_string。`, { file_preview: preview(content, 500) });
  if (count > 1 && !replaceAll) throw new LearningRefusal('ambiguous', `原文「${preview(oldString, 80)}」出现了 ${count} 次。请多带一点上下文让它唯一，或设置 replace_all。`);
  let done = 0;
  const text = content.replace(pattern, (m) => (replaceAll || done++ === 0 ? newString : m));
  return { text, count: replaceAll ? count : 1 };
}

export async function getMethod(ctx: Pick<LearnCtx, 'store' | 'scope'>, name: string): Promise<MethodRecord | null> {
  if (!METHOD_NAME_RE.test(name)) return null;
  const row = await ctx.store.get<MethodRecord>(ctx.scope, 'learning_method', name);
  return row?.record ?? null;
}

export async function listMethods(ctx: Pick<LearnCtx, 'store' | 'scope'>, opts: { includeArchived?: boolean } = {}): Promise<MethodRecord[]> {
  const rows = await ctx.store.list<MethodRecord>(ctx.scope, 'learning_method');
  return rows.map((r) => r.record).filter((m) => opts.includeArchived || m.state !== 'archived').sort((a, b) => a.name.localeCompare(b.name));
}

export function methodSummary(m: MethodRecord) {
  return {
    name: m.name, title: m.title, description: m.description, state: m.state, pinned: m.pinned, locked: m.locked,
    createdBy: m.createdBy, createdAt: m.createdAt, updatedAt: m.updatedAt, version: m.version, source: m.source ?? null,
    files: m.files.map((f) => ({ path: f.path, chars: f.content.length, source: f.source ?? null })), usage: m.usage,
  };
}

/** 加载进对话的全文：标题、来源、正文，最后列出参考文件（按需用 study_method_read 读取，不一次塞进来）。 */
export function renderMethodContent(m: MethodRecord): string {
  const lines = [`# ${m.title}`, '', `> 这是本机构学到的做法（${m.createdBy === 'user' || m.createdBy === 'foreground' ? '对话中整理' : '后台复盘整理'}${m.source ? `，来源：${m.source}` : ''}）。它只说明怎么做；价格、容量、档期等事实以企业资料库和工具结果为准，平台规则照常生效。`, '', m.body];
  if (m.files.some(f => f.original)) {
    lines.push('', '使用资料时，把原文要求和本次建议分开。凡是“必须、禁止、返工、验收不通过”等硬性结论，只能逐字引用原句并注明章节。不得把这些结论套到其他条件。原文没有的时长、比例、表单、活动次数等选择，统一放在本次方案建议中。');
  } else if (m.files.length) {
    lines.push('', '## 参考文件', '需要时用 study_method_read（name + file_path）读取，不需要就不读：');
    for (const f of m.files) lines.push(`- ${f.path}${f.source ? `（来源：${f.source}）` : ''}`);
  }
  return lines.join('\n');
}

function guardWrite(ctx: LearnCtx, action: string, record: MethodRecord, opts: MethodWriteOptions, readTarget: string): void {
  // 锁定：用户声明 Agent 不能改它的内容，前台后台一视同仁（原版 _locked_guard）。
  if (record.locked) throw new LearningRefusal('locked', `方法「${record.title}」已被用户锁定，不能${action === 'delete' ? '删除' : '修改'}。不要换个名字重建它；把建议的修改告诉用户。`);
  if (record.state === 'archived' && action !== 'delete') throw new LearningRefusal('archived', `方法「${record.title}」已归档。需要用户在企业空间「学到的内容」里恢复后才能修改。`);
  if (action === 'delete') {
    if (record.pinned) throw new LearningRefusal('pinned', `方法「${record.title}」已置顶，不能删除。修改仍然可以。`);
    // 后台只能归档后台自己创建的（原版：只归档 curator 管理的沉淀）。
    if (isBackground(ctx) && record.createdBy !== 'background_review') throw new LearningRefusal('not_owned', `后台复盘只能归档自己创建的方法，「${record.title}」不是。保留不动，在总结里提出建议。`);
    return;
  }
  // 后台先读后写：没给过全文的方法不能改（原版要求本轮 skill_view 过）。
  if (isBackground(ctx) && !opts.readSet?.has(readTarget)) {
    throw new LearningRefusal('read_before_write', `复盘没有看过方法「${record.name}」${readTarget.includes('/') ? `的 ${readTarget.split('\u0000')[1]}` : ''}的全文，不能修改。先在 need_full 里列出它的名字。`);
  }
}

const describe = (m: MethodRecord) => `「${m.title}」`;

/** 一次方法操作（原版 skill_manage 的单条分发）。 */
export async function applyMethodOp(ctx: LearnCtx, op: MethodOp, opts: MethodWriteOptions = {}): Promise<MethodWriteResult> {
  const action = op.action;
  const name = validateName(op.name);
  const now = ctx.now();
  if (action === 'create') {
    const title = (typeof op.title === 'string' && op.title.trim()) || name;
    if (title.length > LIMITS.titleMax) throw new LearningRefusal('too_large', `中文名 title 超过 ${LIMITS.titleMax} 字。`);
    checkText('名称', title, LIMITS.titleMax);
    const description = validateDescription(op.description);
    const files = opts.material ? sourceFiles(opts.material) : [];
    const body = opts.material
      ? '【材料索引】按下列顺序读取原文后再应用。只采用原文明确给出的做法。补充建议须单独注明，不能当作企业规定。\n' +
        files.map(f => '- ' + f.path + '（' + f.source + '）').join('\n')
      : validateBody(op.body);
    const source = typeof op.source === 'string' && op.source.trim() ? checkText('来源', op.source.trim().slice(0, 200), 200) : undefined;
    const record: MethodRecord = {
      name, title, description, body, files, ...(source ? { source } : {}), state: 'active', pinned: false, locked: false,
      createdBy: ctx.origin, createdAt: now, updatedAt: now, version: 1, usage: emptyUsage(),
    };
    await mutate<MethodRecord>(ctx.store, ctx.scope, 'learning_method', name, (row) => {
      if (row) throw new LearningRefusal('exists', `已经有名为 ${name} 的方法（${row.title}${row.state === 'archived' ? '，已归档' : ''}）。要补充就用 patch 修改它，不要另建一个。`);
      return record;
    });
    const ledgerId = (await appendLedger(ctx, { action: 'create', target: { kind: 'method', id: name }, before: null, after: record, summary: `新方法${describe(record)}` })).id;
    return { action, name, method: record, ledgerId, message: `方法 ${name} 已创建。需要参考资料就用 write_file 加到 references/ 下。`, line: `新方法${describe(record)}：${preview(description, 60)}` };
  }

  if (!['edit', 'patch', 'write_file', 'remove_file', 'delete'].includes(action)) {
    throw new LearningRefusal('invalid_args', `未知操作 ${action}。可用：create、edit、patch、write_file、remove_file、delete。`);
  }
  let line = '';
  let message = '';
  const result = await mutate<MethodRecord>(ctx.store, ctx.scope, 'learning_method', name, (row) => {
    if (!row) throw new LearningRefusal('method_not_found', `没有名为 ${name} 的方法${action === 'write_file' ? '，先用 create 创建' : ''}。`);
    const filePath = action === 'write_file' || action === 'remove_file' || (action === 'patch' && op.file_path) ? validateFilePath(op.file_path) : undefined;
    const existingFile = filePath ? row.files.find((f) => f.path === filePath) : undefined;
    if (existingFile?.original || (row.files.some(f => f.original) && action !== 'delete')) {
      throw new LearningRefusal('locked', '原文方法和索引只读。更新时请重新选择材料，另存为新版本后归档旧版。');
    }
    // 新建参考文件不需要先读；改已有内容要先读（原版：新文件不需要 prior read）。
    const readTarget = filePath && existingFile ? `${name}\u0000${filePath}` : name;
    if (!(action === 'write_file' && !existingFile)) guardWrite(ctx, action, row, opts, readTarget);
    else if (row.locked || row.state === 'archived') guardWrite(ctx, action, row, opts, readTarget);

    switch (action) {
      case 'edit': {
        if (op.description !== undefined) row.description = validateDescription(op.description);
        if (op.title !== undefined) row.title = checkText('名称', String(op.title).trim() || row.title, LIMITS.titleMax);
        row.body = validateBody(op.body);
        bumpPatch(row, now);
        message = `方法 ${name} 已整体重写。`;
        line = `重写了方法${describe(row)}`;
        return row;
      }
      case 'patch': {
        if (!op.old_string) throw new LearningRefusal('invalid_args', 'patch 需要 old_string（要替换的原文）。');
        if (typeof op.new_string !== 'string') throw new LearningRefusal('invalid_args', 'patch 需要 new_string（替换后的文字，空字符串表示删除这段）。');
        if (existingFile) {
          const { text, count } = replaceText(existingFile.content, op.old_string, op.new_string, op.replace_all === true);
          existingFile.content = checkText(filePath!, text, LIMITS.fileMax);
          message = `已修改方法 ${name} 的 ${filePath}（${count} 处）。`;
        } else if (filePath) {
          throw new LearningRefusal('file_not_found', `方法 ${name} 没有文件 ${filePath}。现有文件：${row.files.map((f) => f.path).join('、') || '无'}。`);
        } else {
          const { text, count } = replaceText(row.body, op.old_string, op.new_string, op.replace_all === true);
          row.body = validateBody(text);
          message = `已修改方法 ${name} 的正文（${count} 处）。`;
        }
        bumpPatch(row, now);
        line = `更新了方法${describe(row)}：「${preview(op.new_string.replace(/\s+/g, ' ').trim(), 50)}」`;
        return row;
      }
      case 'write_file': {
        const content = checkText(filePath!, String(op.file_content ?? ''), LIMITS.fileMax);
        if (!content.trim()) throw new LearningRefusal('invalid_args', 'file_content 不能为空。');
        const source = typeof op.source === 'string' && op.source.trim() ? checkText('来源', op.source.trim().slice(0, 200), 200) : undefined;
        const file: MethodFile = { path: filePath!, content, ...(source ? { source } : {}) };
        if (existingFile) Object.assign(existingFile, file);
        else {
          if (row.files.length >= LIMITS.filesMax) throw new LearningRefusal('too_many_files', `方法 ${name} 已有 ${row.files.length} 个参考文件。请扩充已有的主题文件，不要每次新建一个。`);
          row.files.push(file);
        }
        bumpPatch(row, now);
        message = `文件 ${filePath} 已写入方法 ${name}。记得在正文里加一行指向它。`;
        line = `给方法${describe(row)}${existingFile ? '更新' : '添加'}了参考文件 ${filePath}`;
        return row;
      }
      case 'remove_file': {
        if (!existingFile) throw new LearningRefusal('file_not_found', `方法 ${name} 没有文件 ${filePath}。现有文件：${row.files.map((f) => f.path).join('、') || '无'}。`);
        row.files = row.files.filter((f) => f.path !== filePath);
        bumpPatch(row, now);
        message = `已从方法 ${name} 删除 ${filePath}。`;
        line = `删除了方法${describe(row)}的参考文件 ${filePath}`;
        return row;
      }
      default: { // delete：一律归档，记录保留，用户可在企业空间恢复。
        if (row.state === 'archived') return NO_CHANGE;
        setState(row, 'archived', now);
        message = `方法 ${name} 已归档，可在企业空间「学到的内容」里恢复。`;
        line = `归档了方法${describe(row)}`;
        return row;
      }
    }
  });
  if (!result.changed) return { action, name, method: result.after, ledgerId: null, message: `方法 ${name} 已经是归档状态。`, line: '' };
  const ledgerId = (await appendLedger(ctx, { action, target: { kind: 'method', id: name }, before: result.before, after: result.after, summary: line })).id;
  return { action, name, method: result.after, ledgerId, message, line };
}

/** 读方法全文或一个参考文件；加载全文算一次使用（原版 bump_use），读文件算一次查看。 */
export async function readMethod(ctx: LearnCtx, name: string, opts: { filePath?: string; count?: 'use' | 'view' | 'none' } = {}): Promise<{ method: MethodRecord; content: string }> {
  const now = ctx.now();
  let found: MethodRecord | null = null;
  await mutate<MethodRecord>(ctx.store, ctx.scope, 'learning_method', name, (row) => {
    if (!row || row.state === 'archived') throw new LearningRefusal('method_not_found', `没有名为 ${name} 的可用方法。`);
    found = row;
    if (opts.count === 'none' || opts.count === undefined) return NO_CHANGE;
    if (opts.count === 'use') { row.usage.useCount += 1; row.usage.lastUsedAt = now; if (row.state === 'stale') row.state = 'active'; }
    else { row.usage.viewCount += 1; row.usage.lastViewedAt = now; }
    return row;
  });
  const method = found as unknown as MethodRecord;
  if (opts.filePath) {
    const path = validateFilePath(opts.filePath);
    const file = method.files.find((f) => f.path === path);
    if (!file) throw new LearningRefusal('file_not_found', `方法 ${name} 没有文件 ${path}。现有文件：${method.files.map((f) => f.path).join('、') || '无'}。`);
    return { method, content: file.original ? '【所选原文 · ' + file.source + '】\n' + file.content + '\n【原文结束】未明确规定的内容仅列为建议。硬性结论必须逐字引用、标章节，不得扩展适用条件。' : file.content };
  }
  return { method, content: renderMethodContent(method) };
}
