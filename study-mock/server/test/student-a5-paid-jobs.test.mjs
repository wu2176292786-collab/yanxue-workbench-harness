import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createStudentA5PaidJobs } from '../src/planning/student-a5/paid-jobs.ts';

const hash=v=>createHash('sha256').update(v).digest('hex');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
const ready={state:'ready',png,sha256:hash(png)};
const pending={state:'pending'};
const project={tenant:'tenant1',project:'proj42',planningRevision:4,draftRevision:2};
const plan={slot:'A',page:6,aspect:'3:2',prompt:'展示两只空杯，不画实验结果。',visualBasis:hash('A')};
const input={expectedAttempt:0,expectedPriceMinor:1250000};
const conflict={status:409};
function fixture(t) {
  const journalRoot=mkdtempSync(join(tmpdir(),'a5-local-jobs-'));
  t.after(()=>rmSync(journalRoot,{recursive:true,force:true}));
  const calls=[], queries=[];
  const api={
    current:project,
    onSubmit:async()=>ready,
    onQuery:async()=>pending,
    gateway:{
      available:async()=>true,
      async submit(key,brief){calls.push({key,brief});return api.onSubmit(key,brief);},
      async lookup(key){queries.push(key);return api.onQuery(key);},
    },
    reload:()=>createStudentA5PaidJobs({journalRoot,gateway:api.gateway,
      assertCurrent(scope){
        if(scope.draftRevision!==api.current.draftRevision||scope.planningRevision!==api.current.planningRevision)
          throw Object.assign(new Error('stale'),{status:409});
      }}),
    journalRoot, calls,queries,
  };
  return api;
}

test('idle, preview, price invalidation and stale version checks do not dispatch',async t=>{
  const f=fixture(t), jobs=f.reload();
  assert.deepEqual(await jobs.status(project,[plan]),[{state:'idle',slot:'A',page:6,attempt:0,canGenerate:true}]);
  assert.equal((await jobs.reconcile(project,plan)).state,'idle');
  for(const options of [{...input,expectedAttempt:1},{...input,expectedPriceMinor:0},{...input,expectedPriceMinor:0.1}])
    await assert.rejects(jobs.generate(project,plan,options),conflict);
  for(const s of [{...project,draftRevision:1},{...project,planningRevision:3}])
    await assert.rejects(jobs.generate(s,plan,input),conflict);
  assert.equal(f.calls.length+f.queries.length,0);
});

test('commit before dispatch, double click, dropped reply, restart, query only and digest-bound adoption',async t=>{
  const f=fixture(t), jobs=f.reload();
  let seen;
  f.onSubmit=async()=>{
    seen=await f.reload().status(project,[plan]);
    throw new Error('dropped after submit');
  };
  const result=await Promise.allSettled([jobs.generate(project,plan,input),f.reload().generate(project,plan,input)]);
  assert.equal(result.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(result.find(x=>x.status==='rejected').reason.status,409);
  assert.equal(seen[0].state,'pending');
  assert.equal(f.calls.length,1);
  assert.match(f.calls[0].key,/^[a-f0-9]{64}$/);
  assert.deepEqual(f.calls[0].brief,{aspect:plan.aspect,prompt:plan.prompt});
  const again=f.reload();
  assert.equal((await again.reconcile(project,plan)).state,'pending');
  await assert.rejects(again.decide(project,plan,{choice:'omit'}),conflict);
  await assert.rejects(again.generate(project,plan,{...input,expectedAttempt:1}),conflict);
  f.onQuery=async()=>ready;
  const recovered=await again.reconcile(project,plan);
  assert.equal(recovered.state,'review');
  assert.equal(recovered.digest,ready.sha256);
  assert.deepEqual(f.queries,[f.calls[0].key,f.calls[0].key]);
  assert.equal(f.calls.length,1);
  assert.equal(await again.image(project,plan,hash('wrong')),null);
  await assert.rejects(again.decide(project,plan,{choice:'adopt',digest:hash('wrong')}),conflict);
  assert.equal((await again.decide(project,plan,{choice:'adopt',digest:ready.sha256})).state,'accepted');
  assert.deepEqual(await f.reload().image(project,plan,ready.sha256),png);
  assert.equal((await f.reload().status(project,[plan]))[0].canGenerate,false);
  assert.equal((await again.decide(project,plan,{choice:'omit'})).state,'omitted');
  assert.equal(await again.image(project,plan,ready.sha256),null);
  assert.equal(f.calls.length,1);
});

test('stale revisions cannot overwrite newer content; pending old intent resolved under original key',async t=>{
  const f=fixture(t), jobs=f.reload();
  const next={...project,draftRevision:3,planningRevision:5};
  const changed={...plan,prompt:'新内容',visualBasis:hash('new')};
  f.onSubmit=async()=>{f.current=next;return pending;};
  await assert.rejects(jobs.generate(project,plan,input),conflict);
  assert.equal((await jobs.status(next,[changed]))[0].state,'pending');
  await assert.rejects(jobs.generate(next,changed,input),conflict);
  f.onQuery=async()=>ready;
  assert.equal((await jobs.reconcile(next,changed)).state,'idle');
  assert.equal(await jobs.image(next,changed,ready.sha256),null);
  assert.deepEqual(f.queries,[f.calls[0].key]);
  assert.equal(f.calls.length,1);
  assert.equal((await jobs.status(next,[{...plan,page:8}]))[0].state,'review');
});

test('tenant, project, page and decision isolation, reordering and explicit no-image',async t=>{
  const f=fixture(t), jobs=f.reload();
  assert.equal((await jobs.decide(project,plan,{choice:'omit'})).attempt,0);
  assert.equal((await jobs.status(project,[plan]))[0].state,'omitted');
  assert.equal(f.calls.length,0);
  const row=await jobs.generate(project,plan,input);
  await jobs.decide(project,plan,{choice:'adopt',digest:row.digest});
  for(const other of [{...project,tenant:'tenant2'},{...project,project:'proj43'}]){
    assert.equal((await jobs.status(other,[plan]))[0].state,'idle');
    assert.equal(await jobs.image(other,plan,row.digest),null);
    await assert.rejects(jobs.decide(other,plan,{choice:'adopt',digest:row.digest}),conflict);
  }
  assert.equal((await jobs.status(project,[{...plan,page:12}]))[0].state,'accepted');
  assert.equal((await jobs.status(project,[{...plan,visualBasis:hash('changed')}]))[0].state,'idle');
  await assert.rejects(jobs.status(project,[plan,plan]),conflict);
  await assert.rejects(jobs.generate(project,{...plan,page:7},input),conflict);
  assert.equal(f.calls.length,1);
});

test('only deliberate redos obtain distinct stable intents, maximum three for a visual basis',async t=>{
  const f=fixture(t), jobs=f.reload();
  for(let n=0;n<3;n++){
    const row=await jobs.generate(project,plan,{...input,expectedAttempt:n});
    assert.equal(row.attempt,n+1);
    assert.equal(row.canGenerate,n<2);
  }
  await assert.rejects(jobs.generate(project,plan,{...input,expectedAttempt:3}),conflict);
  assert.equal(new Set(f.calls.map(c=>c.key)).size,3);
});

test('malformed and mismatched results are pending; a late response cannot overwrite adoption',async t=>{
  const f=fixture(t), jobs=f.reload();
  f.onSubmit=async()=>({...ready,sha256:hash('bad')});
  assert.equal((await jobs.generate(project,plan,input)).state,'pending');
  f.onQuery=async()=>({state:'ready',png:Buffer.from('bad'),sha256:hash('bad')});
  assert.equal((await jobs.reconcile(project,plan)).state,'pending');
  let resolve;const wait=new Promise(r=>{resolve=r;});
  const started=Promise.withResolvers();
  f.onQuery=async()=>{started.resolve();return wait;};
  const slow=jobs.reconcile(project,plan);
  await started.promise;
  f.onQuery=async()=>ready;
  await jobs.reconcile(project,plan);
  await jobs.decide(project,plan,{choice:'adopt',digest:ready.sha256});
  resolve(ready);
  assert.equal((await slow).state,'accepted');
  assert.equal(f.calls.length,1);
});

test('no dispatch if journal path is unsafe; damaged stored bytes cannot be read or accepted',async t=>{
  const f=fixture(t), jobs=f.reload();
  const link=join(f.journalRoot,'journal-v1');
  symlinkSync(f.journalRoot,link);
  await assert.rejects(jobs.generate(project,plan,input),{status:503});
  assert.equal(f.calls.length,0);
  const g=fixture(t), other=g.reload();
  const row=await other.generate(project,plan,input);
  const db=new DatabaseSync(join(g.journalRoot,'journal-v1','jobs.sqlite'));
  db.exec("UPDATE art SET png=X'00'");
  db.close();
  await assert.rejects(other.image(project,plan,row.digest),{status:503});
  await assert.rejects(other.decide(project,plan,{choice:'adopt',digest:row.digest}),{status:503});
  assert.equal(g.calls.length,1);
});

test('a separate process dying inside dispatch leaves exactly one recoverable intent on disk',async t=>{
  const {spawnSync}=await import('node:child_process');
  const f=fixture(t);
  const moduleUrl=new URL('../src/planning/student-a5/paid-jobs.ts',import.meta.url).href;
  const code=`
    import {createStudentA5PaidJobs} from ${JSON.stringify(moduleUrl)};
    import {writeSync} from 'node:fs';
    const jobs=createStudentA5PaidJobs({
      journalRoot:process.argv[1],assertCurrent(){},
      gateway:{
        available:async()=>true,
        submit:async key=>{writeSync(1,key);process.exit(77)},
        lookup:async()=>{throw Error('unexpected query')}
      }
    });
    await jobs.generate(${JSON.stringify(project)},${JSON.stringify(plan)},${JSON.stringify(input)});
  `;
  const child=spawnSync(process.execPath,['--input-type=module','-e',code,f.journalRoot],
    {encoding:'utf8',timeout:10000,env:{}});
  assert.equal(child.status,77,child.stderr);
  assert.match(child.stdout,/^[a-f0-9]{64}$/);
  const jobs=f.reload();
  const [row]=await jobs.status(project,[plan]);
  assert.equal(row.state,'pending');
  assert.equal(row.attempt,1);
  await assert.rejects(jobs.generate(project,plan,input),conflict);
  f.onQuery=async()=>ready;
  assert.equal((await jobs.reconcile(project,plan)).state,'review');
  assert.deepEqual(f.queries,[child.stdout]);
  assert.equal(f.calls.length,0);
});

test('no-art keeps uncertain intent queryable, bound to its brief and blocked from duplicate billing',async t=>{
  const f=fixture(t), jobs=f.reload();
  f.onSubmit=async()=>{throw new Error('timeout')};
  const first=await jobs.generate(project,plan,input);
  assert.equal(first.state,'pending');
  assert.equal(first.rejectedReason,undefined);
  const skip={choice:'skip-pending',expectedAttempt:1};
  await assert.rejects(jobs.decide(project,plan,{...skip,expectedAttempt:2}),conflict);
  const skipped=await jobs.decide(project,plan,skip);
  assert.deepEqual(skipped,{...first,skipArt:true,canGenerate:false});
  assert.deepEqual((await f.reload().status(project,[plan]))[0],skipped);
  const changed={...plan,visualBasis:hash('next')};
  assert.equal((await jobs.status(project,[changed]))[0].skipArt,undefined);
  await assert.rejects(jobs.generate(project,changed,input),conflict);
  await assert.rejects(jobs.generate(project,plan,{...input,expectedAttempt:1}),conflict);
  assert.deepEqual(await f.reload().reconcile(project,plan),skipped);
  f.onQuery=async()=>ready;
  const late=await f.reload().reconcile(project,plan);
  assert.equal(late.state,'review');
  assert.equal(late.skipArt,true);
  assert.deepEqual(await f.reload().image(project,plan,late.digest),png);
  await assert.rejects(jobs.decide(project,plan,skip),conflict);
  const adopted=await jobs.decide(project,plan,{choice:'adopt',digest:late.digest});
  assert.equal(adopted.state,'accepted');
  assert.equal(adopted.skipArt,undefined);
  assert.deepEqual(f.queries,[f.calls[0].key,f.calls[0].key]);
  assert.equal(f.calls.length,1);
});

test('bounded non-billing receipt survives refresh, no-art and inconclusive queries without unblocking generation',async t=>{
  for (const direct of [true,false]) {
    const f=fixture(t), jobs=f.reload(), rejected={state:'rejected',reason:'dimensions'};
    f.onSubmit=async()=>direct ? rejected : pending;
    const row=await jobs.generate(project,plan,input);
    assert.equal(row.rejectedReason,direct?'dimensions':undefined);
    await jobs.decide(project,plan,{choice:'skip-pending',expectedAttempt:1});
    f.onQuery=async()=>rejected;
    const result=await jobs.reconcile(project,plan);
    assert.deepEqual(result,{slot:'A',page:6,attempt:1,state:'pending',canGenerate:false,skipArt:true,rejectedReason:'dimensions'});
    f.onQuery=async()=>({state:'rejected',reason:'unknown details'});
    assert.deepEqual(await f.reload().reconcile(project,plan),result);
    f.onQuery=async()=>{throw Error('network error')};
    assert.deepEqual(await f.reload().reconcile(project,plan),result);
    await assert.rejects(jobs.generate(project,plan,{...input,expectedAttempt:1}),conflict);
    assert.equal(f.calls.length,1);
    assert.deepEqual(new Set(f.queries),new Set([f.calls[0].key]));
  }
});
