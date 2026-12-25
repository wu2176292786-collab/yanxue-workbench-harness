import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse, read, out, save, fingerprint } from './runner.mjs'
import { evaluate, snapshot } from './results.mjs'

export const esc = (x) =>
  String(x ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
export const wrap = (
  heading,
  html
) => `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${heading}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f6f7;color:#152e39;font:15px/1.7 system-ui,"PingFang SC",sans-serif}main{max-width:1140px;margin:auto;padding:36px 4% 72px}header{padding:28px;background:#0f303d;color:white;border-radius:20px}small{color:#55717a}header small{color:#a0e2d2;letter-spacing:2px}h1{font-size:clamp(24px,4vw,36px);margin:8px 0;line-height:1.35}h2{font-size:21px;margin:24px 0 10px}p{margin:8px 0}section,details,article{background:white;border:1px solid #dce5e8;padding:18px;border-radius:14px;margin:12px 0;overflow-wrap:anywhere}article{margin:0;background:#f8fafb}summary{cursor:pointer;font-weight:650}summary span{float:right;color:#18685d}.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:12px 0}h3{font-size:17px;margin:0 0 6px}dl{margin:0}dt{color:#56717d;font-size:13px;margin-top:8px}dd{margin:0;white-space:pre-wrap}.ok{color:#046858}.bad{color:#a6321a}.note{background:#ecf6f3;padding:14px;border-radius:8px}table{width:100%;border-collapse:collapse;white-space:nowrap;text-align:left}th,td{padding:9px;border-bottom:1px solid #e4ebee}th{font-weight:500;font-size:13px;color:#546f7a}.scroll{overflow:auto}footer{font-size:13px;color:#556e78;overflow-wrap:anywhere}
@media(max-width:680px){.pair{grid-template-columns:1fr}main{padding:12px}article,details,section{padding:12px}summary span{float:none;display:block}}
@media print{body{background:white}main{padding:0}section{break-inside:avoid}section+section{break-before:page}.pair{grid-template-columns:1fr 1fr}body{font-size:11px}details{break-before:page}header,header small{background:white;color:#123}}
</style><main><header><small>研学实践宝　 /　业务评测</small><h1>${heading}</h1></header>${html}</main></html>`
const rating = '0 分为重大错误，1 分需实质重写，2 分小改可用，3 分可直接交接。'
const fields = (row, index) => {
  const ans = parse(row.pair[index]?.raw)
  if (!ans) return esc(row.pair[index]?.error || row.pair[index]?.raw || '未作答')
  return (
    '<dl>' +
    Object.keys(row.test.shape)
      .map((key) => `<dt>${esc(key)}</dt><dd>${esc(ans[key] ?? '缺失')}</dd>`)
      .join('') +
    '</dl>'
  )
}
const checks = (s) => (s.state === 'ok' ? `${s.correct}/${s.checks.length}` : '—')
export const mark = (row, i) => {
  const s = i ? row.e : row.b,
    k = i ? 'expert' : 'base'
  const wrong = s.checks
    .filter((c) => !c.ok)
    .map((c) => esc(c.key) + (c.expected !== undefined ? ' 应为 ' + esc(c.expected) : ''))
  return `<article><h3>${i ? '召唤专家' : '普通助手'}　${checks(s)}</h3>
  <p class="${s.pass ? 'ok' : 'bad'}">${
    s.state !== 'ok' ? esc(row.pair[i]?.error || s.state) : wrong.join(' · ') || '规则项全部正确'
  }</p>
  ${fields(row, i)}<hr><b>匿名盲评　${row.review ? row.review[k] + '/3' : '—'}</b><p>${esc(
    row.review?.[k + 'Note'] || row.reviewError || '无有效评分'
  )}</p></article>`
}
export const factline = (t) =>
  Object.entries(t.facts)
    .map(([k, v]) => esc(k) + ' ' + esc(v))
    .join('　')
export function report(data, notes = {}) {
  const { rows, totals, outcomes, paired, reviewed } = evaluate(data)
  const [base, expert] = totals
  const metric = (name, key, den) =>
    `<tr><td>${name}</td>${[base, expert]
      .map((t) => `<td>${den ? t[key] + ' / ' + den : '—'}</td>`)
      .join('')}</tr>`
  return wrap(
    '召唤专家后，草稿更可用吗？',
    `<section><b>第 ${esc(data.n)} 轮　·　${paired} / ${rows.length} 组有效对照　·　${reviewed} 组独立盲评</b>
  <p>${esc(notes.summary)}</p><table><tr><th>指标</th><th>普通助手</th><th>召唤专家</th></tr>
  ${metric('规则全对题数', 'pass', paired)}${metric('规则通过项', 'correct', base.items)}${metric(
      '命中关键错误的题数',
      'critical',
      paired
    )}${metric('业务盲评总分', 'points', reviewed * 3)}</table>
  <p>专家稿在 ${outcomes[0]} 题得分更高，${outcomes[1]} 题持平，${outcomes[2]} 题更低。${rating}</p>
  <small>同一模型使用相同题目、项目约束与输出格式，只切换真实专家角色指令。每岗一道合成题，单轮结果不能推断真实工时、所有模型或上线效果。没有实际调用业务工具、审批或发送消息。</small></section>
  <h2>各岗位对照</h2><section class="scroll"><table><tr><th>岗位</th><th>规则项 · 普通 → 专家</th><th>盲评 · 普通 → 专家</th><th>专家稿关键错误</th></tr>
  ${rows
    .map(
      (r) =>
        `<tr><td>${esc(r.name)}</td><td>${checks(r.b)} → ${checks(r.e)}</td><td>${
          r.review ? r.review.base + ' → ' + r.review.expert : '—'
        }</td><td class="bad">${
          r.e.state !== 'ok' ? '缺有效答卷' : esc(r.e.critical.join('、') || '—')
        }</td></tr>`
    )
    .join('')}</table>
  <small>规则核对指定字段及部分文本。关键错误是题库预先标记的子集。字段正确仍可能出现正文矛盾，盲评也会误读。缺答与格式错误不参与配对计分。</small></section>
  <h2>逐题核对 · 点击展开原稿</h2>${rows
    .map(
      (r) => `<details><summary>${esc(r.test.title)}　<small>${esc(r.name)} v${esc(r.version)}</small><span>${
        r.label
      }</span></summary>
  <p>${esc(r.test.ask)}</p><p><b>核算依据　</b>${factline(r.test)}</p><p><b>交接标准　</b>${esc(
        r.test.rubric
      )}</p>
  ${
    notes[r.test.id] ? `<p class="note"><b>二次核对　</b>${esc(notes[r.test.id])}</p>` : ''
  }<div class="pair">${mark(r, 0)}${mark(r, 1)}</div></details>`
    )
    .join('')}
  <details><summary>负责人专用 · 员工盲评对照表</summary><p>员工评分前请只分发匿名表。下方是每题的专家稿位置。</p>${rows
    .filter((r) => r.complete)
    .map((r) => esc(r.test.title) + '　' + (staffPosition(r, data) ? '乙' : '甲'))
    .join('<br>')}</details>
  <footer>答题路线　${esc(data.route)}<br>盲评路线　${esc(data.judgeRoute)}<br>${esc(notes.availability)}<p>${
      notes.summary ? '二次核对为 ChatGPT 逐稿复核意见，未改变规则分或原盲评分。' : ''
    }未进行一线员工验收。</p></footer>`
  )
}
export const staffPosition = (r, data) =>
  parseInt(fingerprint(['staff', r.test.id, data.n, data.model])[0], 16) % 2
export function blind(data) {
  const { rows } = evaluate(data)
  return wrap(
    '岗位草稿交接测试',
    `<section>请独立试改两份匿名稿，再记录交接评分和实际修改分钟数。两稿可同分。无法修复请写“退回”，不要记成零分钟。${rating}打印后填写，所有内容均为模拟资料。</section>` +
      rows
        .filter((r) => r.complete)
        .map((r) => {
          const a = staffPosition(r, data)
          return `<section><h2>${esc(r.test.title)}</h2><p>${esc(r.test.ask)}</p><small>验收要求　${esc(
            r.test.rubric
          )}</small>
    <div class="pair">${[a, 1 - a]
      .map(
        (i, j) =>
          `<article><h3>${j ? '乙' : '甲'}稿</h3>${fields(
            r,
            i
          )}<p>评分 ____　修改 ____ 分钟</p><p>必须改动 ____________________</p></article>`
      )
      .join('')}</div>
    <p>交接选择　□ 甲　□ 乙　□ 相当　□ 都退回　　　原因 ____________________</p></section>`
        })
        .join('')
  )
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [model, judge, n = '1'] = process.argv.slice(2)
  const archive = model === '--replay'
  const data = archive ? read(judge) : await snapshot(model, judge, n)
  const notes = archive ? read(judge.replace(/\.json$/, '.notes.json')) : null
  mkdirSync(out, { recursive: true })
  if (!archive) save(join(out, 'round.json'), data)
  writeFileSync(join(out, 'report.html'), report(data, notes || {}))
  writeFileSync(join(out, 'blind.html'), blind(data))
}
