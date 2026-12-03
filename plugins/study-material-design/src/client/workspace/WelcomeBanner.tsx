import { WELCOME_BANNER } from './banner-asset.ts'

export function WelcomeBanner() {
  return <section className="ws-welcome" aria-labelledby="ws-welcome-title">
    <div className="ws-welcome-copy">
      <h1 id="ws-welcome-title">你好，开启新的研学工作。</h1>
      <p>用 AI 规划、设计与执行高质量的研学实践项目。</p>
    </div>
    <img className="ws-welcome-art" src={WELCOME_BANNER} alt="" aria-hidden="true" draggable={false} />
  </section>
}
