// Offline copy from the single-tenant pilot. Never start the server or modify source files.
import { createHash } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertPrivateDesk, openDesk, tenantDeskKey } from './store.ts';

function requireValid(ok) {
  if (!ok) throw new Error('invalid desk snapshot');
}

// A torn event can revoke ownership. Unlike normal JSONL replay we must reject it.
function checkOwners(log, tenant, ids) {
  const owners = new Map();
  for (const line of log.split('\n')) {
    if (!line.trim()) continue;
    const { projectId, kind, record, patch } = JSON.parse(line);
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

function copy(source, target) {
  const { YX_DESK_PILOT_TENANT:tenant, YX_DATA_DIR:dir }=process.env;
  requireValid(!process.env.DATABASE_URL && /^t_[a-f0-9]{16}$/.test(tenant) &&
    [source,target,dir].every(p=>p && isAbsolute(p)) && lstatSync(source).isFile());
  assertPrivateDesk(target, join(dir,'files'));
  const path=join(dir,'projects.jsonl');
  requireValid(lstatSync(path).isFile());
  const checkTarget=()=>requireValid(['','-wal','-shm','-journal'].every(s=>!existsSync(target+s)));
  checkTarget();
  const projects=readFileSync(path,'utf8');
  const from=new DatabaseSync(source,{readOnly:true});
  try {
    const version=()=>from.prepare('PRAGMA data_version').get().data_version;
    const before=version();
    requireValid(from.prepare('PRAGMA integrity_check').get().integrity_check==='ok');
    const rows=readRows(from);
    checkOwners(projects,tenant,new Set(rows.map(r=>r.project)));
    for (const row of rows) {
      const state=JSON.parse(row.state);
      requireValid(row.revision>0 && row.updatedAt>0 && state && typeof state==='object' && !Array.isArray(state));
      row.project=tenantDeskKey(tenant,row.project);
    }
    const tmp=mkdtempSync(join(dirname(target),'.desk-copy-'));
    try {
      const file=join(tmp,'desk.sqlite');
      openDesk(file,true).close();
      const dest=new DatabaseSync(file);
      try {
        const insert=dest.prepare('INSERT INTO desks(project,revision,updatedAt,state) VALUES (?,?,?,?)');
        dest.exec('BEGIN IMMEDIATE');
        for(const row of rows) insert.run(row.project,row.revision,row.updatedAt,row.state);
        dest.exec('COMMIT');
      } finally { dest.close(); }
      const verify=new DatabaseSync(file,{readOnly:true});
      const sha256=digest(rows);
      try {
        requireValid(verify.prepare('PRAGMA integrity_check').get().integrity_check==='ok' &&
          digest(readRows(verify))===sha256);
      } finally { verify.close(); }
      requireValid(before===version() && projects===readFileSync(path,'utf8'));
      checkTarget();
      linkSync(file,target);
      return {count:rows.length, sha256};
    } finally { rmSync(tmp,{recursive:true,force:true}); }
  } finally { from.close(); }
}

process.umask(0o077);
try {
  requireValid(process.argv.length===4);
  console.log(JSON.stringify(copy(process.argv[2],process.argv[3])));
} catch {
  console.error('迁移中止。请核对离线快照、原试点租户、项目归属、数据库完整性及全新目标路径。');
  process.exitCode=1;
}
