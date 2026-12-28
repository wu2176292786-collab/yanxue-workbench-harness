/** 三个真实页面的 harness 包装：统一加页面外壳（data-study-pages 作用域 + 滚动容器）。 */
import { projectConversations } from '../session-focus.ts'
import { api } from '../ui.tsx'
import type { OpenProject, useProjectIndex } from '../shell.tsx'
import { PageFrame } from './kit.tsx'
import { TemplatesPage } from './Templates.tsx'
import { AssetsPage } from './Assets.tsx'
import { ProjectsPage } from './Projects.tsx'
import { SettingsPage, type SettingsPageProps } from './Settings.tsx'

export function StudyTemplatesPage({ onHandoff,select }: { select?:(id:string|null)=>void; onHandoff?: (prompt: string) => void }) {
  return <PageFrame id="templates" select={select}><TemplatesPage onHandoff={onHandoff} /></PageFrame>
}

export function StudyAssetsPage({ select }: { select?: (id: string | null) => void }) {
  return <PageFrame id="assets" select={select}><AssetsPage select={select} /></PageFrame>
}

export function StudyProjectsPage({ select, openProject, useSessionList }: { select?: (id: string | null) => void; openProject: OpenProject; useSessionList: Parameters<typeof useProjectIndex>[0] }) {
  const existing = useSessionList(list => list.byId)
  const openChat = async (id: string, name: string) => {
    const { links } = await api<{ links: Record<string, string[]> }>('project-sessions')
    const latest = projectConversations(links[id], existing)[0]
    openProject(id, name, latest)
  }
  return <PageFrame id="projects" select={select}><ProjectsPage select={select} openChat={openChat} /></PageFrame>
}

export function StudySettingsPage(props: SettingsPageProps) {
  return <PageFrame id="settings"><SettingsPage {...props} /></PageFrame>
}
