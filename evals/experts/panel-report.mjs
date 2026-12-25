import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { out, read } from './runner.mjs'
import { wrap, mark, factline, esc, blind, staffPosition } from './report.mjs'
import { stats, grouped } from './panel.mjs'

const pair = (g, key) => g.arms.map((a) => a[key]).join(' → ')
const qualifies = (r, i) => (i ? r.e : r.b).pass && r.review?.[i ? 'expert' : 'base'] >= 2
const note = (r, i) => (!r.complete || !r.review ? '未计入' : qualifies(r, i) ? '通过初筛' : '未通过')
const headline = (g) =>
  `<tr><td>${esc(g.name)}</td><td><b>${pair(g, 'usable')}</b> ／ ${g.reviewed}</td><td>${pair(
    g,
    'pass'
  )}</td><td>${pair(g, 'critical')}</td><td>${pair(g, 'points')}</td><td>${g.outcomes.join(' / ')}</td></tr>`
export function panelReport(data, notes = {}, decision = {}) {
  const result = stats(data),
    groups = grouped(data)
  const extra = stats({ ...data, rows: data.rows.filter((r) => r.round === '2') })
  const attempts = data.rows.filter((r) => r.round === '2').reduce((n, r) => n + (r.review?.attempt || 0), 0)
  const time = data.rows
    .map((r) => r.pair[0]?.at?.slice(0, 10))
    .filter(Boolean)
    .sort()
  return wrap(
    '七位研学专家，投入该放在哪里？',
    `
 <section><b>${esc(time.at(-1))}　｜　${result.paired} 组有效对照　·　${result.reviewed} 组有效盲评</b>
 <h2>初筛通过　普通助手 ${result.arms[0].usable} 份　／　召唤专家 ${result.arms[1].usable} 份</h2>
 <p>${esc(decision.summary)}</p>
 <p class="note">同一道题召唤专家后，${result.gain} 题由未过变为通过，${result.loss} 题由通过变为未过。另有 ${
      result.reviewed - result.gain - result.loss
    } 题结果不变。</p>
 <small>初筛要求全部指定规则通过，且 DeepSeek Flash 盲评至少 2 分。它衡量的是草稿进入下一步复核的可能性。初筛通过也可能出现正文与字段矛盾。此处没有将复核意见倒填到原分数中。</small></section>
 <h2>每个岗位各 10 题</h2>
 <section class="scroll"><p>各列按普通助手 → 召唤专家排列。关键错误越少越好。胜、平、负按专家稿相对盲评分统计。</p>
 <table><thead><tr><th>岗位</th><th>初筛通过</th><th>规则全对</th><th>含关键错误</th><th>盲评总分</th><th>胜 / 平 / 负</th></tr></thead>
 <tbody>${groups.map(headline).join('')}${headline({ ...result, name: '全部 70 题' })}</tbody></table>
 <p>初筛栏末尾是有效盲评组数，盲评满分为有效组数乘以 3。规则全对与关键错误按全部有效答卷配对计算。仅统计新增 63 题，初筛通过 ${pair(
   extra,
   'usable'
 )}，规则全对 ${pair(extra, 'pass')}，含关键错误 ${pair(extra, 'critical')}。新题不包含首轮样本。</p>
 <small>每个岗位有不同难度和规则项数，跨岗位分数仅供参考。请优先比较同一岗位两组差异。</small></section>
 <h2>投资建议与复核依据</h2>
 ${groups
   .map(
     (g) => `<section><h3>${esc(g.name)}　·　${esc(decision[g.name]?.[0] || '待复核')}</h3>
 <p>${esc(decision[g.name]?.[1])}</p>
 <small>新增 9 题中有 ${g.added.reviewed} 组有效盲评，初筛通过 ${pair(
       g.added,
       'usable'
     )}。计入首轮后，新增通过 ${g.gain} 份，失去通过 ${g.loss} 份。两组都过 ${
       g.arms[1].usable - g.gain
     } 份。评委给满分且规则全对 ${pair(g, 'direct')} 份。</small></section>`
   )
   .join('')}
 <h2>逐题对照</h2>
 <p>展开查看原始任务、标准答案、两组答卷和盲评理由。复核批注来自 ChatGPT，未调分。</p>
 ${groups
   .map(
     (g, index) =>
       `<h2>${index + 1}　${esc(g.name)}</h2>${g.rows
         .map(
           (r, j) => `<details>
 <summary>${String(j + 1).padStart(2, '0')}　${esc(r.test.title)}　<small>${
             r.round === '1' ? '首轮' : '新增'
           }</small><span>${note(r, 0)} → ${note(r, 1)}</span></summary>
 <p>${esc(r.test.ask)}</p><p><b>核对值　</b>${factline(r.test)}</p><p><b>交接要求　</b>${esc(
             r.test.rubric
           )}</p>
 ${
   notes[r.test.id]
     ? `<div class="note">${notes[r.test.id]
         .map((n, i) => (n ? `<p><b>${i ? '专家稿' : '普通稿'}复核　</b>${esc(n)}</p>` : ''))
         .join('')}</div>`
     : ''
 }
 <div class="pair">${mark(r, 0)}${mark(r, 1)}</div></details>`
         )
         .join('')}`
   )
   .join('')}
 <h2>方法和限制</h2><section>
 <p>首轮每岗 1 题，复用当时的答卷和盲评。新增每岗 9 题，使用相同角色版本。两组都是 ScaleDown，唯一差异是宿主注入的专家指令。两组独立请求，唯一工具 submit 只提交 JSON 答卷。没有接触客户数据、执行审批、预订、生图或调用业务工具。</p>
 <p>规则核对数值、布尔值、严格字符串和部分文本。关键错误只统计题库预设的关键字段。推荐字段要求单字时，带解释的文本也会失分，这一项同时反映接口可读性。各题的工作稿由评委另读。</p>
 <p>独立盲评为 0 至 3 分。0 为重大错误，1 需重写，2 小改可用，3 可直接交接。每个岗位专家稿在甲、乙各出现五次。缺答或格式不合格的配对剔除；缺盲评时只保留规则统计。新增 DeepSeek Flash 请求 ${attempts} 次。</p>
 <p>未取得完整双边评分的题目　${esc(
   result.rows
     .filter((r) => !r.review)
     .map((r) => r.test.title)
     .join('、') || '无'
 )}。缺失分数未补填，不作为失败。</p>
 <p>模型评委有误读。样本是围绕岗位设计的合成题，没有按实际订单频次加权。每岗 10 题中每题就影响 10 个百分点。结果不能替代真实项目工时、成本和责任人的签批。建议在新题和真实工作台复测。</p>
 <small>答题　${esc(data.route)}<br>评委　${esc(
      data.judgeRoute
    )}<br>网关返回的是路由标识，实际模型权重与账单未经独立核实。</small></section>
 <details><summary>仅负责人使用 · 员工匿名表中专家稿的位置</summary>
 ${groups
   .map(
     (g) =>
       `<p><b>${esc(g.name)}</b>　${g.rows
         .map((r, j) => j + 1 + (staffPosition(r, data) ? '乙' : '甲'))
         .join('　')}</p>`
   )
   .join('')}</details>`
  ).replace(/^ +$/gm, '')
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const source = process.argv[2] || fileURLToPath(new URL('panel-70.json', import.meta.url))
  const data = read(source)
  const archived = !process.argv[2]
  const notes = archived ? read(fileURLToPath(new URL('audit.json', import.meta.url))) : {}
  const decision = archived ? read(fileURLToPath(new URL('decision.json', import.meta.url))) : {}
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'benchmark-70.html'), panelReport(data, notes, decision || {}))
  writeFileSync(join(out, 'blind-70.html'), blind(data))
}
