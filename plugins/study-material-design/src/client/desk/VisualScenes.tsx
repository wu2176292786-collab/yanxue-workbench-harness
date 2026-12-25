import {useId} from 'react'

type SceneProps = {wide:boolean; title:string; subtitle:string}
const serif = '"Songti SC", STSong, SimSun, serif'
const sans = '"PingFang SC", "Microsoft YaHei", sans-serif'
const repeat = (n:number) => Array.from({length:n},(_,i)=>i)
const fit = (text:string,width:number,max:number) => Math.min(max,width/Math.max(1,Array.from(text).length))

// 用河岸作为共同基准线，横幅重新排版，保持建筑、船只和摩天轮的比例。
function Water({night=false}:{night?:boolean}) {
  const id=useId()
  return <>
    <linearGradient id={id} x2="0" y2="1">
      <stop stopColor={night?'#315499':'#9ee7d8'}/>
      <stop offset="1" stopColor={night?'#071e48':'#1183a6'}/>
    </linearGradient>
    <rect width="640" height="100" fill={'url(#'+id+')'}/>
    {repeat(125).map(i=>{
      const x=i*71%640,y=i*i*17%101
      const light=Math.abs(x-467)<32+y*.44 || Math.abs(x-125)<10+y*.21
      return <path key={i} d={'M'+x+' '+y+'h'+(7+i*31%36)} strokeWidth={1+i%3}
        stroke={night ? light?'#ffb253':'#8092de' : light?'#ffedaf':'#fffeea'} opacity={light ? .88 : .48}/>
    })}
  </>
}

function Wheel({night=false}:{night?:boolean}) {
  const rim=night?'#ffac64':'#eb5537'
  const steel=night?'#fdf4cb':'#fff8dd'
  return <g>
    <circle r="75" fill="none" stroke={steel} strokeWidth="5"/>
    <circle r="75" fill="none" stroke={rim} strokeWidth="2"/>
    <circle r="68" fill="none" stroke={steel}/>
    {repeat(32).map(i=><g key={i} transform={'rotate('+i*11.25+')'}>
      <path d="M0 -75L-4 0 7 -74" stroke={night?'#ffcca5':'#457790'} strokeWidth=".85" fill="none"/>
      <rect x="-4" y="-84" rx="3" width="8" height="7" fill={rim}/>
      <path d="M-2 -81H2" stroke={steel} strokeWidth="2"/>
    </g>)}
    <path d="M-65 84L0 29 65 84M0 29V0" stroke="#284e70" fill="none" strokeWidth="12"/>
    <path d="M-65 84L0 29 65 84M0 29V0" stroke={steel} fill="none" strokeWidth="9"/>
    <circle r="7" fill={steel}/><circle r="3" fill={rim}/>
  </g>
}

function Skyline({night=false}:{night?:boolean}) {
  return <g>
    {[46,78,66,98,54,30,46,42,23,31,42,28,54,84,119,68,101,64,38,27,31,34,29,46,63,55].map((h,i)=>
      <g key={i} transform={'translate('+i*25+' '+ -h+')'}>
        <rect width="27" height={h} fill={night?'#122957':i%2?'#469eb7':'#8bc5c9'}/>
        <path d={'M0 0L7 -5V'+h+'H0Z'} fill={night?'#091d40':'#257a97'}/>
        <path d={'M17 5V'+h} strokeWidth="12" strokeDasharray="2 5" stroke={night?'#ffcd77':'#e1f3da'}/>
      </g>)}
    <path d="M275 0Q356 -72 436 0M290 0Q356 -62 420 0M300 -14L317 0 333 -30 350 0 370 -32 393 0 402 -20"
      stroke={night?'#f6a04f':'#0b4561'} strokeWidth="4" fill="none"/>
    <path d="M0 -4H640" strokeWidth="10" stroke="#0b3155"/>
    <path d="M0 -8H640" strokeWidth="3" stroke="#ffdc99"/>
  </g>
}

function ClockTower() {
  return <g>
    <path fill="#f9b771" d="M0 0V-66H245V0Z"/>
    <path fill="#df5833" d="M-8 -66L12 -90H226L251 -66Z"/>
    <path stroke="#ffedc0" strokeWidth="6" d="M0 -65H245M0 -33H245"/>
    <path stroke="#21465e" strokeWidth="18" strokeDasharray="9 10" d="M6 -48H240M6 -16H240"/>
    <path fill="#ffdf9b" d="M145 0V-112H187V0Z"/>
    <path fill="#cf5435" d="M140 -112L166 -161 192 -112Z"/>
    <path fill="#823e36" d="M166 -161L192 -112H177Z"/>
    <path stroke="#2a5363" strokeWidth="2" d="M166 -156V-173"/>
    <path fill="#ee5333" d="M167 -173L182 -168 167 -164Z"/>
    <path stroke="#1c5763" strokeWidth="15" strokeDasharray="7 6" d="M150 -54H182M150 -25H182"/>
    <circle cx="166" cy="-90" r="13" fill="#fff8d6" stroke="#144863" strokeWidth="4"/>
    <path d="M166 -100V-90L173 -86" fill="none" strokeWidth="2" stroke="#134768"/>
  </g>
}

function Cruiser() {
  return <g>
    <path fill="#fff9db" d="M78 10L175 5 84 18 137 21 43 27 -75 26Z"/>
    <path fill="#0a4364" d="M-83 -3H81L68 14H-56Z"/>
    <path fill="#f56735" d="M-83 -6H81L74 4H-70ZM-58 -7L-46 -31H58L68 -7Z"/>
    <path stroke="#fff6d2" strokeWidth="6" d="M-54 -31H65M-82 -6H82"/>
    <path stroke="#133f59" strokeWidth="14" strokeDasharray="12 5" d="M-44 -18H58"/>
    <path fill="#fffbe6" d="M-55 -10L-44 -28H-46L-58 -10Z"/>
  </g>
}

export function River({wide,title,subtitle}:SceneProps) {
  const id=useId()
  return <>
    <linearGradient id={id} x1=".3" x2=".55" y2=".65">
      <stop stopColor="#b3e4ea"/><stop offset=".55" stopColor="#fff2cd"/><stop offset="1" stopColor="#ffbf78"/>
    </linearGradient>
    <rect width="640" height="360" fill={'url(#'+id+')'}/>
    <circle cx="519" cy={wide?82:135} r={wide?56:74} fill="#fff4bc"/>
    <path fill="#fffde9" opacity=".75" d="M0 52Q24 32 41 46Q72 11 97 44Q114 40 130 53H0M372 64Q410 33 424 54Q447 14 477 48Q499 43 509 64Z"/>
    <g transform={'translate(0 '+(wide?164:266)+')'}>
      <Water/>
      <g transform={wide?'scale(1 .52)':undefined}><Skyline/></g>
      <g transform={'translate(530 '+(wide?-70:-99)+') scale('+(wide ? .75 : 1.1)+')'}><Wheel/></g>
      <g transform={wide?'translate(187 0) scale(.72)':'translate(125 0)'}><ClockTower/></g>
      {repeat(18).map(i=><g key={i} transform={'translate('+i*18+' 0)'}>
        <path stroke="#69462f" strokeWidth="4" d="M0 5V-22"/>
        <circle cy="-20" r={17-i%5} fill="#156758"/>
        <circle cy="-26" cx="-3" r={13-i%5} fill={i%3?'#64a341':'#abd24d'}/>
        <circle cy="-31" cx="-7" r="6" fill="#dae161"/>
      </g>)}
      <path fill="#fff4d4" d="M0 -5L321 -1 0 33Z"/>
      <path fill="#166179" d="M0 21L321 0 0 34Z"/>
      <g transform={wide?'translate(393 36) scale(.71)':'translate(381 56)'}><Cruiser/></g>
    </g>
    <g transform={wide?'translate(377 25) scale(.75)':'translate(345 42)'} stroke="#145474" fill="none" strokeWidth="3">
      <path d="M0 0Q17 -3 22 9Q28 -9 45 -9M41 26Q52 23 56 33Q64 20 76 19"/>
    </g>
    <g fill="#0b4561">
      <text x="26" y={wide?65:78} fontFamily={serif} fontWeight="900" fontSize={fit(title,wide?258:316,49)}>{title}</text>
      <text x="28" y={wide?88:115} fontFamily={sans} fontWeight="600" fontSize={fit(subtitle,wide?230:248,14)}>{subtitle}</text>
    </g>
  </>
}

export function Lights({wide,title,subtitle}:SceneProps) {
  const id=useId()
  return <>
    <linearGradient id={id} x2="0" y2="1">
      <stop stopColor="#071437"/><stop offset=".5" stopColor="#203e81"/><stop offset=".8" stopColor="#d38b90"/>
    </linearGradient>
    <rect width="640" height="360" fill={'url(#'+id+')'}/>
    {repeat(95).map(i=><circle key={i} cx={i*67%640} cy={i*i*13%200} r={.5+i%4*.32} fill="#ffeead"/>)}
    <path transform={wide?'translate(366 36)':'translate(557 52)'} fill="#ffdf89" d="M0 -25A25 25 0 1 1 -24 6A21 21 0 1 0 0 -25"/>
    <g transform={'translate(0 '+(wide?166:282)+')'}>
      <Water night/>
      <g transform={wide?'scale(1 .44)':'scale(1 .82)'}><Skyline night/></g>
      <g transform={wide?'translate(491 -83) scale(.92)':'translate(320 -92) scale(1.04)'}><Wheel night/></g>
      <path d="M0 -4H640" stroke="#ffaf55" strokeWidth="5" strokeDasharray="6 3"/>
      {repeat(24).map(i=><path key={i} stroke={i%3?'#ffd88f':'#ff8c52'} strokeWidth={1+i%3}
        d={'M'+((wide?491:320)-i*13%48)+' '+(3+i*3)+'h'+(13+i*17%38)}/>)}
    </g>
    <g transform={wide?'translate(172 78)':'translate(320 59)'} textAnchor="middle" fontFamily={sans}>
      <text fontWeight="900" fill="#fff2d0" fontSize={fit(title,wide?266:365,44)} letterSpacing="3">{title}</text>
      <text fill="#fcb650" y="28" fontSize={fit(subtitle,273,14)} fontWeight="700" letterSpacing="1">{subtitle}</text>
    </g>
  </>
}

function Branch() {
  return <g>
    <path d="M0 0Q71 50 168 37" stroke="#365b37" strokeWidth="4" fill="none"/>
    {repeat(10).map(i=><g key={i} transform={'translate('+(20+i*15)+' '+(14+i*6-i*i*.37)+') rotate('+(i%2?-39:71)+') scale('+(1-i*.055)+')'}>
      <path d="M0 0Q17 -33 78 -6Q27 31 0 0" fill={['#21583e','#92ba53','#4b893f'][i%3]}/>
      <path d="M1 0L68 -6M18 -2L27 -12M31 -3L40 -14M29 -3L41 7M45 -4L54 2" fill="none" stroke="#d4dc6b" strokeWidth="1.3"/>
    </g>)}
  </g>
}

function Egret() {
  return <g>
    <path d="M-29 1L-26 55M-16 3L-25 38 -15 54" stroke="#453f2b" strokeWidth="3" fill="none"/>
    <path d="M-80 0Q-50 -25 -13 -21C-44 -71 27 -52 8 -77Q-2 -81 3 -90Q12 -98 22 -86C46 -46 -30 -55 -1 -22Q13 13 -43 8Z"
      fill="#fffef5" stroke="#447c74" strokeWidth="1.3"/>
    <path d="M-12 -16Q-41 -25 -76 0Q-28 7 -12 -16" fill="#d2e8dd"/>
    <path d="M15 -89L56 -82 17 -82Z" fill="#e2912b"/>
    <circle cx="12" cy="-87" r="2" fill="#183926"/>
  </g>
}

export function Nature({wide,title,subtitle}:SceneProps) {
  return <>
    <rect width="640" height="360" fill="#f8f6df"/>
    <path fill="#e1edcf" d="M0 0H640V55Q499 -5 331 27Q203 57 0 31Z"/>
    <g transform={'translate(0 '+(wide?153:254)+')'}>
      <circle cx="503" cy="-58" r="55" fill="#ffcf78"/>
      <path fill="#99c8ae" d="M0 -76Q77 -100 193 -49T440 -53T640 -73V14H0Z"/>
      <path fill="#478c77" d="M0 -28Q175 0 340 -26T640 -42V22H0Z"/>
      <rect width="640" height="108" fill="#9bd4bf"/>
      {repeat(45).map(i=><path key={i} stroke={i%2?'#fff4cc':'#60af99'} strokeWidth="3" d={'M'+i*79%640+' '+(4+i*73%97)+'h'+(11+i*19%65)}/>)}
      <path fill="#2c694b" d="M640 -17Q536 3 418 17L582 26 456 45 640 95ZM0 -22L196 15 0 39Z"/>
      <g transform={wide?'translate(509 -10) scale(.84)':'translate(500 -19) scale(1.24)'}><Egret/></g>
      <g transform="translate(5 -20)">
        {repeat(14).map(i=><path key={i} fill={i%3?'#2a6745':'#84ac40'} transform={'translate('+i*12+' 36) scale('+(1-i*.046)+')'}
          d="M0 0Q-29 -27 -26 -90Q-5 -65 0 -26Q5 -72 23 -93Q22 -27 0 0"/>)}
      </g>
      <g transform="translate(662 6) scale(-.8 .85) rotate(-8)"><Branch/></g>
      <g transform="translate(-15 -6) rotate(9)"><Branch/></g>
    </g>
    <g transform={wide?'translate(-12 -8) scale(.72)':'translate(-12 -8)'}><Branch/></g>
    <g transform="translate(659 -25) scale(-1 1) rotate(-3)"><Branch/></g>
    <g transform={wide?'translate(271 69)':'translate(310 116)'} textAnchor="middle">
      <text fill="#174e3a" fontFamily={serif} fontSize={fit(title,wide?254:325,41)} fontWeight="800" letterSpacing="2">{title}</text>
      <path d="M-64 15H-9M9 15H64M-5 15L0 12 5 15 0 18Z" stroke="#54804c" fill="#54804c"/>
      <text y="39" fill="#224b36" fontFamily={serif} fontSize={fit(subtitle,wide?225:258,14)} fontWeight="700">{subtitle}</text>
    </g>
  </>
}
