import {constants} from 'node:fs';
import {lstat,mkdir,mkdtemp,open,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {HttpError} from '../../errors.ts';
import {hash} from '../../planning/handbook-store.ts';
import {a5Limits,type A5RenderOutput} from './render-runtime.ts';

export type A5Format='pdf'|'docx';
export interface A5Snapshot {
  tenant:string; instance:string; project:string;
  sourceRevision:number; draftRevision:number;
  draftSHA256:string; stations:string[]; assets:Record<string,string>;
}
const hex=/^[a-f0-9]{64}$/;
const obj=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const invalid=()=>new HttpError(502,'student_a5_output_invalid','出件校验未通过，未发布文件');
const missing=()=>new HttpError(404,'student_a5_file_missing','未找到当前版本的手册，请重新导出');
const unavailable=()=>new HttpError(503,'student_a5_file_store','手册文件暂时无法保存');
const manifestName='manifest.json';
const file=(format:A5Format)=>'handbook.'+format;
const namespace=(s:A5Snapshot)=>hash(JSON.stringify(['student-a5-v1',s.tenant,s.instance,s.project]));
const token=(s:A5Snapshot,manifest:Buffer)=>hash(namespace(s)+':'+hash(manifest));
function checkedBody(data:Buffer,format:A5Format,digest:string) {
  if(!data.length || data.length>a5Limits[format] || hash(data)!==digest ||
     !data.subarray(0,5).toString('latin1').startsWith(format==='pdf'?'%PDF-':'PK\x03\x04'))throw invalid();
  return data;
}
function inspect(raw:Buffer,s:A5Snapshot) {
  if(!raw.length||raw.length>a5Limits.manifest)throw invalid();
  let m:unknown;
  try{m=JSON.parse(raw.toString('utf8'));}catch{throw invalid();}
  if(!obj(m)||m.schemaVersion!==1||!(m.mode==='proof'||m.mode==='final')||
     m.paper!=='A5'||m.widthMm!==148||m.heightMm!==210||m.pageCount!==20||
     m.sourceRevision!==s.sourceRevision||m.draftRevision!==s.draftRevision||m.draftSHA256!==s.draftSHA256||
     !obj(m.files)||Object.keys(m.files).length!==2||!obj(m.assets)||Object.keys(m.assets).length!==Object.keys(s.assets).length||
     !Array.isArray(m.pages)||m.pages.length!==20)throw invalid();
  const assets=m.assets;
  for(const [slot,h] of Object.entries(s.assets))if(assets[slot]!==h)throw invalid();
  const keys=['cover','guide','checklist','safety','schedule',...s.stations.flatMap(id=>['task:'+id,'record:'+id]),
    'group','assessment','reflection','extension','back'];
  for(const [i,page] of m.pages.entries()){
    const key=keys[i]!;
    const slot=key==='cover'?'cover':key.startsWith('task:')?key.slice(5):null;
    if(!obj(page)||page.page!==i+1||page.key!==key||
       page.asset!==(slot && Object.hasOwn(s.assets,slot)?slot:undefined))throw invalid();
  }
  const pdf=m.files[file('pdf')],docx=m.files[file('docx')];
  if(typeof pdf!=='string'||typeof docx!=='string'||!hex.test(pdf)||!hex.test(docx))throw invalid();
  return {mode:m.mode,pdf,docx};
}
async function privateDir(path:string,create=false) {
  if(create)await mkdir(path,{recursive:true,mode:0o700});
  const st=await lstat(path);
  if(!st.isDirectory()||(st.mode&0o077)!==0||st.uid!==process.getuid?.())throw missing();
}
async function read(path:string,max:number) {
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const st=await fd.stat();
    if(!st.isFile()||!st.size||st.size>max||st.nlink!==1||st.uid!==process.getuid?.()||(st.mode&0o077)!==0)throw missing();
    return await fd.readFile();
  } finally {await fd.close();}
}
/** Content-addressed private pair. Stage the bytes first; authorize again
 * immediately before the atomic directory rename. Never expose worker paths. */
export async function saveA5Pair(root:string,s:A5Snapshot,pair:A5RenderOutput,proof:boolean,recheck:()=>Promise<void>) {
  const meta=inspect(pair.manifest,s);
  if(meta.mode!==(proof?'proof':'final'))throw invalid();
  checkedBody(pair.pdf,'pdf',meta.pdf);
  checkedBody(pair.docx,'docx',meta.docx);
  const id=token(s,pair.manifest);
  const scope=join(root,namespace(s));
  let tmp:string|undefined;
  try{
    await privateDir(root,true);
    await privateDir(scope,true);
    tmp=await mkdtemp(join(scope,'.partial-'));
    for(const [name,data] of [[manifestName,pair.manifest],[file('pdf'),pair.pdf],[file('docx'),pair.docx]] as const)
      await writeFile(join(tmp,name),data,{flag:'wx',mode:0o600});
    await recheck();
    try{await rename(tmp,join(scope,id));tmp=undefined;}
    catch(err){
      if(!['EEXIST','ENOTEMPTY'].includes((err as NodeJS.ErrnoException).code??''))throw err;
      for(const fmt of ['pdf','docx'] as const)await readA5File(root,s,id,meta[fmt],fmt);
    }
  }catch(err){if(err instanceof HttpError)throw err;throw unavailable();}
  finally{if(tmp)await rm(tmp,{force:true,recursive:true});}
  const base='/study/api/projects/'+encodeURIComponent(s.project)+'/planning/student-a5/files/'+id+'/';
  return {mode:meta.mode,pdfUrl:base+meta.pdf+'.pdf',docxUrl:base+meta.docx+'.docx'};
}
export async function readA5File(root:string,s:A5Snapshot,id:string,digest:string,format:A5Format) {
  if(!hex.test(id)||!hex.test(digest))throw missing();
  try{
    const scope=join(root,namespace(s));
    const dir=join(scope,id);
    for(const path of [root,scope,dir])await privateDir(path);
    const raw=await read(join(dir,manifestName),a5Limits.manifest);
    if(token(s,raw)!==id)throw missing();
    const meta=inspect(raw,s);
    if(digest!==meta[format])throw missing();
    const bytes=checkedBody(await read(join(dir,file(format)),a5Limits[format]),format,digest);
    return {mode:meta.mode,bytes};
  }catch{throw missing();}
}
/** Resolve the trusted mode first so downloads recheck the exact art policy. */
export async function isA5Proof(root:string,s:Pick<A5Snapshot,'tenant'|'instance'|'project'>,id:string) {
  if(!hex.test(id))throw missing();
  const scope=join(root,namespace(s as A5Snapshot));
  const dir=join(scope,id);
  try{
    for(const path of [root,scope,dir])await privateDir(path);
    const raw=await read(join(dir,manifestName),a5Limits.manifest);
    if(token(s as A5Snapshot,raw)!==id)throw missing();
    const {mode}=JSON.parse(raw.toString('utf8'));
    if(mode!=='proof'&&mode!=='final')throw missing();
    return mode==='proof';
  }catch{throw missing();}
}
