import type { Direction } from './visual.ts'
import { node } from './DesignPreview.tsx'
import { illustration, illustrationOf } from './scenes.ts'

const clip = (s:string,n:number) => Array.from(s).length > n ? Array.from(s).slice(0,n-1).join('')+'…' : s

export function VisualArt({direction:d}: {direction:Direction}) {
  if (d.art==='typography') return <TypeArt direction={d}/>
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

// 方向卡与起稿使用同一套场景插图和配色，看到的就是稿面会用的画面。
function TypeArt({direction:d}: {direction:Direction}) {
  const [ink, accent, paper] = d.palette
  const font = d.font==='serif'?'Songti SC, STSong, SimSun, serif':'PingFang SC, Microsoft YaHei, sans-serif'
  const center = d.template!=='ridge'
  const x = center?180:22, anchor = center?'middle':'start'
  return <svg viewBox="0 0 360 216" role="img" aria-label={d.name+' · '+d.title+' '+d.subtitle}>
    <rect width="360" height="216" fill={paper}/>
    <svg y="84" width="360" height="132" viewBox="0 0 1000 700" preserveAspectRatio="xMidYMax slice">
      {node(illustration(illustrationOf(d.sceneType),d.palette))}</svg>
    <rect y="82" width="360" height="3" fill={accent}/>
    <text x={x} y="36" textAnchor={anchor} fontFamily={font} fontWeight="800"
      fontSize={Math.min(25,300/Math.max(3,Array.from(d.title).length))} fill={ink}>{clip(d.title,14)}</text>
    <text x={x} y="62" textAnchor={anchor} fontSize="10.5" letterSpacing=".6" fill={ink}>{clip(d.subtitle,28)}</text>
  </svg>
}
