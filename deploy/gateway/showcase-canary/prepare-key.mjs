// Runs on the isolated Docker network. Only a freshly generated model-limited key
// goes to a private file. Never fall back to using the master key as a worker.
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
const origin='http://showcase-litellm:4000'
const master=(await readFile('/pilot-secret/master','utf8')).trim()
if(!/^sk-[\da-f]{64}$/.test(master))throw Error('invalid disposable management credential')
let ready=false, last="not contacted"
for(let i=0;i<95;i++){
 try {
  const r=await fetch(origin+'/health/liveliness',{headers:{authorization:'Bearer '+master},redirect:'error',signal:AbortSignal.timeout(3000)})
  last='HTTP '+r.status
  if(r.ok){ready=true;break}
 } catch(error) { last=String(error.cause?.code || error.name || "connection failed") }
 await delay(1000)
}
if(!ready)throw Error('isolated LiteLLM not ready: '+last)
const reply=await fetch(origin+'/key/generate',{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
 headers:{authorization:'Bearer '+master,'content-type':'application/json'},
 body:JSON.stringify({models:['gpt-image-2.6-sunburst'],duration:'15m',key_alias:'synthetic-ppt-one-page-canary'})})
if(!reply.ok)throw Error('could not mint scoped virtual key: '+reply.status)
const {key}=await reply.json()
if(typeof key!=='string'||key===master||!/^sk-[A-Za-z0-9_-]{16,512}$/.test(key))throw Error('invalid scoped virtual key')
await writeFile('/pilot-secret/worker-key',key,{mode:0o600,flag:'wx'})
console.log('isolated model-limited key minted')
