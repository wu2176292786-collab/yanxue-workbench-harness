import { useEffect, useState } from 'react'
import { planningApi, PlanningApiError, type CourseCheck } from './api.ts'

function message(result: CourseCheck, revision: number) {
  if (result.replayed !== true) return '保存结果待核实。请先核对当前课程。'
  const saved = result.savedRevision
  const original = saved && Number.isSafeInteger(saved) && saved > 0 && saved <= result.revision ? `（第 ${saved} 版）` : ''
  return `上次修改已保存${original}，没有重复写入。当前为第 ${Math.max(revision, result.revision)} 版。`
}

export function CourseCheckNotice({ result, revision, onLatest }: {
  result: CourseCheck & { batch?: string }; revision: number; onLatest: () => void
}) {
  const [check, setCheck] = useState<CourseCheck | null>(null)
  const [request, setRequest] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [error, setError] = useState(false)
  const { projectId, batch } = result
  const close = () => { setRequest(0); setCheck(null); setError(false) }
  const open = () => { setCheck(null); setError(false); setRequest(n => n + 1) }
  useEffect(() => {
    if (!request || !batch) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const next = await planningApi.courseCheck(projectId, batch!)
        if (!active) return
        if (next.projectId !== projectId || !Number.isSafeInteger(next.revision)) {
          setCheck(null)
          setBlocked(true)
          return
        }
        const remaining = next.expiresAt === undefined ? Infinity : next.expiresAt - Date.now()
        setCheck(remaining > 0 ? next : { ...next, changes: undefined })
        // 打开期间复查权限，收起或切换项目后丢弃迟到的结果。
        timer = setTimeout(() => {
          if (remaining <= 5000) setCheck(null)
          void load()
        }, remaining > 0 ? Math.min(5000, remaining) : 5000)
      } catch (e) {
        if (!active) return
        setCheck(null)
        if (e instanceof PlanningApiError && [401, 403, 404].includes(e.status)) setBlocked(true)
        else setError(true)
      }
    }
    void load()
    return () => { active = false; clearTimeout(timer) }
  }, [projectId, batch, request])
  if (dismissed) return null
  if (blocked) return <div role="status" className="sp-notice warn">当前无法继续处理这项修改。</div>
  return <div className="sp-notice info" style={{ flexWrap: 'wrap', maxHeight: '40%' }}>
    <span role="status">{message(check ?? result, revision)}</span>
    <button className="sp-link" type="button" onClick={() => { close(); onLatest() }}>查看最新内容</button>
    {batch && <button className="sp-link" type="button" onClick={open}>{request ? '重新核对' : '查看差异'}</button>}
    {batch && <button className="sp-link" type="button" onClick={() => request ? close() : setDismissed(true)}>取消处理</button>}
    {request > 0 && !check && <p>{error ? '暂时无法核对，请稍后再试。' : '正在核对…'}</p>}
    {check && <div style={{ width: '100%', overflowWrap: 'anywhere' }}>
      {check.changes?.length ? <div className="sp-table-wrap"><table className="sp-table">
        <thead><tr><th>课程字段</th><th>原改动</th><th>当前值（第 {check.revision} 版）</th></tr></thead>
        <tbody>{check.changes.map((c, i) => <tr key={i}><td>{c.label}</td>
          <td>{c.proposed ?? '清空'}</td><td>{c.current === undefined ? '无法对应' : c.current ?? '未填写'}</td></tr>)}</tbody>
      </table></div> : <p>原改动不可用，无法逐项比较。</p>}
      <p>当前课程（第 {check.revision} 版）。同名课程不能证明本次新增成功。</p>
      {check.latest?.length ? check.latest.map((row, i) =>
        <div key={i}>第 {row.day} 天 {row.startAt}–{row.endAt} · {row.title}</div>) : '暂无可核对的课程'}
      <p>需要调整时，请先查看最新内容，再在课程规划中编辑并单独保存。</p>
    </div>}
  </div>
}
