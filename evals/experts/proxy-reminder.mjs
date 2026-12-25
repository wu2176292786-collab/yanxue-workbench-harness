// Called only from the isolated Spawner proxy integration test, with a synthetic tenant.
import { Worker, isMainThread, workerData } from 'node:worker_threads'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
export async function checkReminder(t, token, secret, signed, fresh, key = process.env.YX_BROWSER_PROOF_KEY) {
  const proofs = [signed, await fresh(), await fresh()]
  const dir = mkdtempSync(join(tmpdir(), 'exp09-reminder-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { token, proofs, dir },
    env: {
      YX_BROWSER_PROOF_KEY: key, YX_DATA_DIR: dir, AUTH_REQUIRED: 'false',
      TENANT_AUTH_MODE: 'required', TENANT_TOKEN_SECRET: secret, DATABASE_URL: '',
      YX_LOCAL_TRUST_BROWSER: '0', NODE_ENV: 'test',
    },
  })
  await new Promise((resolve, reject) => {
    worker.once('error', reject)
    worker.once('exit', code => code === 0 ? resolve() : reject(new Error('隔离提醒校验失败 ' + code)))
  })
}

if (!isMainThread) {
  const { token, proofs: [signed, second, third], dir } = workerData
  const { buildApp } = await import('../../study-mock/server/src/app.ts')
  const { JsonlPlanningStore } = await import('../../study-mock/server/src/planning/store.ts')
  const { JsonlProjectStore } = await import('../../study-mock/server/src/projects/store.ts')
  const { MemoryAuthStore } = await import('../../study-mock/server/src/auth/store.ts')
  const { LocalStorageDriver } = await import('../../study-mock/server/src/storage/index.ts')
  const { LogSmsSender } = await import('../../study-mock/server/src/auth/sms.ts')
  const planningStore = new JsonlPlanningStore(join(dir, 'planning.jsonl'))
  const app = buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
    planningStore,
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  })
  try {
    const headers = { authorization: 'Bearer ' + token }
    const create = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers,
      payload: { name: '测试' },
    })
    assert.equal(create.statusCode, 201)
    const { projectId } = create.json().project
    const owner = 'tenant:' + JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).sub
    const now = Date.now()
    const key = { projectId, owner, scope: owner }
    const draft = {
      taskId: 'temp',
      version: 'v1',
      day: 1,
      itemId: null,
      baseRevision: 0,
      original: {},
      values: { kind: 'course', title: '测试' },
      editedAt: now - 6 * 86400000,
      expiresAt: now + 86400000,
    }
    await planningStore.drafts.replace(key, null, draft)
    const read = (proof) =>
      app.inject({
        method: 'GET',
        url: '/api/workspace/draft-reminders',
        headers: { ...headers, 'x-yx-browser-proof': proof },
      })
    const a = await read(signed)
    assert.equal(a.statusCode, 200)
    assert.equal(a.json().todos.length, 1)
    assert.equal(a.json().messages.length, 1)
    assert.equal((await read(signed)).statusCode, 403)
    assert.deepEqual((await read(second)).json(), a.json())
    await planningStore.drafts.replace(key, draft, { taskId: draft.taskId, closed: true })
    assert.deepEqual((await read(third)).json(), { todos: [], messages: [] })
  } finally {
    await app.close()
  }
}
