// Coordinates are local to the bird's breast. A single flight phase drives the two wrist joints and feather tips.
function paintDove(ctx:CanvasRenderingContext2D,t:number,returning:boolean,letter:boolean){
 const c=ctx,phase=t*.019,flap=Math.sin(phase),lag=Math.sin(phase-.64),bend=Math.cos(phase)
 const ink='#514f47'
 function shape(d:string,f:string|CanvasGradient|null,s:string|null=ink,w=.9){let path=new Path2D(d);if(f){c.fillStyle=f;c.fill(path)}if(s){c.lineWidth=w;c.strokeStyle=s;c.stroke(path)}}
 function dot(x:number,y:number,r:number,color:string){c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill()}
 function grad(x:number,y:number,X:number,Y:number,arr:string[]){let g=c.createLinearGradient(x,y,X,Y);arr.forEach((v,j)=>g.addColorStop(j/(arr.length-1),v));return g}
 function feather(x:number,y:number,u:number,v:number,width:number,far:boolean,tip:boolean){
 const len=Math.hypot(u-x,v-y)
 c.save();c.translate(x,y);c.rotate(Math.atan2(v-y,u-x))
 const g=grad(0,0,len,0,far?['#aaa99c','#d6d4c7','#aaa79f',tip?'#575550':'#ada99d']:['#cfccbf','#f9f6ea','#eeeae0',tip?'#817e73':'#d1cab8'])
 shape('M0 0 Q'+len*.42+' '+(-width)+' '+len+' 0 Q'+len*.74+' '+width*.86+' 0 0Z',g,'#766c5d',.62)
 shape('M3 0 Q'+len*.45+' '+(-width*.12)+' '+len*.94+' 0',null,'#fffdf2',.68)
 c.restore()
 }
 function wing(far:boolean){
 c.save()
 const k=far?.84:1
 c.translate(-14,-6);c.scale(k,k)
 const wrist=[far?-24:10+7*bend,-16-flap*39],tip=[far?18+28*bend:78+18*bend,-37-71*flap-34*lag]
 if(far)tip[0]-=5
 const end=[tip[0]+27,tip[1]*.4+6],edge=far?'#c9c5b9':'#ede6d7'
 shape('M-4 0 Q-15 '+wrist[1]+' '+wrist.join(' ')+' L'+tip.join(' ')+' L'+end.join(' ')+' L48 3Z',edge,'#766d5e',.65)
 for(let i=0;i<13;i++){
 const u=i/12,X=tip[0]+Math.sin(u*2.6)*25+u*(far?16:0),Y=tip[1]*(1-.67*u)+u*8
 feather(wrist[0]+u*25,wrist[1]*(1-.6*u),X,Y,15+u*10,far,i<6)
 }
 for(let i=11;i>=0;i--){
 const u=i/11
 feather(3+u*23,1,tip[0]*.54+u*22,wrist[1]*1.48*(1-u)+u*6,18,far,false)
 }
 const y=wrist[1]
 shape('M-10 5 Q-16 '+y*.62+' '+(wrist[0]-2)+' '+y+' Q'+(wrist[0]+8)+' '+(y-4)+' '+(wrist[0]+18)+' '+y+' Q15 '+y*.6+' 44 6 Q19 12 -10 5Z',grad(0,y,0,10,far?['#e1ddcf','#a19f95']:['#fffcf0','#e8e5d8','#f7f4e8']),null)
 for(let i=0;i<8;i++){let x=2+i*4;shape('M'+x+' '+(y*.43+i*1.2)+'q3 6 7 3',null,'#a7a194',.6)}
 c.restore()
 }
 c.lineJoin='round';c.lineCap='round'
 wing(true)
 for(let i=0;i<8;i++)feather(15,-1,87+Math.sin(i*.4)*10,-19+4.8*i+flap*4,13,false,i<2)
 shape('M0 6 Q10 14 19 24 l6 1 -3 -3 m-5 0 l9 1 M-6 7 L10 23 l6 1 -2 -3',null,'#973f28',2)
 if(letter){
 const y=25
 c.save();c.translate(16,y);c.rotate(-.08)
 for(let i=0;i<2;i++)shape('M-1 0 Q24 '+(12+i*4)+' 45 '+(i*5-6+bend*8)+' T93 '+(10*lag+i*6)+' Q67 '+(-7+flap*8)+' 44 '+(1+i*6+bend*8)+' Q16 15 -2 3Z',i?'#c84327':'#932619',null)
 c.restore()
 }
 shape('M-72 -12 Q-65 -16 -62 -22 C-58 -35 -43 -36 -33 -26 Q-24 -17 -5 -17 Q27 -16 61 -3 Q40 0 27 9 C10 17 -25 25 -42 3 L-54 -10 Q-60 -14 -66 -12 Z',grad(-4,-26,0,18,['#fffdf4','#fffbef','#e2ded0','#a9a699']),'#645e52',1.05)
 shape('M-60 -18 Q-72 -17 -77 -12 L-59 -13 L-56 -16 Z','#975d47','#453932',.75)
 shape('M-60 -17 Q-57 -19 -56 -16',null,'#fdfbf0',2)
 dot(-50,-21,3.4,'#b86635');dot(-50,-21,2.4,'#141d1a');dot(-50.6,-21.8,.8,'white')
 for(let i=0;i<6;i++)shape('M'+(-38+i*2)+' '+(-13+i*3)+'q3 4 6 3',null,'#91a29a',.85)
 shape('M-30 2 Q-9 21 38 3 Q10 24 -20 13Z','#7c897c33',null)
 wing(false)
}
export function flyFrame(c:HTMLCanvasElement,ms:number,hit:boolean){
 const ctx=c.getContext('2d'),w=c.clientWidth,h=c.clientHeight,R=Math.min(2,window.devicePixelRatio||1)
 if(!w||!h||!ctx)return
 if(c.width!==Math.round(w*R)||c.height!==Math.round(h*R)){c.width=Math.round(w*R);c.height=Math.round(h*R)}
 ctx.setTransform(R,0,0,R,0,0);ctx.clearRect(0,0,w,h)
 const min=Math.min,cos=Math.cos,sin=Math.sin,pi=Math.PI,scale=min(w/490,h/420,1.48),ret=ms>=1500
 function point(time:number){
 const u=min(1,Math.max(0,(time-(ret?1500:0))/(ret?1300:1500)))
 if(!ret)return {x:w*(.1+.71*u),y:h*(.61-.33*u-.16*sin(pi*u)),size:scale*(1.12-.99*u),alpha:min(1,5*u,(1-u)*8)}
 if(time<2800){
 const q=1-(1-u)**1.65
 return {x:w*(.85-.35*q)-16*scale*q,y:h*(.34+.16*q-.084*sin(pi*u))-scale*25*q,size:scale*(.12+.88*q),alpha:min(1,6*u)}
 }
 const a=(time-2800)/500
 return {x:w*(.5-.77*a)-16*scale,y:h*(.5-.52*a*a)-25*scale,size:scale*(1+a*.35),alpha:Math.max(0,1-a*a)}
 }
 const p=point(ms)
 if(ms>3300||p.alpha<=0)return
 ctx.save();ctx.globalAlpha=p.alpha
 for(let j=0;j<33;j++){
 const delta=j*9,pp=point(ms-delta),pp2=point(ms-delta-12),a=(1-j/33)
 ctx.beginPath()
 const spread=sin(j*.47+ms*.003)*j*.5
 ctx.moveTo(pp.x+(ret?53:-53)*pp.size,pp.y+spread)
 ctx.lineTo(pp2.x+(ret?53:-53)*pp2.size,pp2.y+spread)
 ctx.strokeStyle='rgba(44,71,62,'+(.23*a)+')';ctx.lineCap='round';ctx.lineWidth=Math.max(.4,12*a*pp.size);ctx.stroke()
 ctx.beginPath();ctx.fillStyle='rgba(40,65,58,'+(.46*a)+')';ctx.arc(pp.x+(ret?68:-68)*pp.size,pp.y+spread+sin(j*57)*17,Math.max(.25,2.4*a*scale*Math.abs(cos(j*54))),0,2*pi);ctx.fill()
 }
 ctx.translate(p.x,p.y+(ms<2760?Math.sin(ms*.019)*3*p.size:0));ctx.scale(ret?p.size:-p.size,p.size)
 ctx.rotate(ret?ms<2800?-.11*Math.sin(pi*(ms-1500)/1300):.24*Math.min(1,(ms-2800)/160):.09)
 paintDove(ctx,ms,ret,ret&&hit&&ms<2800);ctx.restore()
 return {x:p.x+16*p.size,y:p.y+25*p.size,size:p.size}
}
