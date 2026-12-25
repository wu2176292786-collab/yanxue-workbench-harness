import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'

// No provider credentials. Optional real host binary is pointed at the loopback relay only.
export async function localImageHost(origin,key) {
  const base=new URL(origin)
  if(base.protocol!=='http:'||base.hostname!=='127.0.0.1')throw Error('Only loopback')
  const tools=new Map(), images=new Map()
  const saveImage=async({data,mediaType})=>{
    const attachmentId=randomUUID()
    images.set(attachmentId,{data,mediaType})
    return {attachmentId,name:'background.png',mediaType}
  }
  const readImage=async ref=>images.get(ref.attachmentId)
  if(process.env.DESK_IMAGE_HOST){
    const {apply}=await import(pathToFileURL(process.env.DESK_IMAGE_HOST).href)
    apply({tools:{register(d){tools.set(d.name,d)}},logger:{info(){},warn(){}},credentials:{resolve:async()=>({value:key})},
      inject(){},on(){},effect(){},attachments:{imageLimits:{maxImageBytes:16*1024*1024,mediaTypes:['image/png','image/jpeg']},
        saveImage,readImage,readImageRequest:readImage}},
      {provider:'openai-compat',openaiCompatBaseURL:origin,openaiCompatModel:'gpt-image-2.6-flare',
        openaiCompatEditModel:'gpt-image-2.6-sunburst',openaiCompatModels:['gpt-image-2.6-flare','gpt-image-2.6-sunburst'],saveToWorkspace:true})
  }else{
    for(const name of ['edit_image','generate_image'])tools.set(name,{async execute({source_path,model,prompt,size},{signal}){
      const headers={authorization:'Bearer '+key}
      let body
      if(source_path){
        body=new FormData()
        body.set('image',new Blob([await readFile(source_path)],{type:'image/png'}),'background.png')
        for(const [k,v] of Object.entries({model,prompt,size}))body.set(k,v)
      }else{headers['content-type']='application/json';body=JSON.stringify({model,prompt,size})}
      const res=await fetch(origin+'/images/'+(source_path?'edits':'generations'),{signal,method:'POST',body,headers})
      if(!res.ok)throw Error('fixture failure')
      const image=(await res.json()).data[0]
      return {model,attachment:await saveImage({data:Buffer.from(image.b64_json,'base64'),mediaType:'image/png'})}
    }})
  }
  return {tools,attachment:async ref=>(await readImage(ref)).data}
}
