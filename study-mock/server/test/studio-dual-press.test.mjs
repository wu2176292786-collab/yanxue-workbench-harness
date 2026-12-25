import assert from 'node:assert/strict';
import test from 'node:test';
import { dualOffer, dualOrder } from '../src/studio/dual-press.ts';
import { pressPlan } from '../src/studio/press.ts';
import { printContext } from '../src/studio/print-proof.ts';

const banner = { w:1200, h:100, unit:'cm' };
const regular = { w:800, h:70, unit:'cm' };
const source = { sourceWidth:2172, sourceHeight:724, mode:'standard' };

function sample(size, image=source) {
  const row = {id:'r',materialId:'banner',quantity:1,assetId:null,status:'pending',specs:{studio:{
    v:1,rev:1,confirmed:true,addedBy:'user',size:{custom:size},values:{title:'海河研学'},sources:{},style:'',extra:''
  }}};
  const recipe = {...image, projectId:'p',rowId:row.id,contextKey:printContext('p',row,null).key};
  return (bleed,dual)=>pressPlan(row,null,recipe,bleed,dual).plan;
}

test('legacy jobs omit the new fields, unrecognised engines and unsafe coordinates fail closed',()=>{
  assert.equal(dualOrder({printAction:'press'}),undefined);
  const fields = {printAction:'press',pressEngine:'dual-v1',dualTop:'276'};
  assert.deepEqual(dualOrder({...fields,mode:'banner',dualTop:'0',pressDpi:'150'}),{top:0,compensate:false,dpi:150});
  for(const bad of [{mode:'banner',pressDpi:'150.0'},{mode:'standard',pressDpi:'150'},{mode:'banner',pressDpi:'300'}])
    assert.throws(()=>dualOrder({...fields,...bad}),{code:'bad_press_engine'});
  assert.deepEqual(dualOrder(fields),{top:276,compensate:false});
  for (const bad of [{dualTop:'-1'},{dualTop:'1.5'},{dualTop:'1e3'},{pressEngine:'automatic'},
      {printAction:'save'},{compensate:'no'}])
    assert.throws(()=>dualOrder({...fields,...bad}),{code:'bad_press_engine'});
});

test('only horizontal print banners in the supported range get an offer',()=>{
  assert.equal(dualOffer('poster',banner,source),undefined);
  assert.equal(dualOffer('banner',{...banner,unit:'px'},source),undefined);
  assert.equal(dualOffer('banner',{...banner,w:1201},source),undefined);
  assert.equal(dualOffer('banner',banner,{...source,mode:'ink'}),undefined);
  assert.ok(dualOffer('banner',banner,{...source,sourceHeight:120}).reason);
  assert.ok(dualOffer('banner',banner,{...source,sourceWidth:2048}).reason);
  assert.equal(dualOffer('banner',banner,{...source,sourceWidth:4096}).compensate,false);
});

test('12 m x 1 m has a single scoped exception, compensation requires opt-in',()=>{
  const plan=sample(banner);
  const dual={top:276,compensate:true};
  assert.throws(()=>plan(3),{code:'press_limit'});
  for (const [b,d] of [[0,dual],[5,dual],[3,{...dual,top:544}],[3,{...dual,compensate:false}]])
    assert.throws(()=>plan(b,d),{code:'dual_invalid'});
  assert.throws(()=>plan(3,{...dual,dpi:150}),{code:'dual_invalid'});
  const result=plan(3,dual);
  assert.deepEqual([result.width,result.height,result.pageScale,result.dualTop],[35451,2971,10,276]);
  assert.equal(result.engine,'dual-v1');
  const normal=sample(regular);
  assert.equal(Object.hasOwn(normal(3),'engine'),false);
  assert.equal(normal(3,{top:120,compensate:false}).engine,'dual-v1');
  assert.throws(()=>normal(3,{top:120,compensate:true}),{code:'dual_invalid'});
});
