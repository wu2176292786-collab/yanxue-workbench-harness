/**
 * 会话面板对本产品的运营人员只展示框架的「环境/工作目录」 jargon——
 * 研学插件没有任何一个往 conversation.session.panel.* 里注册内容，
 * 面板里除了执行目录路径什么也没有。宿主语义：pinned=true 时面板 docked 常驻，
 * false 时 hidden。这里每次启动强制 pinned=false，把面板藏起来；
 * 宿主键名变化或未来有运营可用的面板内容时再恢复。
 */
export function hideSessionPanel(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  storage.setItem('dsh.sessionPanel.pinned', 'false')
  if (storage.getItem('study.sessionPanel.hidden') !== null) {
    storage.removeItem('study.sessionPanel.hidden')
  }
}
