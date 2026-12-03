import http from 'node:http'
import net from 'node:net'
import { createHash } from 'node:crypto'

const proxyPort = Number(process.env.PROXY_PORT ?? 3190)
const upstreamHost = process.env.UPSTREAM_HOST ?? '127.0.0.1'
const upstreamPort = Number(process.env.UPSTREAM_PORT ?? 3191)
const token = process.env.DSH_TOKEN

if (!token) {
  console.error('DSH_TOKEN is required (copy it from the token in the dsh web startup URL)')
  process.exit(2)
}

const b64url = (buf) => buf.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
const cookieNameFor = (host) => 'dsh-auth-' + b64url(createHash('sha256').update(host).digest())

function hasCurrentAuthorityCookie(req) {
  try {
    const authority = new URL(`http://${req.headers.host}`).host
    return (req.headers.cookie ?? '').split(';').some((part) => part.trim().startsWith(cookieNameFor(authority) + '='))
  } catch {
    return false
  }
}

function rewrittenPath(req) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'invalid'}`)
  if (req.method === 'GET' && url.pathname === '/' && !url.searchParams.has('token') && !hasCurrentAuthorityCookie(req)) {
    url.searchParams.set('token', token)
  }
  return url.pathname + url.search
}

const server = http.createServer((req, res) => {
  const headers = { ...req.headers }
  delete headers['proxy-connection']
  const upstream = http.request({
    host: upstreamHost,
    port: upstreamPort,
    method: req.method,
    path: rewrittenPath(req),
    headers,
  }, (reply) => {
    res.writeHead(reply.statusCode ?? 502, reply.statusMessage, reply.headers)
    reply.pipe(res)
  })
  upstream.on('error', (error) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(`proxy upstream error: ${error.message}\n`)
  })
  req.pipe(upstream)
})

server.on('upgrade', (req, socket, head) => {
  const upstream = net.connect(upstreamPort, upstreamHost, () => {
    upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`)
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      upstream.write(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`)
    }
    upstream.write('\r\n')
    if (head?.length) upstream.write(head)
    socket.pipe(upstream).pipe(socket)
  })
  upstream.on('error', () => socket.destroy())
  socket.on('error', () => upstream.destroy())
})

server.listen(proxyPort, '127.0.0.1', () => {
  console.log(`spike-02 proxy: http://127.0.0.1:${proxyPort}/ -> http://${upstreamHost}:${upstreamPort}/ (token hidden from browser)`)
})
