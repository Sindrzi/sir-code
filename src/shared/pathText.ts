// Where a text names a file. A text alone cannot say where a path with spaces
// ends or whether "src/app" is a folder, so this only finds where one may be;
// the disk has the last word (electron/filePaths.mjs).

import { looksLikeFile } from './fileKinds.ts'

export type PathPiece = {
  text: string
  /** `sure` is a path whatever the disk says; `maybe` only if something is there. Both can have more text behind them. */
  path?: 'sure' | 'maybe'
}

/** Signs that no path has, and that end one in a text. */
const NOT_IN_PATH = '<>"|?*`\\n\\r\\t'
const NAME = "[\\p{L}\\p{M}\\p{N}_.@()+\\-\\[\\]~$!'&#=,]"
/** Not in the middle of a word, an address or another path. */
const START = '(?<![\\p{L}\\p{N}_/\\\\:.@~-])'
const WHOLE = `(?:[A-Za-z]:[\\\\/]|file://|~[\\\\/]|\\\\\\\\[\\w.-]+\\\\)`

const FULL = `${START}${WHOLE}(?:(?!${START}${WHOLE})[^${NOT_IN_PATH}])*`
/** /home/ada/x from its start to where the text cannot be a path any more. */
const ROOTED = `${START}/(?=${NAME}+/)(?:(?!${START}${WHOLE})[^${NOT_IN_PATH}])*`
/** ./x and src/x. They end at a space. */
const PART = `${START}(?:\\.{1,2}[\\\\/])?${NAME}+(?:[\\\\/]${NAME}+)*[\\\\/]?(?::\\d+)*`
const PIECE = new RegExp(`(${FULL})|(${ROOTED})|(${PART})`, 'gu')

const ENDS = /[.,;:!?…)\]}'"»”’]+$/
/** Without the punctuation of the sentence around it. A bracket that was opened inside stays. */
export function trimmed(text: string): string {
  let kept = text.trimEnd()
  for (;;) {
    const last = kept.at(-1) ?? ''
    if (!ENDS.test(last)) return kept
    const open = last === ')' ? '(' : last === ']' ? '[' : ''
    if (open && kept.split(open).length >= kept.split(last).length) return kept
    kept = kept.slice(0, -1).trimEnd()
  }
}

const worthAsking = (text: string) => {
  const parts = text.replace(/(?::\d+)+$/, '').split(/[\\/]/).filter((part) => part && part !== '.' && part !== '..')
  if (!parts.length) return false
  if (!/[\\/]/.test(text)) return looksLikeFile(parts[0]) && !/^\./.test(parts[0])
  return looksLikeFile(parts.at(-1)!) || /[\\/]$/.test(text) || /^[./]/.test(text) || parts.length > 2
}

/** Cuts a text at the places that may be paths. A `sure` piece goes on to where the path must have ended; findEnd says where. */
export function pathPieces(text: string): PathPiece[] {
  const pieces: PathPiece[] = []
  let at = 0
  const add = (piece: PathPiece) => {
    if (piece.text) pieces.push(piece)
  }
  for (const match of text.matchAll(PIECE)) {
    const path = match[1] ? 'sure' : 'maybe'
    const found = match[1] || match[2] ? match[0].trimEnd() : trimmed(match[0])
    if (match[3] && !worthAsking(found)) continue
    add({ text: text.slice(at, match.index) })
    add({ text: found, path })
    at = match.index + found.length
  }
  add({ text: text.slice(at) })
  return pieces
}

/** Where a path at the start of a text most likely ends, before the disk was asked. */
export function likelyEnd(run: string): number {
  const word = trimmed(/^\S+/.exec(run)?.[0] ?? '')
  const ending = /\.[\p{L}\p{N}]{1,10}(?::\d+)*$/u
  if (ending.test(word)) return word.length
  // The next folder or file after a space: "Jan Kowalski\lis.png".
  const further = /^.*?[\\/][^\\/]*?\.[\p{L}\p{N}]{1,10}(?=$|[\s.,;:!?…)\]}'"»”])/u.exec(run)
  return further && /[\\/]/.test(further[0].slice(word.length)) ? further[0].length : word.length
}

/** How a whole inline code or link reads as a path; null when it is none. */
export function wholePath(value: string): 'sure' | 'maybe' | null {
  const text = value.trim()
  if (!text || text.length > 1_000 || /[\n\r<>"|?*`]/.test(text)) return null
  if (new RegExp(`^${WHOLE}`, 'u').test(text)) return 'sure'
  if (/^[a-z][a-z0-9+.-]+:/i.test(text) && !/^[^:]*\.[a-z0-9]+:\d+(?::\d+)?$/i.test(text)) return null
  if (/^(?:\/\/|#|-|\$|@[^/]*$)/.test(text)) return null
  if (/[\\/]/.test(text)) return 'maybe'
  return worthAsking(text) || /^\.[\w.-]+$/.test(text) ? 'maybe' : null
}
