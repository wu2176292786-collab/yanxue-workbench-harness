import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { registerPress } from '../src/studio/press.ts';

test('印刷任务按身份查询，排队和制版均受保护，查询不写入素材', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'press-status-'));
  const old = process.env.YX_PRESS_DIR;
  process.env.YX_PRESS_DIR = folder;
  const app = Fastify();
  t.after(async () => {
    await app.close();
    if (old === undefined) delete process.env.YX_PRESS_DIR;
    else process.env.YX_PRESS_DIR = old;
    rmSync(folder, {recursive:true,force:true});
  });
  app.addHook('onRequest', async req => { req.tenant = {sub:req.headers.tenant}; });
  app.setErrorHandler((e,req,reply) => reply.status(e.status || 500).send({error:e.code}));
  registerPress(app, {});
  const db = new DatabaseSync(join(folder,'press.db'));
  t.after(() => db.close());
  const owner = createHash('sha256').update(JSON.stringify(['tenant','a',null])).digest('hex');
  db.prepare("INSERT INTO jobs(id,owner,project,item,context,fingerprint,created,state,updated,spec) VALUES('job',?,'p','i','c','f',1,'queued',1,'{}')").run(owner);
  const poll = (tenant, actor='agent') => app.inject({url:'/api/studio/press/pending',headers:{tenant,'x-yx-actor':actor}});
  assert.equal((await poll('a','browser')).statusCode,403);
  assert.equal((await poll('')).statusCode,403);
  for (const state of ['queued','running','failed','cancelled','ready']) {
    db.prepare('UPDATE jobs SET state=?').run(state);
    const res = await poll('a');
    assert.deepEqual(res.json(),{active:['queued','running'].includes(state)});
    assert.match(res.headers['cache-control'],/no-store/);
    assert.deepEqual((await poll('b')).json(),{active:false});
    assert.equal(db.prepare('SELECT updated FROM jobs').get().updated,1);
  }
});
