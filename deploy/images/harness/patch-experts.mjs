// Pinned alpha.3. Project only at provider dispatch, after request assembly.
// The frozen session log and the ordinary llm/stream event are never mutated.
function replaceOnce(source, from, to) {
  if (source.split(to).length === 2) return source
  if (source.split(from).length !== 2) throw new Error('专家接入点与 Harness 版本不符 ' + from)
  return source.replace(from, () => to)
}
export function patchProjection(source) {
  source = replaceOnce(source, 'let projectedMessages = resolvedOptions.messages;', `let projectedMessages = resolvedOptions.messages;
        const projection = isAgentLoopRequest(options) && this.ctx.bail(this, "study-experts/project", options);
        if (projection) projectedMessages = projection.messages;
        const expert = projection?.source && projection;
        if (expert) {
          const index = projectedMessages.findIndex(m => m.id === expert.source.messageId);
          if (index < 0) throw new Error("专家消息已失效");
          projectedMessages = [...projectedMessages.slice(0, index), createUserMessage({source:expert.source, content:expert.content}), ...projectedMessages.slice(index)];
        }`)
  // A route with incremental tool updates can reintroduce previous declarations.
  // For an expert, project a fresh list from the current step without historical deltas.
  const call = 'projectToolUpdates(projectedMessages, resolvedOptions.tools, modelInfo.toolUpdate, resolvedOptions.toolHistory)'
  source = replaceOnce(source, 'const projectedTools = ' + call, 'const projectedTools = projection?.tools ? projectToolUpdates(projectedMessages, projection.tools) : ' + call)
  return replaceOnce(source, 'messages: projectedMessages,', 'messages: projectedMessages, ...projection?.tools ? {toolHistory: undefined} : {},')
}

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Snapshot before async arbitration / attachment upload. Neither user text nor
// attachment objects cross the bridge. Only the host resolves instructions.
export function patchClient(source) {
  const edits = [
    ['factory:require=>{var module={exports:{}};', 'factory:require=>{const studyAttempts=new WeakMap();var module={exports:{}};'],
    ['const before=this.snapshot;if(before.phase===`claimed`',
      'const studyRole=window.__studyExpertSubmission?.(this.deps.session?.()?.sessionId);if(studyRole)studyAttempts.set(submission,studyRole);const before=this.snapshot;if(before.phase===`claimed`'],
    ['this.settleSink(attempt,this.deps.defaultSink(text,attachmentIds,mode,attempt.signal,',
      'const studyRole=studyAttempts.get(attempt.submission);if(studyRole)studyAttempts.set(attempt.signal,studyRole);this.settleSink(attempt,this.deps.defaultSink(text,attachmentIds,studyRole?"queue":mode,attempt.signal,'],
    ['session.beginSubmission({mode,text,attachments:pendingAttachments,',
      'session.beginSubmission({studyRole:studyAttempts.get(signal),mode,text,attachments:pendingAttachments,'],
  ]
  for (const [from,to] of edits) source = replaceOnce(source, from, to)
  return source
}
// Run after duplicate acknowledgement but before file receipt binding and inbox insertion.
// A rejected prompt stays in the composer. Never downgrade if the plugin is absent.
export function patchAdmission(source) {
  const anchor = 'const admission = resolvePromptFileReceipts(request.content, (receiptId) => this.ctx.fileUploads.resolve(agent, receiptId));'
  return replaceOnce(source, anchor, `if (request.requestId.startsWith("study-expert/")) {
      try {
        if (this.ctx.bail("study-experts/validate", {sessionId:agent.session.id, rpcId:request.requestId}) !== true)
          throw new Error("专家服务不可用，请刷新工作台");
        const projectId = this.ctx.bail("study-experts/bound-project", {sessionId:agent.session.id});
        source = {...source, studyExpertProjectId: projectId ?? null};
      } catch (error) {
        throw new RemoteError("gateway/bad-request", error.message, {});
      }
    } else if (source.kind === "user") {
      const projectId = this.ctx.bail("study-experts/bound-project", {sessionId:agent.session.id});
      if (projectId) source = {...source, studyExpertProjectId:projectId};
    }
    ${anchor}`)
}

export function patchController(source) {
  return replaceOnce(source, 'beginSubmission(input){const requestId=randomUUID();',
    'beginSubmission(input){const requestId=(input.studyRole??"")+randomUUID();')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = [
    ['dsh-client-ui-conversation/lib/client.js', patchClient],
    ['dsh-api-session-controller/lib/client.js', patchController],
    ['dsh-api-session-controller/lib/index.js', patchAdmission],
    ['dsh-llm/lib/index.js', patchProjection],
  ].map(([file,patch]) => {
    const path = resolve(process.argv[2],file)
    return [path, patch(readFileSync(path,'utf8'))]
  })
  for (const [path,code] of files) writeFileSync(path,code)
}
