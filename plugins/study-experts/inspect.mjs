import { createCatalog } from './lib/index.js'

const {cards, issues} = createCatalog(process.argv[2]).refresh()
console.table(cards.map(({id, name, version}) => ({id, name, version})))
for (const issue of issues) console.error('隔离', issue)
if (issues.length || !cards.length) process.exitCode = 1
