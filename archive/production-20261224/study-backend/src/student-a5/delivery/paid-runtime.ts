import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync} from 'node:fs';
import {createStudentA5PaidGateway} from './paid-gateway-client.ts';
import type {IllustrationPlan} from './illustration-plan.ts';

const keyDirectory='/run/student-a5-keys';
const keyFile=keyDirectory+'/virtual_key';
const journalRoot='/data/student-a5-art';
const id=/^[a-z0-9_-]{3,128}$/i;
const hex=/^[a-f0-9]{64,128}$/;
const pending={state:'pending'} as const;
const validKey=/^sk-[A-Za-z0-9_-]{16,512}$/;

/** Dynamic key file is injected into the trusted data service, never a
 * browser or agent environment. Refuse links, loose permissions, and long data. */
function readPilotKey() {
  let fd:number|undefined;
  try {
    const parent=lstatSync(keyDirectory);
    if(!parent.isDirectory() || (parent.mode & 0o077)!==0)return null;
    fd=openSync(keyFile,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const stat=fstatSync(fd);
    if(!stat.isFile() || (stat.mode & 0o077)!==0 || stat.size>1024)return null;
    const key=readFileSync(fd,'utf8').trim();
    return validKey.test(key)?key:null;
  } catch {return null;}
  finally{if(fd!==undefined)closeSync(fd);}
}

/** Complete pilot configuration only. Callers must still supply the durable
 * job adapter and the authenticated workbench route before enabling a pilot. */
export function studentA5PaidRuntime(env:NodeJS.ProcessEnv=process.env,readKey=readPilotKey,io:typeof fetch=fetch) {
  const tenant=env.YX_STUDENT_A5_DRAFT_TENANT?.trim(), instance=env.YX_STUDENT_A5_PILOT_INSTANCE_ID?.trim();
  const browserProofKey=env.YX_STUDENT_A5_BROWSER_PROOF_KEY?.trim(), dispatchKey=env.YX_STUDENT_A5_DISPATCH_SECRET?.trim();
  const base=env.YX_STUDENT_A5_IMAGE_GATEWAY_URL?.trim();
  if(!tenant||!id.test(tenant)||!instance||!id.test(instance)||!browserProofKey||!hex.test(browserProofKey)||
     !dispatchKey||!hex.test(dispatchKey)||dispatchKey===browserProofKey||
     !base||!['http://gateway-front:4000/v1','http://172.32.40.10:4000/v1'].includes(base)||
     env.YX_STUDENT_A5_VIRTUAL_KEY_FILE!==keyFile||env.YX_STUDENT_A5_ART_ROOT!==journalRoot)return null;
  const gateway=()=>{
    const virtualKey=readKey();
    return virtualKey?createStudentA5PaidGateway({base,virtualKey,dispatchKey},io):null;
  };
  return {tenant,instance,browserProofKey,journalRoot,gateway:{
    async available(){return await gateway()?.available() ?? false;},
    async submit(key:string,plan:Pick<IllustrationPlan,'aspect'|'prompt'>){return await gateway()?.submit(key,plan) ?? pending;},
    async lookup(key:string){return await gateway()?.lookup(key) ?? pending;},
  }};
}
