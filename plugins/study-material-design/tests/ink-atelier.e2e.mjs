import {test} from 'node:test'
import assert from 'node:assert/strict'
import {deskBrowser} from './desk-browser.mjs'

for(const width of [1440,390]) {
  test('丹青阁清单与方向预览不建稿 · '+width,async t=>{
    const {page,go,read}=await deskBrowser(t,{viewport:{width,height:820}})
    await go()
    await page.locator('.inkPaths button').first().click()
    await page.locator('.aq-row').first().waitFor()
    assert.equal(await page.locator('.aq-row').count(),4)
    await page.getByRole('checkbox',{name:'选择欢迎条幅'}).uncheck()
    await page.locator('.aq-batch button').click()
    const dialog=page.locator('.aq-chooser[open]')
    await dialog.waitFor()
    assert.match(await dialog.locator('.md-primary').innerText(),/免费预览 3 件/)
    await dialog.locator('.md-primary').click()
    await page.locator('.md-compare[open]').waitFor()
    assert.equal((await read()).state.items?.length??0,0)
    await page.keyboard.press('Escape')
    await page.locator('.aq-brief button').click()
    await page.locator('.aq-facts[open]').waitFor()
    assert.equal(await page.locator('.md-entry').evaluate(el=>el.scrollWidth<=el.clientWidth),true)
  })
}
