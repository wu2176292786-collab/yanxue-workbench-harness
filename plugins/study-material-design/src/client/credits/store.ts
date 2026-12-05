/**
 * 积分的共享读模型。
 *
 * 胶囊出现在顶栏、工作台页头、输入框底栏三处；用一个模块级缓存 + 订阅，
 * 避免每个胶囊各发一次请求，也让充值面板打开时拿到同一份快照。
 * 只缓存余额摘要（小、变化慢）；流水和定价在面板打开时按需取。
 */
import { useEffect, useState } from 'react'
import {
  CreditsRequestError,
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
let pollTimer: ReturnType<typeof setInterval> | null = null

function emit(): void {
  for (const listener of listeners) listener(snapshot)
}

function set(patch: Partial<Snapshot>): void {
  snapshot = { ...snapshot, ...patch }
  emit()
}

async function load(): Promise<void> {
  if (inFlight) return inFlight
  set({ status: snapshot.bundle ? 'ready' : 'loading', error: '' })
  inFlight = (async () => {
    try {
      const bundle = await fetchCreditSummary()
      set({ status: 'ready', bundle, error: '', fetchedAt: Date.now() })
    } catch (error) {
      const creditError = error as CreditsRequestError
      set({
        status: creditError?.unavailable === true ? 'unavailable' : 'error',
        error: (error as Error)?.message ?? '积分服务暂时不可用',
      })
    } finally {
      inFlight = null
    }
  })()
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

/** 订阅方存在时才轮询；余额变化不需要秒级，60 秒足够。 */
export function useCreditsAutoRefresh(): void {
  useEffect(() => {
    if (pollTimer === null) {
      pollTimer = setInterval(() => {
        if (listeners.size > 0 && !document.hidden) void load()
      }, 60_000)
    }
    return () => {
      if (listeners.size === 0 && pollTimer !== null) {
        clearInterval(pollTimer)
        pollTimer = null
      }
    }
  }, [])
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

export function loadCreditTransactions(force = false): void {
  if (ledger.status === 'loading') return
  if (!force && ledger.status === 'ready') return
  setLedger({ status: 'loading', error: '' })
  fetchCreditTransactions(20).then(
    entries => setLedger({ status: 'ready', entries, error: '' }),
    error => setLedger({ status: 'error', error: (error as Error)?.message ?? '积分明细暂时不可用' }),
  )
}

export function useCreditTransactions(): LedgerState {
  const [value, setValue] = useState<LedgerState>(ledger)
  useEffect(() => {
    ledgerListeners.add(setValue)
    return () => { ledgerListeners.delete(setValue) }
  }, [])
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
