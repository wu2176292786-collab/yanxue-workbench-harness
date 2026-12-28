import {openDesk} from './desk-browser-host.mjs'

// Keep the signed tenant environment separate from the local team fixture.
// Register the tenant fixture cleanup at file scope, not inside a test.
const {pilot} = await import('../../../study-mock/server/test/desk-pilot-fixture.mjs')

export async function deskBrowser(t, options={}) {
  // Drain intercepted browser requests before the fixture's after hook closes Fastify.
  let page
  t.after(async()=>{
    if (page && !page.isClosed()) await page.unrouteAll({behavior:'wait'})
  })
  const fixture = options.fixture ?? await pilot(t,{allTenants:options.allTenants ?? true})
  const desk = await openDesk(t,fixture,options)
  page = desk.page
  return desk
}
