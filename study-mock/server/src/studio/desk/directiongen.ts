/**
 * 方向卡动态生成（ADR 0014 第一步）：风格从代码枚举变为简报驱动的数据。
 *
 * 生成路径：简报字段（有多少算多少，不要求已确认）→ 文字模型 → 结构校验与配色校正 →
 * 按简报版本缓存。模型不可用、超时或输出不合格时退回场景中性的静态方向卡——
 * 静态卡是新写的通用卡，不是海河漫游/津夜寻光/自然笔记那三张天津卡。
 * 排版几何（composition）与字体层级（hierarchy）由程序按模板和字体派生，不信模型。
 */
import { correctPalette, neutralTriple } from './paletteFix.ts';
import { findInventedFacts } from '../../visual/model.ts';
import { callTextLlm, salvageJson, studioLlmConfig, textLlmConfigured } from '../../plans/llm.ts';
import { createHash } from 'node:crypto';
import type { Brief } from './brief.ts';
import type { Direction } from './visual.ts';

export const SCENE_TYPES = ['自然生态', '城市人文', '历史文化', '红色教育', '科学探索', '农耕劳动', '体育户外', '高校名企'] as const;
export type SceneType = typeof SCENE_TYPES[number];

/** 缓存与元信息里的方向包。sceneType 为 null 表示场景中性的静态兜底卡。 */
export interface DirectionPack {
  sceneType: SceneType | null;
  directions: Direction[];
  sparse: boolean;
}

/** 排版几何只描述怎么摆，本身没有场景含义。 */
const COMPOSITIONS = { ridge: '左上题名', orbit: '聚焦光环', folio: '两侧框景' } as const;

/** 字体层级由程序和模板、字体决定。模板 x 字体各不相同，保证三张卡的层级文案互不相同。 */
const HIERARCHIES: Record<Direction['template'], Record<Direction['font'], string>> = {
  ridge: { serif: '宋体题名配小字落款', sans: '黑体题名配强调色引题' },
  orbit: { serif: '宋体主名配衬线副题', sans: '黑体标题配强调色副题' },
  folio: { serif: '宋体题签配两侧落款', sans: '黑体题名配框景副题' },
};

// 文案长度上限。方向名要印上卡片，母题是构图提示，推荐理由是一两句话。
const LIMITS = { name: 12, motif: 20, reason: 80 } as const;

type Fields = Brief['fields'];

function titleOf(fields: Fields) {
  return fields.theme.value || fields.name.value;
}

function subtitleOf(fields: Fields) {
  return [fields.school.value, fields.location.value, fields.activityDate.value].filter(Boolean).join(' · ');
}

/**
 * 场景中性的静态兜底方向。母题是行囊、放大镜、旗帜这类通用研学物件，
 * 不编码任何具体场景、城市、海岸或游船灯塔摩天轮意象；推荐理由沿用旧卡的题名引用方式。
 */
export function fallbackDirections({ fields }: Brief): Direction[] {
  const title = titleOf(fields);
  const subtitle = subtitleOf(fields);
  return [
    {
      template: 'ridge', art: 'typography', name: '研学行记', title, subtitle, font: 'serif',
      palette: ['#1f4e5f', '#c2602a', '#f7f1e3'],
      composition: COMPOSITIONS.ridge, motif: '行囊与路标', hierarchy: HIERARCHIES.ridge.serif,
      reason: '以行路与记录为主线，用「' + title + '」串起一路的观察与收获。',
    },
    {
      template: 'orbit', art: 'typography', name: '聚焦探索', title, subtitle, font: 'sans',
      palette: ['#fff2d0', '#fcb650', '#142654'],
      composition: COMPOSITIONS.orbit, motif: '放大镜与笔记', hierarchy: HIERARCHIES.orbit.sans,
      reason: '把视线收拢到「' + title + '」这一个问题上，适合任务驱动的探究式行程。',
    },
    {
      template: 'folio', art: 'typography', name: '成长印迹', title, subtitle, font: 'serif',
      palette: ['#174e3a', '#397548', '#f8f6df'],
      composition: COMPOSITIONS.folio, motif: '旗帜与集章', hierarchy: HIERARCHIES.folio.serif,
      reason: '用旗帜和集章标记「' + title + '」的每一站，适合分段打卡式的行程安排。',
    },
  ];
}

/** 简报里能告诉模型的全部事实。确认状态不影响生成，有多少算多少。 */
function briefFacts(brief: Brief): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, field] of Object.entries(brief.fields)) {
    const value = field.value.trim();
    if (value) out[field.label] = value.slice(0, 200);
  }
  return out;
}

/**
 * 方向卡过期判定的指纹。brief.version 只随项目与策划来源变化，手改简报不动它——
 * 而生成读的是字段当前值，所以缓存的新鲜度按全部字段当前值计算，手改同样触发过期标记。
 * 哈希的输入必须与提示词读到的值一致：briefFacts 截断到 200 字，第 200 字之后的修改
 * 不改变生成输入，也不该把方向卡标记为过期。
 */
export function inputVersionOf(brief: Brief): string {
  const values = Object.entries(brief.fields).map(([key, field]) => [key, field.value.trim().slice(0, 200)]);
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

/** 主题、目的地、使用场景、课程这些场景信息字段都空或近乎为空时，生成场景中性的通用方向。 */
export function sparseBrief(brief: Brief): boolean {
  const informative = [brief.fields.theme, brief.fields.location, brief.fields.scene, brief.fields.courses]
    .map(f => f.value.trim()).join('');
  return informative.length < 6;
}

function cap(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  return Array.from(trimmed).length > max ? Array.from(trimmed).slice(0, max).join('') : trimmed;
}

class InvalidGeneration extends Error {}

const TEMPLATE_ORDER: Direction['template'][] = ['ridge', 'orbit', 'folio'];

/**
 * 校验并规整模型输出，任何一项不合格都抛 InvalidGeneration——由调用方退回静态卡，
 * 与 visual/model.ts 的「不做挑能用的部分拼进去」一致。
 * 唯一的确定性修复是模板去重：模型重复或漏标模板时按 ridge/orbit/folio 顺序重新分配。
 */
export function validateDirections(raw: unknown, brief: Brief): DirectionPack {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new InvalidGeneration('方向卡输出不是结构化内容');
  const root = raw as Record<string, unknown>;
  if (!SCENE_TYPES.includes(root.sceneType as SceneType)) throw new InvalidGeneration('场景类型不在受控枚举内');
  if (!Array.isArray(root.directions) || root.directions.length !== 3) throw new InvalidGeneration('方向卡必须是三张');
  const known = Object.values(briefFacts(brief)).join(' ');
  const used = new Set<Direction['template']>();
  const directions = (root.directions as unknown[]).map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw new InvalidGeneration('方向卡需要是对象');
    const row = entry as Record<string, unknown>;
    const template = TEMPLATE_ORDER.includes(row.template as Direction['template']) && !used.has(row.template as Direction['template'])
      ? row.template as Direction['template']
      : TEMPLATE_ORDER.find(t => !used.has(t))!;
    used.add(template);
    const name = cap(row.name, LIMITS.name);
    const motif = cap(row.motif, LIMITS.motif);
    const reason = cap(row.reason, LIMITS.reason);
    if (!name || !motif || !reason) throw new InvalidGeneration('方向名、母题和推荐理由不能为空');
    // 方向卡文案只描述风格：编造的校名、日期、电话或想画进图里的文字一律整份作废。
    // 引述不算编造：日期、电话、网址形状的片段若逐字出现在简报事实里（如活动日期），
    // 是模型在复述项目信息而非虚构，按命中字面量是否属于已知事实过滤。
    for (const [what, content] of [['方向名', name], ['母题', motif], ['推荐理由', reason]] as const) {
      const invented = findInventedFacts(content, known).filter(literal => !known.includes(literal));
      if (invented.length) throw new InvalidGeneration(what + '里出现了没有提供的信息：' + invented.join('、'));
    }
    if (row.font !== 'serif' && row.font !== 'sans') throw new InvalidGeneration('字体只能是 serif 或 sans');
    const font = row.font as Direction['font'];
    const rawPalette = Array.isArray(row.palette) ? row.palette : [];
    const corrected = correctPalette(rawPalette[0], rawPalette[1], rawPalette[2]) ?? [...neutralTriple];
    return {
      template, art: 'typography' as const, sceneType: root.sceneType as string,
      name, title: titleOf(brief.fields), subtitle: subtitleOf(brief.fields),
      font, palette: corrected as Direction['palette'],
      composition: COMPOSITIONS[template], motif, reason, hierarchy: HIERARCHIES[template][font],
    };
  });
  return { sceneType: root.sceneType as SceneType, directions, sparse: sparseBrief(brief) };
}

function prompt(brief: Brief, sparse: boolean) {
  const facts = briefFacts(brief);
  const lines = Object.entries(facts).map(([label, value]) => `${label}：${value}`).join('\n');
  return {
    system: '你是研学物料的视觉风格策划。只输出 JSON，不输出任何解释。',
    user: `根据下面的项目简报，为物料设计台生成三张视觉方向卡。

简报字段（有多少算多少，可能不全）：
${lines || '（简报几乎为空）'}

要求：
1. 从受控场景类型中选一个最贴合的主场景：${SCENE_TYPES.join('、')}。${
  sparse ? '这份简报几乎没有场景信息：生成场景中性的通用方向，不猜测具体环境。' : '拿不准时选最接近的一类，不要并列多个。'}
2. 恰好三张方向卡，模板分别用 ridge、orbit、folio 各一次。三张卡的母题要互不相同，由你自由组合研学相关物件或意象，但不要出现游船、灯塔、摩天轮这类特定城市景观。
3. 每张卡给出：name（方向名，不超过${LIMITS.name}字）、motif（母题，不超过${LIMITS.motif}字）、reason（推荐理由，一两句话，可以引用项目名称，不超过${LIMITS.reason}字）、font（serif 或 sans）、palette（三个 hex 颜色，角色依次是浓墨、强调、纸色）。
4. 不许编造简报里没有的学校名、日期、电话、网址等事实；不要写想画进图里的文字。
5. 只输出 JSON：{"sceneType":"…","directions":[{"template":"ridge","name":"…","motif":"…","reason":"…","font":"serif","palette":["#……","#……","#……"]},…]}`,
  };
}

export type DirectionLlm = (opts: { system: string; user: string }) => Promise<{ content: string }>;

/**
 * 跑一次生成。未配置模型立刻抛错（不发起网络请求）；上游失败、超时、解析或校验失败同样抛错，
 * 由调用方退回静态卡。超时沿用 callTextLlm 默认的 30 秒——方向卡在 GET 请求里惰性生成。
 */
export async function generateDirections(brief: Brief, callLlm?: DirectionLlm): Promise<DirectionPack> {
  const call = callLlm ?? (async (opts: { system: string; user: string }) => {
    if (!textLlmConfigured(studioLlmConfig())) throw new InvalidGeneration('文本模型服务未配置');
    return callTextLlm({ ...opts, cfg: studioLlmConfig() });
  });
  const sparse = sparseBrief(brief);
  const input = prompt(brief, sparse);
  const result = await call(input);
  const parsed = salvageJson(result.content);
  if (!parsed) throw new InvalidGeneration('方向卡输出不是 JSON');
  return validateDirections(parsed, brief);
}

/** 静态兜底卡老化后重试生成的间隔：一天。模型恢复后方向卡自动升级，不需要人工干预。 */
export const FALLBACK_RETRY_MS = 24 * 60 * 60 * 1000;

export function shouldRetryFallback(source: string, generatedAt: number, now: number): boolean {
  return source === 'fallback' && now - generatedAt >= FALLBACK_RETRY_MS;
}

interface CacheRow {
  briefVersion: string;
  source: string;
  generatedAt: number;
  payload: string;
}

interface CacheStore {
  readDirections(project: string): CacheRow | null;
  upsertDirections(project: string, briefVersion: string, source: string, generatedAt: number, payload: string): void;
}

export interface ResolvedDirections extends DirectionPack {
  source: string;
  briefVersion: string;
  generatedAt: number;
  /** 生成这批方向时读取的简报字段值指纹；与当前简报的指纹不一致即过期。 */
  inputVersion: string | null;
  /**
   * 这批方向内容的指纹：生成时刻 + 内容哈希。与简报指纹无关——简报不变而手动重新生成时
   * inputVersion 不动，这个指纹会变；确认主视觉按它核对客户端预览的确实是当前这批方向。
   */
  fingerprint: string;
  stale: boolean;
}

/** 同一份生成结果的元信息，payload 仅供落缓存。 */
type Annotated = Omit<ResolvedDirections, 'stale' | 'inputVersion'> & { inputVersion: string; payload: string };
type FlightResult = Omit<Annotated, 'payload'>;

// 同一进程内同一项目的惰性生成只跑一次：并发 GET 共享同一个 Promise。
// 手动重新生成不进这张表——它独立跑自己的产出，也不许别的请求搭它的航班。
interface Flight {
  /** lazy：惰性生成航班，重生成发起时它被接管作废；regen：权威航班，后来者共享。 */
  kind: 'lazy' | 'regen';
  task: Promise<FlightResult>;
}

const inflight = new WeakMap<CacheStore, Map<string, Flight>>();

function directionsFingerprint(generatedAt: number, pack: DirectionPack): string {
  const content = createHash('sha256')
    .update(JSON.stringify({ sceneType: pack.sceneType, directions: pack.directions, sparse: pack.sparse }))
    .digest('hex');
  return generatedAt + ':' + content;
}

function parseRow(row: CacheRow): (Omit<FlightResult, 'inputVersion'> & { inputVersion: string | null }) | null {
  try {
    const payload = JSON.parse(row.payload) as (Partial<DirectionPack> & { inputVersion?: string }) | null;
    if (!payload || !Array.isArray(payload.directions) || payload.directions.length !== 3) return null;
    const pack = {
      sceneType: payload.sceneType ?? null, directions: payload.directions as DirectionPack['directions'],
      sparse: payload.sparse === true,
    };
    // 指纹由行内容派生，不依赖缓存行是否写过这个字段。
    return {
      ...pack, source: row.source, briefVersion: row.briefVersion, generatedAt: row.generatedAt,
      inputVersion: typeof payload.inputVersion === 'string' ? payload.inputVersion : null,
      fingerprint: directionsFingerprint(row.generatedAt, pack),
    };
  } catch {
    return null;
  }
}

async function produce(brief: Brief): Promise<DirectionPack> {
  try {
    return await generateDirections(brief);
  } catch {
    return { sceneType: null, directions: fallbackDirections(brief), sparse: sparseBrief(brief) };
  }
}

/** 按发起生成的简报收进元信息：缓存写入与返回值只认这一份简报，搭航班的请求不改写它。 */
function annotate(brief: Brief, pack: DirectionPack): Annotated {
  const source = pack.sceneType ? 'generated' : 'fallback';
  const inputVersion = inputVersionOf(brief);
  const generatedAt = Date.now();
  const payload = JSON.stringify({ sceneType: pack.sceneType, directions: pack.directions, sparse: pack.sparse, inputVersion });
  return {
    ...pack, source, briefVersion: brief.version, generatedAt, inputVersion, payload,
    fingerprint: directionsFingerprint(generatedAt, pack),
  };
}

/** 落缓存失败不拖垮读取：方向已经生成出来，按未缓存的结果返回即可，不写日志避免带出内容。 */
function persist(store: CacheStore, projectId: string, annotated: Annotated): FlightResult {
  try {
    store.upsertDirections(projectId, annotated.briefVersion, annotated.source, annotated.generatedAt, annotated.payload);
  } catch { /* 缓存写失败按未缓存返回 */ }
  const { payload: _payload, ...rest } = annotated;
  void _payload;
  return rest;
}

function dropPayload(annotated: Annotated): FlightResult {
  const { payload: _payload, ...rest } = annotated;
  void _payload;
  return rest;
}

async function generate(store: CacheStore, projectId: string, brief: Brief): Promise<FlightResult> {
  let byProject = inflight.get(store);
  if (!byProject) inflight.set(store, byProject = new Map());
  const registered = byProject.get(projectId);
  let pending = registered?.task;
  if (!pending) {
    // 航班内部完成产出和落库，全部用发起者的简报：搭航班的请求共享同一份结果，
    // 绝不以自己的简报重复落库（否则元信息嵌入的是搭机者指纹，内容却是发起者的）。
    // definite assignment：任务体在首个 await 之后才可能读 task，而 await 一律让出微任务，赋值早已完成。
    let task!: Promise<FlightResult>;
    task = (async () => {
      try {
        const pack = await produce(brief);
        const annotated = annotate(brief, pack);
        // 落库前核对身份：手动重新生成已经接管了这个项目，本航班的结果只能返回、不能覆盖缓存。
        if (byProject!.get(projectId)?.task === task) return persist(store, projectId, annotated);
        return dropPayload(annotated);
      } catch {
        // 防线：产出失败已折成兜底卡，这里只兜意料外的异常，保证航班承诺永不拒绝。
        return dropPayload(annotate(brief, { sceneType: null, directions: fallbackDirections(brief), sparse: sparseBrief(brief) }));
      }
    })();
    pending = task;
    byProject.set(projectId, { kind: 'lazy', task });
    // 完成后放行下一次生成；若已被重新生成接管则登记早已移除，这里不动它。
    void task.finally(() => {
      if (byProject!.get(projectId)?.task === task) byProject!.delete(projectId);
    });
  }
  return pending;
}

/** 过期只看字段值指纹：简报手动修改不改变 brief.version，但改变生成读取的输入。 */
function staleOf(inputVersion: string | null, brief: Brief): boolean {
  return inputVersion !== inputVersionOf(brief);
}

// 起稿只读已有方向，缓存缺失也不触发模型、重试或落库。
export function readDirections(store: CacheStore, projectId: string, brief: Brief): ResolvedDirections {
  const row = store.readDirections(projectId);
  const cached = row && parseRow(row);
  const pack = cached || dropPayload(annotate(brief, {sceneType:null,directions:fallbackDirections(brief),sparse:sparseBrief(brief)}));
  return {...pack, stale:staleOf(pack.inputVersion,brief)};
}

/**
 * 按简报版本解析方向卡：有缓存直接读（简报变了只标记 stale、不自动刷新）；
 * 没有缓存或兜底卡老化到期时走生成，结果落缓存。缓存表在版本链之外，读写不碰修订号。
 * 生成路径同样按响应时刻的简报指纹计算过期：发起者必然新鲜，
 * 搭航班的请求若简报与发起者不同，拿到的结果对它而言就是过期的。
 */
export async function resolveDirections(store: CacheStore, projectId: string, brief: Brief): Promise<ResolvedDirections> {
  const row = store.readDirections(projectId);
  const cached = row && parseRow(row);
  if (cached && !shouldRetryFallback(cached.source, cached.generatedAt, Date.now())) {
    return { ...cached, stale: staleOf(cached.inputVersion, brief) };
  }
  // 没有缓存走首次生成；兜底卡老化到期则重试——模型恢复后自动升级，失败则重落兜底卡并重置计时。
  const fresh = await generate(store, projectId, brief);
  return { ...fresh, stale: staleOf(fresh.inputVersion, brief) };
}

/**
 * 手动重新生成：丢弃缓存强制跑一遍，不进也不搭惰性生成的航班。
 * 并发的惰性航班可以继续跑完，但它的落库会在身份核对时被丢弃——重新生成是权威结果：
 * 登记开始前先接管（移除在飞的惰性登记），落库前再清一次登记，
 * 使重新生成期间新起的惰性航班同样只能返回、不能覆盖本次结果。
 * 失败时同样落兜底卡——用户看到的是方向，不是报错。
 */
export async function regenerateDirections(store: CacheStore & { deleteDirections(project: string): void }, projectId: string, brief: Brief): Promise<ResolvedDirections> {
  // 并发的重生成搭同一趟权威航班：两个标签页同时点重新生成是同一个意图、同一份简报，
  // 各跑各的会让先完成的调用方拿到永不落库的孤儿结果，随后的确认必被指纹拒掉。
  // 惰性航班不在此列——重生成的语义就是丢弃缓存强制新鲜生成，绝不搭在飞的惰性生成。
  const existing = inflight.get(store)?.get(projectId);
  if (existing?.kind === 'regen') return { ...await existing.task, stale: false };
  store.deleteDirections(projectId);
  // 重新生成登记为权威航班：在飞的惰性航班落库时身份核对失败被丢弃；
  // 窗口内新到的惰性请求搭这趟航班共享结果——它就是这个项目当前想要的内容。
  let byProject = inflight.get(store);
  if (!byProject) inflight.set(store, byProject = new Map());
  let task!: Promise<FlightResult>;
  task = (async () => {
    try {
      const annotated = annotate(brief, await produce(brief));
      if (byProject!.get(projectId)?.task === task) return persist(store, projectId, annotated);
      return dropPayload(annotated);
    } catch {
      // 防线与惰性航班一致：产出失败已折成兜底卡，这里只兜意料外的异常。
      return dropPayload(annotate(brief, { sceneType: null, directions: fallbackDirections(brief), sparse: sparseBrief(brief) }));
    }
  })();
  byProject.set(projectId, { kind: 'regen', task });
  void task.finally(() => {
    if (byProject!.get(projectId)?.task === task) byProject!.delete(projectId);
  });
  return { ...await task, stale: false };
}
