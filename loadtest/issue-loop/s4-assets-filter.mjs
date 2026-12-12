/**
 * S4 素材登记与按项目筛选场景（feature-test T5/T6 + 问题 5 回归，API 级）。
 *
 * 不走浏览器：直接打实例的 /study/api 代理与后端，验证修复点在真实链路上生效。
 *   T6：GET /study/api/assets?projectId=X 必须真的按项目过滤；
 *   T5：代理返回的素材 JSON 里 url 字段已重写为 /study/files 前缀，且经实例能取到文件内容；
 *   问题5：study_register_asset 的容错由单元测试覆盖（tests/asset-register.test.ts），
 *         这里验证端到端可访问性。
 *
 * 用法：node loadtest/issue-loop/s4-assets-filter.mjs --url "http://127.0.0.1:3185/?token=..." \
 *        --study http://127.0.0.1:8897 --out loadtest/issue-loop/out
 * 前置：跑过 s2-banner（素材中心里已有登记素材），或任意已有登记素材。
 */

import fs from 'node:fs'
import path from 'node:path'
import { writeResult } from './browser.mjs'

function argOf(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}

const url = argOf('url')
const study = argOf('study', 'http://127.0.0.1:8897')
const outDir = argOf('out', 'loadtest/issue-loop/out')
if (!url) { console.error('缺少 --url'); process.exit(2) }

const result = { scenario: 's4-assets-filter', checks: {}, ok: false }

async function instanceCookies(page0url) {
  // token URL 换 cookie：GET /?token=... 返回 303 + Set-Cookie
  const res = await fetch(page0url, { redirect: 'manual' })
  const setCookie = res.headers.get('set-cookie') ?? ''
  return setCookie.split(';')[0]
}

try {
  const cookie = await instanceCookies(url)
  result.checks.gotCookie = cookie.includes('=')
  const instanceBase = new URL(url).origin
  const api = async (path) => {
    const res = await fetch(`${instanceBase}${path}`, { headers: { cookie } })
    return { status: res.status, body: await res.text(), json: async () => JSON.parse(await res.clone().text()) }
  }

  // 后端造数：两个项目，各登记关联素材（s2 的横幅素材若存在则复用，否则仅验证过滤逻辑形状）
  const mkProject = async (name) => {
    const res = await fetch(`${study}/api/projects`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, school: '过滤测试校', theme: '过滤验证', activityDate: '2027-05-01', headcount: 50 }),
    })
    return (await res.json()).project
  }
  const p1 = await mkProject('筛选验证项目一')
  const p2 = await mkProject('筛选验证项目二')
  result.projects = { p1: p1.projectId, p2: p2.projectId }

  // 经实例代理查素材（T6）：projectId 过滤
  const all = await api(`/study/api/assets?limit=100`)
  result.checks.proxyReachable = all.status === 200
  let allAssets = []
  try { allAssets = JSON.parse(all.body).assets ?? JSON.parse(all.body) ?? [] } catch { /* shape */ }
  result.checks.unfilteredCount = Array.isArray(allAssets) ? allAssets.length : -1

  const filtered1 = await api(`/study/api/assets?projectId=${p1.projectId}&limit=100`)
  const filtered2 = await api(`/study/api/assets?projectId=${p2.projectId}&limit=100`)
  let f1 = [], f2 = []
  try { f1 = JSON.parse(filtered1.body).assets ?? [] } catch { /* shape */ }
  try { f2 = JSON.parse(filtered2.body).assets ?? [] } catch { /* shape */ }
  result.checks.filterStatus = [filtered1.status, filtered2.status]
  // p1/p2 是新项目，都没有素材：过滤结果必须为空而不是全部素材（T6 的阳性判据）
  result.checks.filterExcludesUnrelated = Array.isArray(f1) && Array.isArray(f2)
    && f1.length === 0 && f2.length === 0
    && (result.checks.unfilteredCount === -1 || f1.length <= result.checks.unfilteredCount)

  // 无效 projectId 必须 400 而不是静默忽略（T6 修复的入参校验）
  const invalid = await api(`/study/api/assets?projectId=../../etc&limit=5`)
  result.checks.invalidProjectIdRejected = invalid.status === 400

  // T5：url 前缀重写——代理 JSON 里的 url 不再是裸 /api/files/，且经 /study/files 能取到内容
  const withUrl = (Array.isArray(allAssets) ? allAssets : []).find((a) => typeof a?.url === 'string' && a.url.length > 0)
  if (withUrl) {
    result.checks.assetSample = { id: withUrl.id, url: withUrl.url.slice(0, 80) }
    result.checks.urlRewritten = withUrl.url.startsWith('/study/files/')
    if (result.checks.urlRewritten) {
      const fileRes = await fetch(`${instanceBase}${withUrl.url}`, { headers: { cookie } })
      result.checks.fileFetchStatus = fileRes.status
      result.checks.fileFetchable = fileRes.status === 200
    }
  } else {
    result.checks.urlRewritten = null
    result.note = '素材中心为空（先跑 s2-banner 产生登记素材可补全 T5 验证）'
  }

  result.ok = Boolean(
    result.checks.gotCookie && result.checks.proxyReachable
    && result.checks.filterExcludesUnrelated && result.checks.invalidProjectIdRejected
    && (result.checks.urlRewritten === null || (result.checks.urlRewritten && result.checks.fileFetchable)),
  )
} catch (error) {
  result.error = String(error).slice(0, 400)
}

fs.mkdirSync(outDir, { recursive: true })
const file = writeResult(outDir, 's4-assets-filter', result)
console.log(`[s4-assets-filter] ok=${result.ok} -> ${file}`)
process.exit(result.ok ? 0 : 1)
