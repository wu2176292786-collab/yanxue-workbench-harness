// The profile owns both bundle order and paths. Never silently omit a linked plugin.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../../../', import.meta.url))
export function studyPlugins(profile) {
  const bundles = profile.dsh.profile.bundles.filter(name => name.startsWith('dsh-study-'))
  const linked = Object.keys(profile.dependencies).filter(name => name.startsWith('dsh-study-'))
  if (!bundles.length || bundles.length !== new Set(bundles).size ||
      linked.length !== bundles.length || linked.some(name => !bundles.includes(name))) {
    throw new Error('study-lite 插件依赖与启用列表不一致')
  }
  return bundles.map(name => {
    const dir = name.slice(4)
    if (!/^study-[a-z0-9-]+$/.test(dir) || profile.dependencies[name] !== 'link:../../../plugins/' + dir)
      throw new Error('插件路径有误 ' + name)
    return dir
  })
}
export function profileDirs(profile = 'study-lite') {
  if (profile === 'study-production') profile = 'study-experts'
  if (!['study-lite', 'study-experts'].includes(profile)) throw new Error('未知工作台配置')
  return studyPlugins(JSON.parse(readFileSync(join(root, 'deploy/profiles', profile, 'package.json'), 'utf8')))
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(profileDirs().join(' '))
