/**
 * 平台下发的内置插件控制。实例不改镜像文件，只在每次启动重建出来的
 * 可写 profile 副本里摘除被平台停用的 bundle；因此镜像本身保持只读，
 * 而发布动作能通过滚动重建对所有在线工作台一致生效。
 */
export function applyBuiltinPluginControls(profilePackage, catalog) {
  const disabled = Array.isArray(catalog?.disabledPlugins) ? catalog.disabledPlugins : []
  const wanted = new Set(disabled.filter((name) => typeof name === 'string' && name.length > 0))
  if (wanted.size === 0) return []

  profilePackage.dependencies ??= {}
  profilePackage.dsh ??= {}
  profilePackage.dsh.profile ??= {}
  profilePackage.dsh.profile.bundles = Array.isArray(profilePackage.dsh.profile.bundles)
    ? profilePackage.dsh.profile.bundles
    : []

  const before = new Set(profilePackage.dsh.profile.bundles)
  profilePackage.dsh.profile.bundles = profilePackage.dsh.profile.bundles.filter((name) => !wanted.has(name))
  const removed = []
  for (const name of wanted) {
    if (before.has(name)) removed.push(name)
    if (Object.prototype.hasOwnProperty.call(profilePackage.dependencies, name)) {
      delete profilePackage.dependencies[name]
    }
  }
  return removed.sort()
}
