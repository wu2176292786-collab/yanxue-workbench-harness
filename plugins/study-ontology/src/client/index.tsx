import type { Context } from '@deepseek-ai/cordis'
import { useState } from 'react'
import {
  caution,
  citation,
  groups,
  entries,
  maturityNames,
  search,
  status,
  version,
  type Entry,
  type Group,
} from '../guide.ts'
import { css } from './styles.ts'

export const inject = ['slots', 'sidebarRightTabs']
const id = 'dsh-study-ontology/guide'
const categories = (Object.keys(groups) as Group[]).map((group) => ({
  group,
  count: entries.filter((e) => e.group === group).length,
}))

function Detail({ row }: { row: Entry }) {
  return (
    <div className="so-detail">
      {row.lines.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
      {row.reason && (
        <aside>
          <b>为什么这样做 · 手册解读</b>
          <p>{row.reason}</p>
        </aside>
      )}
      <footer>
        <b>出处 · {row.key}</b>
        {row.provenance.map((ref, i) => (
          <div key={i}>{citation(ref)}</div>
        ))}
      </footer>
      {row.related?.map((policy) => (
        <section key={policy.key}>
          <strong>{policy.label}</strong>
          <small>{status(policy.maturity)}</small>
          <Detail row={policy} />
        </section>
      ))}
    </div>
  )
}
function Panel() {
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState<Group>()
  const [maturity, setMaturity] = useState('')
  const results = search(query, group).filter((e) => !maturity || (e.maturity ?? 'none') === maturity)
  function clear() {
    setQuery('')
    setGroup(undefined)
    setMaturity('')
  }
  return (
    <article className="so-guide" lang="zh-CN">
      <header>
        <h2>业务手册</h2>
        <span>第 {version} 版</span>
      </header>
      <p>{caution}</p>
      <input
        type="search"
        aria-label="搜索业务手册"
        placeholder="搜名称、条目编号或出处"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <nav aria-label="按类别筛选">
        {categories.map(({ group: g, count }) => (
          <button
            key={g}
            type="button"
            aria-pressed={group === g}
            onClick={() => setGroup(group === g ? undefined : g)}
          >
            {groups[g]}
            <b>{count}</b>
          </button>
        ))}
      </nav>
      <div className="so-filter">
        <strong aria-live="polite">
          {group ? groups[group] : '全部'} · {results.length}
        </strong>
        <select aria-label="按状态筛选" value={maturity} onChange={(e) => setMaturity(e.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(maturityNames).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
          <option value="none">说明</option>
        </select>
        <button type="button" onClick={clear}>
          重置
        </button>
      </div>
      {!results.length && <p>未找到相关条目。请重置筛选或换个关键词。</p>}
      {results.map((row) => (
        <details key={row.group + row.key}>
          <summary>
            <strong>{row.label}</strong>
            <small>
              {!group && groups[row.group] + ' · '}
              {status(row.maturity)}
              {row.mode && ' · 仅供参考 · advisory'}
            </small>
          </summary>
          <Detail row={row} />
        </details>
      ))}
    </article>
  )
}
export function apply(ctx: Context) {
  const host = ctx as any
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = css
    document.head.appendChild(style)
    return () => style.remove()
  })
  ctx.effect(() =>
    host.sidebarRightTabs.register({
      id,
      kind: 'study-ontology',
      priority: 'extension',
      title: () => '业务手册',
      guide: [
        {
          id: 'study-ontology',
          order: 1.6,
          title: () => '业务手册',
          description: () => '查业务规则、出处、审批要求和指标算法',
        },
      ],
    }),
  )
  const slot = 'sidebar.right.pane.tab'
  host.slots.inject(slot + '.title', () =>
    host.slots.register({ name: slot + '.title', key: id }, () => <span>业务手册</span>),
  )
  host.slots.inject(slot, () => host.slots.register({ name: slot, key: id }, () => <Panel />))
}
