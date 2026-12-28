import { expertId, type ExpertCard } from '../shared/catalog.ts'

interface Draft { draft: string; draftRev?: number; phase?: string; attachmentIds?: readonly string[] }

interface Workspace {
  cards(): readonly ExpertCard[]
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  current(): string | undefined
  input(id: string): {
    state: { getSnapshot(): Draft }
    setDraft(text: string): void
  } | undefined
  openBlank?(prepare: (id: string) => void): Promise<void>
  showChat(): void
}

export function createExpertWorkbench(host: Workspace) {
  // Only the chosen public ID survives a tab reload. Never persist the draft or attachment IDs here.
  const selections = new Map<string, string | undefined>()
  const slot = (id: string) => 'study.expert.v1:' + id
  function selection(id: string) {
    if (!selections.has(id)) {
      let saved: string | null | undefined
      try { saved = host.storage?.getItem(slot(id)) } catch { /* Browser storage is optional. */ }
      selections.set(id, saved && expertId.test(saved) ? saved : undefined)
    }
    return selections.get(id)
  }
  function choose(id: string, key?: string) {
    selections.set(id, key)
    try {
      if (key) host.storage?.setItem(slot(id), key)
      else host.storage?.removeItem(slot(id))
    } catch { /* Keep the in-memory selection if storage is unavailable. */ }
  }
  const find = (key: string) => host.cards().find(card => card.id === key)
  const unavailable = {name:'专家暂不可用，请重选或移除'}
  const recommended = new Map<string, Draft>()
  function untouched(id: string, state: Draft) {
    const original = recommended.get(id)
    return original?.draft === state.draft && original.draftRev === state.draftRev
  }
  return {
    submission(id: string) {
      // Capture precedes admission. An accepted send advances draftRev, a rejection
      // does not. Without revisions, protect any later retyped text.
      if (recommended.get(id)?.draftRev === undefined) recommended.delete(id)
      const key = selection(id)
      return key ? `study-expert/v1/${encodeURIComponent(id)}/${key}/${find(key)?.version ?? 'unavailable'}/` : ''
    },
    selected(id: string) {
      const key = selection(id)
      return key ? find(key) ?? unavailable : undefined
    },
    summon(key: string, example = 0, task?:string, boardOnly=false) {
      const id = host.current()
      if (!id && host.openBlank) return host.openBlank(prepare)
      if (!id) throw new Error('请先打开一个工作区')
      prepare(id)
      host.showChat()

      function prepare(id: string) {
        const card = find(key)
        const prompt = card && (task ?? card.quickPrompts[example])
        if (!prompt) throw new Error('该专家暂不可用，请重新选择')
        const input = host.input(id)
        if (!input) throw new Error('当前对话不可用，请重新打开工作台')
        const state = input.state.getSnapshot()
        if ((!state.phase || state.phase === 'plain') && (!state.draft || untouched(id, state))) {
          if(boardOnly){
            if(untouched(id,state))input.setDraft('')
            recommended.delete(id)
          }else{
            input.setDraft(prompt)
            recommended.set(id, { draft: prompt, draftRev: input.state.getSnapshot().draftRev })
          }
        }
        choose(id, key)
      }
    },
    handoff(id:string,key:string) {
      if (host.current() !== id || !find(key)) return false
      const input = host.input(id)
      if (!input) return false
      const state=input.state.getSnapshot()
      // 用户已在输入时，禁止把草稿改派给另一位专家。
      if(state.attachmentIds?.length || (state.phase&&state.phase!=='plain') || (state.draft&&!untouched(id,state)))return false
      if(untouched(id,state))input.setDraft('')
      recommended.delete(id)
      choose(id,key)
      return true
    },
    remove(id: string) {
      const input = host.input(id)
      if (input && untouched(id, input.state.getSnapshot())) input.setDraft('')
      recommended.delete(id)
      choose(id)
    },
  }
}
