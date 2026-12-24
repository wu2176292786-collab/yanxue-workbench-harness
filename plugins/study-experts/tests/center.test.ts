import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { setImmediate } from 'node:timers/promises'
import { createCatalog } from '../lib/index.js'
import { NAV } from '../../study-material-design/src/client/nav.ts'

test('已安装专家插件的工作台有真实页面，提供两种召唤入口和输入框标签', async () => {
  const entry = NAV.find(item => item.label === '研学专家')
  assert.equal(entry?.requires, 'dsh-study-experts')
  const official = createCatalog().refresh().cards
  let cards = official.slice(0, 2)
  let dispose, tick
  const slots = new Map()
  const composer = []
  const loader = { load({factory}) {
    const plugin = factory(createRequire(import.meta.url))
    plugin.apply({
      effect(fn) { dispose = fn() },
      slots: {
        inject: (_, register) => register(),
        register: (config, component) => {
          slots.set(config.key ?? config.id, component)
          if (config.name === 'conversation.input.left') composer.push(component)
        },
      },
    })
  }}
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: {__ModuleLoader__:loader, setInterval(fn) { tick = fn }, clearInterval() {},
      addEventListener() {}, removeEventListener() {}},
    document: {head:{appendChild() {}}, createElement:()=>({remove(){}})},
    AbortSignal, fetch: async path => {
      assert.equal(path, '/study-experts/catalog')
      return {ok:true, json:async () => cards}
    },
  })
  await setImmediate()
  const render = () => renderToStaticMarkup(createElement(slots.get(entry.id)))
  assert.equal(render().match(/>召唤<\/button>/g)?.length, 2)
  cards = official
  tick()
  await setImmediate()
  const html = render()
  assert.match(html, /研学手册设计师/)
  assert.match(html, /研学资源计调师/)
  assert.equal(html.match(/>召唤<\/button>/g)?.length, 7)
  for (const card of cards) {
    assert.ok(html.includes(card.name) && html.includes(card.description))
  }
  assert.ok(!html.includes('不按零计算'))
  dispose()
  // The blank welcome variant renders input.left but never composer.dock.
  const blank = composer.map(Component => renderToStaticMarkup(createElement(Component, { sessionId: 'A' }))).join('')
  assert.match(blank, /选择专家/)
})
