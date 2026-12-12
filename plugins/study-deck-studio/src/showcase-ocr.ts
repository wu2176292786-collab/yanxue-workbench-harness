import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { compareShowcaseAmounts, type ObservedAmount } from './showcase-review.ts'

const run = promisify(execFile)
type Line = { text: string; confidence: number }

/** Restrict to exact, single-line labeled amounts. Do not guess OCR cell pairing. */
export function amountsFromOcr(lines: ReadonlyArray<Line>): ObservedAmount[] {
  return lines.flatMap(line=>{
    const normalized=line.text.normalize('NFKC').trim()
    const match=/^([^:\n]{1,70})\s*:\s*((?:¥\s*)?-?\d[\d,]*(?:\.\d{1,2})?\s*(?:元)?)$/.exec(normalized)
    if(!match||!/[¥元]/.test(match[2]))return []
    return [{label:match[1].trim(),amount:match[2],confidence:line.confidence}]
  })
}
/** Explicit local executable owned by the operator; no shell or vendor service. */
export function createLocalShowcaseOcr(executable: string) {
  if(!isAbsolute(executable))throw Error('请选择可信的本地 OCR 程序绝对路径。')
  return async (png:Uint8Array, expected:readonly string[])=>{
    const d=await mkdtemp(join(tmpdir(),'yx-ppt-ocr-'))
    try{
      const source=join(d,'candidate.png')
      await writeFile(source,png,{mode:0o600})
      const {stdout}=await run(executable,[source],{timeout:20_000,maxBuffer:256_000,cwd:d,
        env:{PATH:'/usr/bin:/bin',HOME:d,TMPDIR:d,LANG:'en_US.UTF-8'}})
      const output:unknown=JSON.parse(stdout)
      if(!Array.isArray(output)||output.length>400||output.some(row=>!row||typeof row.text!=='string'||row.text.length>300||
        typeof row.confidence!=='number'||!Number.isFinite(row.confidence)||row.confidence<0||row.confidence>1)) {
        throw Error('本地文字识别返回结果无效。')
      }
      return compareShowcaseAmounts(expected,amountsFromOcr(output as Line[]))
    }finally{await rm(d,{recursive:true,force:true})}
  }
}
