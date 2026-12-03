import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const results = []
const startedAt = new Date().toISOString()

function trim(value, max = 1200) {
  const text = String(value ?? '')
  return text.length > max ? `${text.slice(0, max)}…<truncated ${text.length - max} chars>` : text
}

function record(name, status, details = {}) {
  results.push({ name, status, ...details })
  console.log(`${status === 'pass' ? 'PASS' : status === 'skip' ? 'SKIP' : 'FAIL'} ${name}${details.message ? ` — ${details.message}` : ''}`)
}

async function probe(name, fn) {
  try {
    const details = await fn()
    record(name, 'pass', details ?? {})
  } catch (error) {
    record(name, 'fail', {
      message: error?.message ?? String(error),
      code: error?.code,
      stdout: trim(error?.stdout),
      stderr: trim(error?.stderr),
    })
  }
}

function runProbe(name, command, args, options = {}) {
  const child = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 5000,
    cwd: options.cwd,
    env: options.env,
    maxBuffer: 1024 * 1024,
  })
  const stdout = trim(child.stdout)
  const stderr = trim(child.stderr)
  if (child.error) {
    const error = new Error(`${command} spawn failed: ${child.error.message}`)
    error.stdout = stdout
    error.stderr = stderr
    error.code = child.error.code
    throw error
  }
  if (child.status !== 0) {
    const error = new Error(`${command} exited ${child.status}${child.signal ? ` signal ${child.signal}` : ''}`)
    error.stdout = stdout
    error.stderr = stderr
    throw error
  }
  return { stdout, stderr, exitCode: child.status }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function watchOnce(dir, useChokidar = false) {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const events = []
  let close
  if (useChokidar) {
    const { default: chokidar } = await import('chokidar')
    const watcher = chokidar.watch(dir, { ignoreInitial: true })
    watcher.on('all', (event, file) => events.push(`${event}:${path.basename(file)}`))
    close = () => watcher.close()
    await new Promise((resolve, reject) => {
      watcher.once('ready', resolve)
      watcher.once('error', reject)
      setTimeout(() => reject(new Error('chokidar ready timeout')), 3000)
    })
  } else {
    const watcher = fs.watch(dir, (event, file) => events.push(`${event}:${file}`))
    close = () => watcher.close()
    await sleep(100)
  }
  fs.writeFileSync(path.join(dir, 'created.txt'), 'one')
  fs.writeFileSync(path.join(dir, 'created.txt'), 'two')
  await sleep(700)
  await close()
  if (events.length === 0) throw new Error(`no ${useChokidar ? 'chokidar' : 'fs.watch'} events observed`)
  return { message: events.slice(0, 8).join(', '), events: events.slice(0, 20) }
}

await probe('child_process.spawnSync', async () => runProbe('child_process.spawnSync', '/bin/sh', ['-c', 'printf spawn-ok']))

await probe('fs.watch /tmp (inotify)', async () => watchOnce('/tmp/spike03-fs-watch', false))
await probe('fs.watch /work (bind/volume-like path)', async () => watchOnce('/work/spike03-fs-watch', false))
await probe('chokidar /tmp', async () => watchOnce('/tmp/spike03-chokidar', true))
await probe('chokidar /work', async () => watchOnce('/work/spike03-chokidar', true))

await probe('node-pty shell spawn/write/exit', async () => {
  const { spawn } = await import('node-pty')
  const term = spawn('/bin/sh', ['-c', 'printf pty-ready; read line; printf "pty-echo:%s" "$line"; exit 0'], {
    name: 'xterm-color',
    cols: 80,
    rows: 24,
    cwd: '/tmp',
    env: { ...process.env, TERM: 'xterm-color' },
  })
  let output = ''
  term.onData(data => { output += data })
  const exit = new Promise(resolve => term.onExit(resolve))
  setTimeout(() => term.write('abc\n'), 200)
  const result = await Promise.race([exit, sleep(5000).then(() => null)])
  if (!result) {
    try { term.kill() } catch {}
    throw new Error(`node-pty exit timeout; output=${trim(output)}`)
  }
  if (!output.includes('pty-ready') || !output.includes('pty-echo:abc')) {
    throw new Error(`unexpected PTY output: ${trim(output)}`)
  }
  return { message: `exitCode=${result.exitCode}; output=${trim(output, 300)}` }
})

const harnessBwrapArgs = [
  '--ro-bind', '/', '/',
  '--dev', '/dev',
  '--unshare-pid',
  '--proc', '/proc',
  '--die-with-parent',
  '--', '/bin/sh', '-c', 'printf bwrap-readonly-ok',
]
await probe('bwrap exact harness read-only profile', async () => runProbe('bwrap exact harness read-only profile', 'bwrap', harnessBwrapArgs))

await probe('bwrap read-only denies root write', async () => {
  const child = spawnSync('bwrap', [
    '--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent',
    '--', '/bin/sh', '-c', 'echo x > /spike03-denied 2>/tmp/bwrap-write-err; test ! -e /spike03-denied',
  ], { encoding: 'utf8', timeout: 5000 })
  if (child.status !== 0) {
    const error = new Error(`write-denial probe exited ${child.status}; stderr=${trim(child.stderr)}`)
    error.stdout = child.stdout
    error.stderr = child.stderr
    throw error
  }
  return { stdout: trim(child.stdout), stderr: trim(child.stderr) }
})

await probe('bwrap workspace-write profile', async () => {
  fs.mkdirSync('/work/bwrap-workspace', { recursive: true })
  fs.rmSync('/work/bwrap-workspace/inside.txt', { force: true })
  return runProbe('bwrap workspace-write profile', 'bwrap', [
    '--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent',
    '--tmpfs', '/tmp', '--bind', '/work/bwrap-workspace', '/work/bwrap-workspace',
    '--', '/bin/sh', '-c', 'echo ok > /work/bwrap-workspace/inside.txt && test -f /work/bwrap-workspace/inside.txt && printf bwrap-workspace-ok',
  ])
})

await probe('landlock-run probe + confined command', async () => {
  const mod = await import('@deepseek-ai/node-addon-system/landlock-run')
  const launcher = mod.launcherPath()
  const probeResult = mod.probe(launcher, { timeoutMs: 3000 })
  if (probeResult === 'unusable') throw new Error(`landlock-run probe unusable; launcher=${launcher}`)
  const args = [...mod.grantArgs({ readOnly: ['/'], readWrite: ['/dev/null', '/tmp', '/work'] }), '--', '/bin/sh', '-c', 'printf landlock-ok']
  const run = runProbe('landlock-run confined command', launcher, args)
  return { message: `probe=${probeResult}`, launcher, ...run }
})

await probe('namespace primitives visible', async () => {
  const unshare = runProbe('unshare user+pid probe', 'unshare', ['--user', '--map-root-user', '--pid', '--fork', '/bin/sh', '-c', 'printf unshare-ok'], { timeoutMs: 5000 })
  return unshare
})

const summary = {
  startedAt,
  finishedAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  os: { type: os.type(), release: os.release(), machine: os.machine() },
  results,
}
fs.mkdirSync('/work', { recursive: true })
fs.writeFileSync(`/work/spike03-probe-${process.env.RUNTIME_LABEL || 'unknown'}.json`, JSON.stringify(summary, null, 2))
console.log(`JSON /work/spike03-probe-${process.env.RUNTIME_LABEL || 'unknown'}.json`)
