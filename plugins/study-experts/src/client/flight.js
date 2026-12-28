// 复用已定版传卷镜头。舞台只呈现交接，不提交业务请求。
export const roles=[0,1,3,0,2,5]
export const expertKeys=['planning-designer','course-designer','handbook-designer','resource-coordinator','cost-estimator','safety-reviewer','material-designer']
const phases=['需求采集','课程规划','资源计调','研学方案','研学手册','质检交付']
const shortRole=i=>['方案策划师','课程研发师','手册设计师','资源计调师','成本报价师','安全审查员','物料设计师'][i]||'项目负责人'
const base=['活动需求单','课程规划表','资源调度单','研学方案','师生手册','交付清单']
const num=i=>String(i+1).padStart(2,'0')

const headshot=i=>'<img alt="" class="rface" src="'+people[i].src+'">'
const otherOwner=[null,null,null,null,null,null]
const assignments=['按学段和时长排课','核对场地容量与转场','整合行程并核算报价','编排师生手册与物料','复核安全与交付清单','审阅并下载交付包']
export function createFlight(portrait){
let source,target,parcel=base,info={},manual=false
const giver=()=>shortRole(source),taker=()=>shortRole(target)
const people=expertKeys.map(id=>({src:portrait(id,'')}))
 const dlg=document.createElement('dialog')
 dlg.id='flightDialog';dlg.setAttribute('aria-labelledby','flightName')
 dlg.innerHTML='<section class="vista"><div class="vistaBar"><strong><i>卷</i><span id="filmName"></span></strong><button id="filmClose"></button></div><h2 id="flightName"></h2><div class="valley"><canvas class="sky" aria-hidden="true"></canvas><div class="actor sender"></div><div class="actor receiver"></div><canvas class="current" aria-hidden="true"></canvas></div><div class="receiptLine" role="status"><b></b><span></span></div></section><div class="player"><div class="chapters">'+phases.map((v,i)=>'<button data-part="'+i+'"><small>'+num(i)+'</small>'+v+'</button>').join('')+'</div><div class="filmTools"><button id="filmPlay"></button><input type="range" aria-label="动画进度" min="0" max="1000" step="1"><output></output><button id="filmAll">连播六卷</button><button id="filmReturn">进入工作台</button></div></div>'
 document.body.append(dlg)
 const q=v=>dlg.querySelector(v),bar=q('input'),play=q('#filmPlay'),panel=q('.valley'),sky=q('.sky'),fg=q('.current'),reduce=matchMedia('(prefers-reduced-motion:reduce)')
 let summary='',id=1,live=false,loop=false,paused=false,elapsed=0,duration=4600,tick=0,raf=0,section=-1,version=0,near=false,W,H,A,B,dim,autoTimer,animKey=0
 const clamp=n=>Math.min(1,Math.max(n,0)),part=(p,a,b)=>clamp((p-a)/(b-a)),out=x=>1-Math.pow(1-x,3),smooth=x=>x*x*(3-2*x)
 function actor(role,gives,extra){
 const face=role==null?'<span class="portraitMe">我</span>':'<img alt="" class="'+((role===0?gives:!gives&&role!==5)?'reverse':'')+'" src="'+people[role].src+'">'
 return '<div class="face">'+face+'</div><div class="signature">'+(role==null?'项目负责人':shortRole(role))+'</div>'+(extra==null?'':'<div class="coauthor">'+headshot(extra)+shortRole(extra)+'协作</div>')
 }
 function measure(){
 if(!dlg.open)return
 const r=panel.getBoundingClientRect(),k=Math.min(2,window.devicePixelRatio||1)
 W=r.width;H=r.height;near=W<=630
 for(const canvas of [sky,fg]){
 canvas.width=Math.round(W*k);canvas.height=Math.round(H*k);canvas.getContext('2d').scale(k,k)
 }
 const pos=sel=>{const box=q(sel+' .face').getBoundingClientRect();return {x:box.left-r.left+box.width/2,y:box.top-r.top+box.height/2,r:box.width/2}}
 A=pos('.sender');B=pos('.receiver');dim=Math.min(W*.32,284)
 if(near)dim=Math.min(W*.555,204)
 draw(elapsed/duration)
 }
 function ring(c,e,p,cold){
 c.save();c.translate(e.x,e.y);c.rotate(-1.85)
 for(let j=0;j<9;j++){
 c.beginPath();c.strokeStyle=j===0?'#224b3c':'#607758';c.globalAlpha=(j===0?.8:.35)*p;c.lineWidth=j===0?2.2:.7
 c.arc(0,0,e.r*(.98+j*.01),j*.42,j*.42+6.01*p);c.stroke()
 }
 c.rotate(2.5);c.strokeStyle='#b88b45';c.globalAlpha=cold?.4:.96;c.lineWidth=1.25;c.beginPath();c.arc(0,0,e.r*1.09,.1,5.83);c.stroke()
 c.restore()
 }
 function roll(c,x,y,unfold,tilt,alpha) {
 const w=dim*unfold,h=dim*.45,k=h/100
 c.save();c.translate(x,y);c.rotate(tilt);c.globalAlpha=alpha
 c.scale(k,k);const l=w/(2*k)
 if(l>1){
 const grad=c.createLinearGradient(-l,0,l,0)
 for(const [n,v] of [[0,'#c6a570'],[.09,'#f7e5ba'],[.46,'#fff5d9'],[.91,'#f7e7c7'],[1,'#bd9654']])grad.addColorStop(n,v)
 c.fillStyle=grad;c.shadowColor='#66431b57';c.shadowBlur=9;c.shadowOffsetY=5;c.fillRect(-l,-47,2*l,94);c.shadowColor='transparent'
 c.strokeStyle='#a57c3d';c.lineWidth=1.2;c.strokeRect(-l,-45,l*2,90)
 c.strokeStyle='#ad884785';c.lineWidth=.7;c.strokeRect(-l,-40,l*2,80)
 c.save();c.beginPath();c.rect(-l,-39,l*2,78);c.clip()
 for(let j=0;j<320;j++){c.fillStyle='#9e764925';c.fillRect(106*Math.sin(j*49.3),39*Math.cos(j*76.3),.9,.85)}
 c.textAlign='center';c.textBaseline='middle';c.fillStyle='#1b3e30';c.font='700 28px InkTitle,"Songti SC",serif';c.fillText(parcel[id],0,-10,177)
 c.font='500 14px "Songti SC",serif';c.fillStyle='#74502f';c.fillText((version?'第 '+version+' 版':'当前项目'),0,20)
 c.strokeStyle='#be974f';c.beginPath();c.moveTo(-71,19);c.lineTo(-41,19);c.moveTo(41,19);c.lineTo(71,19);c.stroke();c.restore()
 }
 for(const side of [-1,1]){
 const x=side*(l+6)
 c.fillStyle='#584020';c.fillRect(x-3,-61,6,122)
 const silk=c.createLinearGradient(x-7,0,x+7,0)
 for(const [n,v] of [[0,'#493719'],[.12,'#97703b'],[.2,'#295141'],[.46,'#64806a'],[.84,'#173c32'],[1,'#aa8144']])silk.addColorStop(n,v)
 c.fillStyle=silk;c.fillRect(x-7,-49,14,98)
 for(const y of [-55,-48,-42,39,45,52]){
 c.fillStyle='#b18744';c.fillRect(x-7,y,14,3);c.fillStyle='#f6d286';c.fillRect(x-6,y,12,.85)
 }
 }
 if(unfold<.28){
 c.globalAlpha=alpha*(1-unfold/.28);c.fillStyle='#a23a26';c.fillRect(-14,-6,28,13);c.fillStyle='#f1bf70';c.fillRect(-14,-2,28,1.7)
 c.beginPath();c.moveTo(-11,1);c.quadraticCurveTo(-29,32,-22,52);c.strokeStyle='#ac3821';c.lineWidth=2;c.stroke();c.fillStyle='#ab4025';c.fillRect(-25,47,6,16)
 }
 c.restore()
 }
 function stamp(c,x,y,sz,p){
 if(!p)return
 c.save();c.translate(x,y);c.rotate(-.155);c.globalAlpha=out(p);const k=sz/60*(1+(.65*Math.pow(1-p,4)));c.scale(k,k)
 c.fillStyle='#af3825';c.fillRect(-30,-30,60,60);c.strokeStyle='#fff2cf';c.lineWidth=1.4;c.strokeRect(-27,-27,54,54)
 c.fillStyle='#fff4da';c.font='bold 23px InkTitle,"Songti SC",serif';c.textAlign='center';c.textBaseline='middle';[...(id===5&&!manual?'交付完成':'案卷收讫')].forEach((a,j)=>c.fillText(a,j<2?12:-12,(j%2)*24-12))
 for(let j=0;j<160;j++){c.fillStyle='#ffebbf63';c.fillRect(29*Math.cos(123*j),29*Math.sin(421*j),.9,1)}
 c.restore()
 }
 function draw(p) {
 if(!W)return
 const c=sky.getContext('2d'),g=fg.getContext('2d')
 c.clearRect(0,0,W,H);g.clearRect(0,0,W,H)
 const x0=A.x+A.r*.61,x1=B.x-B.r*.61,y0=A.y+A.r*.18,ym=near?A.y-A.r-65:A.y-5
 const f1=smooth(part(p,.095,.34)),f2=smooth(part(p,.55,.78)),t=(f1+f2)*.5
 const unfold=smooth(part(p,.205,.36))*(1-smooth(part(p,.525,.625)))
 const at=u=>({x:x0+(x1-x0)*u,y:y0-(y0-ym)*Math.sin(Math.PI*u)-Math.sin(2*Math.PI*u)**2*(near?16:24)})
 const loc=at(t),ink=1-part(p,.8,.96)
 ring(c,A,.15+.85*out(part(p,0,.18)),p>.65);ring(c,B,.11+.89*out(part(p,.64,.845)),p<.7)
 const active=out(part(p,.61,.86))
 q('.receiver').style.opacity=.68+.32*active
 q('.sender').style.opacity=1-.18*active
 for(let j=0;j<9;j++){
 c.beginPath()
 for(let n=0;n<=70;n++){let u=n*t/70,a=at(u);c.lineTo(a.x,a.y+Math.sin(5*u+j*.91)*(j+1)+Math.sin(44*u+j)*.65)}
 c.strokeStyle=j?'#54705c':'#244b3e';c.globalAlpha=ink*(j?.25:.75);c.lineWidth=j?.8:3.1;c.stroke()
 }
 c.globalAlpha=1
 for(let j=0;j<74;j++){
 const u=j/74,life=part(t-u,0,.38)
 if(t<=u)continue
 const a=at(u)
 g.globalAlpha=(1-life)*ink*.9;g.fillStyle=j%3?'#be8938':'#285543'
 g.beginPath();g.arc(a.x+life*11*Math.cos(6.5*j),a.y+(6+life*38)*Math.sin(24*j),.55+(j%5)*.38,0,Math.PI*2);g.fill()
 }
 g.globalAlpha=1
 for(let j=0;j<3;j++){
 const x=W*((near?.11:.27)+.70*p)-j*12,y=H*.053+j*4-6*Math.sin(p*4+j*.33),dy=4*Math.sin(p*23+j)
 c.strokeStyle='#283c31aa';c.lineWidth=1.4;c.beginPath();c.moveTo(x-7,y-dy);c.quadraticCurveTo(x-2,y-dy/2,x,y+2);c.quadraticCurveTo(x+3,y-2,x+7,y-dy);c.stroke()
 }
 roll(g,loc.x,loc.y,unfold,(1-unfold)*(.19*Math.sin(t*2*Math.PI)+.11),out(part(p,.015,.11))*(1-out(part(p,.76,.82))))
 const stampTime=part(p,.785,.855)
 stamp(g,B.x+B.r*.72,B.y+B.r*.63,near?36:56,stampTime)
 if(p>.79){
 const phase=part(p,.79,.96)
 g.save();g.translate(B.x+B.r*.72,B.y+B.r*.63)
 for(let j=0;j<24;j++){
 g.rotate(2.4);g.fillStyle=j%2?'#b63722':'#b48538';g.globalAlpha=(1-phase)*.76
 g.fillRect((near?20:30)+out(phase)*(j%7)*5,0,2+j%3,1+j%2)
 }
 g.restore()
 }
 const arrival=out(part(p,.79,.91))
 if(arrival>0){
 g.save();g.globalAlpha=arrival
 const cx=W/2,cy=near?ym:A.y
 g.textAlign='center';g.textBaseline='middle';g.shadowColor='#fffbe9';g.shadowBlur=8;g.font='700 '+(near?24:31)+'px InkTitle,"Songti SC",serif';g.fillStyle='#214537'
 g.fillText(id===5&&!manual?'阶段已确认':'交接完成',cx,cy-14)
 g.font='500 '+(near?13:15)+'px "Songti SC",serif';g.fillText(parcel[id]+(version?' · 第 '+version+' 版':''),cx,cy+20)
 g.restore()
 }
 const stage=p<.24?0:p<.58?1:p<.79?2:3
 if(section!==stage){
 section=stage
 q('.receiptLine b').textContent=[giver(id)+' 整理成卷',giver(id)+'　→　'+taker(id),'正在交给'+taker(id),taker(id)+(id===5&&!manual?'待复核':'接手下一步')][stage]
 q('.receiptLine span').textContent=stage===3?(id===5&&!manual?'交付文件由项目负责人复核':manual?'已切换对话专家，未发送消息':'接下来，'+assignments[id]):[parcel[id]+(version?' · 第 '+version+' 版':''),summary,manual?summary:'接手任务 · '+assignments[id]][stage]
 }
 bar.value=Math.round(1000*p);bar.style.setProperty('--played',(100*p)+'%')
 q('output').textContent=(p*duration/1000).toFixed(1)+' / '+(duration/1000).toFixed(1)+' 秒'
 }
 function label(){play.textContent=elapsed>=duration?'↻ 重播':paused?'▷ 继续':'Ⅱ 暂停';q('#filmAll').textContent=loop?'停止连播':'连播六卷'}
 function frame(now){
 if(paused||!dlg.open)return
 elapsed=Math.min(duration,elapsed+Math.max(0,now-tick));tick=now;draw(elapsed/duration)
 if(elapsed<duration)raf=requestAnimationFrame(frame)
 else if(live)finish()
 else if(loop&&id<5)show(id+1,false,true,true)
 else{loop=false;paused=true;label()}
 }
 function halt(){animKey++;cancelAnimationFrame(raf);clearTimeout(autoTimer);paused=true;label()}
 function start(){
 halt();if(elapsed>=duration){elapsed=0;section=-1}
 paused=false;tick=performance.now();label();raf=requestAnimationFrame(frame)
 }
 function finish(){halt();loop=false;animKey++;dlg.close();}
 function show(i,actual=false,all=false,explicit=false,change=null){
 halt();id=i;live=actual;loop=all;section=-1;elapsed=0;duration=actual?2750:4600
 manual=!!change;source=change?.from??roles[i];target=change?.to??roles[i+1]
 parcel=manual?base.map(()=>'项目资料'):base
 summary=info.name||phases[i];version=info.rev
 q('#filmName').textContent=(manual?'切换专家':actual?'专家交接':'传卷预览')+' · '+num(i)
 q('#flightName').innerHTML=manual?'项目资料交接':phases[i]+'<span>⟶</span>'+(i<5?phases[i+1]:'项目归档')
 q('.sender').innerHTML=actor(source,true,manual?null:otherOwner[i]);q('.receiver').innerHTML=actor(target,false,null)
 q('.player').hidden=actual
 q('#filmClose').textContent=actual?'跳过动画':'关闭 ×'
 q('#filmReturn').textContent='返回工作台'
 dlg.querySelectorAll('[data-part]').forEach((b,j)=>b.setAttribute('aria-pressed',String(j===i)))
 if(!dlg.open)dlg.showModal()
 const key=++animKey
 measure()
 if(reduce.matches&&!explicit){
 elapsed=duration;draw(1);label();if(live)autoTimer=setTimeout(finish,900);return
 }
 Promise.allSettled([...dlg.querySelectorAll('img')].map(img=>img.decode())).then(()=>{if(key===animKey&&dlg.open&&elapsed===0)start()})
 }
 dlg.onclick=e=>{
 const b=e.target.closest('button');if(!b)return
 if(b.dataset.part!=null)return show(+b.dataset.part,false,false,true)
 if(b.id==='filmAll'){if(loop){loop=false;label()}else show(0,false,true,true)}
 else if(b===play){if(paused)start();else halt()}
 else finish()
 }
 bar.oninput=()=>{halt();elapsed=duration*bar.value/1000;draw(elapsed/duration);label()}
 dlg.addEventListener('keydown',e=>{if(e.key===' '&&!live&&e.target.tagName!=='BUTTON'){e.preventDefault();if(!e.repeat)play.click()}});dlg.oncancel=e=>{e.preventDefault();finish()}
 reduce.onchange=()=>{if(dlg.open&&reduce.matches){halt();elapsed=duration;draw(1);loop=false;label();if(live)autoTimer=setTimeout(finish,900)}}
 const observer=new ResizeObserver(measure); observer.observe(panel)
 return {destroy(){finish();observer.disconnect();reduce.onchange=null;dlg.remove()},preview:(i,data,change)=>{info=data;show(i,false,false,false,change)},send:(i,data,change)=>{info=data;show(i,true,false,false,change)}}
}
