/**
 * 界面埋点：把「用户点了什么」报给研学后端（POST /study/api/telemetry/ui）。
 * 只报事件名和几个数字 / 短标识，不报任何填写的内容；后端对事件名和字段都有白名单。
 * 报不上去就算了——埋点不能影响用户操作，所以不等结果、不抛错。
 */
export type UiEvent = 'ui.hand_over_run' | 'ui.generate_click' | 'ui.sheet_confirm_click' | 'ui.sheet_open_row' | 'ui.ask_agent' | 'ui.stage_view'

export function track(event: UiEvent, projectId: string | null | undefined, meta: Record<string, number | string | boolean> = {}, fetchImpl: typeof fetch = fetch): void {
  try {
    void fetchImpl('/study/api/telemetry/ui', {
      method: 'POST', credentials: 'same-origin', keepalive: true,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event, ...(projectId ? { projectId } : {}), meta }),
    }).catch(() => {})
  } catch { /* 浏览器不让发就不发 */ }
}
