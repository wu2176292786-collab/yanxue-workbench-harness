/**
 * 标书任务轮询：每 1.5s 调 GET /api/tasks/:id?since=<cursor>（带 Bearer），累积日志，
 * 终态（succeeded/failed/cancelled/submission_unknown）停止并回调 onTerminal。
 * 世代号 + taskId 守卫防旧回调覆盖新任务；stop() 只停当前追踪（不清日志、不重启 effect）；
 * 401 时回调 onAuthRequired 进入登录门；组件卸载/切换任务自动停止。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { bidApi, BidApiError } from '../api.ts';
import type { BidTaskLogLine, BidTaskPollResponse } from '../types.ts';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'submission_unknown']);
const INTERVAL_MS = 1500;

export interface BidTaskPollingState {
  task: BidTaskPollResponse['task'] | null;
  logs: BidTaskLogLine[];
  polling: boolean;
  stopped: boolean;
  error: string | null;
  /** 手动停止当前追踪（保留日志；taskId 变化时重新开始）。 */
  stop: () => void;
}

export function useBidTaskPolling(
  taskId: string | null,
  onTerminal?: (task: BidTaskPollResponse['task']) => void,
  onAuthRequired?: () => void,
): BidTaskPollingState {
  const [task, setTask] = useState<BidTaskPollResponse['task'] | null>(null);
  const [logs, setLogs] = useState<BidTaskLogLine[]>([]);
  const [polling, setPolling] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const stoppedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cursorRef = useRef(0);
  const seenRef = useRef(new Set<number>());
  const onTerminalRef = useRef(onTerminal);
  onTerminalRef.current = onTerminal;
  const onAuthRequiredRef = useRef(onAuthRequired);
  onAuthRequiredRef.current = onAuthRequired;

  useEffect(() => {
    generationRef.current += 1;
    const gen = generationRef.current;
    stoppedRef.current = false;
    cursorRef.current = 0;
    seenRef.current = new Set();
    setTask(null);
    setLogs([]);
    setError(null);
    setStopped(false);
    setPolling(false);
    if (!taskId) return;
    let unmounted = false;

    setPolling(true);
    const isInactive = (): boolean => unmounted || stoppedRef.current || gen !== generationRef.current;
    const tick = async (): Promise<void> => {
      if (isInactive()) return;
      try {
        const res = await bidApi.tasks.get(taskId, cursorRef.current);
        if (isInactive()) return;
        cursorRef.current = typeof res.nextSince === 'number' ? res.nextSince : cursorRef.current;
        const fresh = (res.logs ?? []).filter((l) => !seenRef.current.has(l.seq));
        for (const l of fresh) seenRef.current.add(l.seq);
        if (fresh.length) setLogs((prev) => [...prev, ...fresh]);
        setTask(res.task);
        setError(null);
        if (TERMINAL.has(res.task.state)) {
          setPolling(false);
          onTerminalRef.current?.(res.task);
          return;
        }
      } catch (err) {
        if (isInactive()) return;
        if (err instanceof BidApiError && (err.code === 'auth_required' || err.status === 401)) {
          setError('登录已失效，请重新登录后继续查看任务');
          setPolling(false);
          // 交给 BidApp 清会话并渲染登录门（避免轮询页停在失效状态）。
          onAuthRequiredRef.current?.();
          return;
        }
        if (err instanceof BidApiError && err.status === 404) {
          setError('任务不存在或无权查看');
          setPolling(false);
          return;
        }
        // 瞬时错误：保留轮询，显示提示
        setError(err instanceof Error ? err.message : '轮询任务状态失败');
      }
      if (!isInactive()) timerRef.current = setTimeout(() => { void tick(); }, INTERVAL_MS);
    };
    void tick();
    return () => {
      unmounted = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
    };
  }, [taskId]);

  const stop = useCallback(() => {
    stoppedRef.current = true;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    setPolling(false);
    setStopped(true);
  }, []);

  return { task, logs, polling, stopped, error, stop };
}
