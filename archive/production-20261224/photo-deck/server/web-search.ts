/** 只向固定图片搜索站点提交搜索框中的关键词，图库导入另走现有安全下载器。 */
export type Provider = 'baidu' | 'bing' | 'so'
export interface WebPhotoCandidate {
  id: string
  url: string
  thumb: string
  title: string
  host: string
  provider: Provider
}

type Hit = { url: string; thumb: string; title: string; width?: number; height?: number; pageHost?: string }
type Job = { source: Provider; term: string }
type Retriever = (job: Job) => Promise<Hit[]>

const blockedDomains = [
  'vcg.com', 'quanjing.com', 'shutterstock.com', 'dreamstime.com', '123rf.com',
  'alamy.com', 'istockphoto.com', 'gettyimages', 'fotolia', 'tuchong.com',
  'zcool.com.cn', 'nipic.com', '16pic.com', 'ooopic.com', '588ku.com',
  'photophoto.cn', '699pic.com', '58pic.com', 'pic.sogou.com', 'sohu.com.cn', 'watermark',
  'vectorstock', 'depositphotos', 'bigstockphoto', 'canstockphoto',
  'pngtree', 'pikbest', 'ibaotu', '51yuansu', 'tukuppt', 'huitu', 'logo800.', 'logosc.', 'hellorfimg.', 'qiantucdn.com',
  'miaobi-lite.', 'copyright.bdstatic.com', 'vip-public.people.com.cn', 'hdslb.com',
]
const aliases = [
  ['周恩来邓颖超纪念馆', '周邓纪念馆', '周恩来和邓颖超纪念馆'],
  ['中国国家博物馆', '国家博物馆', '国博'],
  ['中国科学技术馆', '中国科技馆'],
  ['中国人民革命军事博物馆', '中国军事博物馆', '军博'],
  ['陕西历史博物馆', '陕历博'],
] as const

const normalized = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ')
const compact = (value: string) => normalized(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const generic = /(?:实景照片|高清照片|实景图|实景|照片|图片|高清|摄影|实拍|全景图|建筑外观|外观|外景|正门|大门|内部|内景|展厅|全景)$/u
const marker = /(?:纪念馆|博物馆|博物院|科技馆|图书馆|展览馆|遗址|故居|植物园|动物园|大学|海洋馆|天文馆|美术馆|国家公园|自然保护区)$/
const placePrefix = /^(?:天津|北京|上海|重庆|南京|西安|杭州|广州|成都|武汉|深圳|长沙|济南|青岛|苏州|宁波|沈阳|哈尔滨|长春|郑州|合肥|太原|石家庄|昆明|南昌|贵阳|厦门|福州|兰州|南宁|海口|呼和浩特|银川|西宁|乌鲁木齐|拉萨)市?/u
const segment = new Intl.Segmenter('zh', { granularity: 'word' })

function intentFor(raw: string) {
  const query = normalized(raw)
  const whole = compact(query)
  let main = whole
  for (let i = 0; i < 3; i++) {
    const next = main.replace(generic, '')
    if (next.length < 2 || next === main) break
    main = next
  }
  const nameOnly = main.replace(placePrefix, '')
  const group = aliases.find(names => names.some(name => name === main || name === nameOnly))
  const canonical = group?.[0] ?? main
  const subjects = group ? [...group] : [main]
  const words = Array.from(segment.segment(query.toLowerCase()), item => item.segment)
    .filter(word => word.length > 1 && compact(word) && !generic.test(word) && !/^(?:进行|正在|参观|学习|我们|孩子们|现场|真实|研学活动)$/.test(word))
  const strict = !!group || marker.test(main)
  const jobs: Job[] = [
    { source: 'baidu', term: query },
    { source: 'bing', term: group ? canonical : query },
    { source: 'so', term: group || main !== whole ? canonical : query + ' 实景' },
  ]
  // 保留原词以匹配本地称呼，独立检索全名或去除修饰词的主体。
  const alternate = group && whole !== group[1] ? group[1] : canonical
  if (alternate !== whole || /[\u3400-\u9fff] /.test(query)) jobs.push({ source: 'baidu', term: alternate })
  return { jobs, whole, main, words, subjects, strict, detail: whole.slice(main.length) }
}

function relevance(intent: ReturnType<typeof intentFor>, title: string): number {
  const text = compact(title)
  if (!text || /logo|标志设计|标识设计|图标|商标|矢量|卡通|简笔画|手抄报|插画|钢笔画|钢笔淡彩|水彩画|油画作品|手绘|素描|电子报详情页|海报设计|屏幕截图|aigc|ai生成|免抠|二维码|海报模板|ppt模板|效果图|头像|招聘|门票预订|馆长调整|辟谣|闭馆通知|设计素材|素材下载|标志下载/i.test(text)) return 0
  const { subjects, strict, whole, main, words, detail } = intent
  if (strict && /致辞|党总支|党支部|党日活动|出席|党史学习教育|座谈会|检察院组织|组织干警|免票政策|工作会议|主题教育|馆长致辞|门票价格/.test(text)) return 0
  let score = 0
  if (text.includes(whole)) score = 115
  else if (subjects.some(name => text.includes(name))) score = 105
  else if (!strict && main.length >= 4) {
    // 多词标题允许词序变化，但不能仅凭一个城市或一个通用词命中。
    const matched = words.filter(x => text.includes(x))
    if (matched.length >= 2 && matched.length >= words.length * 0.7 &&
        matched.some(w => !placePrefix.test(w) && !/^(研学|学生|校园|场馆|景点|场景)$/.test(w))) score = 77
    else {
      let overlap = 0
      for (let i = 0; i + 1 < main.length; i++) if (text.includes(main.slice(i, i + 2))) overlap++
      if (overlap >= 3 && overlap >= (main.length - 1) * 0.78) score = 68
    }
  }
  if (!score) return 0
  if (detail && text.includes(detail)) score += 18
  if (/正门|外景|外观|实景|建筑|全景|内景|外立面|展厅|风光|鸟瞰|航拍|景区|陈列室|场馆介绍/.test(text)) score += 18
  if (/组织|支部|集体|团建|合影|参访|志愿服务|打卡|仪式|宣讲|免票|优惠政策|投票/.test(text)) score -= 24
  if (/开幕|举行|展览|活动|新闻|座谈|会议|举办|开展|主题展|讲座|开馆时间|预约|门票|攻略|打卡|志愿者|抖音|海报/.test(text)) score -= 19
  if (text.length <= main.length + 8) score += 9
  if (text === main || subjects.includes(text)) score += 6
  return score
}

function decode(value: string) {
  return value.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

function parseResults(source: Provider, body: string): Hit[] {
  const hits: Hit[] = []
  if (source === 'bing') {
    for (const entry of body.matchAll(/\bm="(\{[^"]*?murl[^"]*?\})"/g)) {
      try {
        const row = JSON.parse(decode(entry[1]))
        hits.push({ url: row.murl, thumb: row.turl, title: row.t })
      } catch { /* 单条格式异常不影响其他结果 */ }
      if (hits.length >= 55) break
    }
    return hits
  }
  // 百度部分标题使用非 JSON 的单引号转义。仅处理已知格式，不执行远程脚本。
  const payload = JSON.parse(body.replace(/\\'/g, "'").replace(/[\u0000-\u001f]/g, ' '))
  const rows = source === 'baidu' ? payload.data : payload.list
  if (!Array.isArray(rows)) throw new Error('搜索结果格式异常')
  for (const row of rows.slice(0, 45)) {
    if (!row || typeof row !== 'object') continue
    const size = { width: Number(row.width) || 0, height: Number(row.height) || 0 }
    if (source === 'baidu') {
      if (Number(row.adType) > 0 || Number(row.isCommodity) || Number(row.isCopyright)) continue
      const direct = row.replaceUrl?.[0]?.ObjURL
      const original = typeof direct === 'string' && /^https?:\/\//.test(direct) ? direct : row.middleURL
      hits.push({ ...size, title: row.fromPageTitleEnc || row.fromPageTitle, url: original,
        thumb: row.thumbURL, pageHost: row.fromURLHost })
    } else {
      hits.push({ ...size, title: row.title || row.litetitle, url: row.img, thumb: row.thumb })
    }
  }
  return hits
}

function endpoint({ source, term }: Job) {
  const q = encodeURIComponent(term)
  if (source === 'baidu') return 'https://image.baidu.com/search/acjson?tn=resultjson_com&ipn=rj&word=' + q + '&pn=0&rn=30'
  if (source === 'so') return 'https://image.so.com/j?src=srp&q=' + q + '&sn=0&pn=30'
  return 'https://cn.bing.com/images/search?q=' + q + '&form=HDRSC2&first=1'
}

async function requestResults(job: Job): Promise<Hit[]> {
  const response = await fetch(endpoint(job), {
    headers: { 'user-agent': 'StudyDeck-ImageSearch/1.0', 'accept-language': 'zh-CN,zh;q=0.9' },
    signal: AbortSignal.timeout(3800),
    redirect: 'error',
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('图片源暂时不可用')
  }
  const reader = response.body.getReader()
  const pieces: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > 1_500_000) {
      await reader.cancel()
      throw new Error('图片搜索响应过大')
    }
    pieces.push(value)
  }
  return parseResults(job.source, Buffer.concat(pieces).toString('utf8'))
}

const thumbDomains: Record<Provider, RegExp> = {
  baidu: /^img\d*\.baidu\.com$/,
  so: /^(?:[a-z0-9-]+\.)*qhimgs?\d*\.com$/,
  bing: /^(?:tse?\d+\.)?(?:mm|cn)\.bing\.net$/,
}

function prepare(item: Hit, provider: Provider, intent: ReturnType<typeof intentFor>, rank: number) {
  if (typeof item.title !== 'string' || typeof item.url !== 'string' || typeof item.thumb !== 'string') return
  if (item.title.length > 600 || item.url.length > 2600 || item.thumb.length > 1200) return
  if ((item.width && item.width < 640) || (item.height && item.height < 280)) return
  if (item.width && item.height && item.height > 2 * item.width) return
  const title = normalized(decode(item.title).replace(/<[^>]*>/g, ' ')).slice(0, 180)
  let score = relevance(intent, title)
  if (!score) return
  let url, thumb
  try { url = new URL(item.url); thumb = new URL(item.thumb) } catch { return }
  if (!/^https?:$/.test(url.protocol) || url.port || url.username || url.password || !/\.[a-z]{2,}$/i.test(url.hostname)) return
  if (thumb.protocol !== 'https:' || thumb.port || thumb.username || thumb.password || !thumbDomains[provider].test(thumb.hostname)) return
  if (/\.(svg|ico|gif|pdf)($|[?#])|(?:^|[\/_.-])(?:logo|icon|avatar|watermark)(?:[\/_.-]|\d|$)/i.test(url.href)) return
  const host = url.hostname.replace(/^www\./, '')
  const pageHost = typeof item.pageHost === 'string' ? item.pageHost.toLowerCase() : ''
  if (blockedDomains.some(part => host.includes(part) || pageHost.includes(part))) return
  url.hash = ''
  thumb.hash = ''
  if (/\.gov\.cn$|\.museum$/.test(host)) score += 12
  if (url.protocol === 'https:') score += 4
  if (item.width && item.height) {
    if (item.width >= 1000) score += 5
    if (item.width / item.height > 1.2 && item.width / item.height < 2.25) score += 7
    if (item.height > item.width) score -= 7
  }
  if (/douyinpic|douyin\.com|kuaishou|xiaohongshu|xiaohongshucdn/.test(host + ' ' + pageHost)) score -= 22
  const key = host + url.pathname + (/\.(?:png|jpe?g|webp)$/i.test(url.pathname) ? '' : url.search)
  const thumbKey = thumb.searchParams.get('u') || thumb.searchParams.get('id') || thumb.href
  return { key, thumbKey, titleKey: compact(title), title, url: url.href, thumb: thumb.href,
    host, provider, score: score - Math.floor(rank / 4) }
}

function rankResults(intent: ReturnType<typeof intentFor>, groups: Hit[][]): WebPhotoCandidate[] {
  const pool = groups.flatMap((items, i) =>
    items.map((item, index) => prepare(item, intent.jobs[i].source, intent, index)).filter(row => row !== undefined))
  pool.sort((a, b) => b.score - a.score)
  const seen = new Set<string>()
  const titles = new Map<string, number>()
  const hosts = new Map<string, number>()
  const out: WebPhotoCandidate[] = []
  for (const item of pool) {
    const { key, thumbKey, titleKey, url, host, thumb, title, provider } = item
    if (seen.has(key) || seen.has(thumbKey)) continue
    const copies = titles.get(titleKey) || 0, sameSite = hosts.get(host) || 0
    if (copies >= 2 || sameSite >= 5) continue
    seen.add(key)
    seen.add(thumbKey)
    titles.set(titleKey, copies + 1)
    hosts.set(host, sameSite + 1)
    out.push({ id: 'w' + (out.length + 1).toString(36), url, thumb, title, host, provider })
    if (out.length === 24) break
  }
  return out
}

// 限制同时检索的关键词数量，缓存和进行中的请求按项目与查询词区分。
export function createWebSearch(retrieve: Retriever = requestResults, now: () => number = Date.now) {
  const cache = new Map<string, { time: number; results: WebPhotoCandidate[] }>()
  const pending = new Map<string, Promise<WebPhotoCandidate[]>>()
  const ttl = 15 * 60 * 1000
  async function run(query: string, key: string, previous?: WebPhotoCandidate[]) {
    const intent = intentFor(query)
    const responses = await Promise.allSettled(intent.jobs.map(job => retrieve(job)))
    const ranked = rankResults(intent, responses.map(r => r.status === 'fulfilled' ? r.value : []))
    if (ranked.length) {
      cache.delete(key)
      if (cache.size >= 160) cache.delete(cache.keys().next().value!)
      cache.set(key, { time: now(), results: ranked })
      return ranked
    }
    if (previous) return previous
    if (responses.every(r => r.status === 'rejected')) throw new Error('图片来源暂时不可用，请稍后重试')
    return []
  }
  return async function searchWebPhotos(query: string, count = 24, project = ''): Promise<WebPhotoCandidate[]> {
    const q = normalized(query)
    if (!compact(q) || q.length > 200 || count < 1) return []
    const key = JSON.stringify([project, q.toLowerCase()])
    const cached = cache.get(key)
    const age = cached ? now() - cached.time : Infinity
    if (cached && age < ttl) return cached.results.slice(0, count)
    let result = pending.get(key)
    if (!result) {
      if (pending.size >= 12) {
        if (cached && age < 2 * ttl) return cached.results.slice(0, count)
        throw new Error('当前搜图请求较多，请稍后再试')
      }
      result = run(q, key, age < 2 * ttl ? cached?.results : undefined).finally(() => pending.delete(key))
      pending.set(key, result)
    }
    return (await result).slice(0, count)
  }
}

export const searchWebPhotos = createWebSearch()

