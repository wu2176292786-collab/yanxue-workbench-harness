// Offline rendering only. No Docker lookups or changes to the live firewall.
import { readFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'

export function renderPilot({ bridge, target, pilot, gateway, spawner, study, search, browser }) {
  const hosts = [target, pilot, gateway, spawner, study, search, browser]
  if (!/^br-[0-9a-f]{12}$/.test(bridge) || !hosts.every(isIPv4) || new Set(hosts).size !== hosts.length)
    throw Error('需要专用网桥和七个不同的 IPv4 地址')
  const template = readFileSync(new URL('../nftables/tenant-egress.nft.template', import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n')
  const anchor = 'ether type ip ip daddr 169.254.0.0/16 drop'
  if (
    template.split(anchor).length !== 2 ||
    template.slice(0, template.indexOf(anchor)).includes('ip accept')
  )
    throw Error('出站模板已变化，请重新审核试点例外')
  const rules = []
  for (const [source, dest, port] of [
    [target, pilot, 8896],
    [spawner, pilot, 8896],
    [target, gateway, 4000],
    [target, spawner, 8080],
    [spawner, target, 3180],
  ]) {
    rules.push(
      'ether type ip ip saddr ' + source + ' ip daddr ' + dest + ' tcp dport ' + port + ' accept',
      'ether type ip ip saddr ' +
        dest +
        ' ip daddr ' +
        source +
        ' tcp sport ' +
        port +
        ' ct state established accept'
    )
  }
  for (const address of [target, pilot]) {
    rules.push('ether type ip ip saddr ' + address + ' drop', 'ether type ip ip daddr ' + address + ' drop')
  }
  const variables = {
    TENANT_BRIDGE: bridge,
    SPAWNER_IP: spawner,
    GATEWAY_IP: gateway,
    STUDY_IP: study,
    SEARCH_IP: search,
    BROWSER_IP: browser,
  }
  return template.replace(anchor, [anchor, ...rules].join('\n    ')).replace(/__([A-Z_]+)__/g, (_, name) => {
    if (!Object.hasOwn(variables, name)) throw Error('未知网络配置')
    return variables[name]
  })
}
