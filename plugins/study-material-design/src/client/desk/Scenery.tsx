import type {TemplateId} from './layout.ts'

// 各模板的插图是独立底层。替换图片时，排字、标识和其他图层不参与绘制。
function Lake() {
  return <>
    <circle cx="730" cy="718" r="163" fill="#fc7845"/>
    <g stroke="#fff2cf" fill="none" strokeWidth="4">
      {[600,654,711].map(y=><path key={y} d={'M420 '+y+' h450'}/>)}
    </g>
    <path fill="#a4d9cc" d="M0 823 Q171 728 323 822 T640 791 Q843 665 1000 683V1400H0Z"/>
    <path fill="#51bbb4" d="M0 719Q111 702 370 903Q608 1054 770 846L1000 748V1400H0Z"/>
    <path fill="#0c8793" d="M0 891Q226 837 443 965Q550 1021 780 919L1000 859V1400H0Z"/>
    <path fill="#0c546d" d="M0 886L253 984L428 1037L770 990L1000 927V1400H0Z"/>
    <path fill="#9edac9" d="M0 1035H1000V1400H0Z"/>
    <path fill="#2cabb2" d="M0 1070Q761 1020 1000 1098V1400H0Z"/>
    <path fill="#ffebaf" d="M720 1035L768 1035L707 1050H808L746 1070H832L726 1090H855L666 1114L793 1125L507 1133L696 1106L649 1078L727 1062H689Z"/>
    {Array.from({length:39},(_,i)=><path key={i} stroke={i%3?'#b9eadd':'#fff0c9'} strokeWidth="5"
      d={'M'+i*77%1000+' '+(1065+i*29%332)+'h'+(i%8*9+12)}/>)}
    {[0,1,2].map(i=><path key={i} transform={'translate('+(320+i*72)+' '+(654-i*32+i%2*53)+')'}
      stroke="#0b4561" strokeWidth="6" fill="none" d="M-28 -7Q-3 -8 0 7Q7 -8 29 -16"/>)}
    <path fill="#0b4561" d="M0 1200 Q190 1208 480 1400H0ZM1000 1130L807 1230L1000 1200Z"/>
    {Array.from({length:17},(_,i)=><path key={i} fill={i%3?'#0b4561':'#147e79'}
      transform={'translate('+(i<12?i*32:1010-(i-12)*37)+' '+(i<12?1230+i*10:1166+(i-12)*18)+') scale('+(1.7-i%5*.23)+')'}
      d="M-5 10V-40H-34L-17 -77H-27L-12 -116H-20L0 -178L20 -116H12L27 -77H17L34 -40H5V10Z"/>)}
    <g transform="translate(571 1198)">
      <path fill="#0b4561" d="M-93 0Q0 22 93 0L68 29H-73Z"/>
      <path fill="#fff2cf" d="M-7 0V-132L-71 -9Z"/><path fill="#fc7845" d="M4 0V-117L78 -11Z"/>
    </g>
  </>
}

function Orbit() {
  return <>
    {Array.from({length:69},(_,i)=><circle key={i} cx={i*109%1000} cy={i*157%740} r={2+i%4} fill="#ffe9ac"/>)}
    <g transform="translate(500 396) rotate(-22)">
      <ellipse rx="476" ry="128" fill="none" stroke="#8eaeee" strokeWidth="4"/>
      <circle r="248" fill="#ffb764"/>
      <path d="M-233 -82Q-95 -191 222 -105Q245 -64 244 -45Q0 -112 -246 -22Z" fill="#ff875a"/>
      <path d="M-244 41Q0 80 246 27Q231 98 225 106Q-28 162 -207 132Z" fill="#ffde8d"/>
      <path d="M-414 0A414 101 0 0 0 414 0" stroke="#f98965" strokeWidth="34" fill="none"/>
      <circle cx="316" cy="-96" r="44" fill="#96e4dd"/>
    </g>
    <path d="M0 1400V1289L289 1354L370 1339L716 1296L827 1247L1000 1290V1400Z" fill="#28568a"/>
  </>
}

function City() {
  return <>
    <rect x="68" y="422" width="864" height="596" fill="#ffedca"/>
    <circle cx="660" cy="640" r="146" fill="#f69244"/>
    <path fill="#79b8a8" d="M68 711Q236 637 572 733T932 639V1018H68Z"/>
    {[0,1,2,3,4].map(i=><g key={i} transform={'translate('+(151+i*168)+' '+(868+i%3*36)+')'}>
      <rect x="-74" width="148" height="78" fill="#efbb70"/>
      <path fill="#1e5561" d="M-85 0L0 -55L85 0Z"/><path stroke="#944532" strokeWidth="24" strokeDasharray="16 12" d="M-56 39H56"/>
    </g>)}
    {[0,1,2].map(i=><g key={i} transform={'translate(380 '+(764-i*97)+') scale('+(1-i*.12)+')'}>
      <rect x="-113" width="226" height="119" fill="#b5462e"/>
      <path d="M-93 61H93" stroke="#ffedca" strokeWidth="48" strokeDasharray="22 10"/>
      <path d="M-181 -18Q-121 12 0 -97Q117 5 181 -18L133 24H-133Z" fill="#174654"/>
    </g>)}
    <rect x="68" y="939" width="864" height="79" fill="#174654"/>
    <path fill="none" stroke="#fcb650" strokeWidth="4" d="M42 42H958V1358H42Z"/>
  </>
}

export function Scenery({template,width,height,url,format}:{format:string; template:TemplateId; width:number; height:number; url?:string}) {
  const paper = {ridge:'#fff2cf', orbit:'#142950', folio:'#a93e2a'}[template]
  const ink = template==='ridge' ? '#0b4561' : '#fff0cd'
  const accent = {ridge:'#137879',orbit:'#ee9e45',folio:'#f5c877'}[template]
  const scene = template==='ridge' ? <Lake/> : template==='orbit' ? <Orbit/> : <City/>
  const banner = format==='banner'
  const book = format==='handbook'
  const badge = format==='badge'
  const cropTop = {ridge:400,orbit:0,folio:210}[template]
  return <>
    <rect width={width} height={height} fill={paper}/>
    {url ? <image href={url} width={width} height={height} preserveAspectRatio="xMidYMid slice"/> :
      banner ? <>
        <path d={'M0 32H'+width+'M0 968H'+width} stroke={accent} strokeWidth="16"/>
        <path d={'M'+width*.14+' 500H'+width*.27+' M'+width*.73+' 500H'+width*.86} stroke={accent} strokeWidth="8"/>
        <svg x={width-height} width={height} height={height} viewBox={'0 '+cropTop+' 1000 1000'}>{scene}</svg>
      </> : badge || book ?
        <svg y={height*.44} width={width} height={height*.56} viewBox={'0 '+cropTop+' 1000 1000'}
          preserveAspectRatio="xMidYMid slice">{scene}</svg> :
        <svg width={width} height={height} viewBox="0 0 1000 1400" preserveAspectRatio="none">{scene}</svg>}
    {badge && <g fontFamily="PingFang SC, Microsoft YaHei, sans-serif" transform={'translate(80 '+height*.54+')'}>
      <rect width="840" height={height*.37} rx="28" fill="#fffdf5" opacity=".97"/>
      <text x="420" y="98" fontSize="38" fontWeight="700" fill="#385069" textAnchor="middle">胸牌母版</text>
      <text x="420" y="264" fontSize="108" fontWeight="700" fill="#15304c" textAnchor="middle">〔姓名〕</text>
      <path d="M60 332H780" stroke="#a0b1bf" strokeWidth="3"/>
      <g fontSize="45" fill="#385069"><text x="66" y="438">编号　____</text><text x="466" y="438">分组　____</text></g>
    </g>}
    {book && <>
      <rect width="46" height={height} fill={accent}/>
      <rect x="76" y={height*.85} width="368" height="114" fill={paper}/>
      <text x="260" y={height*.85+75} textAnchor="middle" fontSize="48" fontWeight="700" letterSpacing="12" fill={ink}>研学手册</text>
    </>}
  </>
}
