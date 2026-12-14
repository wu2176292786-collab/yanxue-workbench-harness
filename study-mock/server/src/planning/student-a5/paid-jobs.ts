import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../../errors.ts';
import type { IllustrationPlan } from './illustration-plan.ts';
import type { A5PaidRoutesJobs, A5PaidScope } from './paid-routes.ts';
import { isA5Rejection, type A5Receipt as Receipt } from './paid-gateway-client.ts';

interface Options {
  journalRoot: string;
  gateway: {
    available():Promise<boolean>;
    submit(key:string, plan:Pick<IllustrationPlan,'aspect'|'prompt'>):Promise<Receipt>;
    lookup(key:string):Promise<Receipt>;
  };
  /** Reload from the scoped planning store. Throw on any revision mismatch. */
  assertCurrent(scope:A5PaidScope):void|Promise<void>;
}
type State = 'pending'|'review'|'accepted'|'omitted';
interface Row {
  intent:string; state:State; attempt:number; digest:string|null;
  rejected:string|null; skip_basis:string|null;
}
const hash=(v:string|Uint8Array)=>createHash('sha256').update(v).digest('hex');
const hex=/^[a-f0-9]{64}$/;
const okId=(s:string)=>typeof s==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
const validInt=(n:number)=>Number.isSafeInteger(n) && n>=0;
const conflict=()=>new HttpError(409,'student_a5_attempt','插画已有变化，请刷新后再操作');
const offline=()=>new HttpError(503,'student_a5_journal','暂时无法核对插画记录，请稍后查询原任务');
const pngOK=(buf:Buffer,sha:string)=>Buffer.isBuffer(buf) && hex.test(sha) &&
  buf.length>=57 && buf.length<=8*1024*1024 && hash(buf)===sha &&
  buf.toString('hex',0,16)==='89504e470d0a1a0a0000000d49484452' &&
  buf.toString('hex',buf.length-12)==='0000000049454e44ae426082';

/** Local volume only, not a shared filesystem. The signed browser route is the
 * only entry for generation. The gateway owns billing; this journal never debits.
 * A crash between committing and dispatch is deliberately query-only, never retried. */
export function createStudentA5PaidJobs({journalRoot,gateway,assertCurrent}:Options):A5PaidRoutesJobs {
  if(!isAbsolute(journalRoot) || typeof assertCurrent!=='function') throw offline();
  const dir=join(journalRoot,'journal-v1'), file=join(dir,'jobs.sqlite');
  function transaction<T>(body:(db:DatabaseSync)=>T):T {
    let db:DatabaseSync|undefined;
    try {
      mkdirSync(journalRoot,{recursive:true,mode:0o700});
      if(!lstatSync(journalRoot).isDirectory())throw offline();
      mkdirSync(dir,{recursive:true,mode:0o700});
      const d=lstatSync(dir);
      if(!d.isDirectory() || (d.mode&0o077)!==0)throw offline();
      const fd=openSync(file,constants.O_RDWR|constants.O_CREAT|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
      try {
        const st=fstatSync(fd);
        if(!st.isFile() || st.nlink!==1 || (st.mode&0o077)!==0) throw offline();
      } finally {closeSync(fd);}
      db=new DatabaseSync(file);
      db.exec(`PRAGMA busy_timeout=1500; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS art(
          intent TEXT PRIMARY KEY, tenant TEXT NOT NULL, project TEXT NOT NULL,
          slot TEXT NOT NULL, basis TEXT NOT NULL, planning INTEGER NOT NULL,
          draft INTEGER NOT NULL, attempt INTEGER NOT NULL CHECK(attempt BETWEEN 0 AND 3),
          price INTEGER NOT NULL, created INTEGER NOT NULL, state TEXT NOT NULL
            CHECK(state IN ('pending','review','accepted','omitted')),
          digest TEXT, png BLOB, UNIQUE(tenant,project,slot,basis,attempt)
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS one_unresolved
          ON art(tenant,project,slot) WHERE state='pending';
        CREATE TABLE IF NOT EXISTS art_outcome(
          intent TEXT PRIMARY KEY REFERENCES art(intent),
          rejected TEXT CHECK(rejected IN ('envelope','format','dimensions','staging')),
          skip_basis TEXT
        ) STRICT;`);
      const result=body(db);
      db.exec('COMMIT');
      return result;
    } catch(error) {
      try {db?.exec('ROLLBACK');} catch {}
      if(error instanceof HttpError)throw error;
      throw offline();
    } finally {db?.close();}
  }
  async function check(scope:A5PaidScope, plans:IllustrationPlan[]) {
    if(!okId(scope.tenant)||!okId(scope.project)||!validInt(scope.planningRevision)||
       !validInt(scope.draftRevision)||plans.length>6||new Set(plans.map(p=>p.slot)).size!==plans.length)
      throw conflict();
    for(const p of plans) {
      const cover=p.slot==='cover';
      if(!okId(p.slot)||p.slot.length>64||!hex.test(p.visualBasis)||
        typeof p.prompt!=='string'||!p.prompt.trim()||p.prompt.length>1600||
        (cover ? p.page!==1||p.aspect!=='2:3' : ![6,8,10,12,14].includes(p.page)||p.aspect!=='3:2'))
        throw conflict();
    }
    await assertCurrent(scope);
  }
  function latest(db:DatabaseSync,s:A5PaidScope,p:IllustrationPlan) {
    // A changed brief never reuses a previous decision. An unresolved receipt
    // still blocks this slot until its original request is reconciled.
    return db.prepare(`SELECT intent,state,attempt,digest,rejected,skip_basis FROM art
      LEFT JOIN art_outcome USING(intent)
      WHERE tenant=? AND project=? AND slot=? AND (basis=? OR state='pending')
      ORDER BY (state='pending') DESC,attempt DESC LIMIT 1`)
      .get(s.tenant,s.project,p.slot,p.visualBasis) as unknown as Row|undefined;
  }
  function view(db:DatabaseSync,s:A5PaidScope,p:IllustrationPlan) {
    const r=latest(db,s,p), state=r?.state??'idle',attempt=r?.attempt??0;
    return {slot:p.slot,page:p.page,attempt,state,
      canGenerate:state!=='pending'&&state!=='accepted'&&attempt<3,
      ...(state==='pending' && isA5Rejection(r?.rejected)?{rejectedReason:r.rejected}:{}),
      ...((state==='pending'||state==='review') && r?.skip_basis===p.visualBasis?{skipArt:true}:{}),
      ...(r?.digest&&(state==='review'||state==='accepted')?{digest:r.digest}:{})};
  }
  function insert(db:DatabaseSync,s:A5PaidScope,p:IllustrationPlan,attempt:number,price:number) {
    const key=hash(JSON.stringify(['a5-art-v1',s.tenant,s.project,s.planningRevision,s.draftRevision,
      p.slot,p.visualBasis,attempt]));
    db.prepare(`INSERT INTO art(intent,tenant,project,slot,basis,planning,draft,attempt,price,created,state)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(key,s.tenant,s.project,p.slot,p.visualBasis,
        s.planningRevision,s.draftRevision,attempt,price,Date.now(),attempt?'pending':'omitted');
    return key;
  }
  function asset(db:DatabaseSync,r:Row,sha:string) {
    if(!hex.test(sha)||sha!==r.digest || (r.state!=='review'&&r.state!=='accepted'))return null;
    const png=db.prepare('SELECT png FROM art WHERE intent=?').get(r.intent)?.png;
    if(!(png instanceof Uint8Array))throw offline();
    const buf=Buffer.from(png);
    if(!pngOK(buf,sha))throw offline();
    return buf;
  }
  async function receive(s:A5PaidScope,p:IllustrationPlan,key:string,request:()=>Promise<Receipt>) {
    let reply:Receipt;
    try {reply=await request();} catch {reply={state:'pending'};}
    // Bind the result to its original immutable intent even if the page changed
    // during the request. A late response cannot revert a newer decision.
    if(reply?.state==='ready'&&pngOK(reply.png,reply.sha256)){
      const {png,sha256}=reply;
      // A late image remains viewable and can be adopted without paying
      // again. A deliberate no-art selection stays in force until adoption.
      transaction(db=>db.prepare(`UPDATE art SET state='review',png=?,digest=?
        WHERE intent=? AND state='pending'`).run(png,sha256,key));
    } else if(reply?.state==='rejected' && isA5Rejection(reply.reason)) {
      const {reason}=reply;
      // Keep the original intent blocked. A subsequent lost response must not
      // erase an explicit gateway refusal, and a refusal cannot demote a PNG.
      transaction(db=>db.prepare(`INSERT INTO art_outcome(intent,rejected)
        SELECT intent,? FROM art WHERE intent=? AND state='pending'
        ON CONFLICT(intent) DO UPDATE SET rejected=excluded.rejected`).run(reason,key));
    }
    await assertCurrent(s);
    return transaction(db=>view(db,s,p));
  }
  return {
    available:()=>gateway.available(),
    async status(s,plans) {
      await check(s,plans);
      return transaction(db=>plans.map(p=>view(db,s,p)));
    },
    async generate(s,p,input) {
      // Price and exact body verified by Spawner + paid-routes browser proof.
      if(!validInt(input.expectedAttempt)||!validInt(input.expectedPriceMinor)||!input.expectedPriceMinor)throw conflict();
      await check(s,[p]);
      const key=transaction(db=>{
        const slot=view(db,s,p);
        if(!slot.canGenerate||slot.attempt!==input.expectedAttempt)throw conflict();
        return insert(db,s,p,slot.attempt+1,input.expectedPriceMinor);
      });
      return receive(s,p,key,()=>gateway.submit(key,{aspect:p.aspect,prompt:p.prompt}));
    },
    async reconcile(s,p) {
      await check(s,[p]);
      const r=transaction(db=>latest(db,s,p));
      if(!r||r.state!=='pending')return transaction(db=>view(db,s,p));
      return receive(s,p,r.intent,()=>gateway.lookup(r.intent));
    },
    async decide(s,p,decision) {
      await check(s,[p]);
      return transaction(db=>{
        const r=latest(db,s,p);
        if(decision.choice==='skip-pending') {
          // No-art is a document decision for this brief, never a refund or a
          // fresh generation attempt. Keep the original receipt queryable.
          if(r?.state!=='pending' || r.attempt!==decision.expectedAttempt)throw conflict();
          db.prepare(`INSERT INTO art_outcome(intent,skip_basis) VALUES(?,?)
            ON CONFLICT(intent) DO UPDATE SET skip_basis=excluded.skip_basis`).run(r.intent,p.visualBasis);
          return view(db,s,p);
        }
        const {choice,digest}=decision;
        if(r?.state==='pending')throw conflict();
        if(choice==='adopt'){
          if(!r||!digest||!asset(db,r,digest))throw conflict();
          db.prepare("UPDATE art SET state='accepted' WHERE intent=?").run(r.intent);
        } else if(choice==='omit'&&digest===undefined) {
          if(!r)insert(db,s,p,0,0);
          else db.prepare("UPDATE art SET state='omitted' WHERE intent=?").run(r.intent);
        } else throw conflict();
        return view(db,s,p);
      });
    },
    async image(s,p,sha) {
      await check(s,[p]);
      return transaction(db=>{
        const r=latest(db,s,p);
        return r?asset(db,r,sha):null;
      });
    },
  };
}
