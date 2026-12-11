/**
 * 地图查询客户端：经网关侧的内网代理访问地图服务。
 *
 * 实例没有外网，也拿不到地图密钥；这里只带平台统一令牌调用代理的 /map 接口。
 * 没有配置代理地址或令牌时，工具如实报「地图服务未接通」，不退回估算。
 */
import { TripError } from './trips.js'

const KIND_LABEL = { hospital: '医院', parking: '停车场', restaurant: '餐厅', toilet: '公共厕所' }
export const NEARBY_KINDS = Object.keys(KIND_LABEL)

const km = (meters) => `${(meters / 1000).toFixed(meters < 10_000 ? 1 : 0)} 公里`
const minutes = (seconds) => Math.max(1, Math.ceil(seconds / 60))
const clock = (mins) => (mins < 60 ? `${mins} 分钟` : `${Math.floor(mins / 60)} 小时${mins % 60 ? ` ${mins % 60} 分钟` : ''}`)

export function createMapClient({ baseUrl, token, timeoutMs, busTimeFactor, fetchImpl = fetch }) {
  const configured = Boolean(baseUrl && token)

  async function call(body, canRetry = true) {
    if (!configured) throw new TripError('map_unavailable', '地图服务没有接通，现在查不了车程和周边。行程里的车程请写「待核实」，并如实告诉用户。')
    let response
    try {
      response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/map`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (failure) {
      void failure
      throw new TripError('map_unreachable', '连不上地图服务。不要重试超过一次；车程请写「待核实」，并如实告诉用户。')
    }
    let payload = null
    try { payload = await response.json() } catch (notJson) { void notJson /* 下面按状态码处理 */ }
    if (response.ok && payload) return payload
    const code = payload?.error?.code ?? payload?.error ?? `http_${response.status}`
    const message = payload?.error?.message ?? payload?.message ?? '地图服务返回错误'
    if (response.status === 404) throw new TripError(String(code), `${message}`)
    if (response.status === 503) throw new TripError('map_unavailable', '地图服务还没有配置好，现在查不了。车程请写「待核实」，并如实告诉用户。')
    if (response.status === 429 && canRetry) {
      await new Promise(resolve => setTimeout(resolve, 1500))
      return call(body, false)
    }
    if (response.status === 429) throw new TripError('map_busy', '地图服务暂时用不了（额度用完或请求太频繁）。不要反复重试；车程请写「待核实」。')
    throw new TripError(String(code), `地图查询失败：${message}`)
  }

  // Place and nearby results are stable within a planning step. Routes depend on live traffic.
  const recent = new Map()
  async function lookup(body) {
    const key = JSON.stringify(body)
    const cached = recent.get(key)
    if (cached && Date.now() < cached.until) return cached.result
    const result = await call(body)
    if (Array.isArray(result.places)) {
      recent.delete(key)
      if (recent.size >= 64) recent.delete(recent.keys().next().value)
      recent.set(key, { until: Date.now() + 120_000, result })
    }
    return result
  }

  const placeLine = (p) => `${p.name}（${[p.city, p.district, p.address].filter(Boolean).join(' ')}）${p.openHours ? `，地图登记的开放时间：${p.openHours}` : ''}${p.tel ? `，电话：${p.tel}` : ''}`

  return {
    configured,

    async place({ query, city }) {
      const result = await lookup({ op: 'place', query, ...(city ? { city } : {}) })
      const text = result.places.length
        ? `找到 ${result.places.length} 个地点：\n${result.places.map((p, n) => `${n + 1}. ${placeLine(p)}`).join('\n')}\n说明：开放时间和电话是地图上登记的信息，可能过时；预约规则、团队限流要向场馆确认。`
        : `地图上没有找到「${query}」${city ? `（${city}）` : ''}。换一个更完整的名称再查一次；还查不到就告诉用户。`
      return { ...result, text }
    },

    async route({ stops, city, mode }) {
      const result = await call({ op: 'route', stops, ...(city ? { city } : {}), ...(mode ? { mode } : {}) })
      const driving = result.mode === 'driving'
      const legs = result.legs.map((leg) => {
        const carMinutes = minutes(leg.durationSeconds)
        return {
          from: leg.from.name, to: leg.to.name, distanceMeters: leg.distanceMeters,
          minutes: carMinutes,
          ...(driving ? { busMinutes: Math.ceil(carMinutes * busTimeFactor), tollsYuan: leg.tollsYuan ?? null } : {}),
        }
      })
      const total = legs.reduce((sum, leg) => sum + (driving ? leg.busMinutes : leg.minutes), 0)
      const lines = [
        `${driving ? '驾车' : '步行'}路线，共 ${legs.length} 段，${km(result.totalDistanceMeters)}：`,
        ...legs.map((leg, n) => `${n + 1}. ${leg.from} → ${leg.to}：${km(leg.distanceMeters)}，${driving ? `小客车约 ${clock(leg.minutes)}，大巴按 ${clock(leg.busMinutes)} 安排` : `成人步行约 ${clock(leg.minutes)}`}`),
        `${driving ? '大巴' : '步行'}合计约 ${clock(total)}。`,
        '地图匹配到的地点（请核对是不是你要的那个）：',
        ...result.stops.map((p) => `- ${placeLine(p)}`),
        driving
          ? `说明：小客车时间来自地图当前路况；大巴时间是按小客车时间 × ${busTimeFactor} 估的，不含上下车和集合，也没有考虑大巴限行、限高和停车点。排行程时每次上下车另留时间，最终以车队和踩点为准。`
          : '说明：这是成人步行时间。学生队伍更慢，低年级尤其如此，请另留余量。',
      ]
      return { mode: result.mode, city: result.city, legs, totalMinutes: total, totalDistanceMeters: result.totalDistanceMeters, matched: result.stops, busTimeFactor: driving ? busTimeFactor : null, text: lines.join('\n') }
    },

    async nearby({ center, city, kind, radius }) {
      const result = await lookup({ op: 'nearby', center, kind, ...(city ? { city } : {}), ...(radius ? { radius } : {}) })
      const label = KIND_LABEL[kind]
      const text = result.places.length
        ? `「${result.center.name}」周边 ${km(result.radius)} 内的${label}（按直线距离）：\n${result.places.map((p, n) => `${n + 1}. ${p.name}，约 ${p.distanceMeters ?? '?'} 米${p.address ? `，${p.address}` : ''}${p.tel ? `，电话：${p.tel}` : ''}`).join('\n')}\n说明：距离是直线距离，不是车程。${kind === 'hospital' ? '能否接诊儿童急诊要打电话确认。' : kind === 'parking' ? '能否停大巴要向场馆或停车场确认。' : kind === 'restaurant' ? '能否接团餐、容量和价格要打电话确认。' : ''}`
        : `「${result.center.name}」周边 ${km(result.radius)} 内没有查到${label}。可以把范围调大再查。`
      return { ...result, text }
    },
  }
}
