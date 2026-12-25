import test from 'node:test';
import assert from 'node:assert/strict';
import {layout} from '../src/studio/desk/layout.ts';
import {consistentWords,validWords,onNewPicture,wordsFrom} from '../src/studio/desk/pictureText.ts';

const design={title:'沿着海河读天津',subtitle:'城市人文研学',body:'在桥梁与街巷中，读懂一座城',activity:'海河实验学校',date:'2027-04-16',background:null};
const all=wordsFrom(design,'all');

test('防止重影、还原已清空文字或把图内字冒充可编辑文字',()=>{
  const item={materialId:'poster',sizeIndex:0},ref={id:'a',version:1,ownerId:'owner'};
  for(const [kind,layers] of [['all',[]],['heading',['body','activity','date']],['clean',['title','subtitle','body','activity','date']]]){
    const pic=kind==='clean'?undefined:wordsFrom(design,kind);
    const result=onNewPicture(design,ref,pic);
    assert.ok(consistentWords(result));
    assert.deepEqual(layout(item,result).boxes.map(b=>b.layer),layers);
    if(pic)assert.ok(!consistentWords({...result,title:'新字'}));
  }
  const one=onNewPicture(design,ref,{kind:'all',words:{title:'只剩这个标题'}});
  assert.equal(one.activity,'');assert.equal(one.body,'');assert.equal(one.date,'');
  assert.equal(one.subtitle,'');assert.equal(layout(item,one).boxes.length,0);
  assert.equal(consistentWords({...one,background:null}),false);
  assert.equal(validWords({kind:'all',words:{title:'正题'},extra:true}),false);
  assert.equal(onNewPicture(one,null).pictureText,undefined);
});

test('含字海报和手册封面改规格不切字，手册不额外叠印模板标识',async()=>{
  const server=await import('../src/studio/desk/artwork.ts');
  const designWithImage=onNewPicture({...design,fit:'cover'},{id:'real',version:1,ownerId:'owner'},all);
  assert.equal(designWithImage.fit,undefined);
  for(const [materialId,count] of [['poster',4],['handbook',2]]) {
    for(let sizeIndex=0;sizeIndex<count;sizeIndex++){
      const item={materialId,sizeIndex,versions:[]};
      const source=()=>'/test/art.png';
      const result=server.artwork(item,designWithImage,source);
      const json=JSON.stringify(result.root);
      assert.match(json,/"preserveAspectRatio":"xMidYMid meet"/);
      assert.doesNotMatch(json,/"tag":"text"|研学手册/);
      assert.ok(!json.includes(design.title));
    }
  }
});
