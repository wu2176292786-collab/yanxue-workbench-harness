// ADR 0014 第二步：按场景类型程序化组合的插图。只用几何图元和方向配色，不含任何城市的专属地标。
// 浏览器与服务端各有一份，内容必须一致。画布固定 1000 × 700，由 artwork 按版式取景。
import type {Graphic} from './artwork.ts'

export const illustrations=['自然生态','城市人文','历史文化','红色教育','科学探索','农耕劳动','体育户外','高校名企','通用'] as const
export type Illustration=typeof illustrations[number]
export const illustrationOf=(sceneType?:string|null):Illustration =>
  illustrations.find(name=>name===sceneType) ?? '通用'

type Tones=Record<'ink'|'deep'|'mid'|'soft'|'pale'|'accent'|'glow'|'paper',string>
function mix(from:string,to:string,share:number) {
  return '#'+[1,3,5].map(i=>{
    const a=parseInt(from.slice(i,i+2),16), b=parseInt(to.slice(i,i+2),16)
    return Math.round(a+(b-a)*share).toString(16).padStart(2,'0')
  }).join('')
}

const node=(tag:string,attrs:Graphic['attrs'],...children:Graphic[]):Graphic=>({tag,attrs,children})
const path=(d:string,fill:string)=>node('path',{d,fill})
const line=(d:string,stroke:string,strokeWidth:number)=>node('path',{d,stroke,strokeWidth,fill:'none',strokeLinecap:'round'})
const box=(x:number,y:number,width:number,height:number,fill:string)=>node('rect',{x,y,width,height,fill})
const dot=(cx:number,cy:number,r:number,fill:string)=>node('circle',{cx,cy,r,fill})
const at=(x:number,y:number,scale:number,...children:Graphic[])=>
  node('g',{transform:'translate('+x+' '+y+') scale('+scale+')'},...children)
const each=<T,>(list:readonly T[],draw:(value:T,index:number)=>Graphic)=>list.map(draw)

const pine=(x:number,y:number,scale:number,fill:string)=>
  at(x,y,scale,path('M-6 0V-24H-46L-22 -66H-36L-14 -104H-24L0 -150L24 -104H14L36 -66H22L46 -24H6V0Z',fill))
const tree=(x:number,y:number,scale:number,trunk:string,leaf:string)=>
  at(x,y,scale,box(-6,-60,12,60,trunk),dot(0,-92,44,leaf),dot(-30,-68,28,leaf),dot(30,-68,28,leaf))
const flag=(x:number,y:number,scale:number,pole:string,cloth:string)=>
  at(x,y,scale,box(-4,-170,8,170,pole),path('M4 -168Q44 -186 78 -166T146 -164V-92Q112 -76 78 -94T4 -96Z',cloth))
const birds=(t:Tones)=>line('M250 150q18 -18 32 2q14 -20 34 -4M340 200q13 -13 23 2q10 -15 25 -3',t.deep,6)
const ground=(t:Tones)=>path('M0 590Q250 540 520 584T1000 566V700H0Z',t.deep)
const water=(t:Tones)=>[box(0,560,1000,140,t.mid),
  line('M90 602H250M330 640H520M610 600H760M800 648H940M150 672H270M560 680H700',t.pale,7)]

const scenes:Record<Illustration,(t:Tones)=>Graphic[]>={
  自然生态:t=>[birds(t),path('M0 470L170 300L310 420L470 250L660 440L800 330L1000 460V700H0Z',t.soft),
    path('M0 520Q240 410 500 510T1000 480V700H0Z',t.mid),ground(t),
    path('M430 562Q560 590 480 626T600 700H360Q420 650 350 616T430 562Z',t.pale),
    ...each([60,130,205,790,865,945],(x,i)=>pine(x,600+i%3*22,1.05+i%2*.35,i%2?t.ink:t.deep)),
    line('M640 640q-8 -40 -26 -62M640 640q4 -46 22 -70M640 640q14 -30 40 -42',t.accent,8)],
  城市人文:t=>[...each([[40,300,90],[150,220,80],[250,340,110],[640,250,84],[745,170,76],[840,310,120]] as const,([x,y,w])=>box(x,y,w,560-y,t.soft)),
    ...each([[0,400,110],[125,330,95],[545,360,110],[680,300,95],[800,390,90],[905,330,95]] as const,([x,y,w])=>box(x,y,w,560-y,t.mid)),
    ...each(Array.from({length:30},(_,i)=>i),i=>box([18,58,145,185,566,608,700,740,822,924][i%10]!,[430,470,510][Math.floor(i/10)]!,18,20,i%4?t.pale:t.glow)),
    ...water(t),
    line('M150 556Q500 250 850 556',t.ink,20),line('M110 556H890',t.ink,22),
    ...each([260,340,420,500,580,660,740],x=>line('M'+x+' 548V'+(403+Math.pow((x-500)/350,2)*153),t.ink,7)),
    path('M300 636H470L440 668H330Z',t.accent),box(350,608,70,28,t.pale)],
  历史文化:t=>[birds(t),path('M0 480Q200 340 430 450T1000 400V700H0Z',t.soft),
    ...each([0,1,2],i=>at(500,490-i*112,1-i*.2,box(-130,-62,260,96,t.mid),
      ...each([-88,-30,28],x=>box(x,-42,60,70,t.pale)),path('M-230 -52Q-150 -70 -96 -132H96Q150 -70 230 -52L196 -40H-196Z',t.ink))),
    line('M500 128V70',t.ink,12),box(300,520,400,60,t.deep),
    ...each([110,890],x=>at(x,570,1,box(-95,-90,190,90,t.mid),path('M-150 -84Q-90 -100 -58 -148H58Q90 -100 150 -84Z',t.ink),box(-24,-58,48,58,t.accent))),
    ground(t),path('M455 580H545L640 700H360Z',t.pale)],
  红色教育:t=>[path('M0 500L190 330L330 440L520 280L720 450L850 370L1000 470V700H0Z',t.soft),
    path('M0 540Q300 450 620 530T1000 510V700H0Z',t.mid),ground(t),
    path('M462 560L478 220L500 180L522 220L538 560Z',t.ink),box(420,540,160,34,t.ink),box(380,572,240,30,t.pale),box(340,602,320,30,t.soft),
    path('M500 262L509 288H536L514 304L522 330L500 314L478 330L486 304L464 288H491Z',t.accent),
    flag(170,600,1.5,t.ink,t.accent),flag(760,600,1.2,t.ink,t.accent),pine(70,640,1,t.ink),pine(930,640,1.2,t.ink)],
  科学探索:t=>[...each(Array.from({length:34},(_,i)=>i),i=>dot(i*157%1000,i*89%330,3+i%3*2,i%3?t.mid:t.glow)),
    dot(230,190,86,t.mid),path('M150 160Q230 110 310 160Q300 130 282 120Q230 84 178 120Q158 136 150 160Z',t.soft),
    node('ellipse',{cx:230,cy:190,rx:150,ry:34,fill:'none',stroke:t.accent,strokeWidth:12,transform:'rotate(-16 230 190)'}),
    path('M0 540Q260 440 560 530T1000 490V700H0Z',t.soft),ground(t),
    path('M560 440A150 150 0 0 1 860 440Z',t.ink),box(560,440,300,140,t.mid),path('M690 298L760 170L806 196L740 330Z',t.accent),
    box(676,490,68,90,t.pale),...each([590,790],x=>box(x,478,40,40,t.pale)),
    line('M300 590L345 470L390 590M345 470V560',t.ink,10),at(345,460,1,node('g',{transform:'rotate(-32)'},box(-60,-20,150,40,t.ink),box(80,-26,26,52,t.accent)))],
  农耕劳动:t=>[birds(t),path('M0 440Q220 320 480 420T1000 370V700H0Z',t.soft),
    path('M0 500Q300 420 600 490T1000 460V700H0Z',t.mid),
    ...each([0,1,2,3],i=>line('M0 '+(540+i*42)+'Q300 '+(476+i*42)+' 620 '+(536+i*42)+'T1000 '+(506+i*42),t.pale,8)),
    box(620,360,170,130,t.accent),path('M596 368L705 280L814 368Z',t.ink),box(682,420,46,70,t.pale),
    tree(890,500,1.1,t.ink,t.deep),path('M0 640Q500 590 1000 640V700H0Z',t.deep),
    ...each([60,120,180,240,300,360,420],(x,i)=>at(x,690,1+i%2*.2,line('M0 0Q4 -70 0 -120',t.glow,7),
      ...each([-50,-72,-94,-116],y=>path('M0 '+y+'q-26 -4 -22 -26q22 4 22 26q0 -22 22 -26q4 22 -22 26Z',t.glow))))],
  体育户外:t=>[path('M0 520L230 210L370 400L560 140L800 420L900 340L1000 440V700H0Z',t.soft),
    path('M230 210L282 281L238 270L204 296L178 280ZM560 140L626 217L574 206L536 240L500 224Z',t.pale),
    path('M0 560L200 420L420 540L700 400L1000 540V700H0Z',t.mid),ground(t),
    line('M560 690Q640 620 540 590T640 500T700 410',t.pale,14),flag(700,410,.8,t.ink,t.accent),
    path('M180 640L310 440L440 640Z',t.accent),path('M310 440L350 640H270Z',t.ink),
    pine(70,630,1.3,t.ink),pine(880,630,1.5,t.ink),pine(950,650,1.1,t.deep)],
  高校名企:t=>[...each([[60,240,120],[820,200,120],[700,310,100]] as const,([x,y,w])=>box(x,y,w,340,t.soft)),
    ...each(Array.from({length:18},(_,i)=>i),i=>box([84,130,844,890,722,760][i%6]!,[270,330,390][Math.floor(i/6)]!,24,30,t.pale)),
    box(270,370,460,210,t.mid),path('M236 376L500 230L764 376Z',t.ink),dot(500,316,28,t.accent),
    ...each([300,384,556,640],x=>box(x,390,46,190,t.pale)),box(462,430,76,150,t.ink),
    box(236,572,528,22,t.ink),ground(t),path('M455 594H545L620 700H380Z',t.pale),
    tree(170,610,1.2,t.ink,t.accent),tree(840,610,1.3,t.ink,t.deep)],
  通用:t=>[birds(t),path('M0 480Q210 300 430 440T820 380L1000 440V700H0Z',t.soft),
    path('M0 540Q280 420 560 520T1000 480V700H0Z',t.mid),ground(t),
    path('M520 500Q610 540 500 580T560 700H330Q400 630 450 590T520 500Z',t.pale),
    at(690,620,1,box(-7,-190,14,190,t.ink),path('M-70 -180H60L96 -152L60 -124H-70Z',t.accent),path('M76 -108H-46L-82 -82L-46 -56H76Z',t.pale)),
    tree(150,620,1.4,t.ink,t.deep),tree(890,630,1.1,t.ink,t.deep),flag(270,640,.9,t.ink,t.accent)],
}

export function illustration(name:Illustration,[ink,accent,paper]:readonly [string,string,string]) {
  const t:Tones={ink:mix(paper,ink,.92),deep:mix(paper,ink,.72),mid:mix(paper,ink,.42),soft:mix(paper,ink,.2),
    pale:mix(paper,'#ffffff',.35),accent,glow:mix(paper,accent,.6),paper}
  return node('g',{},box(0,0,1000,700,mix(paper,accent,.1)),dot(790,150,74,t.glow),...scenes[name](t))
}
