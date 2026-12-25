import { useState } from 'react'
import { useDesk } from './context.tsx'
import { type Brief, reference } from './brief.ts'
import { briefCss } from './brief-style.ts'

type Draft = { revision: number; version: string; edits: Record<string, string> }
const date = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false })

function Sources({brief}: {brief: Brief}) {
  return <details className="md-brief-book">
    <summary>业务手册与适用范围</summary>
    <p>业务手册 v0.7.0 · 快照 da90cf3。以下定义仅供参考。分组、结营建议来自设计台规格 Q7，份数按学生每人一份估算。无出处的建议须人工核实。</p>
    {reference.map(([id, label, scope, status, source]) => <article key={id}>
      <b>{label} · {status}</b>
      {status !== '已实现' && <span> · 尚未强制执行</span>}
      <div>{scope}</div><small>{id} · {source}</small>
    </article>)}
    <p>企业配置 · {brief.team
      ? brief.team.name + ' · 品牌色' + (brief.team.brandColor || '未设置') + ' · 团队资料 ' + date(brief.team.updatedAt)
      : '未读取到团队资料'}。没有已核实的企业物料要求。</p>
  </details>
}

export function BriefSlot() {
  const { doc, run, intent, openStudio, reload, proposalRowId } = useDesk()
  const [draft, setDraft] = useState<Draft>()
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const brief = doc.brief
  if (intent !== 'brief') return null
  if (!brief) return <p role="alert">未能读取设计简报，请刷新项目。</p>
  const proposal = doc.sheetRows?.find(row => row.id === proposalRowId && row.proposed)
  const write = doc.access.canWrite
  const canConfirm = ['owner','admin'].includes(doc.access.role)
  const stale = draft && (draft.revision !== doc.revision || draft.version !== brief.version)
  const available = Object.entries(brief.materialNames).filter(([id]) => !brief.items.some(i => i.id === id))
  const save = async (command: string, payload: Record<string, unknown>, message: string) => {
    setBusy(true)
    setError('')
    setStatus('')
    try {
      await run(command, payload, draft?.revision)
      setDraft(undefined)
      setStatus(message)
    } catch (err) {
      setError(err instanceof Error ? err.message : '未保存，请重试')
      await reload().catch(() => {})
    } finally { setBusy(false) }
  }
  const edit = (key: string, value: string) => {
    setDraft(prev => ({
      version: prev?.version ?? brief.version, revision: prev?.revision ?? doc.revision,
      edits: { ...prev?.edits, [key]: value },
    }))
    setStatus('')
  }
  const submit = (confirm: boolean) => save('saveBrief', {
    edits: draft?.edits ?? {}, version: draft?.version ?? brief.version, confirm,
  }, confirm ? '简报已核准' : '简报已暂存')
  const changeItem = (id: string, include: boolean, quantity?: number) =>
    save('setBriefItem', { id, include, quantity }, include ? '已添加建议' : '已移除建议')
  return <div className="md-brief">
    <style>{briefCss}</style>
    <section>
      {proposalRowId && (proposal ? <p role="status">
        助手提议 · {brief.materialNames[proposal.materialId] ?? proposal.materialId} · {proposal.quantity} 份
        <small>原物料清单 {proposal.id} · 仅定位，未确认或派单</small>
      </p> : <p role="alert">原提议已处理或移除</p>)}
      <h3>核实设计简报</h3>
      <p>修改仅用于本次设计。核准前请比对下方来源，空白项仍待确认。</p>
      <div className="md-brief-grid">
        {Object.entries(brief.fields).map(([key,f]) => {
          const pending = draft?.edits[key] !== undefined
          return <div key={key}>
            <label>{f.label} <span>{pending ? '未保存' : f.confirmed ? (f.conflict ? '已核准差异' : '') : f.conflict ? '来源冲突' : '待确认'}</span>
              <input aria-label={f.label} disabled={!write || busy} maxLength={2000}
                value={draft?.edits[key] ?? f.value} placeholder={key === 'scene' ? '是否分组或安排结营？' : '待确认'}
                onChange={e => edit(key, e.currentTarget.value)}/>
            </label>
            {stale && pending && <small>当前简报　{f.value || '空白'}</small>}
            {f.sources.map((s,i) => <small key={i}>
              {s.source} · {date(s.updatedAt)}{!s.confirmed && ' · 待确认'}
              {(f.conflict || pending || s.value !== f.value) && <div>{s.value || '已清空'}</div>}
            </small>)}
          </div>
        })}
      </div>
      {stale && <p>资料版本已更新，请核对当前值。
        <button type="button" onClick={() => setDraft({...draft,version:brief.version,revision:doc.revision})}>保留输入继续核对</button>
      </p>}
      {write ? <div className="md-brief-actions">
        <button type="button" disabled={!draft || busy || stale} onClick={() => submit(false)}>暂存修改</button>
        {canConfirm ? <button type="button" disabled={busy || stale} className="primary" onClick={() => submit(true)}>核准简报</button>
          : <small>请由项目负责人核准</small>}
        {draft && <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>放弃本次输入</button>}
      </div> : <p>当前仅可查看</p>}
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
    </section>
    <section>
      <h3 id="md-recommendations" tabIndex={-1}>建议清单</h3>
      <p>供核对用途和印量。增删建议不会生成设计稿或修改原清单。</p>
      {draft && <p>先保存简报，再更新建议。</p>}
      {!brief.items.length && <p>活动会分组或举行结营仪式吗？请补充使用场景。</p>}
      {brief.items.map(item => <article key={item.id}>
        <div className="md-brief-actions">
          <b>{item.name}</b><strong>{item.quantity ? item.quantity+' 份' : '份数待确认'}</strong>
          {write && <button type="button" aria-label={'移除'+item.name} disabled={busy || !!draft}
            onClick={() => changeItem(item.id,false)}>移除</button>}
        </div>
        <div>{item.reason}</div>
        <small>{item.basis}</small>
        {item.id === 'certificate' && <button type="button" disabled={busy || !!draft} onClick={openStudio}>去原工作台制作证书</button>}
      </article>)}
      {!!available.length && write && <form className="md-brief-actions" key={available.map(a => a[0]).join('-')}
        onSubmit={e => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          void changeItem(String(data.get('id')),true,Number(data.get('quantity')))
        }}>
        <select aria-label="新增建议" name="id">{available.map(([id,label]) => <option value={id} key={id}>{label}</option>)}</select>
        <input aria-label="建议份数" name="quantity" type="number" min={1} max={100000} required placeholder="份数"/>
        <button disabled={busy || !!draft}>添加建议</button>
      </form>}
      <Sources brief={brief}/>
    </section>
  </div>
}
