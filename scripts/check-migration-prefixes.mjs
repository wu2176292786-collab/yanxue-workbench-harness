#!/usr/bin/env node
/**
 * Spawner 迁移文件数字前缀唯一性检查。
 *
 * migrate.ts 按完整文件名记账并校验 SHA-256，因此已经上线的
 * `015_*.sql` / `016_*.sql` 成对文件不能改名或改内容。本检查只放行
 * 下面这份冻结名单里的精确文件名；名单只减不增。任何新的重复前缀，
 * 或 015/016 下多出来的文件，都必须失败。
 *
 *   node scripts/check-migration-prefixes.mjs
 *   node scripts/check-migration-prefixes.mjs --self-test
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const DEFAULT_DIR = join(root, 'services/spawner/migrations')

export class MigrationPrefixGuard {
  static PREFIX = /^(\d+)_/
  /**
   * 生产库 schema_migrations.version 存的是完整文件名，checksum 是文件
   * SHA-256。这四份文件已经成对执行，改名或改内容会让 migrate.ts 启动失败。
   * 冻结名单只含这些精确文件名，不允许再往 015/016 里加文件。
   */
  static FROZEN_DUPLICATES = new Set([
    '015_instance_config_revision.sql',
    '015_radar_enrichment.sql',
    '016_learning_account_tasks.sql',
    '016_route_groups.sql',
  ])

  static prefixOf(name) {
    const match = MigrationPrefixGuard.PREFIX.exec(name)
    return match ? match[1] : null
  }

  static listSql(dir) {
    return readdirSync(dir).filter(name => name.endsWith('.sql')).sort()
  }

  static duplicates(names) {
    const groups = new Map()
    for (const name of names) {
      const prefix = MigrationPrefixGuard.prefixOf(name)
      if (!prefix) continue
      const list = groups.get(prefix) ?? []
      list.push(name)
      groups.set(prefix, list)
    }
    return [...groups.entries()]
      .filter(([, files]) => files.length > 1)
      .map(([prefix, files]) => ({ prefix, files }))
  }

  static violations(dir) {
    const names = MigrationPrefixGuard.listSql(dir)
    const missing = names.filter(name => !MigrationPrefixGuard.prefixOf(name))
    const extras = MigrationPrefixGuard.duplicates(names).filter(group =>
      group.files.some(name => !MigrationPrefixGuard.FROZEN_DUPLICATES.has(name)),
    )
    return { names, missing, extras }
  }

  static assertUnique(dir) {
    const { missing, extras } = MigrationPrefixGuard.violations(dir)
    const problems = []
    if (missing.length) problems.push(`迁移文件缺少数字前缀：${missing.join('、')}`)
    for (const group of extras) {
      problems.push(`迁移前缀 ${group.prefix} 重复：${group.files.join('、')}`)
    }
    if (problems.length) {
      const error = new Error(problems.join('\n'))
      error.problems = problems
      throw error
    }
  }
}

function selfTest() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-migration-prefix-'))
  try {
    writeFileSync(join(dir, '001_init.sql'), '-- ok\n')
    for (const name of MigrationPrefixGuard.FROZEN_DUPLICATES) {
      writeFileSync(join(dir, name), '-- grandfathered\n')
    }
    MigrationPrefixGuard.assertUnique(dir)

    writeFileSync(join(dir, '015_unexpected.sql'), '-- extra legacy prefix\n')
    let extraLegacyFailed = false
    try {
      MigrationPrefixGuard.assertUnique(dir)
    } catch (error) {
      extraLegacyFailed = true
      if (!String(error.message).includes('迁移前缀 015 重复')) {
        throw new Error(`自检失败：额外 015 文件的报错不符合预期：${error.message}`)
      }
    }
    if (!extraLegacyFailed) throw new Error('自检失败：冻结名单之外的 015 文件没有被拒绝')
    rmSync(join(dir, '015_unexpected.sql'))

    writeFileSync(join(dir, '017_one.sql'), '-- first\n')
    writeFileSync(join(dir, '017_two.sql'), '-- duplicate\n')
    let failed = false
    try {
      MigrationPrefixGuard.assertUnique(dir)
    } catch (error) {
      failed = true
      if (!String(error.message).includes('迁移前缀 017 重复')) {
        throw new Error(`自检失败：重复前缀 017 的报错不符合预期：${error.message}`)
      }
    }
    if (!failed) throw new Error('自检失败：新的重复前缀 017 没有被拒绝')
    console.log('migration prefix self-test passed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const argv = process.argv.slice(2)
if (argv.includes('--self-test')) {
  selfTest()
} else {
  const dir = argv.find(arg => !arg.startsWith('--')) ?? DEFAULT_DIR
  try {
    MigrationPrefixGuard.assertUnique(dir)
    console.log(`migration prefixes unique in ${dir}`)
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
