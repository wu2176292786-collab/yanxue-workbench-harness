import { useEffect, useState } from 'react'
import { Check, Copy, ExternalLink, RefreshCw } from 'lucide-react'
import { errText, radarApi, type ContactCheck, type Opportunity } from './api.ts'
import { fmtDateTime } from './format.ts'

const labels = { buyer: '采购单位', agency: '采购代理', project: '项目咨询' }
const states = {
  verified: '官方公告已核实',
  review: '找到候选公告，待核实',
  missing: '暂未找到可核实的公开电话',
  unavailable: '暂时无法访问公告服务',
  pending: '正在核实公开公告…',
  disabled: '官方公告核验未启用',
  limited: '今日核验次数已用完',
}

export function ContactCard({ notice, onRecord }: { notice: Opportunity; onRecord: () => void }) {
  const [result, setResult] = useState<ContactCheck | null>(null)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [copy, setCopy] = useState('')
  const { noticeId, version } = notice
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout> | undefined
    setResult(null); setError(''); setCopy('')
    const load = async (attempt: number) => {
      if (signal.aborted) return
      try {
        const next = await radarApi<ContactCheck>(`notices/${encodeURIComponent(noticeId)}/contacts`, {
          expectedVersion: version, refresh: revision > 0 && !attempt,
        }, signal)
        if (signal.aborted) return
        if (next.version !== version) { setError('公告已变更，请重新打开详情。'); return }
        if (next.status === 'pending') {
          if (attempt < 10) timer = setTimeout(() => void load(attempt + 1), 3000)
          else setError('核验用时较长，请稍后重试。')
        } else setResult(next)
      } catch (e) { if (!signal.aborted) setError(errText(e)) }
    }
    queueMicrotask(() => void load(0))
    return () => { controller.abort(); clearTimeout(timer) }
  }, [noticeId, version, revision])

  const write = async (value: string) => {
    try { await navigator.clipboard.writeText(value); setCopy(value) }
    catch { setCopy('failed') }
  }
  const state = result?.status ?? 'pending'
  const source = result?.sourceUrl
  const verified = state === 'verified'
  return <section className="rd-section rd-contacts" aria-label="项目联系方式">
    <div className="rd-contact-head">
      <h3>项目联系方式</h3>
      <span className={`rd-tag ${verified ? 'green' : state === 'review' || error ? 'orange' : 'gray'}`} role="status">
        {error || (verified && result?.provider === 'jianyu-enterprise' ? '授权接口已核实' : states[state])}
      </span>
    </div>
    {verified && result?.contacts?.map(c => <div className="rd-contact-row" key={c.role}>
      <span>{labels[c.role]}</span>
      <div>{[c.organization, c.person].filter(Boolean).join(' · ')}</div>
      <button type="button" className="rd-link" aria-label={`复制${labels[c.role]}电话`} onClick={() => void write(c.phone)}>
        {c.phone} {copy === c.phone ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>)}
    {result?.checkedAt && <small className="rd-contact-source">
      {source && <a href={source} rel="noreferrer noopener nofollow" target="_blank" className="rd-link">
        {state === 'review' ? '查看候选公告' : '查看来源公告'} <ExternalLink size={12} />
      </a>}
      {source && ' · '}第 {version} 版 · {fmtDateTime(result.checkedAt)} 核验
    </small>}
    {copy === 'failed' && <small role="alert">浏览器未允许复制，请手动选择号码。</small>}
    <div className="rd-contact-actions">
      {(result || error) && state !== 'limited' && state !== 'disabled' &&
        <button className="rd-btn" type="button" title="一分钟内复用同一次结果" onClick={() => setRevision(r => r + 1)}>
          <RefreshCw size={13} />重新核实
        </button>}
      {!verified && <button className="rd-btn" type="button" onClick={() => void write(notice.title)}>{copy === notice.title ? '已复制标题' : '复制标题查原文'}</button>}
      <button className="rd-btn" type="button" onClick={onRecord}>记录跟进</button>
    </div>
  </section>
}
