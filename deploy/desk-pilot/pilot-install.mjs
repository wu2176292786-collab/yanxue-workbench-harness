import {join,dirname} from 'node:path'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {mkdirSync,writeFileSync,readFileSync,existsSync,symlinkSync,rmSync} from 'node:fs'
export async function installBundle(base,PLATFORM_CONFIG_TOKEN,home) {
 const PLATFORM_CONFIG_URL=base+'/internal/instance-config',PROFILE_LINK=home,PLATFORM_PLUGIN_DIR=join(home,'platform/plugins')
 const platformLog=msg=>console.log(msg)
 writeFileSync(join(home,'package.json'),'{}')
async function fetchCatalog() {
  if (!PLATFORM_CONFIG_URL || !PLATFORM_CONFIG_TOKEN) return null
  try {
    const response = await fetch(PLATFORM_CONFIG_URL, {
      headers: { authorization: `Bearer ${PLATFORM_CONFIG_TOKEN}` },
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const catalog = await response.json()
    if (!catalog || !Array.isArray(catalog.models)) throw new Error('目录格式不正确')
    return catalog
  } catch (error) {
    platformLog(`平台配置拉取失败，使用镜像内置模型：${String(error?.message ?? error)}`)
    return null
  }
}

function safeTarEntries(archive) {
  const listing = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8', timeout: 20000 })
  const entries = listing.split('\n').map((line) => line.trim()).filter(Boolean)
  for (const entry of entries) {
    if (entry.startsWith('/') || entry.split('/').some((segment) => segment === '..')) return null
  }
  return entries
}

async function installPlugins(catalog) {
  const wanted = Array.isArray(catalog.plugins) ? catalog.plugins : []
  rmSync(PLATFORM_PLUGIN_DIR, { recursive: true, force: true })
  mkdirSync(PLATFORM_PLUGIN_DIR, { recursive: true, mode: 0o700 })
  if (wanted.length === 0) return 0

  // 分发插件通常只带自身代码；@deepseek-ai/* 等由镜像里的共享依赖提供，
  // 与内置 study 插件同一套解析路径。
  const sharedModules = '/opt/harness/plugins/node_modules'
  if (existsSync(sharedModules)) {
    try { symlinkSync(sharedModules, join(PLATFORM_PLUGIN_DIR, 'node_modules'), 'dir') } catch { /* ignore */ }
  }

  const profilePackagePath = join(PROFILE_LINK, 'package.json')
  const profilePackage = JSON.parse(readFileSync(profilePackagePath, 'utf8'))
  profilePackage.dependencies ??= {}
  profilePackage.dsh ??= {}
  profilePackage.dsh.profile ??= {}
  profilePackage.dsh.profile.bundles ??= []

  let installed = 0
  for (const plugin of wanted) {
    const name = typeof plugin?.name === 'string' ? plugin.name : ''
    if (!name || !/^[A-Za-z0-9@][A-Za-z0-9._:@/-]{0,127}$/.test(name)) continue
    const archive = join(tmpdir(), `yx-plugin-${process.pid}-${installed}.tgz`)
    try {
      const response = await fetch(plugin.url, {
        headers: { authorization: `Bearer ${PLATFORM_CONFIG_TOKEN}` },
        signal: AbortSignal.timeout(15000),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length === 0 || buffer.length > 20 * 1024 * 1024) throw new Error('包大小异常')
      writeFileSync(archive, buffer, { mode: 0o600 })
      const entries = safeTarEntries(archive)
      if (!entries) throw new Error('包内路径不安全')

      const destination = join(PLATFORM_PLUGIN_DIR, name.replace(/[@/]/g, '_'))
      mkdirSync(destination, { recursive: true, mode: 0o700 })
      const strip = entries.every((entry) => entry === 'package' || entry.startsWith('package/'))
      const args = ['-xzf', archive, '-C', destination, '--no-same-owner', '--no-same-permissions']
      if (strip) args.push('--strip-components=1')
      execFileSync('tar', args, { timeout: 30000 })

      const manifestPath = join(destination, 'package.json')
      if (!existsSync(manifestPath)) throw new Error('包内缺少 package.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (manifest.name !== name) throw new Error('包名与目录声明不一致')

      profilePackage.dependencies[name] = `link:${destination}`
      if (!profilePackage.dsh.profile.bundles.includes(name)) {
        profilePackage.dsh.profile.bundles.push(name)
      }
      const link = join(PROFILE_LINK, 'node_modules', name)
      mkdirSync(dirname(link), { recursive: true })
      rmSync(link, { recursive: true, force: true })
      symlinkSync(destination, link, 'dir')
      installed += 1
      platformLog(`已安装分发插件 ${name}@${manifest.version ?? plugin.version ?? ''}`)
    } catch (error) {
      platformLog(`分发插件 ${name} 安装失败：${String(error?.message ?? error)}`)
    } finally {
      rmSync(archive, { force: true })
    }
  }
  writeFileSync(profilePackagePath, `${JSON.stringify(profilePackage, null, 2)}\n`, { mode: 0o600 })
  return installed
}


 const data=await fetchCatalog()
 if(await installPlugins(data)!==1)throw Error('installation failed')
 return JSON.parse(readFileSync(join(home,'node_modules/dsh-study-material-design/package.json'))).version
}
