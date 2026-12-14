import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { apply } from '../src/index.ts'

test('手册独立安装时从插件自身注册三个行业技能', () => {
  const skills = new Map()
  apply({
    tools: { register() {} },
    skills: { register(skill: any) {
      assert.ok(!skills.has(skill.name))
      skills.set(skill.name, skill.content)
    } },
    webServer: { register() {} },
    effect(fn: any) { fn() },
  } as any, {})
  for (const name of ['mental-models', 'industry-workflows', 'course-plan-spec']) {
    const content = readFileSync(new URL('../references/domain/' + name + '.md', import.meta.url), 'utf8')
    assert.ok(content.length > 1000)
    assert.equal(skills.get('yanxue-' + name), content)
  }
})
