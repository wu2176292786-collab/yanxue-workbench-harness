import { standardBanner } from './bannerSpec.ts';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { HttpError } from '../../errors.ts';

const run = promisify(execFile);

// 只检查自有队列私有目录的文件。核对工人写完的同一份字节，不接受外部 PDF。
export async function verifiedBanner({file,digest}:{file:string;digest:unknown},spec=standardBanner) {
  const {mmW,mmH,width,height} = spec;
  const options = {timeout:5000,maxBuffer:32768,env:{PATH:process.env.PATH,LC_ALL:'C'}};
  try {
    const bytes = await readFile(file);
    if (createHash('sha256').update(bytes).digest('hex')!==digest) throw Error();
    const {stdout:boxes} = await run('pdfinfo',['-box',file],options);
    if (!/^Pages:\s+1$/m.test(boxes) || !/^Page rot:\s+0$/m.test(boxes)) throw Error();
    // Poppler 以 0.01 pt 输出坐标。1∶10 换算到成品，允许单边最多 0.02 mm 舍入差。
    for (const name of ['MediaBox','CropBox','BleedBox','TrimBox']) {
      const coords = boxes.split('\n').find(line=>line.startsWith(name+':'))?.trim().split(/\s+/).slice(1).map(Number);
      const expected = name==='TrimBox' ? [3,3,mmW+3,mmH+3] : [0,0,mmW+6,mmH+6];
      if (coords?.length!==4 || !coords.every((n,i)=>Math.abs(n*25.4*10/72-expected[i]!)<.02)) throw Error();
    }
    const {stdout:images} = await run('pdfimages',['-list',file],options);
    const rows = images.trim().split('\n').slice(2);
    const raster = rows[0]?.trim().split(/\s+/).join(' ');
    if (rows.length!==1 || !raster || !raster.startsWith('1 0 image '+width+' '+height+' ') ||
        !/^1 0 image \d+ \d+ rgb 3 8 jpeg no \d+ \d+ 750 750 /.test(raster)) throw Error();
    return bytes;
  } catch {
    throw new HttpError(503,'press_invalid','条幅 PDF 未通过文件或规格检查，已暂停下载。请使用原制版或审稿 PNG');
  }
}
