/** 三个真实页面的 harness 包装：统一加页面外壳（data-study-pages 作用域 + 滚动容器）。 */
import { PageFrame } from './kit.tsx'
import { TemplatesPage } from './Templates.tsx'
import { AssetsPage } from './Assets.tsx'
import { ProjectsPage } from './Projects.tsx'
import { SettingsPage, type SettingsPageProps } from './Settings.tsx'

export function StudyTemplatesPage({ onHandoff }: { onHandoff?: (prompt: string) => void }) {
  return <PageFrame id="templates"><TemplatesPage onHandoff={onHandoff} /></PageFrame>
}

export function StudyAssetsPage({ select }: { select?: (id: string | null) => void }) {
  return <PageFrame id="assets"><AssetsPage select={select} /></PageFrame>
}

export function StudyProjectsPage({ select }: { select?: (id: string | null) => void }) {
  return <PageFrame id="projects"><ProjectsPage select={select} /></PageFrame>
}

export function StudySettingsPage(props: SettingsPageProps) {
  return <PageFrame id="settings"><SettingsPage {...props} /></PageFrame>
}
