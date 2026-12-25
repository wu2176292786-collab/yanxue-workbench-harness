/** Only this projection crosses the host/browser boundary. */
export interface ExpertCard {
  id: string
  version: string
  name: string
  profession: string
  category: string
  description: string
  tags: string[]
  quickPrompts: string[]
  avatar: string
}

export const catalogPath = '/study-experts/catalog'
export const expertId = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
