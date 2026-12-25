/**
 * 共享常量：实例生命周期里两种合法 exec 的判定素材。
 *
 * replaceTenantToken 脚本必须与 spawner（services/spawner/src/instances/
 * docker-runtime.ts 的 replaceTokenScript）逐字节一致——脚本内容由代理做
 * 字节级匹配，是凭据注入路径的安保边界；spawner 那边改了脚本，这里必须
 * 同步改，否则合法轮换会被拒绝（这是有意的紧耦合）。
 */

export const REPLACE_TOKEN_SCRIPT = `
const fs = require('node:fs');
const pilot = process.argv[2] === 'pilot';
if (pilot !== (process.env.YX_EXPERT_PROFILE === 'study-experts')) process.exit(1);
const dir = pilot ? '/tmp/yx-pilot-tenant' : '/data/tenant';
process.chdir(dir);
const stat = fs.statSync('.');
if (process.getuid() === 0 || stat.uid !== process.getuid() || (stat.mode & 0o077) || process.cwd() !== dir) process.exit(1);
const input = fs.readFileSync(0);
if (input.length !== Number(process.argv[1])) process.exit(1);
const temp = '.token-' + require('node:crypto').randomBytes(16).toString('hex');
const fd = fs.openSync(temp, 'wx', 0o400);
try {
  try {
    fs.writeFileSync(fd, input);
    fs.fchmodSync(fd, 0o400);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, 'token');
} catch {
  fs.unlinkSync(temp);
  process.exit(1);
}`;

/** readFile 唯一合法用途：读实例的 launch-token（manager.ts 的 LAUNCH_TOKEN_PATH）。 */
export const LAUNCH_TOKEN_CAT_ARGV = ["cat", "/data/dsh-home/run/launch-token"];

export const INSTANCE_ID_PATTERN = /^inst_[0-9a-f]{16}$/;
export const INSTANCE_NAME_PATTERN = /^yx-inst-inst_[0-9a-f]{16}$/;
export const TENANT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** 实例数据卷名（manager.ts 的 tenantVolumeName/prewarmVolumeName）。 */
export const VOLUME_NAME_PATTERN = /^(yx-tenant-[A-Za-z0-9][A-Za-z0-9_-]{0,63}-data|yx-prewarm-inst_[0-9a-f]{16}-data)$/;
export const CONTAINER_ID_PATTERN = /^[0-9a-f]{12,64}$/;

/** 与 spawner 侧 normalizeOwner 同一契约：无标签 legacy 对象归默认 owner。 */
export function normalizeOwner(
  labels: Record<string, string> | undefined | null,
  legacyOwner: string,
): string {
  const value = labels?.["yx.spawner.owner"]?.trim();
  return value || legacyOwner;
}
