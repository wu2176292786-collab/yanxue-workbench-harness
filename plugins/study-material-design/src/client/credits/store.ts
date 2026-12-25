/**
 * 积分的共享读模型。
 *
 * 胶囊出现在顶栏、工作台页头、输入框底栏三处；用一个模块级缓存 + 订阅，
 * 避免每个胶囊各发一次请求，也让充值面板打开时拿到同一份快照。
 * 只缓存余额摘要（小、变化慢）；流水和定价在面板打开时按需取。
 */
import { useEffect, useState } from 'react'
import {
  fetchCreditPricing,
  fetchCreditSummary,
  fetchCreditTransactions,
  type CreditBundle,
  type CreditLedgerEntry,
  type CreditPricing,
} from './api.ts'

export type CreditsStatus = 'idle' | 'loading' | 'ready' | 'unavailable' | 'error'

interface Snapshot {
  status: CreditsStatus
  bundle: CreditBundle | null
  error: string
  pricing: CreditPricing | null
  fetchedAt: number
}

let snapshot: Snapshot = { status: 'idle', bundle: null, error: '', pricing: null, fetchedAt: 0 }
const listeners = new Set<(next: Snapshot) => void>()
let inFlight: Promise<void> | null = null
let loadingLedger = false

function emit(): void {
  for (const listener of listeners) listener(snapshot)
}

function set(patch: Partial<Snapshot>): void {
  snapshot = { ...snapshot, ...patch }
  emit()
}

async function load(): Promise<void> {
  if (inFlight) {
    // 从概览快速切入明细时，已有的摘要请求不包含流水。
    if (ledgerListeners.size && !loadingLedger) {
      await inFlight
      if (ledgerListeners.size) return load()
    }
    return inFlight
  }
  loadingLedger = ledgerListeners.size > 0
  if (!snapshot.bundle) set({ status: 'loading', error: '' })
  if (loadingLedger && ledger.status === 'idle') setLedger({ status: 'loading' })
  const signal = AbortSignal.timeout(12_000)
  inFlight = Promise.allSettled([
    fetchCreditSummary(signal),
    loadingLedger ? fetchCreditTransactions(20, signal) : null,
  ] as const).then(([balance, rows]) => {
    // 等同一轮的两项读取结束后再通知界面。某一项失败不阻断另一项。
    if (balance.status === 'fulfilled') {
      set({ status: 'ready', bundle: balance.value, error: '', fetchedAt: Date.now() })
    } else {
      set({
        status: balance.reason?.unavailable === true ? 'unavailable' : 'error',
        error: balance.reason?.message ?? '积分服务暂时不可用',
      })
    }
    if (!ledgerListeners.size) return
    if (rows.status === 'rejected') {
      setLedger({ status: 'error', error: rows.reason?.message ?? '积分明细暂时不可用' })
    } else if (rows.value !== null) {
      setLedger({ status: 'ready', entries: rows.value, error: '' })
    }
  }).finally(() => {
    inFlight = null
    loadingLedger = false
  })
  return inFlight
}

/** 强制刷新：充值/兑换后、面板打开时用。 */
export function refreshCredits(): Promise<void> {
  return load()
}

export function getCreditsSnapshot(): Snapshot {
  return snapshot
}

export function useCredits(): Snapshot {
  const [value, setValue] = useState<Snapshot>(snapshot)
  useEffect(() => {
    listeners.add(setValue)
    if (snapshot.status === 'idle' || (snapshot.status !== 'ready' && snapshot.status !== 'unavailable' && Date.now() - snapshot.fetchedAt > 30_000)) {
      void load()
    }
    return () => { listeners.delete(setValue) }
  }, [])
  return value
}

// 多个积分入口共用一组定时器和可见性监听。仅在明细展开时加快轮询。
let pollUsers = 0
export function watchCreditUpdates(): () => void {
  if (++pollUsers === 1) {
    document.addEventListener('visibilitychange', refreshVisible)
    schedulePoll()
  }
  return () => {
    if (--pollUsers === 0) {
      document.removeEventListener('visibilitychange', refreshVisible)
      schedulePoll()
    }
  }
}

let pollTimer: ReturnType<typeof setInterval> | undefined
function schedulePoll(): void {
  clearInterval(pollTimer)
  if (pollUsers) pollTimer = setInterval(refreshVisible, ledgerListeners.size ? 10_000 : 60_000)
}

function refreshVisible(): void {
  if (!document.hidden) void load()
}

export function useCreditsAutoRefresh(): void {
  useEffect(watchCreditUpdates, [])
}

interface LedgerState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  entries: CreditLedgerEntry[]
  error: string
}

let ledger: LedgerState = { status: 'idle', entries: [], error: '' }
const ledgerListeners = new Set<(next: LedgerState) => void>()

function setLedger(patch: Partial<LedgerState>): void {
  ledger = { ...ledger, ...patch }
  for (const listener of ledgerListeners) listener(ledger)
}

export function subscribeLedger(listener: (value: LedgerState) => void): () => void {
  ledgerListeners.add(listener)
  listener(ledger)
  if (ledgerListeners.size === 1) {
    schedulePoll()
    void load()
  }
  return () => {
    ledgerListeners.delete(listener)
    if (!ledgerListeners.size) {
      ledger = { status: 'idle', entries: [], error: '' }
      schedulePoll()
    }
  }
}

export function useCreditTransactions(): LedgerState {
  const [value, setValue] = useState<LedgerState>(ledger)
  useEffect(() => subscribeLedger(setValue), [])
  return value
}

let pricingState: { status: 'idle' | 'loading' | 'ready' | 'error'; pricing: CreditPricing | null; error: string } =
  { status: 'idle', pricing: null, error: '' }
const pricingListeners = new Set<(next: typeof pricingState) => void>()

function setPricing(patch: Partial<typeof pricingState>): void {
  pricingState = { ...pricingState, ...patch }
  for (const listener of pricingListeners) listener(pricingState)
}

export function loadCreditPricing(force = false): void {
  if (pricingState.status === 'loading') return
  if (!force && pricingState.status === 'ready') return
  setPricing({ status: 'loading', error: '' })
  fetchCreditPricing().then(
    pricing => {
      setPricing({ status: 'ready', pricing, error: '' })
      if (snapshot.bundle === null) void load()
    },
    error => setPricing({ status: 'error', error: (error as Error)?.message ?? '计费规则暂时不可用' }),
  )
}

export function useCreditPricing(): typeof pricingState {
  const [value, setValue] = useState(pricingState)
  useEffect(() => {
    pricingListeners.add(setValue)
    return () => { pricingListeners.delete(setValue) }
  }, [])
  return value
}

/** 积分色系在面板/胶囊共用（设计稿：紫色，与全站蓝绿区分开）。 */
export const CREDIT_TONE = {
  accent: '#7b61ff',
  accentDeep: '#6448e8',
  soft: '#f1edff',
  wash: '#faf8ff',
  ink: '#3d2b8f',
} as const
