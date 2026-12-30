// How far a chat reaches: the folder it works in and what it does without
// asking. A chat may not hand work to something that reaches further, unless
// the person allows it.

import type { ApprovalMode } from '../shared/config'

export const WIDTH: Record<ApprovalMode, number> = { plan: 0, ask: 1, auto: 2, all: 3 }

/** Whether a folder is another one or in it, by their paths. */
function isInside(folder: string, parent: string): boolean {
  const windows = /^[a-z]:|^\\\\/i.test(parent)
  const parts = (text: string) => {
    const found: string[] = []
    for (const part of (windows ? text.toLowerCase().replace(/\\/g, '/') : text).split('/')) {
      if (part === '..') found.pop()
      else if (part && part !== '.') found.push(part)
    }
    return found
  }
  if (!windows && !folder.startsWith('/')) return false
  const own = parts(folder)
  return parts(parent).every((part, index) => own[index] === part)
}

/** Whether a folder is within another chat's; null is the whole computer, undefined an unknown place. */
export const reaches = (own: string | null, folder: string | null | undefined) => own === null || (typeof folder === 'string' && isInside(folder, own))

export const MODES: Record<ApprovalMode, string> = { ask: 'asks before each change', auto: 'works without asking except about a few things', all: 'asks about nothing', plan: 'only plans' }
export const placeOf = (folder: string | null | undefined) => (folder === undefined ? 'Its project was deleted' : `Works ${folder ? `in ${folder}` : 'on the whole computer'}`)
