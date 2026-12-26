import {openDesk} from './desk-browser-host.mjs'

// Keep the signed tenant environment separate from the local team fixture.
// Register the tenant fixture cleanup at file scope, not inside a test.
const {pilot} = await import('../../../study-mock/server/test/desk-pilot-fixture.mjs')

export async function deskBrowser(t, options={}) {
  const fixture = options.fixture ?? await pilot(t,{allTenants:options.allTenants ?? true})
  return openDesk(t,fixture,options)
}
