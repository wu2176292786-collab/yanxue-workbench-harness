/** 旧版隐藏按钮已退役。清掉遗留的隐藏状态，恢复宿主面板，保留独立项目栏偏好。 */
export function restoreSessionPanel(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  if (storage.getItem('dsh.sessionPanel.pinned') === 'false') {
    storage.setItem('dsh.sessionPanel.pinned', 'true')
  }
  if (storage.getItem('study.sessionPanel.hidden') !== null) {
    storage.removeItem('study.sessionPanel.hidden')
  }
}
