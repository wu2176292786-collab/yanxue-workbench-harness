import type { TenantClaims } from '../tenant/auth.ts';
import { createPublicKey, verify } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../errors.ts';
import type { ProjectRecord } from '../projects/store.ts';
import type { PlanningDoc } from './model.ts';
import type { PlanningRouteCtx } from './routes.ts';
import { checkedFile, disabled, filePath, filePattern, hash, maxBytes, missing } from './handbook-store.ts';
import { audienceOf, handbookView } from './handbook.ts';

const mime = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export function registerHandbookFiles(app: FastifyInstance, ctx: PlanningRouteCtx,
  load: (req: FastifyRequest) => Promise<{ project: ProjectRecord; doc: PlanningDoc }>) {
  const route = '/api/projects/:id/planning/handbooks/:audience/files/:edition/:digest';
  async function scope(req: FastifyRequest) {
    const { project, doc } = await load(req);
    const { edition, digest, audience } = req.params as { edition: string; digest: string; audience: string };
    if (!/^v[1-9]\d*-r[1-9]\d*-[a-f0-9]{32}$/.test(edition) || !/^[a-f0-9]{64}\.(pdf|docx|pptx)$/.test(digest)) missing();
    const name = doc.projectId + '-' + audience + '-' + edition + '-' + digest;
    const parsed = filePattern.exec(name);
    const tenant = (req as FastifyRequest & { tenant?: TenantClaims }).tenant;
    if (!tenant || tenant.sub !== project.tenantId || !parsed || parsed[1] !== doc.projectId || parsed[2] !== audience) missing();
    return { name, audience: audienceOf(audience), parsed, project, doc, tenant };
  }
  app.get(route, async (req, reply) => {
    const { name, parsed } = await scope(req);
    const bytes = checkedFile(name);
    return reply.header('cache-control','private, no-store').header('x-content-type-options','nosniff')
      .header('content-disposition','attachment; filename="' + name + '"')
      .type(mime[parsed[7] as keyof typeof mime]).send(bytes);
  });
  app.post(route, { bodyLimit: 17 * 1024 * 1024 }, async req => {
    const { name, parsed, project, doc, audience, tenant } = await scope(req);
    await ctx.assertProjectWrite(req, project);
    const path = filePath(name);
    const keys = process.env.YX_HANDBOOK_PUBLIC_KEYS_FILE;
    const sig = req.headers['x-yx-handbook-signature'];
    if (!keys || !isAbsolute(keys)) disabled();
    // Public keys are pinned per tenant and signed instance id, never supplied by clients.
    let trusted = false;
    try {
      const pem = JSON.parse(readFileSync(keys, 'utf8'))[tenant.sub]?.[tenant.inst ?? ''];
      if (typeof tenant.inst === 'string' && tenant.inst && typeof pem === 'string' && typeof sig === 'string') {
        const key = createPublicKey(pem);
        trusted = key.asymmetricKeyType === 'ed25519' && verify(null,
          Buffer.from('yx-book-v1:' + hash(req.headers.authorization ?? '') + ':' + name), key, Buffer.from(sig, 'base64url'));
      }
    } catch { disabled(); }
    if (!trusted) throw new HttpError(403,'handbook_untrusted','文件来源未经核验，请从工作台重新制作');
    const view = handbookView(doc, audience, true);
    if (Number(parsed[3]) !== view.version || Number(parsed[4]) !== view.revision)
      throw new HttpError(409,'handbook_version','手册内容已更新，请重新制作');
    const content = (req.body as { content?: unknown })?.content;
    const bytes = typeof content === 'string' ? Buffer.from(content, 'base64') : Buffer.alloc(0);
    if (bytes.length > maxBytes || hash(bytes) !== parsed[6] ||
        !bytes.subarray(0, 5).toString('latin1').startsWith(parsed[7] === 'pdf' ? '%PDF-' : 'PK\x03\x04'))
      throw new HttpError(400,'handbook_bytes','文件内容与制作记录不一致，请重新制作');
    try {
      mkdirSync(process.env.YX_HANDBOOK_STORE_DIR!, { recursive: true, mode: 0o700 });
      writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') disabled();
    }
    checkedFile(name);
    return { name, stored: true };
  });
}
