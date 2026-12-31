// Whole chats as files, from the app's side: what a file is called, handing it
// over, and looking at files before they are imported.

import { CHAT_FILE_ENDING, ChatFileError, MAX_CHAT_FILE, readChatFile, STARTS_AS_CHAT, tooLargeFile } from '../../shared/chatFile'
import type { Conversation } from '../../shared/types'
import { MAX_UPLOAD } from '../remote/connection'
import { api, readError } from './api'
import { chatToMarkdown, safeName, saveFile } from './exportChat'
import type { ConversationPage } from './api'
import { isPhone, platform } from './platform'
import { send } from './transport'

export type ExportKind = 'whole' | 'markdown'
export type ChatName = Pick<Conversation, 'id' | 'title'>

const EXPORT = 'sircode:export-chats'
const IMPORT = 'sircode:import-chats'

/** Opens the export dialog for one or more chats. */
export const openExport = (chats: ChatName[]) => void window.dispatchEvent(new CustomEvent<ChatName[]>(EXPORT, { detail: chats }))
/** Opens the import dialog, with files already dropped on the window. */
export const openImport = (files: File[] = []) => void window.dispatchEvent(new CustomEvent<File[]>(IMPORT, { detail: files }))

const listen = <T>(name: string) => (listener: (detail: T) => void) => {
  const on = (event: Event) => listener((event as CustomEvent<T>).detail)
  window.addEventListener(name, on)
  return () => window.removeEventListener(name, on)
}
export const onOpenExport = listen<ChatName[]>(EXPORT)
export const onOpenImport = listen<File[]>(IMPORT)

export const chatFileName = (title: string) => `${safeName(title)}${CHAT_FILE_ENDING}`

/** A download the browser has renamed, `(1)` and the like, still counts. */
export const isChatFileName = (name: string) => /\.sircode-chat(?: ?\(\d+\))?\.json$/i.test(name)

/** The files of a drop: chats, by their name or by how they begin, and the others. */
export async function sortDropped(files: File[]): Promise<{ chats: File[]; others: File[] }> {
  const isChat = await Promise.all(
    files.map(async (file) => {
      if (isChatFileName(file.name)) return true
      const start = await file
        .slice(0, 200)
        .text()
        .catch(() => '')
      return STARTS_AS_CHAT.test(start)
    }),
  )
  return { chats: files.filter((_, at) => isChat[at]), others: files.filter((_, at) => !isChat[at]) }
}

/** The name, or the name with a number when a file of this export has it already. */
export function freeName(name: string, taken: Set<string>): string {
  const ending = name.endsWith(CHAT_FILE_ENDING) ? CHAT_FILE_ENDING : /\.[^.]*$/.exec(name)?.[0] ?? ''
  const stem = name.slice(0, name.length - ending.length)
  let free = name
  // Windows and macOS do not tell large letters from small ones.
  for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${stem} (${n})${ending}`
  taken.add(free.toLowerCase())
  return free
}

/** Puts one file where the person wants it; false when they changed their mind. */
export type Place = (name: string, content: Blob) => Promise<boolean>

const saveOne: Place = (name, content) => {
  // On a phone it goes to the file picker in one piece.
  if (platform().saveText && content.size > MAX_UPLOAD) throw new Error('This chat is over 25 MB, too large to save on a phone. Export it on your computer.')
  return saveFile(name, content)
}

type Folder = { getFileHandle(name: string, options: { create: true }): Promise<{ createWritable(): Promise<{ write(content: Blob): Promise<void>; close(): Promise<void> }> }>; keys(): AsyncIterable<string> }

/** Where several files go: one folder asked for once, where the browser can, instead of a question for each. Null when the person gave up. */
export async function placeFor(count: number): Promise<Place | null> {
  const pick = (window as { showDirectoryPicker?: (options: object) => Promise<Folder> }).showDirectoryPicker
  if (count < 2 || !pick || platform().saveText) return saveOne
  try {
    const folder = await pick.call(window, { id: 'sircode-chats', mode: 'readwrite' })
    const taken = new Set<string>()
    // What is in the folder already stays.
    for await (const name of folder.keys()) taken.add(name.toLowerCase())
    return async (name, content) => {
      const file = await (await folder.getFileHandle(freeName(name, taken), { create: true })).createWritable()
      await file.write(content)
      await file.close()
      return true
    }
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') return null
    return saveOne
  }
}

/** Fetches a chat in one of the two forms and hands it over. Null when the person closed the question where to. */
export async function exportChat(id: string, kind: ExportKind, place: Place, taken: Set<string>): Promise<{ name: string; missingPictures: number } | null> {
  if (kind === 'markdown') {
    const page = await api<ConversationPage>(`/conversations/${id}`)
    const name = freeName(`${safeName(page.conversation.title)}.md`, taken)
    return (await place(name, new Blob([chatToMarkdown(page)], { type: 'text/markdown;charset=utf-8' }))) ? { name, missingPictures: 0 } : null
  }
  const response = await send(`/conversations/${id}/file`)
  if (!response.ok) throw await readError(response)
  const content = await response.blob()
  // The name is in the first lines of the file itself, as it was when it was written.
  const title = /"title":("(?:[^"\\]|\\.)*")/.exec(await content.slice(0, 4_000).text())?.[1]
  const name = freeName(chatFileName(title ? (JSON.parse(title) as string) : 'chat'), taken)
  return (await place(name, content)) ? { name, missingPictures: Number(response.headers.get('x-sircode-missing-pictures') ?? 0) } : null
}

/** What the list says about a file. */
export type Look = { title: string; at: number; messages: number; here: boolean } | { problem: string }

export const isKnown = async (id: string) => (await api<{ here: boolean }>(`/conversations/known/${id}`)).here

/** Reads a file only to say what is in it; nothing of it is kept. */
export async function lookAt(file: File, known: (id: string) => Promise<boolean> = isKnown): Promise<Look> {
  if (file.size > MAX_CHAT_FILE) return { problem: tooLargeFile() }
  if (isPhone() && file.size > MAX_UPLOAD) return { problem: 'This file is over 25 MB, the most a phone can send. Import it on your computer.' }
  let text: string
  try {
    text = await file.text()
  } catch {
    return { problem: 'This file could not be read. Is it still there?' }
  }
  try {
    const { chat, messages } = readChatFile(text)
    const here = /^[\w-]+$/.test(chat.id) && (await known(chat.id).catch(() => false))
    return { title: chat.title, at: chat.updatedAt || chat.createdAt, messages: messages.length, here }
  } catch (error) {
    return { problem: error instanceof ChatFileError ? error.message : 'This file could not be read.' }
  }
}

/** Sends one file; the answer is the new chat. */
export async function importFile(file: File): Promise<Conversation> {
  const response = await send('/conversations/import', { method: 'POST', body: file, headers: { 'content-type': 'application/json' } })
  if (!response.ok) throw await readError(response)
  return ((await response.json()) as { conversation: Conversation }).conversation
}
