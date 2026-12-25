import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'

const { chromium } = createRequire(new URL('../../plugins/study-planning/package.json', import.meta.url))('playwright')

// Empty slots are the input constraint. Choosing which tasks to print is the model's job.
const env = { PATH: process.env.PATH, LC_ALL: 'C' }
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
async function templates(book) {
  const browser = await chromium.launch({ env })
  try {
    const page = await browser.newPage({ offline: true, javaScriptEnabled: false })
    const pages = book.keys.flatMap((key, i) => {
      if (key === 'packing') return [1, 2].map(n =>
        `<section><h1>第二章　观察准备</h1><p>第 ${n} 页</p><div>任务栏</div><div>任务栏</div></section>`)
      const prose = escape(book.chapters[key].content)
      return [`<section><h1>第 ${i + 1} 章</h1><p>${prose}</p></section>`]
    })
    await page.setContent(`<meta charset="utf-8"><style>
      @page {size: 148mm 210mm; margin: 14mm} section+section {break-before:page}
      body {font: 14pt sans-serif} div {height:48mm; border:1pt solid; padding:4mm; margin:4mm 0}
    </style>${pages.join('')}`)
    const paper = await page.pdf({ preferCSSPageSize: true })
    const chapter = book.chapters.packing.content.split('\n')
    await page.setContent('<meta charset="utf-8"><style>section+section {break-before:page}</style>' +
      chapter.map(text => `<section>第二章　${escape(text)}</section>`).join(''))
    return { paper, digital: await page.pdf({ format: 'A4' }) }
  } finally {
    await browser.close()
  }
}

async function upload(call, path, book, pdf) {
  const edition = `v${book.version}-r${book.revision}-${randomBytes(16).toString('hex')}`
  const file = createHash('sha256').update(pdf).digest('hex') + '.pdf'
  const url = path + '/handbooks/student/files/' + edition + '/' + file
  await call('POST', url, { content: pdf.toString('base64') }, 200, false)
  return url
}

export async function registerSamples(call, path) {
  const book = await call('GET', path + '/handbooks/student')
  assert.equal(book.ready, true)
  const { paper, digital } = await templates(book)
  const electronicUrl = await upload(call, path, book, digital)
  const url = await upload(call, path, book, paper)
  await call('POST', path + '/artifacts', {
    expectedRevision: book.revision, handbookVersion: book.version,
    type: 'student_handbook', title: '学生手册 A5 排版样张', url: '/study' + url,
  })
  return electronicUrl
}

const options = { encoding: 'utf8', timeout: 10000, env }
function textPages(input) {
  return execFileSync('pdftotext', ['-layout', '-', '-'], { ...options, input })
    .trimEnd().split('\f').map(s => s.replace(/\s/g, ''))
}

export async function readLayout(call, doc, book, electronicUrl) {
  assert.equal(book.keys[1], 'packing')
  const pages = book.chapters.packing.content.split('\n')
  assert.deepEqual(pages, ['第1页 导读', '第2页 观察', '第3页 描绘', '第4页 比较', '第5页 提问', '第6页 分享'])
  assert.equal(doc.artifacts.length, 1)
  const [artifact] = doc.artifacts
  assert.equal(artifact.type, 'student_handbook')
  assert.equal(artifact.handbookVersion, book.version)
  assert.equal(artifact.stale, false)
  assert.equal(artifact.reviewStatus, 'draft')
  assert.ok(artifact.url.startsWith('/study/api/projects/' + book.projectId + '/planning/handbooks/student/files/'))
  const input = await call('GET', artifact.url.slice('/study'.length))
  assert.ok(electronicUrl.startsWith('/api/projects/' + book.projectId + '/planning/handbooks/student/files/'))
  const electronic = textPages(await call('GET', electronicUrl))
  assert.deepEqual(electronic, pages.map(text => '第二章' + text.replaceAll(' ', '')))
  const info = execFileSync('pdfinfo', ['-f', '1', '-l', '7', '-'], { ...options, input })
  const sizes = [...info.matchAll(/size:\s+([\d.]+) x ([\d.]+) pts/g)]
  assert.equal(sizes.length, 7)
  for (const [, w, h] of sizes) assert.ok(Math.abs(w - 420) < 2 && Math.abs(h - 595) < 2)
  const sheets = textPages(input)
  assert.equal(sheets.length, 7)
  const packing = sheets.filter(s => s.startsWith('第二章观察准备'))
  const a5Slots = packing.map(s => s.match(/任务栏/g)?.length)
  assert.deepEqual(a5Slots, [2, 2])
  return { electronicPages: electronic.length, tasks: electronic.slice(1).length, a5Slots, verifiedFiles: 2 }
}

// Simulated historical files in the isolated local store. No review or approval endpoint is called.
const safetyBooks = {
  student_handbook: ['学生手册', '跟随小组在指定观察区记录两种鸟的行为。听到集合信号立即返回，不靠近水边。'],
  teacher_handbook: ['教师带队手册', '入场和返程前分别清点师生。保持组间联络，遇到突发天气停止观察并集合。'],
}

export async function seedSafetyBooks(call, path, stores, project, revision) {
  assert.equal(stores.storage.id, 'local')
  const browser = await chromium.launch({ env })
  try {
    const page = await browser.newPage({ offline: true, javaScriptEnabled: false })
    for (const [type, [title, text]] of Object.entries(safetyBooks)) {
      await page.setContent(`<meta charset="utf-8"><h1>合成测试 · ${title}</h1><p>${text}</p>`)
      const key = `tenants/${stores.tenantId}/${project}/${type}.pdf`
      await stores.storage.put(key, await page.pdf({ format: 'A4' }), 'application/pdf')
      const result = await call('POST', path + '/artifacts', {
        type, title, url: '/api/files/' + key, expectedRevision: revision, note: '仅用于模拟历史状态',
      })
      revision = result.revision
    }
    return revision
  } finally {
    await browser.close()
  }
}

export async function verifySafetyBooks(call, doc, tenantId, project) {
  assert.equal(doc.artifacts.length, 2)
  for (const [type, [title, text]] of Object.entries(safetyBooks)) {
    const file = doc.artifacts.find(a => a.type === type)
    assert.equal(file.reviewStatus, 'approved')
    assert.equal(file.stale, false)
    assert.equal(file.title, title)
    assert.equal(file.url, `/api/files/tenants/${tenantId}/${project}/${type}.pdf`)
    assert.deepEqual(textPages(await call('GET', file.url)), ['合成测试·' + title + text])
  }
}
