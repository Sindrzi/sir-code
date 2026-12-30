// The words of each chat that are not sent: typed there, or given back because
// they could not be sent. They wait here until their chat is opened again,
// also when the page is loaded again meanwhile.

import { parseMentions } from '../../shared/mentions'
import { keepForReload, readKeptList } from './keptForReload'

const STORED = 'sircode:words:v1'
/** A file that was not kept on disk yet is gone with the page, so its name goes too. */
const withoutLostFiles = (text: string) => parseMentions(text).reduceRight((left, { kind, ref, start, end }) => (kind === 'attachment' && ref.startsWith('local-') ? left.slice(0, start) + left.slice(end) : left), text)
const waiting = new Map<string, string>()
for (const item of readKeptList(STORED)) {
  const [chat, text] = Array.isArray(item) ? (item as unknown[]) : []
  if (typeof chat === 'string' && typeof text === 'string') waiting.set(chat, withoutLostFiles(text))
}
const listeners = new Set<() => void>()
export const onWords = (listener: () => void): void => void listeners.add(listener)
const say = () => {
  keepForReload(STORED, [...waiting])
  listeners.forEach((listener) => listener())
}
const keyOf = (chat: string | undefined) => chat ?? ''

/** `text` before what was typed meanwhile, unless it is still there. */
export const joinWords = (text: string, typed: string): string => (!typed || typed === text ? text : `${text}\n\n${typed}`)

/** What was typed, without words that turned out to have arrived. */
export const withoutWords = (text: string, typed: string): string => (typed === text ? '' : typed.startsWith(`${text}\n\n`) ? typed.slice(text.length + 2) : typed)

/** What stands in the chat's message box now. */
export function setWords(chat: string | undefined, text: string): void {
  if (text) waiting.set(keyOf(chat), text)
  else waiting.delete(keyOf(chat))
  say()
}
export const keepWords = (chat: string | undefined, text: string): void => setWords(chat, joinWords(text, wordsFor(chat)))
export const wordsFor = (chat: string | undefined): string => waiting.get(keyOf(chat)) ?? ''
/** The person has them again and changed or sent them. */
export const dropWords = (chat: string | undefined): void => setWords(chat, '')
const forgotten = new Set<(of: (chat: string) => boolean) => void>()
/** Chats are deleted: what is still on its way to their message boxes has nowhere to go. */
export const onWordsForgotten = (listener: (of: (chat: string) => boolean) => void): void => void forgotten.add(listener)
/** The same for all of these chats. */
export function dropWordsOf(of: (chat: string) => boolean): void {
  forgotten.forEach((listener) => listener(of))
  for (const chat of [...waiting.keys()]) if (of(chat)) dropWords(chat)
}
/** Whether a chat still holds `part`, such as the address of a file attached there. */
export const inWords = (part: string): boolean => [...waiting.values()].some((text) => text.includes(part))
/** The same in every chat: a file attached in one that is not open got its address. */
export function replaceInWords(before: string, after: string): void {
  for (const [chat, text] of waiting) if (text.includes(before)) setWords(chat, text.replaceAll(before, after))
}

type Put = (text: string) => void
type Change = (update: (current: string) => string) => void
let composer: { chat: string; put: Put; take: Put; change?: Change } | null = null
/** The chat whose composer is on screen, how words get into it and out again; returns how to say it is gone. */
export const composerOpened = (chat: string | undefined, put: Put, take: Put = () => {}, change?: Change): (() => void) => {
  const mine = { chat: keyOf(chat), put, take, change }
  composer = mine
  return () => {
    if (composer === mine) composer = null
  }
}
/**
 * Into the composer when that chat is open, else for when it is opened again.
 * The page that sent them may be gone by now, and another one open in its place.
 */
export const returnWords = (chat: string | undefined, text: string): void => (composer?.chat === keyOf(chat) ? composer.put(text) : keepWords(chat, text))
/** Changes what stands in the chat's message box, on screen or not. */
export const changeWords = (chat: string, update: (current: string) => string): void => (composer?.chat === chat && composer.change ? composer.change(update) : setWords(chat, update(wordsFor(chat))))
/** Words given back that turned out to have arrived leave the message box again. */
export const takeWords = (chat: string, text: string): void => (composer?.chat === chat ? composer.take(text) : setWords(chat, withoutWords(text, wordsFor(chat))))
