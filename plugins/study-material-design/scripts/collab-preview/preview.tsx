/**
 * 独立预览壳（仅用于开发期截图/交互验收，不参与插件构建）。
 *
 *   ?page=team | org | assets     选择页面
 *   ?collab=ready|empty|error|forbidden|expired|offline|stale   六态场景
 *
 * 团队页/企业页走 apiClient 的 fixture；素材页额外 mock /api/assets，
 * 让「个人 / 团队」徽标与共享确认层可以在没有后端时被看到。
 */
import { createRoot } from 'react-dom/client'
import { PAGE_CSS } from '../../src/client/page-css.ts'
import { StudyTeamPage } from '../../src/client/collab/TeamPage.tsx'
import { StudyOrgPage } from '../../src/client/collab/OrgPage.tsx'
import { StudyAssetsPage } from '../../src/client/pages/index.tsx'

const style = document.createElement('style')
style.textContent = PAGE_CSS
document.head.appendChild(style)

/* ------------------------------------------------------------- asset mock --- */

function svg(from: string, to: string, label: string): string {
  const s = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">`
    + `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>`
    + `<rect width="640" height="480" fill="url(#g)"/>`
    + `<circle cx="510" cy="110" r="82" fill="rgba(255,255,255,.36)"/>`
    + `<path d="M0 340Q160 280 320 340T640 334V480H0Z" fill="rgba(255,255,255,.28)"/>`
    + `<path d="M0 392Q180 344 350 392T640 388V480H0Z" fill="rgba(255,255,255,.18)"/>`
    + `<text x="34" y="430" font-family="PingFang SC,Helvetica Neue,sans-serif" font-size="28" fill="rgba(29,29,31,.52)">${label}</text>`
    + `</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`
}

const asset = (id: string, filename: string, from: string, to: string, tags: string[] = []) => ({
  id,
  kind: 'upload' as const,
  filename,
  contentType: 'image/png' as const,
  size: 268_435 + (id.length * 1024),
  width: 1920,
  height: 1200,
  folderId: null,
  tags,
  ownerUserId: 'u_demo_me',
  workspaceId: null,
  anonKey: null,
  createdAt: '2026-11-30T09:12:00.000Z',
  updatedAt: '2026-12-01T11:20:00.000Z',
  trashedAt: null,
  url: svg(from, to, filename.replace(/\.png$/, '')),
})

const DEMO_ASSETS = [
  asset('a_demo_poster', '秋季研学主视觉.png', '#C6DAF5', '#8FB4E8', ['主视觉', '2026秋']),
  asset('a_demo_badge', '营员胸牌底版.png', '#D9E8D4', '#9FD3B4', ['胸牌']),
  asset('a_demo_map', '基地导览图.png', '#F2D9C4', '#E8B98F', ['导览', '地图']),
  asset('a_demo_cert', '结营证书模板.png', '#E3DDF7', '#B9A8EA', ['证书']),
  asset('a_demo_flag', '研学队旗.png', '#F6D9DE', '#E8A7B6', ['队旗']),
  asset('a_demo_plan', '课程安排表.png', '#D7E9F7', '#A9C9E8', ['课程']),
  asset('a_demo_logo', '基地 Logo.png', '#EDE7D6', '#D8C9A5', ['Logo']),
  asset('a_demo_bg', '开营背景板.png', '#DCE8DC', '#B4CDB6', ['背景板']),
]

const realFetch = window.fetch.bind(window)
const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { 'content-type': 'application/json' },
})

window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url.includes('/study/api/assets/folders')) return jsonResponse({ folders: [] })
  if (url.includes('/study/api/assets')) {
    const trashed = url.includes('trashed=true')
    return jsonResponse({ assets: trashed ? [] : DEMO_ASSETS, total: trashed ? 0 : DEMO_ASSETS.length })
  }
  return realFetch(input, init)
}

/* ------------------------------------------------------------------ mount --- */

const page = new URLSearchParams(window.location.search).get('page') ?? 'team'
const noop = () => {}
const root = createRoot(document.getElementById('root')!)
root.render(page === 'org'
  ? <StudyOrgPage select={noop} />
  : page === 'assets'
    ? <StudyAssetsPage select={noop} />
    : <StudyTeamPage select={noop} />)
