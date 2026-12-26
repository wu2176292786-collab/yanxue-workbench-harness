// Offline copy from the single-tenant pilot. Never start the server or modify source files.
import { createHash } from 'node:crypto';
import { linkSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { assertPilotLedger, assertPrivateDesk, inspectDesk, tenantDeskKey } from './store.ts';

function requireValid(ok) {
  if (!ok) throw new Error('invalid desk snapshot');
}

// json_tree exposes every decoded key, including repeated and escaped spellings
// that JSON.parse alone would collapse. Match recovery's per-object uniqueness.
function objectReader(db) {
  const duplicate=db.prepare("SELECT 1 FROM json_tree(?) WHERE typeof(key)='text' GROUP BY parent,key HAVING count(*)>1 LIMIT 1");
  return raw=>{
    const value=JSON.parse(raw);
    requireValid(value && typeof value==='object' && !Array.isArray(value) && !duplicate.get(raw));
    return value;
  };
}

// A torn event can revoke ownership. Unlike normal JSONL replay we must reject it.
function checkOwners(log, tenant, ids, parse) {
  const owners = new Map();
  for (const line of log.split('\n')) {
    if (!line.trim()) continue;
    const { projectId, kind, record, patch } = parse(line);
    requireValid(typeof projectId === 'string' && ['create','patch','delete'].includes(kind));
    if (!ids.has(projectId)) continue;
    if (kind === 'create') {
      requireValid(record?.projectId === projectId && !owners.has(projectId));
      owners.set(projectId,record);
    } else {
      requireValid(kind === 'patch' && owners.has(projectId));
      if (patch !== undefined) {
        requireValid(patch && typeof patch === 'object' && !Array.isArray(patch));
        owners.set(projectId,{...owners.get(projectId),...patch});
      }
    }
  }
  for (const id of ids) {
    const p = owners.get(id);
    requireValid(p?.projectId === id && p.tenantId === tenant && !p.userId && !p.workspaceId);
  }
}

const readRows = db => db.prepare('SELECT project,revision,updatedAt,state FROM desks ORDER BY project').all();
const digest = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const text = value => typeof value === 'string' && value.trim().length > 0;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

// Hash raw task and review records including ordering and a digest of each BLOB.
// Only the indexed project key changes. The signed business identity stays intact.
function ledger(db, tenant, scoped) {
  assertPilotLedger(db,tenant,scoped);
  const parse=objectReader(db);
  const hash=createHash('sha256');
  const receipts=new Map();
  let paid=0, reviews=0;
  for (const row of db.prepare('SELECT rowid,* FROM desk_paid ORDER BY rowid').iterate()) {
    const task=parse(row.task);
    requireValid(text(row.id) && ['ready','invalid','rejected','cancelled','closed'].includes(task.status) &&
      task.waiting===undefined && !(task.status==='closed' && task.lateAt!==undefined));
    requireValid(task.status==='cancelled' ? task.sent===undefined :
      task.approvedBy===tenant && positiveInteger(task.sent));
    if (['ready','invalid','closed'].includes(task.status)) {
      requireValid(text(row.receipt) && task.evidence?.receipt===row.receipt &&
        Number.isFinite(task.actual) && task.actual>0 && task.actual<=Number.MAX_SAFE_INTEGER &&
        task.evidence.charge===task.actual);
    } else {
      requireValid(row.receipt===null && row.output===null && task.actual===undefined &&
        task.evidence===undefined && task.result===undefined);
    }
    if (task.status==='ready') requireValid(text(task.result) && row.output?.length);
    receipts.set(row.id,row.receipt);
    if (!scoped) row.project=tenantDeskKey(tenant,row.project);
    if (row.output!==null) row.output=createHash('sha256').update(row.output).digest('hex');
    hash.update(JSON.stringify(row));
    paid++;
  }
  for (const row of db.prepare('SELECT * FROM desk_reviews ORDER BY seq').iterate()) {
    const record=parse(row.record);
    requireValid(positiveInteger(row.at) && ['close','recheck'].includes(row.action) &&
      text(record.cost?.receipt) && record.cost.receipt===receipts.get(row.task) &&
      Number.isFinite(record.cost.charge) && record.cost.charge>0 && record.cost.charge<=Number.MAX_SAFE_INTEGER &&
      record.status===(row.action==='close'?'closed':'ready'));
    hash.update(JSON.stringify(row));
    reviews++;
  }
  return {paid,reviews,paidSha256:hash.digest('hex')};
}

async function copy(source, target) {
  const { YX_DESK_PILOT_TENANT:tenant, YX_DATA_DIR:dir }=process.env;
  requireValid(!process.env.DATABASE_URL && /^t_[a-f0-9]{16}$/.test(tenant) &&
    [source,target,dir].every(p=>p && isAbsolute(p)) && lstatSync(source).isFile());
  assertPrivateDesk(target, join(dir,'files'));
  const path=join(dir,'projects.jsonl');
  requireValid(lstatSync(path).isFile());
  const original=lstatSync(source);
  const checkPaths=()=>{
    const current=lstatSync(source);
    requireValid(current.dev===original.dev && current.ino===original.ino && current.ctimeMs===original.ctimeMs);
    const absent=file=>!lstatSync(file,{throwIfNoEntry:false});
    requireValid(absent(target) && ['-wal','-shm','-journal'].every(s=>absent(target+s) && absent(source+s)));
  };
  checkPaths();
  const projects=readFileSync(path,'utf8');
  const from=new DatabaseSync(source,{readOnly:true});
  try {
    const version=()=>from.prepare('PRAGMA data_version').get().data_version;
    const before=version();
    requireValid(from.prepare('PRAGMA integrity_check').get().integrity_check==='ok');
    const paid=inspectDesk(from);
    const history=paid ? ledger(from,tenant,false) : {};
    const rows=readRows(from);
    requireValid(rows.length);
    const parse=objectReader(from);
    checkOwners(projects,tenant,new Set(rows.map(r=>r.project)),parse);
    for (const row of rows) {
      parse(row.state);
      requireValid(row.revision>0 && row.updatedAt>0);
      row.project=tenantDeskKey(tenant,row.project);
    }
    const tmp=mkdtempSync(join(dirname(target),'.desk-copy-'));
    try {
      const file=join(tmp,'desk.sqlite');
      await backup(from,file);
      const dest=new DatabaseSync(file);
      try {
        requireValid(inspectDesk(dest)===paid);
        dest.exec('BEGIN IMMEDIATE');
        dest.prepare('UPDATE desks SET project=? || project').run(tenant+':');
        if (paid) dest.prepare('UPDATE desk_paid SET project=? || project').run(tenant+':');
        // 方向缓存（若源库已有）与 desks 同键迁移，保持租户域归属一致。
        if (dest.prepare("SELECT 1 FROM sqlite_schema WHERE name='direction_cache'").get())
          dest.prepare('UPDATE direction_cache SET project=? || project').run(tenant+':');
        dest.exec('COMMIT');
      } finally { dest.close(); }
      const verify=new DatabaseSync(file,{readOnly:true});
      const sha256=digest(rows);
      try {
        requireValid(verify.prepare('PRAGMA integrity_check').get().integrity_check==='ok' &&
          digest(readRows(verify))===sha256 && inspectDesk(verify)===paid);
        if (paid) requireValid(ledger(verify,tenant,true).paidSha256===history.paidSha256);
      } finally { verify.close(); }
      requireValid(before===version() && projects===readFileSync(path,'utf8'));
      checkPaths();
      linkSync(file,target);
      return {count:rows.length, sha256,...history};
    } finally { rmSync(tmp,{recursive:true,force:true}); }
  } finally { from.close(); }
}

process.umask(0o077);
try {
  requireValid(process.argv.length===4);
  console.log(JSON.stringify(await copy(process.argv[2],process.argv[3])));
} catch {
  console.error('迁移中止。请核对离线快照、原试点租户、项目归属、数据库完整性及全新目标路径。');
  process.exitCode=1;
}
