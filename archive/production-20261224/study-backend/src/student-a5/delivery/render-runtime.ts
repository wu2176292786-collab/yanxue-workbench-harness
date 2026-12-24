/** Only the vetted offline sidecar is a runtime. No shell, URL, container
 * control API, project mount or arbitrary path comes from the request. */
import {lstat} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {HttpError} from '../../errors.ts';

export interface A5RenderInput { draft:Buffer; assets:Record<string,Buffer>; proof:boolean }
export interface A5RenderOutput { manifest:Buffer; pdf:Buffer; docx:Buffer }
export interface StudentA5RenderRuntime {
  instance:string;
  directory:string;
  available():Promise<boolean>;
  render(input:A5RenderInput):Promise<A5RenderOutput>;
}

const dir='/run/student-a5';
const socket=dir+'/renderer.sock';
const ping=Buffer.from('A5R1P');
export const a5Limits={manifest:65536,pdf:32*1024*1024,docx:56*1024*1024};
const unavailable=()=>new HttpError(503,'student_a5_renderer','排版服务暂不可用，未生成手册');
const busy=()=>new HttpError(429,'student_a5_busy','正在排版，请稍后再试');
function frame(bytes:Buffer) {
  const size=Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  return [size,bytes];
}

async function exchange(input?:A5RenderInput) {
  const [parent,file]=await Promise.all([lstat(dir),lstat(socket)]);
  if(!parent.isDirectory()||!file.isSocket()||parent.uid!==65532||parent.gid!==65532||
     file.uid!==65532||file.gid!==65532||(parent.mode&0o027)!==0||(file.mode&0o777)!==0o660)throw unavailable();
  const parts:Buffer[]=input?[Buffer.from(input.proof?'A5R11':'A5R10'),...frame(input.draft)]:[ping];
  if(input) {
    parts.push(Buffer.from([Object.keys(input.assets).length]));
    for(const [slot,bytes] of Object.entries(input.assets))parts.push(...frame(Buffer.from(slot)),...frame(bytes));
  }
  return new Promise<Buffer>((resolve,reject)=>{
    const client=createConnection({path:socket});
    const chunks:Buffer[]=[];
    let size=0;
    const cap=input?17+a5Limits.manifest+a5Limits.pdf+a5Limits.docx:5;
    const timer=setTimeout(()=>client.destroy(unavailable()),input?60_000:1500);
    client.once('connect',()=>{
      for(const part of parts)client.write(part);
      client.end();
    });
    client.on('data',(chunk:Buffer)=>{
      size+=chunk.length;
      if(size>cap)client.destroy(unavailable());
      else chunks.push(chunk);
    });
    client.once('error',()=>reject(unavailable()));
    client.once('end',()=>resolve(Buffer.concat(chunks,size)));
    client.once('close',()=>{clearTimeout(timer);reject(unavailable());});
  });
}

/** Pure binary framing, independent of Python error text. */
export function decodeA5Pair(data:Buffer):A5RenderOutput {
  const status=data.subarray(0,5).toString('latin1');
  if(status==='A5R1B')throw busy();
  if(status==='A5R1L')throw new HttpError(422,'student_a5_layout','版面未通过检查，请核对每页内容和插画后再试');
  if(status!=='A5R1R'||data.length<17)throw unavailable();
  const m=data.readUInt32BE(5),p=data.readUInt32BE(9),d=data.readUInt32BE(13);
  if(!m||!p||!d||m>a5Limits.manifest||p>a5Limits.pdf||d>a5Limits.docx||17+m+p+d!==data.length)throw unavailable();
  return {manifest:data.subarray(17,17+m),pdf:data.subarray(17+m,17+m+p),docx:data.subarray(17+m+p)};
}

export function studentA5RenderRuntime(env:NodeJS.ProcessEnv=process.env):StudentA5RenderRuntime|null {
  const instance=env.YX_STUDENT_A5_PILOT_INSTANCE_ID?.trim();
  if(env.YX_STUDENT_A5_RENDER_SOCKET!==socket || !instance || !/^[A-Za-z0-9_-]{3,128}$/.test(instance)||
     !env.YX_STUDENT_A5_DRAFT_TENANT?.trim())return null;
  return {
    instance, directory:'/data/student-a5-exports',
    async available() {
      try{return (await exchange()).equals(ping);}
      catch{return false;}
    },
    async render(input) {
      try{return decodeA5Pair(await exchange(input));}
      catch(err){if(err instanceof HttpError)throw err;throw unavailable();}
    },
  };
}
