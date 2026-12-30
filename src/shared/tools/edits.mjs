// Changing a text and showing its lines, for the edit, read and diff tools.

import { escapeRegExp } from './search.mjs'
import { ToolError } from './toolError.mjs'

/** One exact replacement, with a whitespace-tolerant retry for indentation. */
export function replaceOnce(content, oldText, newText, replaceAll) {
  const occurrences = content.split(oldText).length - 1
  if (occurrences > 0) {
    if (occurrences > 1 && !replaceAll) return { error: 'multiple', occurrences }
    return { text: replaceAll ? content.split(oldText).join(newText) : content.replace(oldText, () => newText), occurrences, loose: false }
  }
  // The model often drops indentation; matching line by line with flexible
  // leading whitespace keeps small edits from failing on cosmetics.
  const pattern = oldText
    .split('\n')
    .map((line) => `[\\t ]*${escapeRegExp(line.trim())}[\\t ]*`)
    .join('\\n')
  const loose = new RegExp(pattern, 'g')
  const found = [...content.matchAll(loose)]
  if (!found.length) return { error: 'missing' }
  if (found.length > 1 && !replaceAll) return { error: 'multiple', occurrences: found.length }
  const indent = (match) => {
    const first = match[0].split('\n')[0]
    return first.match(/^[\t ]*/)?.[0] ?? ''
  }
  let cursor = 0
  let text = ''
  const matches = replaceAll ? found : found.slice(0, 1)
  for (const match of matches) {
    const base = indent(match)
    const replacement = newText
      .split('\n')
      .map((line, index) => (index === 0 ? line : line ? `${base}${line}` : line))
      .join('\n')
    const at = content.indexOf(match[0], cursor)
    text += content.slice(cursor, at) + replacement
    cursor = at + match[0].length
  }
  text += content.slice(cursor)
  return { text, occurrences: matches.length, loose: true }
}

/**
 * Changes exact lines, by number: replacing one line costs one line of text,
 * not the whole file. Edits are applied from the bottom up, so the numbers the
 * model read stay valid.
 */
export function editLines(content, edits) {
  const lines = content.split('\n')
  const total = lines.length
  const ops = edits.map((edit, index) => {
    const op = edit?.op ?? (edit?.content !== undefined ? 'replace' : 'delete')
    if (op === 'insert') {
      const after = Number.isInteger(edit.after_line) ? edit.after_line : 0
      if (after < 0 || after > total) throw new ToolError(`Edit ${index + 1}: after_line must be between 0 and ${total}.`)
      if (typeof edit.content !== 'string' || !edit.content) throw new ToolError(`Edit ${index + 1}: insert needs content.`)
      return { op, after, content: edit.content.split('\n'), label: `inserted ${edit.content.split('\n').length} line(s) after ${after}` }
    }
    if (op !== 'replace' && op !== 'delete') throw new ToolError(`Edit ${index + 1}: op must be replace, delete or insert.`)
    if (!Number.isInteger(edit.start_line) || edit.start_line < 1 || edit.start_line > total) {
      throw new ToolError(`Edit ${index + 1}: start_line must be between 1 and ${total}.`)
    }
    const end = Number.isInteger(edit.end_line) ? edit.end_line : edit.start_line
    if (end < edit.start_line || end > total) throw new ToolError(`Edit ${index + 1}: end_line must be between ${edit.start_line} and ${total}.`)
    if (op === 'replace' && typeof edit.content !== 'string') throw new ToolError(`Edit ${index + 1}: replace needs content (empty deletes the lines).`)
    const span = end === edit.start_line ? `line ${edit.start_line}` : `lines ${edit.start_line}-${end}`
    return {
      op,
      start: edit.start_line,
      end,
      content: op === 'replace' ? edit.content.split('\n') : [],
      label: op === 'replace' ? `replaced ${span}` : `deleted ${span}`,
    }
  })
  const ranges = ops.filter((entry) => entry.op !== 'insert').sort((a, b) => a.start - b.start)
  for (let index = 1; index < ranges.length; index++) {
    if (ranges[index].start <= ranges[index - 1].end) throw new ToolError('Edits overlap; give each one its own lines.')
  }
  const ordered = [...ops].sort((a, b) => (b.op === 'insert' ? b.after : b.end) - (a.op === 'insert' ? a.after : a.end))
  const result = [...lines]
  for (const entry of ordered) {
    if (entry.op === 'insert') result.splice(entry.after, 0, ...entry.content)
    else result.splice(entry.start - 1, entry.end - entry.start + 1, ...(entry.content ?? []))
  }
  return { text: result.join('\n'), total: result.length, labels: ops.map((entry) => entry.label) }
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

/** The lines a range means in a text of `total` lines; without an end, `count` of them. */
export function lineRange(total, { start, end, count = 120 } = {}) {
  const from = Number.isInteger(start) ? clamp(start, 1, total) : 1
  return { start: from, end: Number.isInteger(end) ? clamp(end, from, total) : Math.min(total, from + count - 1) }
}

/** Numbered lines, so a later edit_lines can name them exactly. */
export function numbered(content, range) {
  const lines = content.split('\n')
  const { start, end } = lineRange(lines.length, range)
  const width = String(end).length
  const text = lines
    .slice(start - 1, end)
    .map((line, index) => `${String(start + index).padStart(width)}| ${line}`)
    .join('\n')
  return { text, start, end, total: lines.length }
}

/**
 * A shortest edit script for two line arrays. Null when the files differ too
 * much to diff in memory; the caller then suggests another way.
 */
function myersLines(a, b) {
  const n = a.length
  const m = b.length
  if (!n && !m) return []
  const max = Math.min(800, n + m)
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace = []
  let found = -1
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[k - 1 + offset] < v[k + 1 + offset]) ? v[k + 1 + offset] : v[k - 1 + offset] + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[k + offset] = x
      if (x >= n && y >= m) {
        found = d
        break
      }
    }
  }
  if (found < 0) return null
  const ops = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const prev = trace[d]
    const k = x - y
    const prevK = k === -d || (k !== d && prev[k - 1 + offset] < prev[k + 1 + offset]) ? k + 1 : k - 1
    const prevX = prev[prevK + offset]
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      ops.push({ type: 'eq', line: a[--x] })
      y--
    }
    if (x === prevX) ops.push({ type: 'add', line: b[--y] })
    else ops.push({ type: 'del', line: a[--x] })
  }
  while (x > 0 && y > 0) {
    ops.push({ type: 'eq', line: a[--x] })
    y--
  }
  while (x > 0) ops.push({ type: 'del', line: a[--x] })
  while (y > 0) ops.push({ type: 'add', line: b[--y] })
  return ops.reverse()
}

/** Every line of both, marked eq, add or del; null when they differ too much. */
export function diffLines(a, b) {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const middle = myersLines(a.slice(start, endA), b.slice(start, endB))
  if (!middle) return null
  return [
    ...a.slice(0, start).map((line) => ({ type: 'eq', line })),
    ...middle,
    ...a.slice(endA).map((line) => ({ type: 'eq', line })),
  ]
}
