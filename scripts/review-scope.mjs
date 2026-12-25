import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

// Include the working tree even when the branch and base still point to the same commit.
export function reviewScope(cwd, base = 'HEAD') {
  const git = (...args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const paths = (...args) => git(...args).split('\0').filter(Boolean)
  const commit = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}').trim()
  const diff = (...args) => paths('diff', '--name-only', '-z', '--no-renames', ...args, '--')
  const committed = diff(commit + '...HEAD')
  const staged = diff('--cached')
  const unstaged = diff()
  const untracked = paths('ls-files', '--others', '--exclude-standard', '-z')
  return {committed, staged, unstaged, untracked, files: [...new Set([...committed, ...staged, ...unstaged, ...untracked])]}
}

if (import.meta.main) {
  try {
    const scope = reviewScope(fileURLToPath(new URL('..', import.meta.url)), process.argv[2])
    for (const [key, label] of Object.entries({committed:'已提交', staged:'已暂存', unstaged:'未暂存', untracked:'未跟踪'})) {
      for (const file of scope[key]) console.log(label, JSON.stringify(file))
    }
    console.log('共', scope.files.length, '个变动路径，未跟踪', scope.untracked.length, '个')
    if (scope.untracked.length) {
      console.error('请核对未跟踪文件，按路径单独纳入任务或移出审查范围。')
      process.exitCode = 1
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
