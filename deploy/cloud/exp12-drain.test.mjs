// Offline only: no DATABASE_URL input. The real spawner talks to FakeRuntime
// over loopback and an isolated PostgreSQL cluster over a private Unix socket.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { request } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { createInvite } from '../../services/spawner/src/auth/invites.ts'
import { AuthService } from '../../services/spawner/src/auth/service.ts'
import { loadConfig } from '../../services/spawner/src/config.ts'
import { createApp } from '../../services/spawner/src/http/app.ts'
import { MockVirtualKeyIssuer } from '../../services/spawner/src/instances/key-issuer.ts'
import { InstanceManager } from '../../services/spawner/src/instances/manager.ts'
import { runMigrations } from '../../services/spawner/src/migrate.ts'
import { InstanceProxy } from '../../services/spawner/src/proxy/instance-proxy.ts'
import { FakeRuntime } from '../../services/spawner/test/helpers/fake-runtime.mjs'
import { openDesk, paidSchema } from '../../study-mock/server/src/studio/desk/store.ts'
import { observeReplica } from './exp12-drain.mjs'

const { Pool } = createRequire(new URL('../../services/spawner/package.json', import.meta.url))('pg')

async function replica(t) {
  const dir = mkdtempSync('/tmp/exp12-drain-')
  const data = join(dir, 'pg')
  const pg = (bin, ...args) => execFileSync(bin, ['-D', data, ...args], {
    env: { PATH: process.env.PATH, LC_ALL: 'C', HOME: dir }, timeout: 30000,
  })
  pg('initdb', '-U', 'fixture', '--auth-local=trust', '--auth-host=reject', '-E', 'UTF8')
  pg('pg_ctl', '-l', join(dir, 'log'), '-o', `-c listen_addresses='' -k ${dir}`, '-w', 'start')
  const pool = new Pool({ host: dir, port: 5432, user: 'fixture', database: 'postgres', ssl: false })
  let app, manager, desk
  const runtime = new FakeRuntime()
  t.after(async () => {
    await app?.close()
    await manager?.shutdown()
    await runtime.shutdown()
    desk?.close()
    await pool.end()
    pg('pg_ctl', '-w', 'stop')
    rmSync(dir, { recursive: true })
  })
  await runMigrations(pool)
  const secret = () => randomBytes(32).toString('hex')
  const config = loadConfig({
    YX_DATABASE_URL: 'postgres://localhost/unused', YX_PUBLIC_BASE_URL: 'http://127.0.0.1:9500',
    YX_SESSION_SECRET: secret(), YX_TENANT_TOKEN_SECRET: secret(), YX_COOKIE_SECURE: 'false',
    YX_GATEWAY_MODE: 'mock', YX_INSTANCE_ENDPOINT_MODE: 'published',
    YX_INSTANCE_DOMAIN: 'instances.localhost', YX_INSTANCE_PUBLIC_PORT: '9500', YX_PREWARM_SIZE: '0',
  })
  const logger = () => {}
  manager = new InstanceManager({ config, pool, runtime, keys: new MockVirtualKeyIssuer(), autoReaper: false, logger })
  await manager.start()
  const auth = new AuthService(pool, config)
  const proxy = new InstanceProxy({ config, pool, auth, manager, logger })
  app = createApp({ config, pool, auth, instances: manager, proxy, logger })
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve))
  const credentials = { username: 'pilot_fixture', password: secret() }
  const meta = { ip: '127.0.0.1' }
  const pilot = await auth.register({ ...credentials, inviteCode: (await createInvite(pool)).code }, meta)
  const { instance } = await manager.ensureInstance(pilot.user)
  const path = join(dir, 'pilot.sqlite')
  desk = openDesk(path)
  desk.paidDb().exec(paidSchema)
  desk.save('p_Test', { revision: 0, state: { jobs: [] } }, Date.now())
  const sample = observeReplica({ pool, manager, server: app.server, instance, user: pilot.user, path })
  return { sample, desk, pool, auth, pilot, credentials, meta, config, instance, port: app.server.address().port }
}

test('EXP-12 T04 isolated pilot drain', async t => {
  const { sample, auth, pilot, meta, credentials, config, instance, port, pool, desk } = await replica(t)
  await t.test('a live login blocks sampling without revoking the session', async () => {
    await assert.rejects(sample(), /sessions/)
    assert.equal((await auth.currentUser(pilot.token)).userId, pilot.user.userId)
    await auth.logout(pilot.token, meta)
    assert.equal((await sample()).scope, 'replica-only')
  })

  await t.test('logout leaves the already upgraded workbench alive until the client closes', async () => {
    const session = await auth.login(credentials, meta)
    const host = instance.host + ':9500'
    const req = request({ host: '127.0.0.1', port, path: '/api/remote.mux', headers: {
      host, origin: 'http://' + host, cookie: config.cookieName + '=' + session.token,
      connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
      'sec-websocket-key': randomBytes(16).toString('base64'),
    } })
    req.end()
    const [res, socket] = await once(req, 'upgrade', { signal: AbortSignal.timeout(3000) })
    assert.equal(res.statusCode, 101)
    try {
      await auth.logout(session.token, meta)
      await assert.rejects(sample(), /connections/)
      // RFC 6455 masked ping, empty payload
      socket.write(Buffer.concat([Buffer.from([0x89, 0x80]), randomBytes(4)]))
      const [reply] = await once(socket, 'data', { signal: AbortSignal.timeout(3000) })
      assert.equal(reply[0], 0x8a)
    } finally {
      socket.write(Buffer.concat([Buffer.from([0x88, 0x80]), randomBytes(4)]))
      socket.resume()
      await once(socket, 'close', { signal: AbortSignal.timeout(3000) })
    }
    assert.equal((await sample()).scope, 'replica-only')
  })

  await t.test('a returning pilot waits but another user can log in, invalidating the sample', async () => {
    let returning
    await assert.rejects(sample(async () => {
      returning = auth.login(credentials, meta)
      const timeout = AbortSignal.timeout(3000)
      while (!(await pool.query(`SELECT pid FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid))>0`)).rowCount)
        await sleep(10, undefined, { signal: timeout })
      const other = await auth.register({
        username: 'other_fixture', password: randomBytes(32).toString('hex'),
        inviteCode: (await createInvite(pool)).code,
      }, meta)
      assert.equal((await auth.currentUser(other.token)).userId, other.user.userId)
      await auth.logout(other.token, meta)
    }), /waiting/)
    const session = await returning
    assert.equal((await auth.currentUser(session.token)).userId, pilot.user.userId)
    await auth.logout(session.token, meta)
  })

  await t.test('while sampled the pilot desk stays readable but cannot be saved', async () => {
    const before = desk.load('p_Test')
    desk.paidDb().exec('PRAGMA busy_timeout=0')
    await sample(async () => {
      assert.deepEqual(desk.load('p_Test'), before)
      assert.throws(() => desk.save('p_Test', before, Date.now()), /locked/)
    })
    assert.deepEqual(desk.load('p_Test'), before)
    assert.equal(desk.save('p_Test', before, Date.now()).revision, before.revision + 1)
  })

  await t.test('a queued desk job or a radar lease blocks the sample', async () => {
    const save = jobs => desk.save('p_Test', { ...desk.load('p_Test'), state: { jobs } }, Date.now())
    save([{ status: 'queued' }])
    await assert.rejects(sample(), /desk jobs/)
    save([])
    await pool.query("INSERT INTO radar_call_attempts(started_at,state,lease_until) VALUES (now(),'running',now()+interval '5 min')")
    await assert.rejects(sample(), /queues/)
    await pool.query("UPDATE radar_call_attempts SET state='succeeded',lease_until=NULL")
    assert.equal((await sample()).scope, 'replica-only')
  })

  await t.test('even a write followed by restoring the same state invalidates the sample', async () => {
    await assert.rejects(sample(async () => {
      await pool.query("UPDATE radar_call_attempts SET state='running'")
      await pool.query("UPDATE radar_call_attempts SET state='succeeded'")
    }), /changed/)
  })

  await t.test('even a short-lived HTTP request during sampling invalidates the sample', async () => {
    await assert.rejects(sample(async () => {
      const res = await fetch('http://127.0.0.1:' + port + '/login', { headers: { connection: 'close' } })
      assert.equal(res.status, 200)
      await res.text()
    }), /connections/)
  })

  await t.test('an unresolved paid task blocks sampling without dispatch', async () => {
    const task = JSON.stringify({ project: 'p_Test', id: 'job', status: 'queued' })
    desk.paidDb().prepare("INSERT INTO desk_paid (id,project,task,topic) VALUES ('job','p_Test',?,'test')").run(task)
    await assert.rejects(sample(), /paid jobs/)
  })
})
