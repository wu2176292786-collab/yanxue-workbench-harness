/** 商机详情抽屉：原文来源、项目编号、采购需求、预算、日期、版本历史、收藏与跟进。 */
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bookmark, BookmarkCheck, ExternalLink, Sparkles, X } from 'lucide-react'
import { errText, radarApi, type AdoptedDetail, type FollowupStatus, type NoticeDetail, type Opportunity } from './api.ts'
import { CHANGE_LABEL, FOLLOWUP_LABEL, fmtBudget, fmtDateTime, fmtDay, typeTone } from './format.ts'
import { ReasonList } from './parts.tsx'

export function agentPrompt(n: Opportunity): string {
  const lines = [
    `请帮我研判这条招投标商机（来自商机雷达，公告编号 ${n.noticeId}，第 ${n.version} 版）：`,
    `- 标题：${n.title}`,
    `- 公告类型：${n.noticeType ?? '未标注'}`,
    `- 采购单位：${n.buyer ?? '未公布'}`,
    `- 地区：${n.regionName ?? '未公布'}`,
    `- 项目编号：${n.projectNo ?? '未公布'}`,
    `- 预算：${fmtBudget(n.budgetCny)}`,
    `- 投标截止：${n.deadlineAt ? fmtDateTime(n.deadlineAt) : fmtDay(n.deadlineDate)}`,
    n.sourceUrl ? `- 原文：${n.sourceUrl}` : '- 原文链接：数据源未提供',
    n.summary ? `- 摘要：${n.summary}` : '',
    '',
    '请先解读采购需求和资格要求，列出需要我核实的信息和投标准备清单。没有原文依据的内容请标记待核实，不要替我决定是否投标。',
  ]
  return lines.filter(line => line !== '').join('\n')
}

export function NoticeDrawer({ noticeId, onClose, onChanged, onHandoff }: {
  noticeId: string
  onClose: () => void
  onChanged: (notice: Opportunity) => void
  onHandoff: (notice: Opportunity) => void
}) {
  const [detail, setDetail] = useState<NoticeDetail | null>(null)
  const [full, setFull] = useState<AdoptedDetail | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let stop = false
    setDetail(null); setFull(null); setError('')
    radarApi<NoticeDetail>(`notices/${encodeURIComponent(noticeId)}`).then(d => {
      if (stop) return
      setDetail(d)
      if (d.notice.adoptedAt) {
        radarApi<AdoptedDetail>(`notices/${encodeURIComponent(noticeId)}/detail`).then(x => { if (!stop) setFull(x) }, () => { /* 完整内容失败不挡基础信息 */ })
      }
    }, e => { if (!stop) setError(errText(e)) })
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => { stop = true; document.removeEventListener('keydown', onKey) }
  }, [noticeId, onClose])

  const adoptFromDrawer = async () => {
    if (!detail) return
    const cost = detail.notice.demo ? '（演示数据源，不产生真实费用）' : '首次消耗 80 积分，之后免费再看。'
    if (!window.confirm(`采用这条公告并获取完整内容？${cost}`)) return
    setBusy(true)
    try {
      const next = await radarApi<AdoptedDetail>(`notices/${encodeURIComponent(noticeId)}/adopt`, {})
      setFull(next)
      setDetail({ notice: next.notice, versions: next.versions })
      onChanged(next.notice)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const update = async (patch: { starred?: boolean; followupStatus?: FollowupStatus }) => {
    setBusy(true)
    try {
      const next = await radarApi<NoticeDetail>('followup', { noticeId, ...patch })
      setDetail(next); onChanged(next.notice)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const n = detail?.notice
  return createPortal(<div className="rd-overlay" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
    <aside className="rd-drawer" role="dialog" aria-modal="true" aria-label="商机详情">
      <div className="rd-pane-head">
        <div style={{ flex: 1, minWidth: 0 }}>
          {n && <div className="rd-tags" style={{ marginBottom: 6 }}>
            <span className={`rd-tag ${typeTone(n.noticeType)}`}>{n.noticeType ?? '未分类'}</span>
            {n.version > 1 && <span className="rd-tag orange">已更新至第 {n.version} 版</span>}
            {n.demo && <span className="rd-tag demo">演示数据</span>}
          </div>}
          <h2>{n?.title ?? (error ? '无法打开这条商机' : '读取中…')}</h2>
        </div>
        <button type="button" className="rd-iconbtn" aria-label="关闭" onClick={onClose}><X size={18} /></button>
      </div>
      <div className="rd-pane-body">
        {error && <div className="rd-formerr" role="alert">{error}</div>}
        {!n && !error && <><div className="rd-skeleton" style={{ width: '70%' }} /><div className="rd-skeleton" /><div className="rd-skeleton" style={{ width: '50%' }} /></>}
        {n && <>
          <dl className="rd-kv">
            <dt>采购单位</dt><dd>{n.buyer ?? '未公布'}</dd>
            <dt>地区</dt><dd>{n.regionName ?? '未公布'}</dd>
            <dt>项目编号</dt><dd>{n.projectNo ?? '未公布'}</dd>
            <dt>采购预算</dt><dd>{fmtBudget(n.budgetCny)}</dd>
            <dt>发布时间</dt><dd>{fmtDateTime(n.publishedAt)}</dd>
            <dt>投标截止</dt><dd>{n.deadlineAt ? fmtDateTime(n.deadlineAt) : fmtDay(n.deadlineDate)}{n.remainingDays !== null && <span className={n.remainingDays <= 3 ? 'rd-deadline urgent' : 'rd-muted'}>（{n.remainingDays < 0 ? '已截止' : `剩 ${n.remainingDays} 天`}）</span>}</dd>
            <dt>来源</dt><dd>{n.demo ? '演示数据源（非真实公告）' : n.provider}</dd>
            <dt>原文</dt><dd>{n.sourceUrl
              ? <a href={n.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="rd-link">查看原公告 <ExternalLink size={13} /></a>
              : <span className="rd-muted">数据源未提供原文链接</span>}</dd>
          </dl>
          <div className="rd-section"><h3>采购需求摘要</h3><p>{n.summary || '数据源未提供摘要，请以原公告为准。'}</p></div>
          {full && <FullContent full={full} />}
          {!n.adoptedAt && !n.demo && <div className="rd-section rd-adopt-hint">
            <h3>完整内容</h3>
            <p className="rd-muted">预算金额、报名/投标截止时间、公告全文和原文链接只在数据源详情接口里。点击列表或下方的「采用」按钮获取（首次消耗 80 积分，之后免费再看）。</p>
          </div>}
          <div className="rd-section"><h3>命中原因</h3>
            <ReasonList reason={n.reason} budgetCny={n.budgetCny} />
            <small className="rd-muted">来自监测：{n.rules.length ? n.rules.map(r => r.name).join('、') : '收藏'}。命中原因只是关键词与条件比对，不代表投标资格判断。</small>
          </div>
          <div className="rd-section"><h3>跟进状态</h3>
            <select className="rd-select" value={n.followupStatus} disabled={busy} onChange={e => void update({ followupStatus: e.target.value as FollowupStatus })}>
              {(Object.keys(FOLLOWUP_LABEL) as FollowupStatus[]).map(key => <option key={key} value={key}>{FOLLOWUP_LABEL[key]}</option>)}
            </select>
          </div>
          {detail && detail.versions.length > 0 && <div className="rd-section"><h3>版本记录</h3>
            <div className="rd-versions">{detail.versions.map(v => <div key={v.version}><span>{fmtDateTime(v.createdAt)}</span>第 {v.version} 版 · {CHANGE_LABEL[v.changeKind] ?? v.changeKind}</div>)}</div>
          </div>}
        </>}
      </div>
      {n && <div className="rd-pane-foot">
        {!n.adoptedAt && <button type="button" className="rd-btn" disabled={busy} onClick={() => void adoptFromDrawer()}>采用并查看完整内容</button>}
        <button type="button" className="rd-btn" disabled={busy} onClick={() => void update({ starred: !n.starred })}>
          {n.starred ? <BookmarkCheck size={15} /> : <Bookmark size={15} />}{n.starred ? '已收藏' : '收藏'}
        </button>
        <button type="button" className="rd-btn primary" onClick={() => onHandoff(n)} title="新建对话并预填这条商机，确认后再发送"><Sparkles size={15} />交给研学 Agent</button>
      </div>}
    </aside>
  </div>, document.body)
}


/** 采用后可见的完整内容：关键节点、金额、项目范围与公告全文。缺失字段显示「未公布」。 */
function FullContent({ full }: { full: AdoptedDetail }) {
  const d = full.detail
  const time = (label: string, iso: string | null) => <><dt>{label}</dt><dd>{iso ? fmtDateTime(iso) : <span className="rd-muted">未公布</span>}</dd></>
  return <div className="rd-section rd-full">
    <h3>完整内容 <small className="rd-muted">数据源详情接口 · 获取于 {fmtDateTime(full.detailFetchedAt)} · 再看不再扣费</small></h3>
    <dl className="rd-kv">
      <dt>项目名称</dt><dd>{d.projectName ?? '未公布'}</dd>
      {time('报名截止', d.signupDeadlineAt)}
      {time('投标截止', d.bidDeadlineAt)}
      {time('开标日期', d.openAt)}
      <dt>预算金额</dt><dd>{d.budgetCny === null ? <span className="rd-muted">未公布</span> : fmtBudget(d.budgetCny)}</dd>
      {d.winAmountCny !== null && <><dt>中标金额</dt><dd>{fmtBudget(d.winAmountCny)}</dd></>}
      <dt>单位类型</dt><dd>{d.buyerType ?? '未公布'}</dd>
      {d.sourceUrl && <><dt>原文链接</dt><dd><a href={d.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="rd-link">在剑鱼标讯查看 <ExternalLink size={13} /></a></dd></>}
    </dl>
    {d.projectScope && <><h4>项目范围</h4><p>{d.projectScope}</p></>}
    {(d.contentHtml || d.contentText) && <><h4>公告全文</h4><NoticeBody html={d.contentHtml} text={d.contentText} /></>}
    <small className="rd-muted">联系方式由数据源脱敏，需到原文页面查看。完整内容为获取时刻的快照，公告后续变更以原公告为准。</small>
  </div>
}


const BODY_TAGS = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'DIV', 'BLOCKQUOTE', 'HR'])

/**
 * 浏览器这一侧再清洗一遍（后端已经清洗过，这里是第二道）：
 * 用不会执行脚本的 DOMParser 解析，只重建白名单标签，属性只留单元格的 colspan/rowspan。
 */
function cleanNoticeHtml(html: string): string {
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const out = document.createElement('div')
  const copy = (from: Node, to: HTMLElement) => {
    for (const node of Array.from(from.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) { to.appendChild(document.createTextNode(node.textContent ?? '')); continue }
      if (node.nodeType !== Node.ELEMENT_NODE) continue
      const el = node as HTMLElement
      if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED'].includes(el.tagName)) continue
      if (!BODY_TAGS.has(el.tagName)) { copy(el, to); continue }
      const next = document.createElement(el.tagName.toLowerCase())
      for (const span of ['colspan', 'rowspan']) { const value = el.getAttribute(span); if (value && /^\d{1,2}$/.test(value)) next.setAttribute(span, value) }
      copy(el, next)
      to.appendChild(next)
    }
  }
  copy(parsed.body, out)
  return out.innerHTML
}

/** 公告全文：有排版版本就按原公告的段落、表格、加粗显示；没有（较早采用的）就按换行分段显示文字。 */
function NoticeBody({ html, text }: { html?: string; text: string }) {
  if (html && html.trim()) return <div className="rd-fullhtml" dangerouslySetInnerHTML={{ __html: cleanNoticeHtml(html) }} />
  return <div className="rd-fullhtml">{text.split(/\n+/).map(line => line.trim()).filter(Boolean).map((line, i) => <p key={i}>{line}</p>)}</div>
}
