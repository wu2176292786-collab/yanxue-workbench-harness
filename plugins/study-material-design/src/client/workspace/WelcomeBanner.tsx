import { WELCOME_BANNER } from './banner-asset.ts'

export function WelcomeBanner({ onStart }: { onStart: () => void }) {
  return <section className="ws-welcome" aria-labelledby="ws-welcome-title">
    <div className="ws-welcome-copy">
      <h1 id="ws-welcome-title">你好，开启新的研学工作。</h1>
      <p>不用先学工具。说清活动，我把物料清单整理好给你确认，再生成。</p>
      <ol style={{ margin: '14px 0 18px', padding: 0, listStyle: 'none', display: 'grid', gap: 8 }}>
        <li style={{ display: 'flex', gap: 10, alignItems: 'baseline', fontSize: 14, color: '#1D1D1F' }}>
          <b style={{ color: '#4A6FA5', flex: 'none' }}>① 说清活动</b>
          <span style={{ color: '#6E6E73' }}>例如：为 12 月 12 日的自然探索活动做一套海报和胸牌</span>
        </li>
        <li style={{ display: 'flex', gap: 10, alignItems: 'baseline', fontSize: 14, color: '#1D1D1F' }}>
          <b style={{ color: '#4A6FA5', flex: 'none' }}>② 确认清单</b>
          <span style={{ color: '#6E6E73' }}>我列出要做的物料、尺寸和数量，你改到满意</span>
        </li>
        <li style={{ display: 'flex', gap: 10, alignItems: 'baseline', fontSize: 14, color: '#1D1D1F' }}>
          <b style={{ color: '#4A6FA5', flex: 'none' }}>③ 生成物料</b>
          <span style={{ color: '#6E6E73' }}>海报、胸牌、手册，生成前会先告诉你预计花多少积分</span>
        </li>
      </ol>
      <button type="button" className="ws-btn ws-btn-primary" onClick={onStart}>开始做物料</button>
    </div>
    <img className="ws-welcome-art" src={WELCOME_BANNER} alt="" aria-hidden="true" draggable={false} />
  </section>
}
