import { read, save, request, pathFor, parse, fingerprint, out } from './runner.mjs'
import { reviewPath, judgeInputs, reviewBody, verdict } from './judge.mjs'
import { score } from './score.mjs'
import { extra } from './extended.mjs'
import { setTimeout as sleep } from 'node:timers/promises'
import { openSync, closeSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const judge = process.argv[2]
if (!['flash', 'glm', 'flint'].includes(judge)) throw Error('请指定 flash、glm 或 flint')
if (judge === 'flash' && process.env.YX_APPROVE_FLASH_JUDGE !== 'yes') throw Error('需要独立的新增盲评授权')
const fileFor = (t) => reviewPath('scale', judge, t.id, 2)
const lock = join(out, judge + '.running')
const fd = openSync(lock, 'wx')
try {
  let count = extra.reduce((sum, t) => sum + (read(fileFor(t))?.attempt || 0), 0)
  for (const t of extra) {
    const pair = ['base', 'expert'].map((arm) => read(pathFor('scale', t.id, arm, 2))?.raw)
    if (!pair.every((raw) => score(t, raw).state === 'ok')) continue
    const file = fileFor(t)
    const old = read(file)
    if (old?.raw && old.pairHash !== fingerprint(pair)) throw Error('答卷不匹配')
    if (old?.raw || (judge === 'flash' && old)) continue
    if (count >= 63) break
    const { first, messages } = judgeInputs(t, ...pair.map(parse), '2', 'scale')
    const body = reviewBody(judge, messages)
    if (judge === 'flint') body.max_tokens = 3600
    count++
    const r = await request(judge, body, file, true)
    const result = verdict(r, first)
    save(file, { ...r, first, pairHash: fingerprint(pair), result })
    console.log(judge, t.id, r.error ?? (result ? 'OK' : 'format'))
    if (!result) {
      process.exitCode = 2
      break
    }
    await sleep(Math.max(0, 2500 - r.ms))
  }
} finally {
  closeSync(fd)
  unlinkSync(lock)
}
