const flow=$('#flow'),old=ctx.stored,looks=['江南水墨','青绿山水','暖彩手绘'],tones=['','saturate(1.6) hue-rotate(33deg)','sepia(.38) saturate(1.7)'],models=['gpt-image-2.6-flare','gpt-image-2.6-sunburst']
let pref=old?.settings||{model:models[0],style:0,subject:proj.theme + '，远山、白鹭与自然景观',sample:false,done:false},jobs=old?.jobs||[],route=old||ctx.quick?'workspace':'start',running=false,halt=false,plan=[],confirmRun,saveClock,saveNote=old?'云端草稿':'新建精修稿',ready=false,chosen=new Set(),batchInfo='',peek=0
if(old){all=old.all;Object.assign(files,old.uploads);a=old.a;n=old.n}
const fbtn=(k,t,c='outline',off=false)=>'<button data-f="'+k+'" class="'+c+'" '+(off?'disabled':'')+'>'+t+'</button>',miniName=m=>m===models[0]?'Flare':'Sunburst',count=()=>all[0].length+all[1].length,metric=()=>all[0].length+' 页学生版 · '+all[1].length+' 页教师版',cap=()=>all[0].find(p=>p.source===0&&p.pic),imgPages=()=>all.flatMap((book,i)=>book.flatMap((p,k)=>!p.pic&&base[i][p.source].html.includes('vpainting')?[{i,k,p,id:i+'-'+k}]:[]))
let saving=0
function saveLabel(s){saveNote=s;$$('.saved').forEach(el=>el.textContent=s)}
function picks(){return imgPages().filter(t=>!t.p.pending)}
function readSelection(){chosen=new Set(picks().filter(t=>t.p.queued).map(t=>t.id))}
function setSelection(ids){
 const idsSet=new Set(ids)
 for(const t of imgPages())t.p.queued=!t.p.pending&&idsSet.has(t.id)
 readSelection();pref.picked=true;queueSave()
}
function unresolved(){return all.flatMap((book,i)=>book.filter(p=>p.pending).map(p=>({p,i})))}
function issueLine(){
 const list=unresolved();if(!list.length||running)return ''
 return '<aside class="issues"><b>有 '+list.length+' 页需核对账单</b><small>已暂停这些页面，不会自动重发。</small>'+fbtn('review','查看请求记录 →','link')+'</aside>'
}
function openBatch(){
 if(!pref.picked)setSelection(picks().filter(t=>!t.p.art&&[1,4,6,7].includes(t.k)&&!t.i).map(t=>t.id))
 else readSelection()
 show('batch');queueSave()
}
const storeNow=async()=>{
 const serial=++saving
 saveLabel('正在保存…')
 clearTimeout(saveClock);saveClock=null
 try{
 const ok=await ctx.save(structuredClone({name:old?.name||proj.cover+' · '+proj.grade,style:looks[pref.style],status:running?'任务未完成':unresolved().length?'有请求待核对':pref.done?'整册已排版':pref.sample?'样稿已就绪':'编辑草稿',all,a,n,settings:pref,jobs,route:flow.hidden?'editing':route,selected,uploads:Object.fromEntries(Object.entries(files).filter(([k])=>k.startsWith('pic')&&all.some(book=>book.some(p=>p.pic===k||p.art===k))))}))
 if(serial!==saving)return ok
 saveNote=ok?'已保存到云端':'临时保存，请下载草稿'
 }catch(e){if(serial!==saving)return false;saveNote='保存失败，请下载草稿';tell(String(e.message||saveNote).slice(0,90))}
 $$('.saved').forEach(el=>el.textContent=saveNote)
 return saveNote==='已保存到云端'
}
function queueSave(){if(!ready)return;saveLabel('有未保存修改');clearTimeout(saveClock);saveClock=setTimeout(storeNow,350)}
function markJob(name,detail){jobs.unshift({name,detail,time:new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})});queueSave()}
const options=(values,selected)=>values.map((m,i)=>'<option value="'+i+'" '+(i===selected?'selected':'')+'>'+esc(m)+'</option>').join('')
const online=()=>ctx.cloud.includes(pref.model)
function settings(){
 return '<label>生图模型</label><select aria-label="生图模型" data-setting="model">'+options(models.map(m=>'GPT Image 2.6 · '+miniName(m)),models.indexOf(pref.model))+'</select><div class="net"><small data-net></small>'+fbtn('connect','刷新连接','link')+'</div><label>画面风格</label><div class="looks">'+looks.map((t,i)=>fbtn('style:'+i,'<i style="filter:'+tones[i]+'"></i>'+t,i===pref.style?'on':'')).join('')+'</div>'
}
function signal(){
 $$('[data-net]').forEach(e=>e.textContent=online()?(pref.model===models[1]?'已连接 · 服务可能波动':'已连接工作台网关'):'未连接 · 可用本地试排')
 $$('.paid').forEach(el=>el.disabled=!online()||running)
}
function promptFor(p,wide){
 return looks[pref.style]+'，中国研学手册'+(wide?'横幅插画，构图集中在水平中线，主题为'+p.name:'竖版封面，画面上方三分之一和底部留出素色空间供后续排字')+'。'+(wide?'依据「'+proj.theme+'」绘制与本页学习活动相符的画面，主要物体放在画面中间三分之一，适合横幅裁切':pref.subject)+'。宣纸肌理，层次清晰，禁止任何文字、数字、边框、签名或水印。'
}
function availableArt(){
 const items=new Map()
 if(cap()?.pic.startsWith('pic'))items.set(cap().pic,'封面山水');all.flat().sort((a,b)=>Number(!!b.lastPrompt)-Number(!!a.lastPrompt)).forEach(r=>{if(r.art&&!items.has(r.art))items.set(r.art,r.name)})
 return [...items]
}
function artTools(){
 const p=page(),can=p.pic||base[a][p.source].html.includes('vpainting')
 queueMicrotask(signal)
 const prompt=p.prompt??promptFor(p,!p.pic)
 const reuse= !p.pic&&can?availableArt().map(([key,t])=>'<button class="reuse" data-f="reuse:'+key+'" aria-label="复用'+esc(t)+'插画"><img alt="" src="'+files[key]+'">'+esc(t)+'</button>').join(''):''
 return '<h3>AI 配图</h3>'+(innerWidth<=640?'<details class="modelmenu"><summary>'+miniName(pref.model)+' · '+looks[pref.style]+'　切换模型与风格</summary>'+settings()+'</details>':settings())+(can?'<div class="line"><label for="prompt">发送给模型的提示词</label>'+fbtn('defaultPrompt','恢复建议','link')+'</div><textarea id="prompt" rows="6" maxlength="1200" placeholder="描述主体、场景、配色、构图或需要画出的文字…" '+(p.prompt!=null?'data-edited="1"':'')+'>'+esc(prompt)+'</textarea><div class="net"><small id="charcount">'+prompt.length+' / 1200</small>'+btn('copy','复制提示词')+'</div>'+fbtn('single','发送提示词并生成　↑','primary paid wide')+'<p class="hint">约 10 积分 / 张 · 发送前可确认。'+(p.pic?'替换整张底图，保留独立文字，移除旧图遮盖框。':'只替换插画区，保留文字和表格。')+'</p>'+(reuse?'<details><summary>复用本册配图 · 免费</summary><div class="repics">'+reuse+'</div></details>':''):'<p>此页保留表格与书写空间，可导入整页图。</p>')+'<hr>'+row(btn('insert','导入整页图'),...(p.pic?[btn('replace','更换底图')]:[]))+fbtn('workspace','查看 Workspace','link')
}
function source(){
 return '<div class="fsource"><div class="frow"><h3>研学方案</h3><i>已读取</i></div><b>'+esc(proj.theme)+'</b><p>'+esc(proj.school)+' · '+esc(proj.grade)+'<br>'+esc(proj.date)+'　'+esc(proj.students)+' 名学生 / '+esc(proj.teachers)+' 名教师</p>'+fbtn('read','第 '+proj.rev+' 版　·　查看 '+proj.chapters.length+' 章　↗','link')+'<hr><div class="frow"><h3>活动行程</h3><small>'+proj.trip.length+' 段</small></div>'+proj.trip.map(t=>'<div class="trip"><time>'+esc(t.startAt)+'</time><div>'+esc(t.title)+'<small>'+esc(t.location)+'</small></div></div>').join('')+'</div>'
}
function logList(){return '<h3>任务记录</h3>'+jobs.map(t=>'<div class="job"><small>'+esc(t.time)+'</small><b>'+esc(t.name)+'</b><small>'+esc(t.detail)+'</small></div>').join('')}
function pane(){
 if(running)return '<h3>正在生成</h3><p>'+esc(batchInfo)+'</p><progress value="'+plan.filter(t=>t.ok).length+'" max="'+plan.length+'"></progress><p>请保持页面打开。已完成的配图会逐张存入草稿。</p>'+fbtn('stop',halt?'本张完成后停止':'停止后续生成','outline',halt)+'<hr>'+logList()
 if(route==='workspace')return fbtn('logs','任务记录 · '+jobs.length,'mobilelogs outline')+'<h3>继续制作</h3><p>点击任一页编辑文字和配图。可在编辑器内导入含字图片，框选识别并替换。</p>'+fbtn('edit','打开沉浸编辑器　→','primary wide')+(all[0].some(p=>p.pic==='flat')?fbtn('demo','试改图片里的「25 分钟」','outline wide'):all[0].some(p=>p.name==='古桥观察站')?fbtn('demo','查看古桥观察站 · 图文精修','outline wide'):'')+(availableArt().length&&imgPages().some(t=>!t.p.art)?fbtn('shareart','按主题复用配图 · 免费','outline wide'):'')+fbtn('pdf','导出'+title(a)+' PDF','outline wide')+'<hr>'+logList()
 if(route==='batch'){
 let assets=imgPages()
 return '<h3>批量生成整册</h3>'+fbtn('missing','仅选未配图页','outline')+'<span id="counts"></span><p>'+metric()+'。复用封面，文字、表格和日期在本机排版。勾选需要新画的插图。</p><div class="frow"><b>'+miniName(pref.model)+' · '+looks[pref.style]+'</b>'+fbtn('all','全选 / 清空','link')+'</div><div class="pick">'+assets.map(({i,k,p,id})=>'<div class="pickrow"><label><input type="checkbox" value="'+id+'" '+(p.pending?'disabled':chosen.has(id)?'checked':'')+'><small>'+(i?'师':'生')+' '+nn(k+1)+'</small> '+esc(p.name)+(p.pending?' · 待核对':p.art?' · 已配图':'')+'</label>'+fbtn('instruction:'+id,p.prompt?'已编辑':'提示词','link',!!p.pending)+'</div>').join('')+'</div><div class="net"><small data-net></small>'+fbtn('connect','刷新连接','link')+'</div>'+fbtn('batchCloud','云端配图并排版','primary paid wide')+fbtn('batchLocal','用现有插画排整册 · 免费','outline wide')+fbtn('start','‹ 调整样稿设置','link')
 }
 return '<h3>封面样稿</h3>'+settings()+'<label>封面提示词</label><textarea rows="2" maxlength="500" id="subject">'+esc(pref.subject)+'</textarea><p class="hint">云端只接收确认框里的画面提示词。请勿填写学生姓名或联系方式。</p>'+fbtn('cloud',pref.sample?'重新生成封面 · 约 10 积分':'云端生成样稿 · 约 10 积分','primary wide paid',!cap())+fbtn('local','用内置插画试排 · 免费','outline wide')+(pref.sample?'<hr>'+fbtn('batch','确认样稿，批量生成　→','primary wide'):'')+fbtn('edit','直接编辑现有页面　↗','link')+(jobs.length>1?'<hr>'+logList():'')
}
function show(next=route){
 route=next;flow.hidden=false;$('#shell').hidden=true
 const ws=route==='workspace',busy=running
 flow.innerHTML='<div class="fhead"><div class="brand">'+fbtn('back','‹ 策划工作台','outline',busy)+'<i>册</i><b>研学手册</b></div><div class="stepper">'+['方案与样稿','整册生成','图文精修'].map((t,i)=>fbtn(['start','batch','workspace'][i],'<em>'+nn(i+1)+'</em> '+t,i===(ws?2:route==='batch'?1:0)?'active':'',busy)).join('')+'</div><div><small class="saved">'+esc(saveNote)+'</small>'+fbtn(ws?'start':'workspace',ws?'样稿设置':'Workspace','outline',busy)+'</div></div><div class="fbody '+(ws?'lib':'')+'">'+source()+'<div class="fcenter">'+(ws?'<div class="frow"><h3>我的页面</h3><div>'+[0,1].map(i=>fbtn('book:'+i,title(i)+' '+all[i].length,i===a?'on':'',busy)).join('')+'</div></div><div class="gridbook"></div>':'<div class="frow"><b>'+(pref.sample?esc(pref.origin||'本地')+'样稿':'版式预览')+'</b><small>A5 竖版　·　148 × 210 mm</small></div><div class="paperframe"><div id="proof"></div></div><div class="frow"><span>'+metric()+'</span>'+fbtn('edit','编辑图文 ↗','link',busy)+'</div>')+'</div><div class="fpanel">'+issueLine()+pane()+'</div></div>'
 if(ws){pages().forEach((p,i)=>{let el=document.createElement('button');el.dataset.f='goto:'+i;el.disabled=busy;el.append(paintPage(p,i));el.append(nn(i+1)+'　'+p.name);$('.gridbook').append(el)})}
 else {let original=a;a=0;let example=cap()||all[0][0];$('#proof').append(paintPage(example,0));a=original}
 signal();updateCount()
}
function updateCount(){if($('#counts'))$('#counts').textContent='已配 '+imgPages().filter(t=>t.p.art).length+' / '+imgPages().length+' 页 · 选中 '+chosen.size+' 页';let el=$('[data-f=batchCloud]');if(el){el.disabled=!online()||!chosen.size;el.textContent='生成 '+chosen.size+' 张插画 · 约 '+chosen.size*10+' 积分'}}
function edit(i=n){flow.hidden=true;flow.replaceChildren();$('#shell').hidden=false;go(i)}
function entry(i,p,wide,prompt){return {i,p,wide,prompt:prompt??p.prompt??promptFor(p,wide),label:title(i)+' · '+p.name}}
function reviewJobs(){
 const list=unresolved()
 pop('核对已发送的请求','<p>请先核对账号账单和已收到的图片。解除暂停只允许重新选择，重新提交可能再次计费。</p>'+list.map(({p,i},j)=>'<div class="job"><b>'+title(i)+' · '+esc(p.name)+'</b><small>'+esc(p.pending.model)+' · '+esc(p.pending.time)+'</small><small style="overflow-wrap:anywhere">'+esc(p.pending.id)+'</small>'+fbtn('recover:'+j,'取回原图 · 免费','primary')+fbtn('release:'+j,'我已核对，解除暂停','outline')+'</div>').join('')+btn('close','暂不处理'))
}
function request(kind){
 if(!online())return tell('请先刷新生图网关连接')
 const rows=kind==='single'?[entry(a,page(),!page().pic,$('#prompt').value)]:kind==='batch' ? imgPages().filter(t=>chosen.has(t.id)).map(t=>entry(t.i,t.p,true)) : cap()?[entry(0,cap(),false,promptFor(cap(),false))]:[]
 if(rows.some(t=>t.p.pending))return reviewJobs()
 if(!rows.length)return tell('没有可生成的页面')
 if(rows.some(t=>!t.prompt.trim()))return tell('请填写画面说明')
 pop('确认云端生图','<div class="tip">'+esc(pref.model)+'<br>'+rows.length+' 张 · 预计 '+rows.length*10+' 积分，以实际账单为准</div><p>将替换对应插图。已发送的任务可能扣费，失败后不会自动重试。</p>'+rows.map(t=>'<details><summary>'+esc(t.label)+' · '+(t.wide?'1536 × 1024':'1024 × 1536')+'</summary>'+esc(t.prompt)+'</details>').join('')+'<label class="consent"><input type="checkbox" id="consent">我已核对提示词，同意按账号计费</label>'+row(btn('close','取消'),fbtn('pay','确认并生成','primary',true)))
 $('#consent').onchange=e=>$('[data-f=pay]').disabled=!e.target.checked
 confirmRun=()=>run(kind,rows,true)
}
async function run(kind,rows,real){
 if(running)return
 running=true;halt=false;plan=rows;remember()
 const single=kind==='single',batch=kind==='batch'
 if(batch)pref.done=false
 let error=''
 try{
 for(const t of rows){
 if(halt)break
 batchInfo=(rows.indexOf(t)+1)+' / '+rows.length+'　'+t.label;show(batch?'batch':'start')
 let key
 if(real){
 const id=crypto.randomUUID()
 if(t.p.pending)throw Error('请先核对上次请求')
 t.p.pending={id,wide:t.wide,cover:!single&&!batch,time:new Date().toLocaleString('zh-CN'),model:pref.model}
 t.p.queued=false;readSelection()
 markJob('准备发送 · '+t.label,miniName(pref.model)+' · '+id.slice(0,8)+' · 如中断请先核对账单')
 if(!await storeNow()){delete t.p.pending;t.p.queued=batch;readSelection();throw Error('无法在云端保存进度，未发送请求')}
 const r=await ctx.generate({signal:AbortSignal.timeout(320000),method:'POST',headers:{'X-Book-Workspace':'1','Content-Type':'application/json'},body:JSON.stringify({model:pref.model,size:t.wide?'1536x1024':'1024x1536',id,consent:'user-confirmed-paid-image',prompt:t.prompt})})
 const v=await r.json();if(!r.ok||!v.image)throw Error(v.error||'未收到图片')
 let image=new Image();image.src=v.image;await image.decode();key='pic'+Date.now();files[key]=v.image
 }else{await new Promise(ok=>setTimeout(ok,520));key='cover'}
 if(!batch||real){
 const targets=single||batch?[t.p]:all.map(book=>book.find(p=>p.source===0&&p.pic)).filter(Boolean)
 for(const o of targets){if(t.wide){o.art=key;o.boxes=o.boxes.filter(b=>!b.mask)}else{o.pic=key;o.boxes=o.boxes.filter(b=>!b.mask)}o.tone=real?'':tones[pref.style]}
 }else imgPages().forEach(({p})=>{if(!p.art)p.tone=tones[pref.style]})
 t.ok=true
 if(real){delete t.p.pending;t.p.lastPrompt=t.prompt;t.p.model=pref.model}
 if(single&&t.p.source===0){pref.origin=miniName(pref.model)+' 云端'}
 if(!batch&&!single){pref.sample=true;pref.origin=real?miniName(pref.model)+' 云端':'本地试排';pref.done=false}
 if(real)markJob(t.label+' · 配图完成',miniName(pref.model)+' / '+looks[pref.style])
 if(batch&&real)chosen.delete(t.i+'-'+all[t.i].indexOf(t.p))
 if(real&&!await storeNow()){halt=true;error='图片已留在当前页面，云端保存失败，请下载草稿。'}
 }
 if(batch&&rows.every(t=>t.ok)){pref.done=true;markJob('整册排版完成',metric()+(real?' · 新增 '+rows.length+' 张云端插图':' · 复用已有插图'))}
 if(!batch&&!real)markJob('本地样稿已生成',looks[pref.style]+' · 未调用模型')
 }catch(e){error='已停止 · '+e.message.slice(0,95)+'。请先核对任务及账单。'}
 running=false
 if(error||halt)markJob('队列停止',error||'已保留完成的页面')
 if(single)edit(n);else show(batch&&pref.done?'workspace':batch?'batch':'start');await storeNow()
 if(error)pop('生成暂停','<p>'+esc(error)+'</p>'+btn('close','我知道了','primary'));else tell(halt?'已停止后续任务':single?'本页配图已替换':batch?'两册已排版，可逐页精修':'样稿已就绪，请确认封面')
}
function settingsChanged(){
 if(!flow.hidden){pref.sample=false;pref.done=false;show('start')}
 else {const menu=$('.modelmenu summary');if(menu)menu.textContent=miniName(pref.model)+' · '+looks[pref.style]+'　切换模型与风格'
 const p=$('#prompt');if(p&&p.dataset.edited!=='1'){p.value=promptFor(page(),!page().pic);$('#charcount').textContent=p.value.length+' / 1200'}$$('.looks button').forEach((b,i)=>b.classList.toggle('on',i===pref.style));signal()}
 queueSave()
}
document.addEventListener('change',e=>{
 if(e.target.matches('[data-setting]')){pref.model=models[e.target.value];settingsChanged()}
 if(e.target.matches('.pick input')){if(e.target.checked)chosen.add(e.target.value);else chosen.delete(e.target.value);setSelection(chosen);updateCount()}
})
document.addEventListener('input',e=>{if(e.target.id==='prompt'){e.target.dataset.edited='1';page().prompt=e.target.value;$('#charcount').textContent=e.target.value.length+' / 1200';queueSave()}if(e.target.id==='subject'){pref.subject=e.target.value;pref.sample=false;pref.done=false;$('[data-f=batch]')?.remove();queueSave()}})
document.addEventListener('click',async e=>{
 const button=e.target.closest('[data-f]');if(!button)return
 const [k,j]=button.dataset.f.split(':')
 if(running&&k!=='stop')return
 switch(k){
 case 'defaultPrompt':delete page().prompt;inspector();queueSave();break
 case 'reuse':if(availableArt().some(([key])=>key===j)){remember();page().art=j;page().tone='';page().boxes=page().boxes.filter(b=>!b.mask);markJob('复用配图',title(a)+' · '+page().name);render();tell('已复用插画，未产生费用')}break
 case 'instruction':{
 const t=imgPages().find(t=>t.id===j)
 pop('配图提示词 · '+t.p.name,'<label for="instruction">'+title(t.i)+' · 第 '+(t.k+1)+' 页 · '+miniName(pref.model)+'</label><textarea id="instruction" rows="8" maxlength="1200">'+esc(t.p.prompt??promptFor(t.p,true))+'</textarea><p class="hint">仅发送以上内容。保存后自动勾选此页，批量提交前可核对。</p>'+row(btn('close','取消'),fbtn('applyPrompt','保存提示词','primary')))
 $('[data-f=applyPrompt]').onclick=()=>{if(!$('#instruction').value.trim())return $('#instruction').focus();t.p.prompt=$('#instruction').value;chosen.add(j);setSelection(chosen);dialog.close();let y=$('.pick').scrollTop;show();$('.pick').scrollTop=y;queueSave()}
 break}
 case 'logs':return pop('Workspace',logList())
 case 'stop':halt=true;button.disabled=true;button.textContent='本张完成后停止';break
 case 'connect':button.disabled=true;await ctx.connect();button.disabled=false;signal();updateCount();tell(online()?'已核对当前可用模型':'生图网关暂不可用，请稍后刷新连接');break
 case 'read':return pop('研学方案 · 第 '+proj.rev+' 版','<p>当前工作区保留这一版方案。方案更新后可返回第五环节新建工作区。</p>'+proj.chapters.map((t,i)=>'<details '+(!i?'open':'')+'><summary>'+esc(t.title)+(t.stale?' · 待复核':'')+'</summary><p>'+esc(t.text||'尚未填写')+'</p>'+fbtn('borrow:'+i,'加入画面说明','link')+'　'+fbtn('excerpt:'+i,'摘录到学生导读','outline',!t.text||!all[0].some(r=>r.name==='研学导读'))+'</details>').join(''))
 case 'excerpt':{
 const p=all[0].find(p=>p.name==='研学导读'),tmp=document.createElement('div')
 tmp.innerHTML=base[0][p.source].html
 const idx=+tmp.querySelector('.vprose [data-id]')?.dataset.id
 if(!p.boxes[idx])return
 const current=p.boxes[idx]
 pop('摘录到学生导读','<p>替换学生册导读正文，不影响原方案。可先精简内容，再检查页面排版。</p><textarea rows="6" maxlength="120" id="excerpt">'+esc(proj.chapters[j].text.slice(0,120))+'</textarea><small>最多 120 字，已截取前 120 字供编辑。</small>'+row(btn('close','取消'),fbtn('useExcerpt','应用并查看','primary')))
 $('[data-f=useExcerpt]').onclick=()=>{remember();current.text=$('#excerpt').value;markJob('已更新学生导读',proj.chapters[j].title);dialog.close();a=0;edit(all[0].indexOf(p));selected=idx;render()}
 break}
 case 'borrow':pref.subject=(pref.subject+'。'+proj.chapters[j].text).slice(0,500);dialog.close();pref.sample=false;show('start');queueSave();break
 case 'back':if(await storeNow()||confirm('草稿保存失败。返回将丢失未保存的修改，确认返回？'))ctx.close();break
 case 'workspace':case 'start':show(k);await storeNow();break
 case 'edit':edit();break
 case 'goto':edit(+j);break
 case 'book':a=+j;n=0;show();queueSave();break
 case 'demo':a=0;edit(pages().findIndex(p=>p.pic==='flat'||p.name==='古桥观察站'));break
 case 'shareart':{
 const src=availableArt(),choose=s=>src.find(([id,name])=>s.test(name))?.[0],bridge=choose(/封面|导读/),field=choose(/访谈|村落/),test=choose(/纸桥|实验/)
 const targets=picks().filter(t=>!t.p.art);remember()
 targets.forEach(({p},i)=>{
 p.art=(/试验|实验|探究|探究任务|分组|评价/.test(p.name)?test:/访谈|讨论|互评|分享|行前|安全|师生|分工|应急/.test(p.name)?field:/导读|观察|手记|印章|寄语/.test(p.name)?bridge:null)||src[i%src.length][0];p.tone=''
 })
 markJob('已复用配图',targets.length+' 页 · 本地编排，未计费');show();await storeNow();tell('已复用配图，原有配图保持不变');break}
 case 'style':pref.style=+j;settingsChanged();break
 case 'batch':return openBatch()
 case 'review':return reviewJobs()
 case 'recover':{
 const t=unresolved()[+j];if(!t)return
 button.disabled=true
 const job=t.p.pending
 try{
 const result=await ctx.result(job.id)
 if(!result.image||job!==t.p.pending)throw Error()
 const im=new Image();im.src=result.image;await im.decode()
 const key='pic'+Date.now();files[key]=result.image
 const targets=job.cover?all.map(r=>r.find(p=>p.source===0&&p.pic)).filter(Boolean):[t.p]
 for(const p of targets){if(job.wide)p.art=key;else p.pic=key;p.tone='';p.boxes=p.boxes.filter(b=>!b.mask)}
 if(job.cover){pref.sample=true;pref.origin='云端'}
 delete t.p.pending;markJob('取回原图',t.p.name);dialog.close();if(flow.hidden)render();else show()
 if(await storeNow())tell('原图已取回，没有重新计费')
 }catch{button.disabled=false;tell('暂未取到图片，请稍后查询，不要重复提交');button.textContent='暂未取回，稍后再查'}
 break}
 case 'release':{const t=unresolved()[+j];if(!t)return;markJob('手动解除暂停',t.p.name+' · 未重新提交');delete t.p.pending;dialog.close();if(flow.hidden)render();else show();await storeNow();return tell('已解除暂停，未提交新请求')}
 case 'missing':setSelection(picks().filter(t=>!t.p.art).map(t=>t.id));show();break
 case 'all':setSelection(chosen.size===picks().length?[]:picks().map(t=>t.id));show();break
 case 'local':if(!cap())return tell('封面已删除，请从手册首页新建草稿');return run('cover',[entry(0,cap(),false,promptFor(cap(),false))],false)
 case 'batchLocal':return run('batch',[{label:'编排 '+count()+' 页图文'}],false)
 case 'batchCloud':return request('batch')
 case 'single':case 'cloud':return request(k)
 case 'pay':if(!running&&$('#consent')?.checked&&confirmRun){dialog.close();const go=confirmRun;confirmRun=null;await go()}break
 case 'pdf':edit();act('pdf');break
 }
})
window.addEventListener('pagehide',()=>{if(ready)storeNow()})
window.addEventListener('beforeunload',e=>{if(running){e.preventDefault();e.returnValue=''}})
ready=true
if(!old)markJob('已读取第 '+proj.rev+' 版方案',proj.chapters.length+' 章 · '+proj.trip.length+' 段行程')
if(old?.status==='任务未完成')markJob('上次任务中断','请先核对账单，未自动重新提交')
readSelection()
if(ctx.quick)edit()
else if(old?.route==='editing'){edit();selected=Math.min(Math.max(0,old.selected||0),page().boxes.length-1);render()}
else if(old?.route==='batch')openBatch()
else show(old?.route==='start'?'start':route)
document.addEventListener('visibilitychange',()=>{if(document.hidden&&saveClock)storeNow()})
ctx.onConnect=()=>{if(!running){signal();updateCount()}}
