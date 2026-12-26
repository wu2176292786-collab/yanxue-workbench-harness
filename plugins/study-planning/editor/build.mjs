import {readFileSync,writeFileSync} from 'node:fs'
import {gzipSync} from 'node:zlib'
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8')
const b64=f=>readFileSync(new URL('assets/'+f,import.meta.url)).toString('base64')
let style=['paper.css','edit.css','flow.css'].map(read).join('\n')
for(const [k,name] of ['nav','nav','StudyKai','StudyDisplay'].entries()){
 style+='@font-face{font-family:'+name+';font-weight:'+(k===1?700:400)+';font-display:swap;src:url(data:font/woff2;base64,'+b64(['nav0','nav1','kai','display'][k]+'.woff2')+') format("woff2")}'
}
style+=':root{--scene:url(data:image/jpeg;base64,'+b64('scene.jpg')+')}'
const js=read('assets/ocr.js')+'\n;const pack='+JSON.stringify({cover:'data:image/png;base64,'+b64('cover'),worker:b64('worker'),core:b64('core'),chi:b64('chi')})+';\n'+read('edit.js').replace('/*FLOW*/',()=>read('flow.js'))
const html=read('edit.html').replace('/*css*/',()=>style).replace('/*js*/',()=>js.replace(/<\/script/gi,'<\\/script'))+'<template>'+read('assets/LICENSE.txt').replaceAll('<','&lt;')+'</template>'
writeFileSync('lib/book.html.gz',gzipSync(html))
