/**
 * 超宽物料的成品裁切（条幅 50:7、手环 10:1）。
 *
 * 位图生图模型单次出不来这些比例（上游压回约 2.4–2.9:1，能力表实测）。
 * 提示词已要求内容集中在中央横向带；这里的确定性裁切把底图裁成印刷比例，
 * 是产品侧唯一诚实的交付方式——不假装模型支持，也不把「该裁切」推给用户手工。
 *
 * 裁切由 scripts/crop-to-ratio.py 完成（镜像的 office-venv 里有 Pillow，
 * 与 study-manual 的 DOCX 链同一个 venv；本地开发需要 python3 + Pillow）。
 * 本文件只做参数校验、调用与结果读取，无宿主依赖，可独立单测。
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))

export interface CropResult {
  outputPath: string
  width: number
  height: number
  /** 裁切窗口上边缘在原图中的 y 坐标。 */
  top: number
}

/** 原图已经达到或超过目标比例（无需裁切）时抛出 code=already_wide。 */
export async function cropToRatio(inputPath: string, outputPath: string, targetRatio: number): Promise<CropResult> {
  if (!Number.isFinite(targetRatio) || targetRatio <= 1) {
    throw new Error(`目标宽高比必须大于 1（横幅裁切），收到 ${targetRatio}`)
  }
  if (!existsSync(inputPath)) throw new Error(`找不到要裁切的图：${inputPath}`)
  const script = join(here, '..', 'scripts', 'crop-to-ratio.py')
  // 镜像里 Pillow 在 office-venv，入口脚本以 YX_MANUAL_PYTHON 暴露（与 study-manual
  // 的 DOCX 链同一个 venv）；兼容 DSH_OFFICE_PYTHON，最后退回 PATH 里的 python3。
  const python = process.env.DSH_OFFICE_PYTHON?.trim()
    || process.env.YX_MANUAL_PYTHON?.trim()
    || (existsSync('/opt/harness/.tools/office-venv/bin/python') ? '/opt/harness/.tools/office-venv/bin/python' : 'python3')
  let stdout: string
  try {
    const result = await execFileAsync(python, [script, inputPath, outputPath, String(targetRatio)], { timeout: 30_000 })
    stdout = result.stdout
  } catch (error) {
    const err = error as { code?: number | string; stderr?: string; message?: string }
    if (err.code === 2 || /无需裁切/.test(err.stderr ?? '')) {
      const e = new Error(`原图比例已经达到或超过目标 ${targetRatio}，无需裁切，直接用原图即可。`)
      ;(e as Error & { code: string }).code = 'already_wide'
      throw e
    }
    throw new Error(`裁切失败：${(err.stderr ?? err.message ?? String(error)).trim().slice(0, 300)}`)
  }
  const match = /cropped (\d+)x(\d+) -> (\d+)x(\d+) \(target [\d.]+, content center [\d.]+, top (\d+)\)/.exec(stdout)
  if (!match || !existsSync(outputPath)) throw new Error('裁切没有产出文件')
  return { outputPath, width: Number(match[3]), height: Number(match[4]), top: Number(match[5]) }
}
