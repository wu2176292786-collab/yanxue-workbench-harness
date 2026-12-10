import { readFileSync, writeFileSync } from 'node:fs'
import { toolErrorLabel } from '../../../plugins/study-execution-canvas/src/shared/tool-error.ts'

const path = process.argv[2]
const source = readFileSync(path, 'utf8')
const anchor = 'function resultText(node,formatImage){'
const replacement = anchor + `
  const code = node.error?.code ?? (node.isError && node.content.length === 1 ? node.content[0]?.text?.trim() : null);
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code)) return (${toolErrorLabel.toString()})(code);
`
if (!source.includes(replacement)) {
  if (source.split(anchor).length !== 2) throw new Error('Expected one Harness tool output renderer')
  writeFileSync(path, source.replace(anchor, () => replacement))
}
