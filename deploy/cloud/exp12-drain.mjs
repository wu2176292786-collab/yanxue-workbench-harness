// In-process rehearsal only. Never returns permission to switch services.
import { DatabaseSync } from 'node:sqlite'
import { lstatSync } from 'node:fs'
import { dirname } from 'node:path'
import { assertPilotLedger, inspectDesk } from '../../study-mock/server/src/studio/desk/store.ts'

function checkDesk(desk, tenant) {
  if (inspectDesk(desk)) {
    assertPilotLedger(desk, tenant, false)
    for (const { task } of desk.prepare('SELECT task FROM desk_paid').iterate()) {
      const row = JSON.parse(task)
      if (!['ready', 'invalid', 'cancelled', 'rejected', 'closed'].includes(row.status) ||
          'waiting' in row || 'lateAt' in row) throw new Error('paid jobs')
    }
  }
  const rows = desk.prepare('SELECT state FROM desks').all()
  if (!rows.length) throw new Error('empty desk')
  for (const row of rows) {
    const { jobs = [] } = JSON.parse(row.state)
    if (!Array.isArray(jobs) || jobs.some(job => !['succeeded', 'failed', 'cancelled'].includes(job.status)))
      throw new Error('desk jobs')
  }
}

async function checkQueues(db, manager, instance) {
  const { queueDepth, reserved } = await manager.stats()
  const pending = await db.query(`SELECT 1 WHERE
    EXISTS (SELECT FROM instances WHERE id <> $1 AND status NOT IN ('stopped','destroyed','prewarmed'))
    OR EXISTS (SELECT FROM learning_account_tasks)
    OR EXISTS (SELECT FROM credit_reservations WHERE status='active')
    OR EXISTS (SELECT FROM radar_rules WHERE lease_until IS NOT NULL)
    OR EXISTS (SELECT FROM radar_runs WHERE status='running')
    OR EXISTS (SELECT FROM radar_call_attempts WHERE state='running')
    OR EXISTS (SELECT FROM radar_contact_checks WHERE lease_id IS NOT NULL OR lease_until IS NOT NULL)`, [instance.id])
  if (queueDepth !== 0 || reserved !== 0 || pending.rowCount) throw new Error('queues')
}

async function checkActivity(db) {
  await db.query('SELECT pg_stat_clear_snapshot()')
  const waiting = await db.query(`SELECT 1 FROM pg_stat_activity
    WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`)
  if (waiting.rowCount) throw new Error('waiting')
  const busy = await db.query(`SELECT 1 FROM pg_stat_activity
    WHERE pid <> pg_backend_pid() AND datname=current_database() AND state IS DISTINCT FROM 'idle'`)
  if (busy.rowCount) throw new Error('database busy')
}

export function observeReplica({ pool, user, instance, server, manager, path }) {
  const dir = dirname(path)
  if (!/^\/tmp\/exp12-drain-[a-zA-Z0-9]{6}$/.test(dir) || pool.options.host !== dir ||
      !lstatSync(dir).isDirectory() || (lstatSync(dir).mode & 0o077) || !lstatSync(path).isFile())
    throw new Error('isolated fixture required')
  let arrivals = 0
  server.on('connection', () => { arrivals++ })
  return async function sample(probe = async () => {}) {
    const start = arrivals
    let desk
    const db = await pool.connect()
    try {
      await db.query('BEGIN ISOLATION LEVEL READ COMMITTED')
      await db.query("SET LOCAL idle_in_transaction_session_timeout='10s'")
      // Conflict with both AuthService.login and SessionStore.createIn, never revoke.
      const pilot = await db.query(`SELECT u.id FROM users u JOIN instances i
        ON i.user_id=u.id AND i.tenant_id=u.tenant_id
        WHERE u.id=$1 AND u.tenant_id=$2 AND u.status='active'
          AND i.id=$3 AND i.status IN ('ready','idle') FOR UPDATE OF u NOWAIT`,
        [user.userId, user.tenantId, instance.id])
      if (pilot.rowCount !== 1) throw new Error('pilot identity')
      const wal = async () => (await db.query('SELECT pg_current_wal_insert_lsn() AS pos')).rows[0].pos
      const checkSessions = async () => {
        const sessions = await db.query('SELECT 1 FROM sessions WHERE revoked_at IS NULL AND expires_at > clock_timestamp() LIMIT 1')
        if (sessions.rowCount) throw new Error('sessions')
      }
      await checkSessions()
      const sockets = await new Promise((resolve, reject) =>
        server.getConnections((err, count) => err ? reject(err) : resolve(count)))
      if (!server.listening || sockets !== 0 || manager.activeConnectionCount(instance.id) !== 0)
        throw new Error('connections')
      desk = new DatabaseSync(path)
      desk.exec('BEGIN IMMEDIATE')
      checkDesk(desk, user.tenantId)
      await checkQueues(db, manager, instance)
      await checkActivity(db)
      // The first complete observation precedes the WAL marker. Even A→B→A
      // writes in the interval must make the second observation unusable.
      const before = await wal()
      await probe()
      await checkSessions()
      await checkQueues(db, manager, instance)
      await checkActivity(db)
      if (!before || before !== await wal()) throw new Error('database changed')
      if (arrivals !== start || !server.listening) throw new Error('connections changed')
      return { scope: 'replica-only' }
    } finally {
      try {
        desk?.close() // rolls back BEGIN IMMEDIATE
      } finally {
        try { await db.query('ROLLBACK') } finally { db.release() }
      }
    }
  }
}
