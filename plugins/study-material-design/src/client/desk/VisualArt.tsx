import { River, Lights, Nature } from './VisualScenes.tsx'
import type { Direction } from './visual.ts'

const clip = (s:string,n:number) => Array.from(s).length > n ? Array.from(s).slice(0,n-1).join('')+'…' : s

export function VisualArt({direction:d,wide=false}: {direction:Direction;wide?:boolean}) {
  // 动态方向的插画位是纯排版预览：纸色底、方向名按字体气质排大字，不出现任何场景物件。
  if (d.art==='typography') return <TypeArt direction={d}/>
  // 历史版本没有 scene，仍按确认时的旧插画展示。
  if (!d.scene) return <OriginalArt direction={d}/>
  const Scene = {river:River,lights:Lights,nature:Nature}[d.scene]
  return <svg viewBox={wide?'0 0 640 220':'0 0 640 360'} role="img" aria-label={d.name+' · '+d.title+' '+d.subtitle+' · '+d.motif}>
    <Scene wide={wide} title={clip(d.title,12)} subtitle={clip(d.subtitle,26)}/>
  </svg>
}

// 方向卡的排版底预览：只有配色、字体和文字。强调色只作一条几何线，不带任何图案含义。
function TypeArt({direction:d}: {direction:Direction}) {
  const [ink, accent, paper] = d.palette
  const serif = d.font==='serif'
  const font = serif?'Songti SC, STSong, SimSun, serif':'PingFang SC, Microsoft YaHei, sans-serif'
  const center = d.template!=='ridge'
  const x = center?180:34
  return <svg viewBox="0 0 360 216" role="img" aria-label={d.name+' · '+d.title+' '+d.subtitle}>
    <rect width="360" height="216" fill={paper}/>
    <rect x={center?90:34} y={center?54:34} width={center?180:64} height={center?3:4} fill={accent}/>
    <text x={x} y={center?118:100} textAnchor={center?'middle':'start'} fontFamily={font} fontWeight="800"
      fontSize={Math.min(34,272/Math.max(3,Array.from(d.name).length))} fill={ink}>{clip(d.name,10)}</text>
    <text x={x} y={center?152:134} textAnchor={center?'middle':'start'} fontFamily={font} fontWeight="600"
      fontSize={Math.min(20,300/Math.max(4,Array.from(d.title).length))} fill={ink}>{clip(d.title,14)}</text>
    <text x={x} y={center?178:162} textAnchor={center?'middle':'start'} fontSize="10.5" letterSpacing="1" fill={ink} opacity=".72">{clip(d.subtitle,24)}</text>
    <text x={center?180:326} y="202" textAnchor={center?'middle':'end'} fontSize="9" letterSpacing="2.5" fill={accent}>{serif?'宋体方向':'黑体方向'}</text>
  </svg>
}

function OriginalArt({direction:d}: {direction:Direction}) {
  const [ink, accent, paper] = d.palette
  const ridge = d.template === 'ridge', orbit = d.template === 'orbit'
  const x = ridge ? 24 : 180, y = ridge ? 76 : orbit ? 172 : 52
  return <svg viewBox="0 0 360 216" role="img" aria-label={d.name+' · '+d.title+' '+d.subtitle}>
    <rect width="360" height="216" fill={paper}/>
    {ridge ? <>
      <circle cx="289" cy="63" r="32" fill="#f8b762"/>
      <path fill="#9fdacd" d="M0 148 43 121 74 133 139 89 187 125 253 71 313 119 360 106V216H0Z"/>
      <path fill="#56b5a7" d="M0 162Q106 90 223 152L336 91 360 104V216H0Z"/>
      <path fill={accent} d="M0 120Q70 123 138 168Q251 118 360 146V216H0Z"/>
      <path fill="#fbf8e4" d="M208 148Q111 161 220 172T184 216H82Q271 188 180 179T208 148"/>
      <path fill={ink} d="M0 150Q65 151 138 192L60 216H0ZM360 165Q304 168 215 216H360Z"/>
      <path d="M293 20q8 -4 13 3 3 -9 12 -9M265 15q6 -2 10 3 3 -7 10 -7" stroke={ink} strokeWidth="2" fill="none"/>
    </> : orbit ? <>
      {Array.from({length:46},(_,i)=><circle key={i} cx={i*97%360} cy={i*i*13%130} r={i%3*.6+.4} fill={ink}/>)}
      <g transform="translate(180 78) rotate(-19)">
        <ellipse rx="144" ry="37" fill="none" stroke="#7498ea"/>
        <circle r="46" fill="#789aec"/>
        <path d="M-31-34Q-21 22 43 17A46 46 0 0 1 -31-34" fill="#4965bf"/>
        <path d="M-45 -18C-162 -16 -113 24 0 24S161 -16 45 -18" fill="none" stroke={accent} strokeWidth="5"/>
        <circle cx="108" cy="25" r="10" fill={accent}/>
      </g>
    </> : <>
      <rect x="10" y="10" width="340" height="196" stroke={accent} fill="none"/>
      <circle cx="180" cy="124" r="54" fill={accent}/>
      <path fill="#6c251f" d="M34 171V143H326V171ZM117 146V121H243V146ZM141 120V96H219V120Z"/>
      <path fill={ink} d="M82 114Q119 119 145 99H215Q241 119 278 114L251 123H109ZM112 89Q150 92 180 68Q210 92 248 89L220 98H140Z"/>
      <path fill={accent} d="M165 171V157A15 15 0 0 1 195 157V171Z"/>
      {[130,148,166,184,202,220].map(x=><rect key={x} x={x} y="127" width="9" height="11" fill={accent}/>)}
    </>}
    <g fill={ink} textAnchor={ridge?'start':'middle'}>
      <text x={x} y={y} fontFamily={d.font==='serif'?'Songti SC,serif':'sans-serif'} fontWeight="800"
        fontSize={Math.min(ridge?36:29,(ridge?222:300)/Math.min(12,Array.from(d.title).length))}>{clip(d.title,12)}</text>
      <text x={x} y={ridge?32:193} fontSize={ridge?10:11} letterSpacing={ridge?0.5:1}>{clip(d.subtitle,24)}</text>
    </g>
  </svg>
}
