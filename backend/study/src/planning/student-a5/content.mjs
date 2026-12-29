// Pure boundary for a student-only booklet. No providers, database, file IO or environment access.
// The source is the server's projection of approved project facts, never the model's payload.
const object = (properties, optional = []) => ({
  type: 'object', additionalProperties: false, properties,
  required: Object.keys(properties).filter(key => !optional.includes(key)),
});
const text = (maxLength, minLength = 1) => ({type:'string', minLength, maxLength});
const list = (items, maxItems, minItems = 0) => ({type:'array', items, minItems, maxItems});
const id = {...text(96), pattern: '^[-A-Za-z0-9_]+$'};
const stationId = {...id,maxLength:64};
const revision = {type:'integer', minimum:0, maximum:Number.MAX_SAFE_INTEGER};
const nullable = rule => ({...rule, type:['string','null']});
const facts = {
  projectId: id, sourceRevision: revision, title: text(26), grade: text(12),
  date: nullable({...text(10), pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'}),
  venue: nullable(text(36)), checklist: list(text(36),8), safety: list(text(54),6),
  schedule: list(object({time: {...text(5),pattern:'^([01][0-9]|2[0-3]):[0-5][0-9]$'},activity:text(32)}),8),
  pending: list(text(96),12),
};
const station = object({
  id:stationId, title:text(14), goal:text(42,0), question:text(42,0),
  steps:list(text(36),3), evidencePrompt:text(44,0), recordPrompts:list(text(42),3),
  safety:text(40,0), illustrationBrief:text(300,0),
},['safety','illustrationBrief']);
const freeze = node => {
  if (node && typeof node === 'object' && !Object.isFrozen(node)) {
    for (const child of Object.values(node)) freeze(child);
    Object.freeze(node);
  }
  return node;
};
// This is the only shape an authoring Agent proposes. Critical facts are supplied by the host.
export const studentSelectionSchema = freeze(object({
  stations:list(station,5,1), reflectionPrompts:list(text(44),3),
}));
export const studentBookDraftSchema = freeze(object({
  schemaVersion:{const:1}, draftRevision:revision, ...facts, ...studentSelectionSchema.properties,
}));
const confirmed = Object.fromEntries(['date','venue','meetingPoint','safety'].map(k=>[k,{type:'boolean'}]));
const sourceSchema = freeze(object({
  ...facts, meetingPoint: nullable(text(32)), confirmed:object(confirmed), stationIds:list(stationId,5),
}));

export class DraftError extends Error {
  constructor(code, path, message, status=422) {
    super(message);
    Object.assign(this,{name:'DraftError',code,path,status});
  }
}
const fail = (...args) => { throw new DraftError(...args); };
const safeObject = x => x!==null && typeof x==='object' &&
  (Object.getPrototypeOf(x)===Object.prototype || Object.getPrototypeOf(x)===null);
const pathFor = (base,k) => base ? base+'.'+k : k;
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);

// Reject common student privacy/teacher-only leaks. This adds guardrails, not a DLP replacement:
// the host must also apply its own student privacy policy before persistence and distribution.
const privateLabel = /身份证|学籍号|监护人|家长电话|手机号码?|联系电话|联系方式|家庭住址|学生名单|通讯录|内部报价|供应商报价|采购价|成本价|利润率|教师专用|教师版|教师手册|带队老师[:：]|班主任[:：]|应急联系人|点名册|过敏名单|病史|备用金|分房名单|￥|[¥$]\d/u;
const personal = text => {
  const flat = text.normalize('NFKC').replace(/[\s().+_-]/gu,'');
  return privateLabel.test(flat) || /1[3-9]\d{9}|\d{17}[0-9Xx]|[\w.-]+@[\w.-]+/u.test(flat);
};
function parse(rule, value, path='') {
  const invalid = () => fail('invalid_shape',path,'请按学生手册规定的内容格式填写。');
  if ('const' in rule) {
    if (value!==rule.const) fail('schema_version',path,'学生手册格式版本不支持。');
    return value;
  }
  if (value===null && Array.isArray(rule.type) && rule.type.includes('null')) return null;
  switch (rule.type) {
    case 'object': {
      if (!safeObject(value)) invalid();
      if (Object.keys(value).some(k=>!Object.hasOwn(rule.properties,k)))
        fail('unexpected_field',path,'请移除学生手册以外的字段。');
      const result={};
      for (const [k,sub] of Object.entries(rule.properties)) {
        const field=pathFor(path,k);
        if (!Object.hasOwn(value,k)) {
          if (rule.required.includes(k)) fail('missing_field',field,'学生手册缺少必要字段。');
          continue;
        }
        const val=parse(sub,value[k],field);
        // Empty optional captions must not survive as blank paragraphs in the document.
        if (val!=='' || rule.required.includes(k)) result[k]=val;
      }
      return result;
    }
    case 'array':
      if (!Array.isArray(value)) invalid();
      if (value.length<rule.minItems || value.length>rule.maxItems)
        fail('item_count',path,'这一栏需要 '+rule.minItems+' 至 '+rule.maxItems+' 项，不会自动截掉内容。');
      return Array.from(value,(entry,i)=>parse(rule.items,entry,path+'['+i+']'));
    case 'boolean':
      if (typeof value!=='boolean') invalid();
      return value;
    case 'integer':
      if (!Number.isSafeInteger(value) || value<rule.minimum || value>rule.maximum) invalid();
      return value;
    default: {
      if (typeof value!=='string') invalid();
      if (value.length>rule.maxLength*2+12 || /[\p{Cc}\p{Cf}\p{Cs}<>]/u.test(value))
        fail('invalid_text',path,'请使用简短的单行纯文字。');
      const s=value.trim().normalize('NFC');
      if (rule!==id && rule!==stationId && personal(s))
        fail('private_content',path,'学生手册不能包含个人信息、内部费用或教师专用资料。');
      const len=Array.from(s).length;
      if (len<rule.minLength) fail('empty_text',path,'请填写这一项或删除空行。');
      if (len>rule.maxLength) fail('text_overflow',path,'请将这项内容精简到 '+rule.maxLength+' 字以内。');
      if (rule.pattern && !new RegExp(rule.pattern,'u').test(s)) invalid();
      if ((rule===id || rule===stationId) && ['__proto__','constructor','prototype'].includes(s))
        fail('invalid_id',path,'项目或站点编号不可用。');
      return s;
    }
  }
}
function common(raw,schema) {
  const book=parse(schema,raw);
  if (book.date!==null) {
    const dt=new Date(book.date+'T00:00:00Z');
    if (book.date.startsWith('0000-') || Number.isNaN(dt.getTime()) || dt.toISOString().slice(0,10)!==book.date)
      fail('date_invalid','date','请使用真实的日历日期。');
  }
  const stationIds=(book.stationIds || book.stations.map(s=>s.id)).map(k=>k.toLowerCase());
  if (new Set(stationIds).size!==stationIds.length || stationIds.includes('cover'))
    fail('duplicate_station','stations','每个站点需要不同的编号，封面编号不能用于站点。');
  return book;
}
export function parseDraft(raw) { return common(raw,studentBookDraftSchema); }
export function parseSource(raw) { return common(raw,sourceSchema); }

function compareSource(draft,source) {
  if (source.projectId!==draft.projectId) fail('project_mismatch','projectId','当前项目与手册不一致。',403);
  if (source.sourceRevision!==draft.sourceRevision)
    return [{code:'source_changed',path:'sourceRevision',message:'研学方案已有更新，请核对后再保存手册。'}];
  const changed=[];
  for (const field of Object.keys(facts)) {
    if (!same(source[field],draft[field]))
      changed.push({code:'source_mismatch',path:field,message:'此项与项目记录不一致，请从最新方案重新载入。'});
  }
  if (draft.stations.some(s=>!source.stationIds.includes(s.id)))
    changed.push({code:'unknown_station',path:'stations',message:'手册里有未列入项目的站点。'});
  return changed;
}

export function draftFromSelection({source, expectedSourceRevision, expectedRevision, selection}) {
  const trusted=parseSource(source);
  if (expectedSourceRevision!==trusted.sourceRevision)
    fail('source_changed','sourceRevision','方案已变更，请从最新项目重新选题。',409);
  const chosen=parse(studentSelectionSchema,selection);
  const projected=Object.fromEntries(Object.keys(facts).map(k=>[k,trusted[k]]));
  const draft=parseDraft({schemaVersion:1,draftRevision:expectedRevision,...projected,...chosen});
  const [conflict]=compareSource(draft,trusted);
  if (conflict) fail(conflict.code,conflict.path,conflict.message,409);
  return draft;
}

// This is the content gate only. It does not certify layout, artwork, billing, or a final PDF.
export function assessDraft(raw,trustedSource) {
  const draft=parseDraft(raw), source=parseSource(trustedSource);
  const issues=compareSource(draft,source);
  const issue=(code,path,message)=>issues.push({code,path,message});
  if (draft.pending.length || source.pending.length)
    issue('pending','pending','还有项目事项待核实，只能制作校样。');
  if (!source.confirmed.date || !draft.date) issue('date_missing','date','请先确认研学日期。');
  if (!source.confirmed.venue || !draft.venue) issue('venue_missing','venue','请先确认研学地点。');
  if (!source.confirmed.meetingPoint || !source.meetingPoint || !draft.schedule[0]?.activity.includes(source.meetingPoint))
    issue('meeting_missing','schedule','请先确认集合点，并在第一项日程中写清楚。');
  if (!source.confirmed.safety || !draft.safety.length)
    issue('safety_missing','safety','请先确认学生安全要求。');
  if (!draft.checklist.length) issue('checklist_missing','checklist','请补充行前准备。');
  if (draft.schedule.some((item,i)=>i>0 && item.time<=draft.schedule[i-1].time))
    issue('schedule_order','schedule','请按一天内的先后顺序整理日程，同一时刻的活动合并为一项。');
  if (draft.stations.length!==5)
    issue('layout_station_count','stations','这版 20 页手册适合五站活动。可暂存草稿，请勿为凑页数增加虚构站点。');
  if (draft.stations.length!==source.stationIds.length)
    issue('station_missing','stations','请为方案里的每个站点准备一份任务。');
  if (!draft.reflectionPrompts.length)
    issue('reflection_missing','reflectionPrompts','请至少设置一道活动后的反思题。');

  const questions=new Set();
  for (const [i,s] of draft.stations.entries()) {
    const at='stations['+i+'].';
    if (!s.goal) issue('goal_missing',at+'goal','请说明这个站点要学什么。');
    if (!s.question) issue('question_missing',at+'question','请留下一道能在现场完成的问题。');
    else {
      const key=s.question.replace(/[\p{P}\s]/gu,'');
      if (questions.has(key)) issue('question_duplicate',at+'question','这道题和其他站点重复了，请结合本处线索改写。');
      if ((s.question.match(/[？?]/gu)||[]).length>1)
        issue('question_multiple',at+'question','每站只保留一道核心问题。');
      questions.add(key);
    }
    if (new Set(s.steps).size<2) issue('steps_missing',at+'steps','请安排两到三个不同的观察或操作步骤。');
    if (!s.evidencePrompt) issue('evidence_missing',at+'evidencePrompt','请写清要记录什么证据。');
    if (!s.recordPrompts.length) issue('record_missing',at+'recordPrompts','请留一个写下或画下发现的记录区。');
    // Specific curriculum guardrails, not automatic fact checking.
    const exercise=[s.title,s.question,...s.steps,s.evidencePrompt,...s.recordPrompts].join('；');
    if (/滤纸|过滤|漏斗/u.test(exercise) && /水/u.test(exercise) &&
        !/不(?:能|可|要|得)?(?:饮用|喝)|禁止(?:饮用|喝)|严禁(?:饮用|喝)/u.test(s.safety??''))
      issue('filter_safety',at+'safety','过滤观察站要明确写出实验用水不能喝。');
    if (/一定能看到|肯定能看到|保证看到|必定看见/u.test(exercise))
      issue('promised_result',at+'question','不要保证现场一定能看到某个结果，请准备替代任务。');
  }
  return {ready:issues.length===0,issues};
}

// Pure optimistic transition. The host MUST read trusted source + previous and persist the
// returned value in one transaction. Never accept actor/source/previous from a request body.
export function saveDraft({source,previous,expectedRevision,actor,draft}) {
  if (actor!=='user' && actor!=='agent') fail('actor','actor','此身份不能修改学生手册。',403);
  const write=parseDraft(draft), trusted=parseSource(source);
  if (previous===undefined) fail('previous_required','previous','需要先读取手册，首次保存请显式使用空记录。');
  const before=previous===null ? null : parseDraft(previous);
  if (before && before.projectId!==trusted.projectId) fail('project_mismatch','projectId','手册不属于当前项目。',403);
  const [conflict]=compareSource(write,trusted);
  if (conflict) fail(conflict.code,conflict.path,conflict.message,409);
  if (expectedRevision!==(before?.draftRevision??0) || write.draftRevision!==expectedRevision ||
      expectedRevision>=Number.MAX_SAFE_INTEGER)
    fail('draft_conflict','expectedRevision','手册已有更新，请重新读取后再编辑。',409);
  if (before && before.sourceRevision!==trusted.sourceRevision &&
      (actor!=='user' || trusted.sourceRevision<before.sourceRevision))
    fail('source_changed','sourceRevision','方案已更改，需要运营核对最新方案后再保存。',409);
  if (before && same(write,before)) return before;
  return {...write,draftRevision:expectedRevision+1};
}

export function changedPages(previous,next) {
  const b=parseDraft(next);
  if (previous===null) return Array.from({length:20},(_,i)=>i+1);
  const a=parseDraft(previous);
  if (a.projectId!==b.projectId) fail('project_mismatch','projectId','不同项目不能比较手册。',403);
  const pages=new Set();
  const map={title:1,grade:1,date:1,venue:1,checklist:3,safety:4,schedule:5,reflectionPrompts:18};
  for (const [field,page] of Object.entries(map)) if (!same(a[field],b[field])) pages.add(page);
  for (let i=0;i<Math.max(a.stations.length,b.stations.length);i++) {
    const old=a.stations[i], current=b.stations[i];
    if (old?.title!==current?.title || old?.id!==current?.id) pages.add(2);
    if (!same(old,current)) { pages.add(6+2*i); pages.add(7+2*i); }
  }
  return [...pages].sort((x,y)=>x-y);
}
