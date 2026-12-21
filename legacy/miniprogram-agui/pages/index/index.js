const { createSseParser } = require('../../utils/sse.js')

Page({
  data: { base: 'http://127.0.0.1:3180', threadId: '', input: '你好，我想做一套研学物料', events: [], reply: '', status: '未开始' },
  onThread(e) { this.setData({ threadId: e.detail.value }) },
  onInput(e) { this.setData({ input: e.detail.value }) },
  run() {
    const events = []
    let reply = ''
    this.setData({ events: [], reply: '', status: '运行中' })
    const parse = createSseParser(event => {
      events.push(event)
      if (event.type === 'TEXT_MESSAGE_CONTENT') reply += event.delta
      const status = event.type === 'RUN_ERROR' ? `失败：${event.message}`
        : event.type === 'RUN_FINISHED' ? (event.outcome && event.outcome.type === 'interrupt' ? `等待你确认：${event.outcome.interrupts[0].message}` : '已完成')
        : this.data.status
      this.setData({ events: events.map(e => e.type + (e.toolCallName ? ` ${e.toolCallName}` : '')), reply, status })
      getApp().globalData = { events } // 供自动化测试读取
    })
    const task = wx.request({
      url: `${this.data.base}/agui/run`,
      method: 'POST',
      enableChunked: true,
      header: { authorization: 'Bearer study-agui-poc-token', 'content-type': 'application/json' },
      data: { threadId: this.data.threadId, runId: `mp-${Date.now()}`, messages: [{ id: 'u1', role: 'user', content: this.data.input }] },
      fail: err => this.setData({ status: `请求失败：${err.errMsg}` }),
    })
    task.onChunkReceived(res => parse(res.data))
  },
})
