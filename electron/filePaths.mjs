// Finds the file that a text in a chat names: with or without spaces, relative
// to the chat's folder, only by its name, or with a line number behind it.
// It is for the person's own clicks. The tools of the agent have their own way,
// with its rules, in agent-service.mjs.

import { readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { chatOfFile, isChatPlace } from '../src/shared/chatPlace.ts'
import { trimmed } from '../src/shared/pathText.ts'

const SKIPPED = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.cache'])
const MOST_ENTRIES = 20_000
const MOST_TIME = 1_500
const KEPT = 15_000
const MOST_MATCHES = 12

/** On another computer. Windows signs in there by itself, so only a click may go there, never a look. */
export const isNetwork = (text) => /^[\\/]{2}/.test(text) || /^file:\/\/(?!\/|localhost\/)/i.test(text)

const decoded = (text) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** The path as written, and without a line number: `a.ts:12`, `a.ts:12:3`, `a.ts#L12`, `a.ts(12)`. */
export function readings(text) {
  let raw = String(text ?? '').trim()
  if (/^file:\/\//i.test(raw)) {
    raw = decoded(raw.replace(/^file:\/\/(?:localhost(?=\/))?/i, ''))
    raw = /^\/[a-z]:/i.test(raw) ? raw.slice(1) : raw.startsWith('/') ? raw : `//${raw}`
  }
  if (!raw || raw.includes('\0')) return []
  const line = /^(.+?)(?::(\d+)(?:[:-]\d+)*|#L(\d+)(?:-L?\d+)?|\((\d+)(?:,\s*\d+)?\))$/.exec(raw)
  return [{ text: raw }, ...(line ? [{ text: line[1], line: Number(line[2] ?? line[3] ?? line[4]) }] : [])]
}

export function createPathFinder({ root, home = os.homedir(), platform = process.platform, now = Date.now }) {
  const windows = platform === 'win32'
  const same = (text) => (platform === 'linux' ? text : text.toLowerCase()).normalize('NFC')

  /** Where a path may be, best first. */
  const places = (text, folders) => {
    const forms = [text]
    if (/^~(?=[\\/]|$)/.test(text)) return [path.join(home, text.slice(1).replace(/\\/g, '/'))]
    if (windows) {
      // How Git Bash and WSL write C:\
      const unix = /^\/(?:mnt\/)?([a-z])(\/.*|$)/i.exec(text)
      if (unix) forms.push(`${unix[1]}:${unix[2] || '/'}`)
    } else if (text.includes('\\')) forms.push(text.replace(/\\/g, '/'))
    return forms.flatMap((form) => (path.isAbsolute(form) ? [path.normalize(form)] : /^[a-z]:[\\/]/i.test(form) ? [] : folders.map((folder) => path.resolve(folder, form))))
  }
  const look = async (absolute) => {
    const info = await stat(absolute).catch(() => null)
    return info ? { path: absolute, dir: info.isDirectory() } : null
  }

  const indexes = new Map()
  /** The names below a folder, with where each is. Read at most every few seconds. */
  const indexOf = (folder) => {
    const known = indexes.get(folder)
    if (known && now() - known.at < KEPT) return known.names
    const names = (async () => {
      const found = new Map()
      const end = now() + MOST_TIME
      const open = [folder]
      let count = 0
      for (let next = open.shift(); next && count < MOST_ENTRIES && now() < end; next = open.shift()) {
        for (const entry of await readdir(next, { withFileTypes: true }).catch(() => [])) {
          if (++count > MOST_ENTRIES) break
          const full = path.join(next, entry.name)
          const key = same(entry.name)
          if (!found.has(key)) found.set(key, [])
          found.get(key).push({ path: full, dir: entry.isDirectory() })
          if (entry.isDirectory() && !SKIPPED.has(entry.name)) open.push(full)
        }
      }
      return found
    })()
    indexes.set(folder, { at: now(), names })
    return names
  }
  const below = async (text, folders, chat) => {
    const parts = text.split(/[\\/]+/).filter((part) => part && part !== '.')
    if (!parts.length || parts.includes('..') || path.isAbsolute(text) || /^(?:[a-z]:|~)/i.test(text)) return []
    const tail = same(`/${parts.join('/')}`)
    for (const folder of folders) {
      const hits = ((await indexOf(folder)).get(same(parts.at(-1))) ?? []).filter((each) => {
        if (!same(each.path.replace(/\\/g, '/')).endsWith(tail)) return false
        // Two chats can both have an image.png: a name alone means the one of this chat.
        const owner = chatOfFile(path.relative(folder, each.path))
        return !owner || !chat || owner === chat.toLowerCase()
      })
      if (hits.length) return hits.slice(0, MOST_MATCHES)
    }
    return []
  }
  const foldersFor = (base) => [...new Set([...(typeof base === 'string' && base.trim() ? [isChatPlace(base.trim()) ? path.join(root, base.trim()) : path.resolve(base.trim())] : []), root])]

  /** What a path names: one match, several when only a name was given, or none. `exact`: only the very place, no file of that name elsewhere. */
  const resolve = async (text, base, chat = '', exact = false) => {
    const folders = foldersFor(base)
    const forms = readings(text)
    for (const { text: form, line } of forms) {
      for (const place of places(form, folders)) {
        const found = await look(place)
        if (found) return { matches: [found], line }
      }
    }
    for (const { text: form, line } of exact ? [] : forms) {
      const matches = await below(form, folders, chat)
      if (matches.length) return { matches, line }
    }
    return { matches: [] }
  }

  /** How much of a text is the path it starts with. Asked for each path that is drawn, so it never leaves this computer. */
  const find = async (run, base, chat = '') => {
    const text = String(run ?? '').slice(0, 1_000)
    if (isNetwork(text)) return null
    const ends = [text.length, ...[...text.matchAll(/\s+/g)].map((gap) => gap.index).reverse()].slice(0, 40)
    for (const end of ends) {
      const whole = text.slice(0, end).trimEnd()
      for (const part of new Set([trimmed(whole), whole])) {
        if (!part) continue
        const { matches } = await resolve(part, base, chat)
        if (matches.length) return { length: part.length, dir: matches.every((each) => each.dir) }
      }
    }
    return null
  }
  return { resolve, find }
}
