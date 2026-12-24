import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {reviewScope} from './review-scope.mjs'

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'study-review-'))
  t.after(() => rmSync(cwd, {recursive: true, force: true}))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', ...args], {cwd, encoding: 'utf8'}).trim()
  const put = name => writeFileSync(join(cwd, name), name)
  git('init', '-q')
  put('base')
  writeFileSync(join(cwd, '.gitignore'), '*.cache\n')
  git('add', 'base', '.gitignore')
  git('commit', '-qm', 'base')
  return {cwd, git, put}
}

test('审查覆盖已提交、已暂存、工作区和中文新文件，排除忽略项且不改暂存区', t => {
  const {cwd, git, put} = repository(t)
  put('committed')
  git('add', 'committed')
  git('commit', '-qm', 'update')
  put('staged')
  git('add', 'staged')
  writeFileSync(join(cwd, 'base'), 'modified')
  put('未跟踪 文件')
  put('private.cache')
  const before = git('status', '--porcelain')
  const scope = reviewScope(cwd, 'HEAD~1')
  assert.deepEqual(scope.files.sort(), ['base', 'committed', 'staged', '未跟踪 文件'])
  assert.deepEqual(scope.untracked, ['未跟踪 文件'])
  assert.equal(git('status', '--porcelain'), before)
})

test('无效比较基准不能被误报为零改动', t => {
  const {cwd} = repository(t)
  assert.throws(() => reviewScope(cwd, 'missing-ref'), /missing-ref/)
})
