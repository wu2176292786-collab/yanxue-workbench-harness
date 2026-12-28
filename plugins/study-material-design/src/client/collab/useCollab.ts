import {currentSpace,chooseSpace} from './spaceChoice.ts'
/**
 * 团队协作页的数据装配：工作空间 → 成员 → 共享素材。
 *
 * 六态与首页工作台一致：loading / ready / error / forbidden / expired /
 * offline / stale。已有数据后的刷新失败保留上次数据，只挂横幅，不闪回骨架。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { collabApi, collabErrorMessage } from './apiClient.ts'
import {
  CollabError,
  CollabUnreachable,
  type CollabLoadStatus,
  type Member,
  type PendingInvite,
  type Role,
  type SharedAsset,
  type Workspace,
} from './types.ts'

export interface CollabController {
  workspaces: Workspace[]
  active: Workspace | null
  members: Member[]
  invites: PendingInvite[]
  assets: SharedAsset[]
  status: CollabLoadStatus
  error: string
  lastSuccessAt: number | null
  detailLoading: boolean
  reload: () => void
  selectWorkspace: (id: string) => void
  invite: (phone: string, role: Exclude<Role, 'owner'>) => Promise<{ token: string; phone: string; role: Role }>
  changeRole: (userId: string, role: Exclude<Role, 'owner'>) => Promise<void>
  removeMember: (userId: string) => Promise<void>
  createWorkspace: (name: string, brandColor: string | null) => Promise<Workspace>
}

function classify(error: unknown, hasData: boolean): CollabLoadStatus {
  if (error instanceof CollabUnreachable) return hasData ? 'offline' : 'error'
  if (error instanceof CollabError) {
    if (error.status === 401) return 'expired'
    if (error.status === 403) return 'forbidden'
  }
  return hasData ? 'stale' : 'error'
}

export function useCollab(): CollabController {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [members, setMembers] = useState<Member[]>([])
  const [invites, setInvites] = useState<PendingInvite[]>([])
  const [assets, setAssets] = useState<SharedAsset[]>([])
  const [status, setStatus] = useState<CollabLoadStatus>('loading')
  const [error, setError] = useState('')
  const [lastSuccessAt, setLastSuccessAt] = useState<number | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  const epoch = useRef(0)
  const workspacesRef = useRef<Workspace[]>([])
  const activeIdRef = useRef<string | null>(null)

  const applyWorkspaces = useCallback((next: Workspace[]) => {
    workspacesRef.current = next
    setWorkspaces(next)
  }, [])

  const loadDetails = useCallback(async (id: string, token: number) => {
    setDetailLoading(true)
    try {
      const [memberList, teamAssets] = await Promise.all([
        collabApi.listMembers(id),
        collabApi.listTeamAssets(id),
      ])
      if (token !== epoch.current) return
      setMembers(memberList.members)
      setInvites(memberList.invites)
      setAssets(teamAssets)
    } finally {
      if (token === epoch.current) setDetailLoading(false)
    }
  }, [])

  const load = useCallback(async (silent = false) => {
    const token = ++epoch.current
    if (!silent) {
      setStatus(prev => (workspacesRef.current.length ? prev : 'loading'))
    }
    setError('')
    try {
      const list = await collabApi.listWorkspaces()
      if (token !== epoch.current) return
      applyWorkspaces(list)
      const wanted = activeIdRef.current
      // 默认落在第一个团队空间：团队协作页的主角是团队；没有团队时才回到
      // 个人空间（后端契约里个人空间排在列表第一位）。
      const next = currentSpace(list,wanted)
      activeIdRef.current = next?.id ?? null
      setActiveId(next?.id ?? null)
      if (!next) {
        setMembers([])
        setInvites([])
        setAssets([])
        setStatus('ready')
        setLastSuccessAt(Date.now())
        return
      }
      await loadDetails(next.id, token)
      if (token !== epoch.current) return
      setStatus('ready')
      setLastSuccessAt(Date.now())
    } catch (err) {
      if (token !== epoch.current) return
      setStatus(classify(err, workspacesRef.current.length > 0))
      setError(collabErrorMessage(err))
    }
  }, [applyWorkspaces, loadDetails])

  useEffect(() => {
    void load()
  }, [load])

  // offline：每 5s 自动重连，直到恢复；期间保留上次数据。
  // 用自递归计时器而不是单次 timeout —— 失败后 status 仍是 offline，
  // 只依赖 status 的 effect 不会再次触发，重连就会停在第 1 次。
  useEffect(() => {
    if (status !== 'offline') return
    let cancelled = false
    let timer = 0
    const arm = () => {
      timer = window.setTimeout(async () => {
        if (cancelled) return
        await load(true)
        if (!cancelled) arm()
      }, 5000)
    }
    arm()
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [status, load])

  const reload = useCallback(() => { void load(workspacesRef.current.length > 0) }, [load])

  const selectWorkspace = useCallback(async (id: string) => {
    if (id === activeIdRef.current || !workspacesRef.current.some(w=>w.id===id)) return
    chooseSpace(id)
    activeIdRef.current = id
    setActiveId(id)
    const token = ++epoch.current
    setError('')
    setMembers([])
    setInvites([])
    setAssets([])
    try {
      await loadDetails(id, token)
      if (token !== epoch.current) return
      setStatus('ready')
      setLastSuccessAt(Date.now())
    } catch (err) {
      if (token !== epoch.current) return
      setStatus(classify(err, true))
      setError(collabErrorMessage(err))
    }
  }, [loadDetails])

  const invite = useCallback(async (phone: string, role: Exclude<Role, 'owner'>) => {
    const id = activeIdRef.current
    if (!id) throw new Error('没有选中的空间')
    const result = await collabApi.inviteMember(id, { phone, role })
    setInvites(prev => [...prev, {
      id: result.invite.id,
      phone: result.invite.phone,
      role: result.invite.role,
      invitedBy: result.invitedBy,
      expiresAt: result.invite.expiresAt,
      createdAt: Date.now(),
    }])
    applyWorkspaces(workspacesRef.current.map(w => w.id === id
      ? { ...w, invitedCount: w.invitedCount + 1 }
      : w))
    return { token: result.token, phone: result.invite.phone, role: result.invite.role }
  }, [applyWorkspaces])

  const changeRole = useCallback(async (userId: string, role: Exclude<Role, 'owner'>) => {
    const id = activeIdRef.current
    if (!id) throw new Error('没有选中的空间')
    const updated = await collabApi.updateMemberRole(id, userId, role)
    setMembers(prev => prev.map(m => (m.userId === userId ? updated : m)))
  }, [])

  const removeMember = useCallback(async (userId: string) => {
    const id = activeIdRef.current
    if (!id) throw new Error('没有选中的空间')
    await collabApi.removeMember(id, userId)
    setMembers(prev => prev.filter(m => m.userId !== userId))
    applyWorkspaces(workspacesRef.current.map(w => w.id === id
      ? { ...w, memberCount: Math.max(0, w.memberCount - 1) }
      : w))
  }, [applyWorkspaces])

  const createWorkspace = useCallback(async (name: string, brandColor: string | null) => {
    const created = await collabApi.createWorkspace({ name, brandColor })
    applyWorkspaces([...workspacesRef.current, created])
    activeIdRef.current = created.id
    chooseSpace(created.id)
    setActiveId(created.id)
    setMembers([])
    setInvites([])
    setAssets([])
    const token = ++epoch.current
    await loadDetails(created.id, token)
    setStatus('ready')
    setLastSuccessAt(Date.now())
    return created
  }, [applyWorkspaces, loadDetails])

  const active = workspaces.find(w => w.id === activeId) ?? null

  return {
    workspaces,
    active,
    members,
    invites,
    assets,
    status,
    error,
    lastSuccessAt,
    detailLoading,
    reload,
    selectWorkspace: (id: string) => { void selectWorkspace(id) },
    invite,
    changeRole,
    removeMember,
    createWorkspace,
  }
}
