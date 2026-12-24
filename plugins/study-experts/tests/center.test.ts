import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NAV } from '../../study-material-design/src/client/nav.ts'

test('已安装专家插件的工作台有真实页面，提供两种召唤入口和输入框标签', () => {
  const entry = NAV.find(item => item.label === '研学专家')
  assert.equal(entry?.requires, 'dsh-study-experts')
  const slots = new Map()
  const composer = []
  const loader = { load({factory}) {
    const plugin = factory(createRequire(import.meta.url))
    plugin.apply({
      effect() {},
      slots: {
        inject: (_, register) => register(),
        register: (config, component) => {
          slots.set(config.key ?? config.id, component)
          if (config.name === 'conversation.input.left') composer.push(component)
        },
      },
    })
  }}
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {window: {__ModuleLoader__: loader}})
  const html = renderToStaticMarkup(createElement(slots.get(entry.id)))
  assert.match(html, /研学手册设计师/)
  assert.match(html, /研学资源计调师/)
  assert.equal(html.match(/>召唤<\/button>/g)?.length, 2)
  // The blank welcome variant renders input.left but never composer.dock.
  const blank = composer.map(Component => renderToStaticMarkup(createElement(Component, { sessionId: 'A' }))).join('')
  assert.match(blank, /选择专家/)
})
