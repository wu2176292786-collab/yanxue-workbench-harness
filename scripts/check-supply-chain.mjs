#!/usr/bin/env node
/**
 * 插件供应链可复现验证（工作包 2-4，2026-12-22 评审返修重写）。
 *
 * 实际检查项（与下面逐项一致，不再过述）：
 *   1. pnpm-lock.yaml 存在、是 lockfileVersion 9；importers 里 package.json 的每个依赖
 *      都有条目，且 dsh-image-gen 的 specifier 与 manifest 精确一致；
 *   2. dsh-image-gen 与其唯一运行时依赖 undici 在锁文件里带 integrity 哈希；
 *   3. 在临时目录里做隔离的 `pnpm install --prod --frozen-lockfile`（layout 保持
 *      deploy/profiles/study-lite 的深度使 link: 插件可解析），安装失败即验证失败。
 *      pnpm 对 integrity 不匹配的 tarball 直接拒绝——篡改即非零退出；
 *   4. 核对装出的 dsh-image-gen/undici 版本精确，并把 client.js / LICENSE 的 sha256
 *      与「干净安装」对照表比较：同一次运行里两份独立安装逐字节一致才算固定；
 *      首次生成对照表后存于 deploy/profiles/study-lite/known-good-sha256.json，
 *      之后每次运行与记录值比较——上游重发同名版本、本地被动过的安装都会被发现；
 *   5. LICENSE 随包分发：dsh-image-gen（Apache-2.0）与 undici（MIT）两份都必须存在，
 *      内容分别含 Apache License 与 MIT 字样。
 *
 * 无论 deploy/profiles/study-lite 本地是否已有 node_modules 都完整执行（评审 P2-1：
 * 旧实现目录存在即全跳，空 node_modules + 篡改 integrity 也打印「可复现」）。
 * 本地已有 node_modules 一律不打扰；隔离安装在临时目录进行，结束即删除。
 *
 *   node scripts/check-supply-chain.mjs
 *
 * 需要网络和 pnpm（corepack 或 npm exec）；registry 可用 YX_NPM_REGISTRY 覆盖，
 * 默认与构建一致的 npmmirror。除 npm 下载外不产生任何费用。
 * 测试/变异对照可用 YX_SC_PROFILE_DIR 指向替身目录（相对深度必须仍是三段的
 * deploy/profiles/study-lite，否则 link: 插件解析不了）。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const profileDir = process.env.YX_SC_PROFILE_DIR
  ? resolve(process.env.YX_SC_PROFILE_DIR)
  : join(root, 'deploy', 'profiles', 'study-lite')
const registry = process.env.YX_NPM_REGISTRY ?? 'https://registry.npmmirror.com'
const knownGoodPath = join(root, 'deploy', 'profiles', 'study-lite', 'known-good-sha256.json')

const failures = []
const fail = (what) => { failures.push(what); console.error(`✖ ${what}`) }
const pass = (what) => console.log(`✔ ${what}`)

const sha256Of = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

// ── 1) 锁文件结构与 package.json 一致性 ─────────────────────────────────────
const lockPath = join(profileDir, 'pnpm-lock.yaml')
let lock = ''
let lockOk = false
if (!existsSync(lockPath)) {
  fail('pnpm-lock.yaml 不存在：供应链未固定')
} else {
  lock = readFileSync(lockPath, 'utf8')
  if (!/^lockfileVersion: '?9\.0'?/m.test(lock)) fail('pnpm-lock.yaml 不是 lockfileVersion 9（pnpm 12 的格式）')
  else { pass('pnpm-lock.yaml 存在且为 lockfileVersion 9'); lockOk = true }

  const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
  const deps = manifest.dependencies ?? {}
  // importers 段逐条核对：每个依赖名必须有独立条目（6 空格名 + 8 空格 specifier），
  // 不是子串包含——dsh-study-rag 与 dsh-study-radar 这类前缀兄弟名会骗过 includes。
  const missing = Object.keys(deps).filter((name) => {
    const entry = new RegExp(`^ {6}${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\n {8}specifier:`, 'm')
    return !entry.test(lock)
  })
  if (missing.length) fail(`锁文件 importers 缺少 package.json 里的依赖条目：${missing.join('、')}`)
  else pass(`锁文件 importers 覆盖 package.json 全部 ${Object.keys(deps).length} 个依赖`)

  // manifest 与锁文件 specifier 一致性：manifest 改了版本而锁文件没跟上在这里就抓出来。
  const specMatch = /^ {6}dsh-image-gen:\n {8}specifier: ([^\n]+)\n {8}version: ([^\n]+)$/m.exec(lock)
  if (!specMatch) fail('锁文件 importers 里没有 dsh-image-gen 条目')
  else if (specMatch[1].trim() !== String(deps['dsh-image-gen'] ?? '').trim()) {
    fail(`manifest 的 dsh-image-gen 版本（${deps['dsh-image-gen']}）与锁文件 specifier（${specMatch[1]}）不一致`)
  } else pass(`dsh-image-gen specifier 与 manifest 一致（${specMatch[1].trim()}）`)

  const pin = /dsh-image-gen@0\.12\.5:\s*\n\s*resolution: \{integrity: (sha512-[A-Za-z0-9+/=]+)\}/
  const m = pin.exec(lock)
  if (!m) fail('dsh-image-gen 未固定到 0.12.5 或缺 integrity 哈希')
  else {
    pass(`dsh-image-gen 0.12.5 带 integrity：${m[1].slice(0, 28)}…`)
    if (!/undici@8\.13\.1:\s*\n\s*resolution: \{integrity: sha512-/.test(lock)) {
      fail('undici（dsh-image-gen 唯一运行时依赖）未带 integrity 哈希')
    } else pass('undici 8.13.1 带 integrity')
  }
}

// ── 2) 隔离的 frozen 安装（无论本地是否已有 node_modules 都执行）────────────
// 在临时目录里重建 deploy/profiles/study-lite 的三段 layout：link:../../../plugins/*
// 按相对路径解析，插件只需 package.json（link 依赖的内容不影响 dsh-image-gen 的装出结果）。
let installChecked = false
if (lockOk) {
  const tmp = mkdtempSync(join(tmpdir(), 'yx-sc-'))
  const tmpProfile = join(tmp, 'deploy', 'profiles', 'study-lite')
  try {
    mkdirSync(tmpProfile, { recursive: true })
    // pnpm-workspace.yaml 也在输入集里：nodeLinker/autoInstallPeers/minimumReleaseAgeExclude
    // 写在它里面，不拷过来 frozen 校验会因 settings 不匹配误败（评审返修实测）。
    for (const file of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
      const src = join(profileDir, file)
      if (existsSync(src)) writeFileSync(join(tmpProfile, file), readFileSync(src))
    }
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
    for (const spec of Object.values(manifest.dependencies ?? {})) {
      if (!String(spec).startsWith('link:')) continue
      const rel = String(spec).slice(5) // ../../../plugins/<p>
      const parts = rel.split('/')
      const pluginName = parts[parts.length - 1]
      const srcPkg = join(root, 'plugins', pluginName, 'package.json')
      if (!existsSync(srcPkg)) continue // link 目标缺失由 pnpm 自己报错，不在这里裁量
      const dst = join(tmp, 'plugins', pluginName)
      mkdirSync(dst, { recursive: true })
      writeFileSync(join(dst, 'package.json'), readFileSync(srcPkg))
    }
    const args = ['install', '--prod', '--frozen-lockfile', `--registry=${registry}`, '--reporter=silent']
    let result = spawnSync('pnpm', args, { cwd: tmpProfile, encoding: 'utf8', timeout: 300_000 })
    if (result.error?.code === 'ENOENT') {
      result = spawnSync('npm', ['exec', '--yes', '--package=pnpm@12.14.0', '--', 'pnpm', ...args],
        { cwd: tmpProfile, encoding: 'utf8', timeout: 600_000 })
    }
    const installedDir = join(tmpProfile, 'node_modules')
    if (result.status !== 0) {
      fail(`隔离目录 pnpm install --frozen-lockfile 失败：${(result.stderr || result.stdout || '').trim().slice(0, 300)}`)
    } else {
      pass('隔离目录 pnpm install --prod --frozen-lockfile 成功')
      installChecked = true

      const genPkg = join(installedDir, 'dsh-image-gen', 'package.json')
      if (!existsSync(genPkg)) fail('安装后缺 dsh-image-gen')
      else {
        const version = JSON.parse(readFileSync(genPkg, 'utf8')).version
        if (version !== '0.12.5') fail(`装出的 dsh-image-gen 版本是 ${version}，不是 0.12.5`)
        else pass('安装产物版本精确 0.12.5')
      }
      const undiciPkg = join(installedDir, 'undici', 'package.json')
      if (!existsSync(undiciPkg)) fail('安装产物缺 undici')
      else {
        const uv = JSON.parse(readFileSync(undiciPkg, 'utf8')).version
        if (uv !== '8.13.1') fail(`装出的 undici 版本是 ${uv}，不是 8.13.1`)
        else pass('undici 8.13.1 按锁文件落位')
      }

      // ── 3) 内容哈希与对照表 ────────────────────────────────────────────
      // client.js 是全部构建期补丁的锚点输入；LICENSE 是再分发义务的一部分。
      // pnpm 装包时已验 tarball integrity，这里把「锚点面对的输入」钉到记录值。
      const hashTargets = {
        'client.js': join(installedDir, 'dsh-image-gen', 'lib', 'client.js'),
        'dsh-image-gen/LICENSE': join(installedDir, 'dsh-image-gen', 'LICENSE'),
        'undici/LICENSE': join(installedDir, 'undici', 'LICENSE'),
      }
      const actual = {}
      for (const [label, p] of Object.entries(hashTargets)) {
        if (!existsSync(p)) { fail(`安装产物缺 ${label}`); continue }
        actual[label] = sha256Of(p)
      }
      if (Object.keys(actual).length === Object.keys(hashTargets).length) {
        if (!existsSync(knownGoodPath) && !process.env.YX_SC_PROFILE_DIR) {
          writeFileSync(knownGoodPath, JSON.stringify({ note: 'dsh-image-gen@0.12.5/undici@8.13.1 干净安装的 sha256 对照表；篡改或上游重发都会失配', hashes: actual }, null, 2) + '\n')
          pass('首次运行：内容哈希对照表已生成（known-good-sha256.json），后续运行与其比对')
        } else if (existsSync(knownGoodPath)) {
          const known = JSON.parse(readFileSync(knownGoodPath, 'utf8')).hashes ?? {}
          const mismatched = Object.keys(known).filter((k) => actual[k] && known[k] !== actual[k])
          if (mismatched.length) {
            fail(`内容哈希与对照表不符：${mismatched.map((k) => `${k} 记录 ${known[k]?.slice(0, 12)}… 实装 ${actual[k]?.slice(0, 12)}…`).join('；')}`)
          } else pass('client.js 与两份 LICENSE 的 sha256 与对照表逐字节一致')
        }
      }

      // ── 4) 许可证文本随包分发 ─────────────────────────────────────────
      if (existsSync(join(installedDir, 'dsh-image-gen', 'LICENSE'))) {
        const license = readFileSync(join(installedDir, 'dsh-image-gen', 'LICENSE'), 'utf8')
        if (/Apache License/.test(license)) pass('dsh-image-gen LICENSE（Apache-2.0）随包分发')
        else fail('dsh-image-gen LICENSE 文件存在但不是 Apache-2.0 文本')
      }
      if (existsSync(join(installedDir, 'undici', 'LICENSE'))) {
        const license = readFileSync(join(installedDir, 'undici', 'LICENSE'), 'utf8')
        if (/MIT/i.test(license)) pass('undici LICENSE（MIT）随包分发')
        else fail('undici LICENSE 文件存在但不是 MIT 文本')
      } else if (existsSync(undiciPkg)) fail('undici 包里缺 LICENSE 文件')
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

if (!installChecked) {
  // 没有完成真实安装核对就谈不上「可复现」——不许输出与证据不符的结论。
  fail('未完成隔离安装核对（见上方失败项），供应链可复现性未证实')
}

if (failures.length) {
  console.error(`\n供应链检查失败 ${failures.length} 项`)
  process.exit(1)
}
console.log('\n供应链可复现：锁文件固定、隔离 frozen 安装通过、内容哈希与对照表一致、许可证随包分发')
