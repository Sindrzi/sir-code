// File paths where there is no disk to resolve them against: the cloud's own
// files. The computer resolves real paths itself (electron/agent-service.mjs).

import { ToolError } from './toolError.mjs'

/** The path below its root, as "a/b.txt"; the root itself is "". Throws for one that could lead out. */
export function cleanPath(path) {
  const raw = typeof path === 'string' ? path.trim() : ''
  if (!raw) throw new ToolError('A file path is required.')
  if (raw.includes('\0')) throw new ToolError('That path is not valid.')
  const parts = raw.split(/[\\/]/)
  if (!parts[0] || /^[A-Za-z]:/.test(raw) || parts.includes('..')) throw new ToolError(`"${path}" is outside this chat's folder.`)
  const clean = parts.filter((part) => part && part !== '.').join('/')
  if (/^[A-Za-z]:/.test(clean)) throw new ToolError(`"${path}" is outside this chat's folder.`)
  return clean
}
