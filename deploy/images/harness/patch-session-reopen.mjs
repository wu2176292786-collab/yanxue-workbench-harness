import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// dsh-api-session-controller 0.2.3-alpha.3（浏览器侧会话控制器）：doOpen 失败后
// openState 停在 'error' 且没有任何重试路径——历史请求一次失败（网络抖动/后端瞬时
// 5xx/实例刚重启）会话就永久死掉，输入框锁死、后续事件不再进入窗口，用户看到
// 「会话加载失败，请重新打开」却没有任何恢复手段（stress7 W2）。给 open 加有界指数
// 退避自动重试（最多 6 次、1s→32s，约一分钟内自愈）；重试沿用 open() 自身的
// openGeneration / events 失效守卫，resync 之后过期的定时器自动作废。
// 非 RemoteFailure 的异常沿用上游的 rethrow（不吞错），但同样安排重试。

const CATCH = 'catch(error){if(generation!==this.openGeneration||this.events!==events)return;if(!(0,_deepseek_ai_dsh_api_gateway_client.isRemoteFailure)(error))throw error;this.events=void 0;this.openState=`error`;this.openError=error}finally{if(generation===this.openGeneration)this.notifier.markDirty()}}acceptEventChange(change){'

const CATCH_REPLACEMENT = 'catch(error){if(generation!==this.openGeneration||this.events!==events)return;const isRemote=(0,_deepseek_ai_dsh_api_gateway_client.isRemoteFailure)(error);if(!isRemote)this.scheduleOpenRetry(generation);else{this.events=void 0;this.openState=`error`;this.openError=error;this.scheduleOpenRetry(generation)}if(!isRemote)throw error}finally{if(generation===this.openGeneration)this.notifier.markDirty()}}scheduleOpenRetry(generation){const count=(this.openRetries??0)+1;if(count>6)return;this.openRetries=count;const delay=Math.min(32e3,1e3*2**(count-1));setTimeout(()=>{if(generation!==this.openGeneration)return;if(this.openState!==`error`&&this.openState!==`loading`)return;void this.open()},delay)}acceptEventChange(change){'

const SUCCESS = 'this.openState=`open`}catch(error){'
const SUCCESS_REPLACEMENT = 'this.openState=`open`;this.openRetries=0}catch(error){'

const edits = [
  [SUCCESS, SUCCESS_REPLACEMENT],
  [CATCH, CATCH_REPLACEMENT],
]

export function patchSessionReopen(source) {
  if (edits.every(([, after]) => source.split(after).length === 2)) return source
  for (const [before, after] of edits) {
    if (source.split(before).length !== 2 || source.includes(after)) throw new Error('会话控制器版本与补丁不匹配')
    source = source.replace(before, after)
  }
  return source
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.argv[2]
  writeFileSync(path, patchSessionReopen(readFileSync(path, 'utf8')))
}
