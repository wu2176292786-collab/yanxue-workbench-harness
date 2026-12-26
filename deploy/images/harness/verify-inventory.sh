#!/bin/sh
# Check actual runtime bytes without booting a user instance or accessing its volumes.
set -eu
image=${1:?supply a local harness image tag}
# The root-only digest check below cannot detect a private build checkout.
# Exercise the image's default user before checking inventory bytes.
docker run --rm --network none --read-only --tmpfs /data --entrypoint node -i "$image" - <<'NODE'
const fs = require('node:fs')
const assert = require('node:assert/strict')
const base = '/opt/harness/'
const profile = base + 'deploy/profiles/study-lite/'
assert.equal(process.getuid(), 10001)
const manifest = JSON.parse(fs.readFileSync(profile + 'package.json'))
fs.accessSync(profile + 'cordis.patch.yml', fs.constants.R_OK)
fs.accessSync(base + 'runtime/package.json', fs.constants.R_OK)
fs.accessSync(base + 'bin/image-model-capabilities.json', fs.constants.R_OK)
for (const name of manifest.dsh.profile.bundles.filter(n => n.startsWith('dsh-study-'))) {
  const link = manifest.dependencies[name]
  assert.match(link, /^link:/)
  const dir = require('node:path').resolve(profile, link.slice(5))
  assert.equal(JSON.parse(fs.readFileSync(dir + '/package.json')).name, name)
  for (const file of fs.readdirSync(dir, {recursive: true})) fs.accessSync(dir + '/' + file, fs.constants.R_OK)
}
assert.throws(() => fs.accessSync(base + 'builtin-plugin-inventory.json', fs.constants.R_OK), { code: 'EACCES' })
NODE
digest=$(docker run --rm --network none --user 0 --entrypoint node -i "$image" - <<'NODE'
const fs = require('node:fs')
const assert = require('node:assert/strict')
const hash = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex')
const base = '/opt/harness/'
const raw = fs.readFileSync(base + 'builtin-plugin-inventory.json')
const {plugins} = JSON.parse(raw)
const profile = JSON.parse(fs.readFileSync(base + 'deploy/profiles/study-lite/package.json'))
assert.deepEqual(plugins.map(p => p.packageName),
  profile.dsh.profile.bundles.filter(p => p.startsWith('dsh-study-')))
for (const p of plugins) {
  const dir = base + p.sourceDir + '/'
  const expected = p.files.filter(f => !f.path.startsWith('src/'))
  const files = fs.readdirSync(dir, {recursive:true}).filter(path => fs.statSync(dir+path).isFile())
  assert.deepEqual(files.sort(), expected.map(f => f.path).sort())
  for (const file of expected) {
    assert.equal(hash(fs.readFileSync(dir + file.path)), file.sha256, dir + file.path)
  }
}
console.log(hash(raw))
NODE
)
if [ -n "${2:-}" ]; then
  actual=$(docker run --rm --network none --entrypoint node "$2" -e '
    const fs = require("node:fs")
    const raw = fs.readFileSync("/app/spawner/src/platform/builtin-plugin-inventory.json")
    console.log(require("node:crypto").createHash("sha256").update(raw).digest("hex"))
  ')
  [ "$actual" = "$digest" ] || { echo "实例和管理台插件清单不一致" >&2; exit 1; }
fi
echo "插件运行文件及清单已验证 $digest"
