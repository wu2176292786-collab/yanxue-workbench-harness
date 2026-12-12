import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { promisify } from 'node:util'
import JSZip from 'jszip'
import { getOrderedSlideParts } from './kernel/pptxSlideOrder.ts'

const run=promisify(execFile)
const withTemp=async <T>(cb:(dir:string)=>Promise<T>):Promise<T>=>{
  const dir=await mkdtemp(join(tmpdir(),'yx-showcase-office-'))
  try{return await cb(dir)}finally{await rm(dir,{recursive:true,force:true})}
}

/** Uses the same preinstalled host Office engine as the native preview. No network client. */
export function createShowcaseOfficeRenderer(runtime: string) {
  const cli=createRequire(join(runtime,'package.json')).resolve('@deepseek-ai/libreoffice-kit/cli')
  const convert=async (original:Uint8Array)=>withTemp(async dir=>{
    // Fail closed on remote objects or macros before invoking Office. A production worker
    // also needs filesystem/process limits and egress restriction; ZIP scanning is not a sandbox.
    const zip=await JSZip.loadAsync(original)
    for(const [path,part] of Object.entries(zip.files)) {
      if (part.dir) continue
      if (/vbaProject|\/embeddings\//i.test(path)) throw Error('放映版不处理宏和外部嵌入对象。')
      if (path.endsWith('.rels') && /\bTargetMode\s*=\s*["']External["']/i.test(await part.async('string'))) {
        throw Error('放映版试点不渲染含外部关系的文件。')
      }
    }
    const order=await getOrderedSlideParts(zip)
    const source=join(dir,'source.pptx'), pdf=join(dir,'pages.pdf')
    await writeFile(source,original,{mode:0o600})
    const {stdout}=await run(process.execPath,[cli,'convert','--input',source,'--output',pdf],{cwd:dir,timeout:65_000,maxBuffer:256000})
    const count=JSON.parse(stdout).pageCount
    if (!Number.isInteger(count) || count !== order.length) throw Error('实际渲染页数与源稿不一致。')
    const bytes=await readFile(pdf)
    if (bytes.length>25*1024*1024) throw Error('PDF 超出试点大小限制。')
    return {bytes,count}
  })
  let cached: { key:string; pdf:ReturnType<typeof convert> }|undefined
  return async (original:Uint8Array,page:number)=>{
    const key=createHash('sha256').update(original).digest('hex')
    if (cached?.key!==key) {
      cached={key,pdf:convert(original).catch(error=>{if(cached?.key===key)cached=undefined;throw error})}
    }
    const {bytes,count}=await cached.pdf
    if (!Number.isInteger(page)||page<1||page>count) throw Error('页码超出渲染范围。')
    return withTemp(async dir=>{
      const pdf=join(dir,'pages.pdf'), raster=join(dir,'raster')
      await writeFile(pdf,bytes,{mode:0o600})
      const {stdout}=await run(process.execPath,[cli,'render','--input',pdf,'--output-dir',raster,'--pages',String(page),'--dpi','108'],
        {cwd:dir,timeout:25_000,maxBuffer:256000})
      const report=JSON.parse(stdout) as {images?:{path:string}[]}
      if (report.images?.length!==1) throw Error('没有生成唯一页图。')
      const path=await realpath(report.images[0].path)
      if (!path.startsWith((await realpath(raster))+sep)) throw Error('页图超出临时目录。')
      return readFile(path)
    })
  }
}
