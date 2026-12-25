import { verifiedBanner } from '../../study-mock/server/src/studio/desk/verifyBanner.ts'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const file = process.argv[2]
const bytes = readFileSync(file)
const sha = data => createHash('sha256').update(data).digest('hex')
const digest = sha(bytes)
const deny = (file,digest) => assert.rejects(verifiedBanner({file,digest}), e=>e.status===503 && e.code==='press_invalid')
if (process.argv.includes('--without-tools')) {
  for(const tool of ['pdfinfo','pdfimages']) assert.throws(()=>execFileSync(tool,['-v']), {code:'ENOENT'})
  await deny(file,digest)
  console.log('PASS missing tools block download')
} else {
  assert.deepEqual(await verifiedBanner({file,digest}),bytes)
  await deny(file,'0'.repeat(64))
  await deny(file.replace(/[^/]+$/,'missing-file.pdf'),digest)
  // Keep all byte offsets and recompute the digest for the geometry check.
  const raw=bytes.toString('latin1')
  for (const [name,pattern] of [['trim',/\/TrimBox\s*\[\s*[0-9.]+/],['pixels',/\/Width\s+23640\b/]]) {
    const match=pattern.exec(raw)
    assert.ok(match,name)
    const copy=Buffer.from(bytes)
    copy[match.index+match[0].search(/[\d.]/)]=57
    assert.notEqual(sha(copy),digest)
    const bad='/tmp/invalid-'+name+'.pdf'
    writeFileSync(bad,copy)
    await deny(bad,sha(copy))
  }
  console.log('PASS',process.platform,process.arch,process.version,digest,'valid PDF; rejected wrong digest, missing file, incorrect trim and pixels')
}
