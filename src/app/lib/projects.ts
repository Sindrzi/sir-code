// What the sidebar, the project pages and the dialogs say about a project.

import type { Conversation, Project } from '../../shared/types'

/** The chats a project shows in the sidebar before "Show all". */
const SHOWN = 5

/**
 * A project's chats, newest first. `own` reaches further back; `all` is the
 * list kept up to date, so it decides about a chat that is in both.
 */
export function projectChats(projectId: string, all: Conversation[], own: Conversation[] = []): Conversation[] {
  const chats = new Map([...own, ...all].map((chat) => [chat.id, chat]))
  return [...chats.values()].filter((chat) => chat.projectId === projectId).sort((a, b) => b.updatedAt - a.updatedAt)
}

/** The newest ones, and the open one wherever it is. */
export const sidebarChats = (chats: Conversation[], openId: string | undefined): Conversation[] => chats.filter((chat, at) => at < SHOWN || chat.id === openId)

/** The project something happened in last comes first. */
export function projectsByActivity(projects: Project[], chats: Conversation[]): Project[] {
  const last = new Map(projects.map((project) => [project.id, Math.max(project.updatedAt, project.lastChatAt ?? 0)]))
  for (const { projectId, updatedAt } of chats) if (projectId && last.has(projectId)) last.set(projectId, Math.max(last.get(projectId)!, updatedAt))
  return [...projects].sort((a, b) => last.get(b.id)! - last.get(a.id)!)
}

/** In no project, or in one that is gone. Until the projects are known, only the first counts. */
export const isLoose = (chat: Conversation, projects: Project[] | undefined): boolean =>
  !chat.projectId || Boolean(projects && !projects.some((project) => project.id === chat.projectId))

/** How many chats a project has: the server counts them all, the list may hold one it has not counted yet. */
export const chatCount = (project: Project, listed: Conversation[]): number => Math.max(project.chats ?? 0, listed.length)

export const countOf = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`

/** What deleting the project does to everything in it. `secrets` is null when they could not be counted. */
export function deletionText({ path }: Pick<Project, 'path'>, chats: number, secrets: number | null): string {
  const whose = chats === 1 ? 'Its chat stays' : `Its ${chats} chats stay`
  return [
    !chats
      ? 'It has no chats.'
      : path
        ? `${whose}, without the project’s folder and instructions: a chat with no folder of its own may then use the whole computer.`
        : `${whose}, without the project’s instructions.`,
    path && 'The folder on your disk stays.',
    secrets === null
      ? 'Its secrets could not be counted. The project is deleted only if they can be deleted with it.'
      : secrets && `${countOf(secrets, 'secret')} ${secrets === 1 ? 'is' : 'are'} deleted with it.`,
  ]
    .filter(Boolean)
    .join(' ')
}

export const deletedText = (secrets: number): string => (secrets ? `Project and its ${countOf(secrets, 'secret')} deleted` : 'Project deleted')

const CLOSED = 'sircode.projects.closed'

/** The projects folded in the sidebar. */
export function closedProjects(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(CLOSED) ?? '[]') as unknown
    return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

export function setProjectClosed(id: string, closed: boolean): string[] {
  const next = [...closedProjects().filter((other) => other !== id), ...(closed ? [id] : [])]
  try {
    localStorage.setItem(CLOSED, JSON.stringify(next))
  } catch {
    /* it holds for this session */
  }
  return next
}

const UNSAVED = 'sircode.project.instructions.'

/** Instructions typed but not saved, and the saved text they were typed over. */
export type Draft = { text: string; from: string }

/** The draft after typing. While a save is under way the saved text is about to change, so typing it again counts too. */
export const typedDraft = (draft: Draft | null, text: string | null, saved: string, saving: boolean): Draft | null =>
  text === null || (text === saved && !saving) ? null : { text, from: draft?.from ?? saved }

/** Closing the window does not lose them. */
export function unsavedInstructions(id: string): Draft | null {
  try {
    const kept = JSON.parse(localStorage.getItem(UNSAVED + id) ?? 'null') as Draft | null
    return typeof kept?.text === 'string' && typeof kept.from === 'string' ? kept : null
  } catch {
    return null
  }
}
export function keepInstructions(id: string, draft: Draft | null): void {
  try {
    if (draft === null) localStorage.removeItem(UNSAVED + id)
    else localStorage.setItem(UNSAVED + id, JSON.stringify(draft))
  } catch {
    /* they are still on the screen */
  }
}

type Fields = Pick<Project, 'name' | 'path' | 'instructions'>

/** What the dialog has to send: the fields that differ from the project it was opened with. */
export function changedFields(opened: Fields, form: Fields): Partial<Fields> {
  const next = { name: form.name.trim(), path: form.path.trim(), instructions: form.instructions }
  return Object.fromEntries(Object.entries(next).filter(([field, value]) => value !== opened[field as keyof Fields]))
}
