import { useDesk } from './context.tsx'

export function BriefSlot() {
  const { doc: { project }, intent } = useDesk()
  return intent === 'brief' && <section>
    <h3>项目资料</h3>
    <p>学校　{project.school || '待核实'}</p>
    <p>日期　{project.activityDate || '待核实'}</p>
    <p>主题　{project.theme || '待核实'}</p>
  </section>
}
