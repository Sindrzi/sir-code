// Finding files by name and lines by what they say, for the search tools.

import { ToolError } from './toolError.mjs'

export const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** `*`, `?` and `**` against a relative path or a bare file name. */
export function globToRegExp(glob) {
  let source = ''
  for (let i = 0; i < glob.length; i++) {
    const character = glob[i]
    if (character === '*') {
      if (glob[i + 1] === '*') {
        source += '.*'
        i++
        if (glob[i + 1] === '/') i++
      } else source += '[^/]*'
    } else if (character === '?') source += '[^/]'
    else source += character.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  // Without a slash the last part of the path is enough.
  const anywhere = glob.includes('/') ? '' : '(?:[^]*/(?=[^/]*$))?'
  return new RegExp(`^${anywhere}${source}$`, 'i')
}

/** What a search looks for. Made once for all files, so a bad pattern is refused before any is read. */
export function searchPattern(query, { regex = true, wholeWord = false, caseSensitive = false } = {}) {
  const term = regex ? query : escapeRegExp(query)
  try {
    return new RegExp(wholeWord ? `\\b(?:${term})\\b` : term, caseSensitive ? '' : 'i')
  } catch {
    throw new ToolError('That regex could not be compiled.')
  }
}

/**
 * The first `limit` lines that match, in order, with `context` lines around
 * each. `query` is a text with the options of searchPattern, or its result.
 */
export function matchLines(content, query, { limit = Infinity, context = 0, ...options } = {}) {
  const pattern = query instanceof RegExp ? query : searchPattern(query, options)
  const lines = content.split('\n')
  const hits = []
  for (let index = 0; index < lines.length && hits.length < limit; index++) {
    // Long minified or data lines are not worth reporting whole.
    if (lines[index].length <= 400 && pattern.test(lines[index])) hits.push(index)
  }
  const wanted = new Map()
  for (const hit of hits) {
    for (let index = Math.max(0, hit - context); index <= Math.min(lines.length - 1, hit + context); index++) {
      if (!wanted.has(index)) wanted.set(index, false)
    }
    wanted.set(hit, true)
  }
  return [...wanted].sort(([a], [b]) => a - b).map(([index, hit]) => ({ line: index + 1, text: lines[index], hit }))
}
