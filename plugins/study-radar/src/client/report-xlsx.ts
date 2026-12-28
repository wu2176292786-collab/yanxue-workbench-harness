// 只在浏览器内导出。用户可见的文本一律写成 inlineStr，公式仅由看板模板定义。
import { safeUrl } from './skill-data.ts'
type Styled={value:string|number; style?:number; link?:string; discovery?:boolean; formula?:string}
export type Cell=string|number|null|Styled
export type Sheet={name:string; widths:number[]; rows:Cell[][]; merges?:string[]; freeze?:number; filter?:boolean; heights?:number[]}
const escape=(s:string)=>s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
const header='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.'
const column=(n:number)=>String.fromCharCode(65+n)
const relationship=(items:string[][])=>header+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+items.map(([type,path],i)=>'<Relationship Id="rId'+(i+1)+'" Type="'+rel+'/'+type+'" Target="'+escape(path)+'"'+(type==='hyperlink'?' TargetMode="External"':'')+'/>').join('')+'</Relationships>'
const formats=[[0,0],[1,2],[0,3],[2,0],[3,2],[4,4],[5,4],[0,0,164],[0,0,165],[0,0,166],[4,3,166],[4,3,10],[0,0,10],[4,3]]
function styles(){
  return header+'<styleSheet xmlns="'+ns+'"><numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm"/><numFmt numFmtId="166" formatCode="#,##0.00####"/></numFmts>'+
    '<fonts count="6">'+['243854','FFFFFF','1265B0','FFFFFF','134D61','106953'].map((v,i)=>'<font>'+(i===2?'<u/>':i?'<b/>':'')+'<sz val="'+(i===3?17:i===5?15:11)+'"/><color rgb="FF'+v+'"/><name val="Microsoft YaHei"/></font>').join('')+'</fonts>'+
    '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'+['163E53','F1F6FA','E2F3F1'].map(s=>'<fill><patternFill patternType="solid"><fgColor rgb="FF'+s+'"/><bgColor indexed="64"/></patternFill></fill>').join('')+'</fills>'+
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="'+formats.length+'">'+formats.map(([font,fill,num],i)=>'<xf xfId="0" numFmtId="'+(num||0)+'" fontId="'+font+'" fillId="'+fill+'" borderId="0" applyAlignment="1" applyNumberFormat="1" applyFill="1" applyFont="1"><alignment vertical="center" horizontal="'+([1,3,6,7,8].includes(i)?'center':num?'right':'left')+'" wrapText="1" indent="'+([1,3,6,7,8].includes(i)?0:1)+'"/></xf>').join('')+'</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
}
function worksheet(sheet:Sheet){
  const links:string[][]=[],refs:string[]=[]
  const {widths,rows,merges,freeze=0,filter}=sheet
  const xml=rows.map((cells,r)=>{
    const values=cells.map((cell,i)=>{
      const c:Styled=typeof cell==='object'&&cell?cell:{value:cell??''}
      const ref=column(i)+(r+1)
      const url=c.link&&safeUrl(c.link,c.discovery)
      if(url){links.push(['hyperlink',url]);refs.push(ref)}
      const value=typeof c.value==='number'&&Number.isFinite(c.value)
      return '<c r="'+ref+'" s="'+(c.style??(url?3:filter&&!r?1:r%2?0:2))+'" t="'+(value?'n':'inlineStr')+'">'+(c.formula?'<f>'+escape(c.formula)+'</f>':'')+(value?'<v>'+c.value+'</v>':'<is><t xml:space="preserve">'+escape(String(c.value).slice(0,32767))+'</t></is>')+'</c>'
    }).join('')
    return '<row r="'+(r+1)+'" ht="'+(sheet.heights?.[r]??(filter?(r===0?32:54):29))+'" customHeight="1">'+values+'</row>'
  }).join('')
  const dimension='A1:'+column(widths.length-1)+Math.max(rows.length,1)
  const pane=freeze?'<pane '+(filter?'xSplit="2" ':'')+'ySplit="'+freeze+'" topLeftCell="'+(filter?'C':'A')+(freeze+1)+'" activePane="'+(filter?'bottomRight':'bottomLeft')+'" state="frozen"/>':''
  const content=header+'<worksheet xmlns="'+ns+'" xmlns:r="'+rel+'"><dimension ref="'+dimension+'"/><sheetViews><sheetView showGridLines="0" zoomScale="85" workbookViewId="0">'+pane+'</sheetView></sheetViews><cols>'+widths.map((n,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+n+'" customWidth="1"/>').join('')+'</cols><sheetData>'+xml+'</sheetData>'+
    (filter?'<autoFilter ref="'+dimension+'"/>':'')+(merges?.length?'<mergeCells count="'+merges.length+'">'+merges.map(m=>'<mergeCell ref="'+m+'"/>').join('')+'</mergeCells>':'')+
    (refs.length?'<hyperlinks>'+refs.map((s,i)=>'<hyperlink ref="'+s+'" r:id="rId'+(i+1)+'"/>').join('')+'</hyperlinks>':'')+
    '<pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/><pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>'
  return {content,links}
}
function zip(files:Record<string,string>){
  const enc=new TextEncoder(),parts:BlobPart[]=[],dir:Uint8Array<ArrayBuffer>[]=[]
  const crcTable=Array.from({length:256},(_,i)=>{for(let j=0;j<8;j++)i=i&1?0xedb88320^(i>>>1):i>>>1;return i})
  let offset=0,size=0
  for(const [name,xml] of Object.entries(files)){
    const path=enc.encode(name),body=enc.encode(xml)
    let crc=-1
    for(const x of body)crc=crcTable[(crc^x)&255]^(crc>>>8)
    const local=new Uint8Array(30+path.length),central=new Uint8Array(46+path.length)
    const h=new DataView(local.buffer),d=new DataView(central.buffer)
    h.setUint32(0,0x04034b50,true); h.setUint16(4,20,true);h.setUint16(12,33,true)
    h.setUint32(14,~crc,true); h.setUint32(18,body.length,true);h.setUint32(22,body.length,true);h.setUint16(26,path.length,true)
    local.set(path,30);central.set(local.subarray(4,30),6);central.set(path,46)
    d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);d.setUint32(42,offset,true)
    parts.push(local,body);dir.push(central)
    offset+=local.length+body.length;size+=central.length
  }
  const end=new Uint8Array(22),v=new DataView(end.buffer)
  v.setUint32(0,0x06054b50,true);v.setUint16(8,dir.length,true);v.setUint16(10,dir.length,true);v.setUint32(12,size,true);v.setUint32(16,offset,true)
  return new Blob([...parts,...dir,end],{type:mime+'sheet'})
}
export function workbook(sheets:Sheet[]){
  const files:Record<string,string>={}
  files['[Content_Types].xml']=header+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="'+mime+'sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="'+mime+'styles+xml"/>'+sheets.map((_,i)=>'<Override PartName="/xl/worksheets/sheet'+(i+1)+'.xml" ContentType="'+mime+'worksheet+xml"/>').join('')+'</Types>'
  files['_rels/.rels']=relationship([['officeDocument','xl/workbook.xml']])
  files['xl/workbook.xml']=header+'<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><sheets>'+sheets.map((s,i)=>'<sheet name="'+escape(s.name)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join('')+'</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>'
  files['xl/_rels/workbook.xml.rels']=relationship([...sheets.map((_,i)=>['worksheet','worksheets/sheet'+(i+1)+'.xml']),['styles','styles.xml']])
  files['xl/styles.xml']=styles()
  sheets.forEach((s,i)=>{
    const {content,links}=worksheet(s)
    files['xl/worksheets/sheet'+(i+1)+'.xml']=content
    if(links.length)files['xl/worksheets/_rels/sheet'+(i+1)+'.xml.rels']=relationship(links)
  })
  return zip(files)
}
