/**
 * 全局插件分发验收插件（2026-12-04）。
 *
 * 只做一件事：注册一个匿名 GET 路由，证明「管理台上传 → 分发到实例 →
 * 实例内真实可访问」。不含任何密钥、不读写用户数据。
 */
export const name = 'dsh-platform-hello'
export const inject = ['webServer']

export function apply(ctx) {
  const handler = (req, res) => {
    const body = JSON.stringify({ ok: true, plugin: 'dsh-platform-hello', version: '0.1.0' })
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
    })
    res.end(body)
  }
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/platform/hello', auth: 'anonymous', handler }))
}
