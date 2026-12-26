;(()=>{
const $=q=>document.querySelector(q),$$=q=>[...document.querySelectorAll(q)],esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const btn=(k,t,c='')=>'<button data-do="'+k+'" class="'+c+'">'+t+'</button>',row=(...v)=>'<div class="row">'+v.join('')+'</div>',title=a=>a?'教师手册':'学生手册',nn=i=>String(i).padStart(2,'0')
const canvas=$('#canvas'),desk=$('#desk'),dialog=$('#pop'),fonts=['宣和瘦金','宋体','黑体','霞鹜文楷','得意黑'],family=['var(--chivalry)','"Songti SC",STSong,serif','"PingFang SC","Microsoft YaHei",sans-serif','StudyKai,"Kaiti SC",serif','StudyDisplay,"PingFang SC",sans-serif']
let a=0,n=0,selected=1,tab='props',zoom=1,mark=false,ref=false,temp,tx,worker,busy=false,files={cover:pack.cover,flat:pack.flat},past=[],future=[],pointer=null,importMode='',timer
const layer=(text,x,y,w,h,size,font=1,color='#1d3f35',bold=true)=>({text,x,y,w,h,size,font,color,bold})
const make=(text,x,y,w,h,size,font,color)=>({...layer(text,x,y,w,h,size,font,color),mask:[x,y,w,h],fill:'#fef7e9',original:text})
const ctx=window.frameElement.bookContext,proj=ctx.project;
const base=proj.sheets.map((html,a)=>{
 const root=document.createElement('div');root.innerHTML=html
 return [...root.children].map((ele,i)=>{
 if(!i)return {name:'封面',pic:'cover',boxes:[layer('研 学 实 践 宝  ─  '+title(a),9,5.6,82,4.4,3.65,1,'#805730'),layer(proj.cover,8,10.6,84,11.7,Math.min(14,80/Math.max(1,[...proj.cover].length)),0),layer(title(a),9,23.5,82,4.7,5.15),layer([proj.school,proj.date].filter(Boolean).join(' · '),6,90,88,5.6,Math.min(4,81/Math.max(1,[...proj.school].length+9)),1)]}

 const name=ele.querySelector('.vpt')?.textContent||'内页',boxes=[],it=document.createTreeWalker(ele,NodeFilter.SHOW_TEXT)
 let t,nodes=[];while(t=it.nextNode())if(t.textContent.trim()&&!t.parentElement.matches('.vfolio span'))nodes.push(t)
 nodes.forEach(node=>{let b=document.createElement('span');b.dataset.id=boxes.length;boxes.push({text:node.textContent,inline:true});node.replaceWith(b)})
 return {name,html:ele.innerHTML,boxes}
 })
})
let all=structuredClone(base);all.flat().forEach(p=>delete p.html)
const pages=()=>all[a],page=()=>pages()[n],active=()=>page().boxes[selected]
function tell(s){$('#msg').textContent=s;$('#msg').hidden=false;clearTimeout(timer);timer=setTimeout(()=>$('#msg').hidden=true,3400)}
function pop(t,h){dialog.innerHTML='<div class="line"><h2>'+esc(t)+'</h2>'+btn('close','✕')+'</div>'+h;dialog.showModal();dialog.scrollTop=0}
function snap(){return structuredClone({all,a,n,selected})}
function remember(){past.push(snap());if(past.length>45)past.shift();future=[]}
function restore(source,target){if(!source.length)return;const before=unresolved().map(t=>t.p.pending.id).sort().join()
 const after=source.at(-1).all.flat().filter(p=>p.pending).map(p=>p.pending.id).sort().join()
 if(before!==after)return tell('无法撤销跨越已发送请求的操作')
 target.push(snap());({all,a,n,selected}=source.pop());ref=false;render()}
function paintPage(p,i,raw=false){
 let el=document.createElement('div');el.className='vleaf'+(a?' teacher':'')
 if(p.pic){let img=document.createElement('img');img.className='base';img.alt='';img.src=files[p.pic];el.append(img)}
 else {el.innerHTML=base[a][p.source].html;el.querySelector('.vfolio span').textContent=nn(i+1)}
 const art=el.querySelector('.vpainting')

 if(art&&p.art){art.style.backgroundPosition=p.art===cap()?.pic?'center 65%':'center';art.style.backgroundImage='url("'+files[p.art]+'")'}
 if(!raw&&p.tone){const img=art||el.querySelector('img');if(img)img.style.filter=p.tone}
 if(!proj.ready[a])el.classList.add('proofOnly');if(p.pic)el.classList.add('bitmap')
 if(!raw)p.boxes.forEach((b,k)=>{
 if(b.hidden)return
 if(b.mask&&!b.untouched){let [x,y,w,h]=b.mask,m=document.createElement('div');m.className='mask';Object.assign(m.style,{left:x+'%',top:y+'%',width:w+'%',height:h+'%',backgroundColor:b.fill});el.append(m)}
 const obj=b.inline?el.querySelector('[data-id="'+k+'"]'):document.createElement('span')
 if(!obj)return
 if(!b.inline){obj.className='layer';obj.dataset.id=k;Object.assign(obj.style,{left:b.x+'%',top:b.y+'%',width:b.w+'%',height:b.h+'%'});el.append(obj)}
 obj.textContent=b.untouched?'':b.text
 if(b.font!=null)obj.style.fontFamily=family[b.font]
 if(b.color)obj.style.color=b.color
 if(b.size)obj.style.fontSize=b.size+'cqw'
 if(b.bold!=null)obj.style.fontWeight=b.bold?'700':'400'
 })
 return el
}
base.forEach((book,j)=>book.forEach((p,i)=>all[j][i].source=i))
function preview(){
 canvas.replaceChildren(paintPage(page(),n,ref))
 if(!ref){let el=canvas.querySelector('[data-id="'+selected+'"]');if(el)el.classList.add('sel')}
 canvas.classList.toggle('mark',mark);$('[data-do="ref"]').disabled=!page().pic&&!page().art;$('[data-do="ref"]').setAttribute('aria-pressed',ref)
}
function resize(){
 const css=getComputedStyle(desk),w=desk.clientWidth-2*parseFloat(css.paddingLeft),h=desk.clientHeight-2*parseFloat(css.paddingTop)
 canvas.style.width=Math.max(100,Math.floor(Math.min(w,h*148/210)*zoom))+'px'
 $('[data-do="fit"]').textContent=zoom===1?'适应':Math.round(zoom*100)+'%'
}
new ResizeObserver(resize).observe(desk)
function thumbs(){
 const root=$('#toc'),top=root.scrollTop;root.replaceChildren()
 pages().forEach((p,i)=>{const el=document.createElement('button');el.className='thumb'+(n===i?' on':'');el.dataset.do='go:'+i;el.innerHTML='<div class="mini"></div><div><small>'+nn(i+1)+'</small><strong>'+esc(p.name)+'</strong></div>';el.firstElementChild.append(paintPage(p,i));root.append(el)})
 root.scrollTop=top
 const on=root.children[n],r=on.getBoundingClientRect(),t=root.getBoundingClientRect()
 if(r.top<t.top||r.bottom>t.bottom)root.scrollTop+=r.top-t.top-12
}
function render(){
 queueSave()
 mark=false
 $('#count').textContent=pages().length+' 页';$('#path').textContent=nn(n+1)+'　'+page().name;$('#no').textContent=nn(n+1)+' / '+nn(pages().length)
 for(let k of ['teacher','student','props','image'])$('[data-do="'+k+'"]').classList.toggle('on',k===tab||k===(a?'teacher':'student'))
 $('[data-do="prev"]').disabled=!n;$('[data-do="next"]').disabled=n===pages().length-1
 $('[data-do="undo"]').disabled=!past.length;$('[data-do="redo"]').disabled=!future.length
 thumbs();preview();inspector();resize();requestAnimationFrame(check)
}
function typePicker(){
 const b=active();if(!b)return tell('请先选中文字')
 const specimen=[...b.text.trim()].slice(0,9).join('')||'古桥寻踪'
 const samples=['封面 · 题签','导读 · 正文','表格 · 数字','随笔 · 记录','活动 · 标题']
 const targets=scope=>{
 if(scope==='one')return [b]
 if(scope==='page')return page().boxes.filter(c=>!c.hidden)
 return pages().flatMap(p=>p.boxes.filter((c,i)=>{
 if(c.hidden||!c.inline)return false
 if(scope==='titles')return i===1
 return i>=2&&i<base[a][p.source].boxes.length-1
 }))
 }
 let font=b.font??-1
 pop('选择字体','<div id="typeTools"><label for="scope">应用范围 · '+title(a)+'</label><select id="scope"><option value="one">选中文字</option><option value="page">本页可编辑文字</option><option value="titles">本册内页标题</option><option value="body">本册内页正文和表格</option></select><div class="typegrid">'+fonts.map((t,i)=>'<button class="face" data-face="'+i+'" aria-pressed="'+(font===i)+'"><span>'+t+'<small>'+samples[i]+'</small></span><strong>'+esc(specimen)+'</strong></button>').join('')+'</div><small id="facehint"></small><div class="row">'+btn('close','取消')+'<button class="primary" id="typeok">应用字体</button></div></div>')
 const menu=$('#scope'),ok=$('#typeok')
 function update(){
 const num=targets(menu.value).length
 $('#facehint').textContent='将调整 '+num+' 处，可一键撤销。'+(menu.value==='body'||menu.value==='titles'?'保留封面、页眉页脚与图内修订。':'原图中的字需先框选识别。')+'宋体和黑体随设备字体显示。'
 ok.disabled=font<0||!num;ok.textContent=font<0?'请选择字体':'应用'+fonts[font]
 }
 $$('.face').forEach((el,i)=>{
 el.querySelector('strong').style.fontFamily=family[i]
 el.onclick=()=>{font=i;$$('.face').forEach(r=>r.setAttribute('aria-pressed',r===el));update()}
 })
 menu.onchange=update;update()
 ok.onclick=()=>{
 const list=targets(menu.value)
 if(!list.length||font<0)return
 remember()
 for(const c of list){c.font=font;c.untouched=false}
 dialog.close();ref=false;render()
 tell('已应用'+fonts[font]+' · '+list.length+' 处')
 document.fonts.ready.then(check)
 }
}

function inspector(){
 let p=page(),b=active(),el=$('#inspector')
 if(tab==='image'){el.innerHTML=issueLine()+artTools();el.scrollTop=0;return}
 const demo=pages().findIndex(r=>r.pic==='flat')
 let list=(p.source===0&&!a&&demo>=0?'<div class="tip shortcut"><b>试改图片里的数字</b><br>第 '+(demo+1)+' 页「古桥观察站」'+btn('go:'+demo,'去改 25 分钟 →')+'</div>':'')+'<div class="line"><b>本页文字 · '+p.boxes.length+'</b>'+btn('add','＋ 新增')+'</div><div class="list">'+p.boxes.map((c,i)=>btn('select:'+i,'<em>'+nn(i+1)+'</em><span>'+esc(c.text||'空白文字')+'</span>',i===selected?'on':'')).join('')+'</div>'
 let info=p.pic||p.art?'<div class="tip"><b>'+(p.pic==='flat'?'含字图片 · 示例预置文字框':'图片上的文字')+'</b><br>框选单行文字或数字，识别后核对并替换。复杂底纹建议换无字原图。</div>'+row(btn('ocr','框选并识别'),btn('manual','手动框选')):'<div class="tip">点选纸面上的正文、表格或时间，直接修改文字。新增的文字可以拖动定位。</div>'
 el.innerHTML=list+(b?'<div class="fields"><div class="line"><b>'+(b.mask?'替换图内文字':'编辑文字')+'</b>'+(b.mask?btn('del','还原原图'):!b.inline?btn('del','删除文字'):'')+'</div><textarea id="text" rows="2" aria-label="文字内容"></textarea>'+
 (b.mask?'<small>原图文字　'+esc(b.original||'待核对')+'</small>':'')+
 '<div class="row typeline"><div><label for="faceopen">字体风格</label><button class="outline" id="faceopen" data-do="type">'+esc(fonts[b.font]||'原样式')+'　⌄</button></div><div><label>字号 <span id="points"></span></label>'+row(btn('smaller','A−'),btn('bigger','A＋'))+'</div></div>'+
 '<div class="row"><div><label>文字颜色</label><input type="color" id="color" value="'+(esc(b.color||'#233f35'))+'"></div>'+(b.mask?'<div><label>遮盖底色</label><input type="color" id="fill" value="'+esc(b.fill)+'"></div>':'')+'<div><label>字重</label>'+btn('bold',b.bold?'粗体':'常规','outline')+'</div></div>'+
 row(btn('apply','应用修改','primary'),...(p.pic==='flat'&&b.original?.includes('观察时间')?[btn('thirty','改为 30 分钟')]:[]))+'<div class="hint" id="fitcheck"></div></div>':'')+info+'<hr>'+row(btn('up','上移页'),btn('down','下移页'),btn('delete','删除页'))
 if(b){$('#faceopen').style.fontFamily=family[b.font]||'inherit';$('#text').value=b.text;$('#text').onfocus=()=>tx=false;$('#text').oninput=()=>{if(!tx){remember();tx=true}b.untouched=false;b.text=$('#text').value;queueSave();ref=false;preview();check();$('[data-do="undo"]').disabled=false;$('[data-do="redo"]').disabled=true}
 $('#text').onchange=()=>{thumbs();el.querySelector('.list .on span').textContent=b.text}
 for(let k of ['color','fill'])if($('#'+k))$('#'+k).onchange=e=>{remember();b.untouched=false;b[k]=k==='font'?e.target.value===''?null:+e.target.value:e.target.value;render()}
 check()}
 el.scrollTop=0
}
function check(){const box=canvas.querySelector('.sel');if(box&&$('#points')&&canvas.offsetWidth)$('#points').textContent=(parseFloat(getComputedStyle(box).fontSize)*148*72/(25.4*canvas.getBoundingClientRect().width)).toFixed(1)+' pt';if($('#fitcheck'))$('#fitcheck').textContent=box?.classList.contains('layer')&&(box.scrollHeight>box.clientHeight+9||box.scrollWidth>box.clientWidth+9)?'文字超出选区，建议缩小字号。':''}
function go(i){n=Math.min(Math.max(i,0),pages().length-1);ref=false;zoom=1;tab='props';selected=page().pic==='flat'||page().pic==='cover'?Math.min(1,page().boxes.length-1):0;render();desk.scrollTop=0}
const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0)),url=b=>URL.createObjectURL(new Blob([bytes(b)],{type:'application/javascript'}))
async function recognize(img){
 if(!worker){let lib='https://offline.invalid/offline.js';worker=await Tesseract.createWorker('chi_sim',1,{workerBlobURL:false,workerPath:URL.createObjectURL(new Blob(['self.fetch=async u=>{if(!String(u).endsWith("chi_sim.traineddata.gz"))throw Error("offline");return new Response(Uint8Array.from(atob("'+pack.chi+'"),v=>v.charCodeAt(0)))};\n',bytes(pack.core),'\n;',bytes(pack.worker)],{type:'application/javascript'})),corePath:lib,langPath:'https://offline.invalid/offline',cacheMethod:'none',errorHandler:e=>console.warn(e)})
 await worker.setParameters({tessedit_pageseg_mode:'7',preserve_interword_spaces:'1'})}
 return (await worker.recognize(img)).data.text.trim()
}
function markMode(manual){
 if(!page().pic&&!page().art){tell('本页是排版文字，可直接点击修改。导入整页图后可识别文字。');return}
 ref=true;mark=manual?'manual':'ocr';preview()
 tell(page().art?'请在插画中框选一行文字或数字。':'在图片上拖出一个框，选中一行文字或一个数字。按 Esc 取消。')
}
async function boxDone(r){
 let [x,y,w,h]=r,src=canvas.querySelector('img'),which=page(),manual=mark==='manual'
 let sx=x,sy=y,sw=w,sh=h
 if(which.art){
 const rect=canvas.getBoundingClientRect(),box=canvas.querySelector('.vpainting').getBoundingClientRect()
 const left=(box.left-rect.left)*100/rect.width,top=(box.top-rect.top)*100/rect.height,right=left+box.width*100/rect.width,bottom=top+box.height*100/rect.height
 const x1=Math.min(x+w,right),y1=Math.min(y+h,bottom)
 x=Math.max(x,left);y=Math.max(y,top);w=x1-x;h=y1-y
 if(w<1||h<.7){mark=false;ref=false;preview();return tell('请只在插画中框选，正文可直接点击修改')}
 src=new Image();src.src=files[which.art];await src.decode()
 if(page()!==which)return
 const scale=Math.max(box.width/src.naturalWidth,box.height/src.naturalHeight)
 sx=50+((x-left)*rect.width-50*box.width)/(scale*src.naturalWidth);sy=(which.art===cap()?.pic?65:50)+((y-top)*rect.height-(which.art===cap()?.pic?65:50)*box.height)/(scale*src.naturalHeight)
 sw=w*rect.width/(scale*src.naturalWidth);sh=h*rect.height/(scale*src.naturalHeight)
 }
 mark=false;ref=false;preview()
 if(w<1||h<.7)return tell('选区太小，请重新框选')
 const crop=document.createElement('canvas'),ctx=crop.getContext('2d')
 crop.width=Math.round(src.naturalWidth*sw/100);crop.height=Math.round(src.naturalHeight*sh/100)
 ctx.drawImage(src,src.naturalWidth*sx/100,src.naturalHeight*sy/100,crop.width,crop.height,0,0,crop.width,crop.height)
 const rgba=ctx.getImageData(0,0,1,1).data,fill='#'+[...rgba.slice(0,3)].map(v=>v.toString(16).padStart(2,'0')).join('')
 pop(manual?'手动替换':'核对识别结果','<div id="clip"></div><label>请核对原文，输入希望显示的内容</label><textarea rows="2" id="replacement"></textarea><div id="scan" class="hint"></div>'+row(btn('close','取消'),btn('use','替换并编辑','primary')))
 crop.style.cssText='max-width:100%;max-height:170px';$('#clip').append(crop)
 let box=$('#replacement'),original=''
 temp=()=>{if(!box.value.trim())return $('#scan').textContent='请先输入替换文字。'
 remember();which.boxes=which.boxes.filter(b=>{if(!b.mask)return true;const [l,t,width,height]=b.mask;return Math.max(0,Math.min(l+width,x+w)-Math.max(l,x))*Math.max(0,Math.min(t+height,y+h)-Math.max(t,y))<.45*Math.min(width*height,w*h)})
 const b=make(box.value,x,y,w,h,Math.min(h*1.05,w/Math.max(1,[...box.value].reduce((m,c)=>m+(c.charCodeAt(0)<128?.58:1),0))),2,'#153f30')
 b.original=original;b.fill=fill;which.boxes.push(b);selected=which.boxes.length-1;tab='props';dialog.close();render()}
 if(manual)return box.focus()
 $('#scan').textContent='正在本机识别，可直接输入…'
 try{original=await recognize(crop);if(!box.isConnected)return;if(!box.value)box.value=original;$('#scan').textContent=original?'识别原文　'+original+'　请人工核对。':'未读出文字，请手动输入。'}catch(err){console.warn(err);worker=null;if(box.isConnected)$('#scan').textContent='本机识别不可用，请手动输入。'}
}
const coords=e=>{let r=canvas.getBoundingClientRect();return [Math.max(0,Math.min(100,(e.clientX-r.left)/r.width*100)),Math.max(0,Math.min(100,(e.clientY-r.top)/r.height*100))]}
canvas.onpointerdown=e=>{
 if(e.button!==0)return
 let [x,y]=coords(e)
 if(mark){let el=document.createElement('div');el.id='marquee';canvas.append(el);pointer={x,y,el};canvas.setPointerCapture(e.pointerId);return}
 const item=e.target.closest('[data-id]');if(!item)return
 selected=+item.dataset.id;tab='props';let b=active()
 pointer={x,y,k:selected,ox:b.x,oy:b.y};canvas.setPointerCapture(e.pointerId)
}
canvas.onpointermove=e=>{
 if(!pointer)return
 let q=pointer,[x,y]=coords(e)
 if(mark){q.r=[Math.min(x,q.x),Math.min(y,q.y),Math.abs(x-q.x),Math.abs(y-q.y)];['left','top','width','height'].forEach((k,i)=>q.el.style[k]=q.r[i]+'%');return}
 let b=active()
 if(!b||b.inline||Math.abs(x-q.x)+Math.abs(y-q.y)<.8)return
 if(!q.changed){remember();q.changed=true}
 b.untouched=false;b.x=Math.min(100-b.w,Math.max(0,q.ox+x-q.x));b.y=Math.min(100-b.h,Math.max(0,q.oy+y-q.y));preview()
}
canvas.onpointerup=e=>{if(!pointer)return;let q=pointer;pointer=null;if(mark)return boxDone(q.r||[0,0,0,0]);render();if(!q.changed&&innerWidth>640)$('#text')?.select()}
canvas.onpointercancel=()=>{pointer=null;ref=false;render()}
function save(name,data){let u=URL.createObjectURL(new Blob([data],{type:'application/json'})),link=document.createElement('a');link.href=u;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(u),5000)}
function prepare(one=false){const root=$('#print');root.replaceChildren();pages().forEach((p,i)=>{if(!one||i===n)root.append(paintPage(p,i))})}
let printing=false
window.onbeforeprint=()=>{if(!printing)prepare()}
window.onafterprint=()=>{printing=false;$('#print').replaceChildren()}
async function pdf(one){dialog.close();prepare(one);printing=true;try{
 const pageSet=pages().filter((p,i)=>!one||i===n)
 const styles=new Set(pageSet.flatMap(p=>p.boxes.map(b=>b.font)))
 if(styles.has(3))await document.fonts.load('22px StudyKai','研学字')
 if(styles.has(4))await document.fonts.load('22px StudyDisplay','研学字')
 await document.fonts.ready;await Promise.all($$('#print img').map(im=>im.decode()));await Promise.all(pages().filter((p,i)=>p.art&&(!one||i===n)).map(p=>{let im=new Image();im.src=files[p.art];return im.decode()}));document.title=proj.theme+'-'+title(a)+(one?'-第'+(n+1)+'页':'');window.print()}catch{printing=false;$('#print').replaceChildren();tell('配图或字体未加载，请检查本册后重新导出')}}
function act(k,j){
 const p=page(),b=active()
 if(dialog.open&&k!=='use')dialog.close()
 switch(k){
 case 'type':return typePicker()
 case 'close':return
 case 'use':return temp()
 case 'props':case 'image':tab=k;ref=false;return render()
 case 'student':case 'teacher':a=+(k==='teacher');return go(0)
 case 'select':selected=j;ref=false;return render()
 case 'undo':return restore(past,future)
 case 'redo':return restore(future,past)
 case 'next':case 'prev':return go(n+(k==='next'?1:-1))
 case 'go':return go(j)
 case 'pages':return pop('页面目录',$('#toc').innerHTML+row(btn('insert','导入整页图'),btn('dup','复制当前页')))
 case 'ocr':case 'manual':return markMode(k==='manual')
 case 'ref':ref=!ref;mark=false;return preview()
 case 'add':remember();p.boxes.push(layer('新增文字',20,45,60,8,5));selected=p.boxes.length-1;ref=false;tab='props';render();return $('#text').select()
 case 'del':remember();p.boxes.splice(selected,1);selected=Math.max(0,selected-1);return render()
 case 'thirty':remember();b.untouched=false;b.text='观察时间　30 分钟';ref=false;return render()
 case 'apply':ref=false;render();return storeNow().then(ok=>tell(ok?'修改已保存到云端':'保存失败，请下载草稿备份'))
 case 'smaller':case 'bigger':case 'bold':remember();b.untouched=false;if(k==='bold')b.bold=!b.bold;else{const obj=canvas.querySelector('.sel');b.size=Math.min(32,Math.max(1.5,(b.size||parseFloat(getComputedStyle(obj).fontSize)*100/canvas.clientWidth)+(k==='bigger'?.35:-.35)))}ref=false;return render()
 case 'insert':case 'replace':importMode=k;$('#imageFile').click();return
 case 'dup':remember();const dupe=structuredClone(p);delete dupe.pending;delete dupe.queued;pages().splice(n+1,0,dupe);return go(n+1)
 case 'delete':if(p.pending)return reviewJobs();if(pages().length>1){remember();pages().splice(n,1);return go(n)}return tell('至少保留一页')
 case 'up':case 'down':{let i=n+(k==='up'?-1:1);if(i<0||i>=pages().length)return;remember();pages().splice(i,0,pages().splice(n,1)[0]);return go(i)}
 case 'fit':case 'minus':case 'plus':zoom=k==='fit'?1:Math.min(3,Math.max(.5,zoom+(k==='plus'?.25:-.25)));return resize()
 case 'copy':$('#prompt').select();return tell(document.execCommand('copy')?'生图提示词已复制':'请复制选中的提示词')
 case 'pdf':return pop('导出 PDF','<p>精修稿独立导出，不会更改章节、登记成品或确认交付。'+(proj.ready[a]?'':'本册章节尚未齐备或需要核对，PDF 带待核对标记。')+'</p>'+'<div class="tip">'+title(a)+'　·　'+pages().length+' 页　·　A5 竖版<br>选择「另存为 PDF」，使用实际大小、无边距，关闭页眉和页脚，勾选背景图形。</div><p>请先核对替换区域、时间和文字是否完整。</p>'+row(btn('one','仅当前页'),btn('whole','导出整册','primary')))
 case 'one':case 'whole':return pdf(k==='one')
 case 'project':return pop('本地草稿','<p>草稿保留两册内容和导入图片。关闭或刷新网页前请下载。</p>'+row(btn('open','载入草稿'),btn('save','下载草稿','primary')))
 case 'save':return save('研学手册-编辑草稿.json',JSON.stringify({project:proj.id,revision:proj.rev,all,uploads:Object.fromEntries(Object.entries(files).filter(([k])=>/^pic/.test(k))),a,n}))
 case 'open':return $('#draftFile').click()
 }
}
$('#draftFile').onchange=async e=>{
 try{const file=e.target.files[0];if(!file)return;let v=JSON.parse(await file.text())
 if(unresolved().length)return reviewJobs();if(v.project!==proj.id||v.revision!==proj.rev)return tell('请在对应的项目和策划版本中载入草稿');if(!Array.isArray(v.all)||v.all.length!==2||![0,1].includes(v.a)||!v.all[v.a][v.n])throw Error()
 for(let [k,s] of Object.entries(v.uploads)){if(!/^pic\d+$/.test(k)||!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s))throw Error()}
 v.all.forEach((book,i)=>{if(!book.length)throw Error();book.forEach(p=>{if(!Array.isArray(p.boxes)||typeof p.name!=='string'||(p.pic?!(p.pic==='cover'||Object.hasOwn(v.uploads,p.pic)):!base[i][p.source]?.html))throw Error()
 if(p.art&&!Object.hasOwn(v.uploads,p.art))throw Error();if(typeof p.source!=='number'&&!p.pic)throw Error();p.boxes.forEach(b=>{if(b.font!=null&&(!Number.isInteger(b.font)||!family[b.font]))throw Error();if([b.fill,b.color].some(c=>c&&!/^#[0-9a-f]{6}$/i.test(c)))throw Error();if(b.mask&&!b.original)b.original='';if(typeof b.text!=='string'||b.mask&&!Array.isArray(b.mask))throw Error()})})})
 remember();Object.assign(files,v.uploads);all=v.all;a=v.a;go(v.n)
 }catch{tell('无法载入，请选择本编辑器保存的草稿')}finally{e.target.value=''}
}
$('#imageFile').onchange=async e=>{const file=e.target.files[0];if(!file)return;if(file.size>24000000)return tell('图片不能超过 24 MB');e.target.value='';if(!/^image\/(jpeg|png|webp)$/.test(file.type))return tell('请选择 JPG、PNG 或 WebP')
 const read=new FileReader();read.onload=async()=>{const img=new Image();img.src=read.result;try{await img.decode()}catch{return tell('图片无法打开')}
 const key='pic'+Date.now();files[key]=img.src;remember()
 if(importMode==='insert'){pages().splice(n+1,0,{name:'导入图页',pic:key,boxes:[]});go(n+1)}
 else{delete page().art;page().pic=key;page().tone="";page().boxes=page().boxes.filter(b=>!b.mask);go(n)}
 tell('已按 A5 页面铺满。可框选单行文字或数字进行替换。')};read.readAsDataURL(file)}
document.addEventListener('click',e=>{let el=e.target.closest('[data-do]');if(el){let [k,j]=el.dataset.do.split(':');act(k,+j)}})
document.addEventListener('keydown',e=>{if(!flow.hidden||dialog.open||e.target.matches('textarea,input,select'))return
 if(e.key==='Escape'){pointer=null;ref=false;render()}
 if(e.key==='ArrowRight'||e.key==='ArrowLeft')act(e.key==='ArrowRight'?'next':'prev')
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){e.preventDefault();act(e.shiftKey?'redo':'undo')}})
/*FLOW*/
})()