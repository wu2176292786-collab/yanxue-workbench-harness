import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createStudentA5PaidGateway} from '../src/planning/student-a5/paid-gateway-client.ts';
import {verifyStudentA5BrowserProof} from '../src/planning/student-a5/browser-proof.ts';
import {issueStudentA5BrowserProof,studentA5ProjectId} from '../../../services/spawner/src/proxy/student-a5-browser-proof.ts';
import {verifyA5Dispatch} from '../../../services/gateway-front/src/student-a5-paid.ts';

test('browser proof is bound to the current authorized tenant, instance, project and exact generate request',()=>{
  const path='/study/api/projects/p_real-project/planning/student-a5/art/generate';
  assert.equal(studentA5ProjectId(path),'p_real-project');
  assert.equal(studentA5ProjectId(path+'?extra=1'),null);
  const ctx={secret:'a'.repeat(64),tenant:'t_owner',instance:'inst_one',project:'p_real-project',
    now:Date.now(),body:{expectedPlanningRevision:3,expectedDraftRevision:2,slot:'cover',attempt:0}};
  const token=issueStudentA5BrowserProof(ctx.secret,ctx.tenant,ctx.instance,ctx.project,Buffer.from(JSON.stringify(ctx.body)),ctx.now);
  assert.equal(verifyStudentA5BrowserProof({...ctx,token}),true);
  for (const tweak of [{project:'p_other'},{tenant:'t_other'},{instance:'inst_two'},{body:{...ctx.body,attempt:1}},{now:ctx.now+76_000}])
    assert.equal(verifyStudentA5BrowserProof({...ctx,token,...tweak}),false);
});

test('student A5 client signs exact single-image request; a timeout does not submit again',async()=>{
  const now=Date.now(), config={base:'http://gateway-front:4000/v1',virtualKey:'sk-fixture-authorized-tenant',dispatchKey:'b'.repeat(64)};
  const attempt=createHash('sha256').update('one').digest('hex'), calls=[];
  let submit=0;
  const fetcher=async(url,init)=>{
    calls.push([url,init.method]);
    if(init.method==='POST'){
      submit++;
      const body=Buffer.from(init.body);
      assert.equal(JSON.parse(body.toString()).size,'1024x1536');
      assert.equal(verifyA5Dispatch({secret:config.dispatchKey,stamp:init.headers['x-yx-a5-time'],signature:init.headers['x-yx-a5-dispatch'],
        attempt,key:config.virtualKey,body,now}),true);
      throw new Error('dropped response');
    }
    return new Response('{"state":"pending"}',{status:202,headers:{'content-type':'application/json'}});
  };
  assert.equal(createStudentA5PaidGateway({...config,base:'https://other.example'},fetcher),null);
  const gateway=createStudentA5PaidGateway(config,fetcher,()=>now);
  assert.deepEqual(await gateway.submit(attempt,{aspect:'2:3',prompt:'无字封面'}),{state:'pending'});
  assert.deepEqual(await gateway.lookup(attempt),{state:'pending'});
  assert.equal(submit,1);
  assert.match(calls[1][0],new RegExp('/paid-result\\?key='+attempt+'$'));
});

test('student A5 dispatch uses the exact model price and sufficient balance',async()=>{
  const {currentStudentA5Quote}=await import('../../../services/spawner/src/proxy/student-a5-browser-proof.ts');
  const p={imageModels:[{model:'gpt-image-2.6-flare',creditsPerImage:1.25},{model:'gpt-image-2.6-sunburst',creditsPerImage:10}]};
  assert.deepEqual(currentStudentA5Quote(p,{availableCredits:1.249999}),{priceMinor:1250000,affordable:false});
  assert.deepEqual(currentStudentA5Quote(p,{availableCredits:1.25}),{priceMinor:1250000,affordable:true});
  assert.equal(currentStudentA5Quote({imageModels:[p.imageModels[1]]},{availableCredits:99}),null);
  assert.equal(currentStudentA5Quote({imageModels:[p.imageModels[0],p.imageModels[0]]},{availableCredits:99}),null);
});
