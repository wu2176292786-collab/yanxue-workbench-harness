/** 标书流程步骤条：上传解析 → 解析确认 → 后续环节（占位）。 */
export function BidStepNav({ projectId, active }: { projectId: string; active: 'upload' | 'analysis' }) {
  return (
    <nav className="bid-steps" aria-label="标书流程">
      <a className={`bid-step${active === 'upload' ? ' is-active' : ''}`} href={`#/study-bid/${projectId}/upload`}>
        <span className="bid-step-no">{active === 'analysis' ? '✓' : '1'}</span>上传解析
      </a>
      <span className="bid-step-sep">→</span>
      <a className={`bid-step${active === 'analysis' ? ' is-active' : ''}`} href={`#/study-bid/${projectId}/analysis`}>
        <span className="bid-step-no">2</span>解析确认
      </a>
      <span className="bid-step-sep">→</span>
      <span className="bid-step is-disabled" title="后续环节即将上线">
        <span className="bid-step-no">3</span>方案生成 <span className="bid-tag">即将上线</span>
      </span>
      <span className="bid-step-sep">→</span>
      <span className="bid-step is-disabled" title="后续环节即将上线">
        <span className="bid-step-no">4</span>标书成稿 <span className="bid-tag">即将上线</span>
      </span>
    </nav>
  );
}
