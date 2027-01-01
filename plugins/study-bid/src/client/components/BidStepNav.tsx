/** 标书流程步骤条：上传解析 → 解析确认 → 方案生成 → 标书成稿（占位）。 */
const STEP_ORDER = { upload: 1, analysis: 2, draft: 3 } as const;
const STEP_LABELS: Record<keyof typeof STEP_ORDER, string> = { upload: '上传解析', analysis: '解析确认', draft: '方案生成' };

export type BidStepKey = keyof typeof STEP_ORDER;

export function BidStepNav({ projectId, active }: { projectId: string; active: BidStepKey }) {
  const current = STEP_ORDER[active];
  const renderStep = (step: BidStepKey) => (
    <a
      key={step}
      className={`bid-step${active === step ? ' is-active' : ''}`}
      href={`#/study-bid/${projectId}/${step}`}
      aria-current={active === step ? 'page' : undefined}
    >
      <span className="bid-step-no">{STEP_ORDER[step] < current ? '✓' : STEP_ORDER[step]}</span>
      {STEP_LABELS[step]}
    </a>
  );
  return (
    <nav className="bid-steps" aria-label="标书流程">
      {renderStep('upload')}
      <span className="bid-step-sep">→</span>
      {renderStep('analysis')}
      <span className="bid-step-sep">→</span>
      {renderStep('draft')}
      <span className="bid-step-sep">→</span>
      <span className="bid-step is-disabled" title="后续环节即将上线">
        <span className="bid-step-no">4</span>标书成稿 <span className="bid-tag">即将上线</span>
      </span>
    </nav>
  );
}
