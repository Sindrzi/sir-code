// What a path held at one moment, as checkpoints.mjs and commandChanges.mjs
// note it: { k: 'none' | 'file' | 'link' | 'dir' | 'tree' | 'other', … }. A
// 'tree' is a folder known only as a whole, 'other' is there but not known.

import { readdir } from 'node:fs/promises'
import path from 'node:path'

/** Proven to be absent. Not having seen a path is no proof: that is 'other'. */
export const NONE = { k: 'none' }
/** Folders that tools download or generate; they are never kept. */
export const GENERATED = new Set(['node_modules', '.cache', '.next', '__pycache__', '.wrangler', '.venv', 'venv'])
/** All that tools make again, so losing it loses nothing. `.wrangler` may hold data of the person. */
export const MADE_AGAIN = new Set([...[...GENERATED].filter((name) => name !== '.wrangler'), 'dist', 'build', 'out', 'target', 'coverage', '.nuxt', '.svelte-kit', '.turbo', '.parcel-cache', '.vite', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.gradle', '.tox', '.terraform', '.dart_tool', 'Pods'])
const MADE_AGAIN_FILE = /\.(?:tsbuildinfo|pyc|log)$|^(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|Podfile\.lock|Cargo\.lock|Gemfile\.lock|composer\.lock|go\.sum|pubspec\.lock|packages\.lock\.json|\.terraform\.lock\.hcl|uv\.lock|poetry\.lock|pdm\.lock|Pipfile\.lock|gradle\.lockfile|flake\.lock)$/
/** The app's own working files. Making one is not a change to the person's files. */
export const SCRATCH = /[\\/]\.sircode(?:[\\/](?:outputs|analysis|think|tasks|models|screenshots)(?:[\\/].*)?)?$|[\\/]chats[\\/][0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:[\\/](?:analysis|screenshots)(?:[\\/].*)?)?$/

const anyCase = process.platform === 'win32' || process.platform === 'darwin'
export const keyOf = (file) => (anyCase ? file.toLowerCase() : file)
export const below = (parent, child) => child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep)
export const missing = (error) => error?.code === 'ENOENT' || error?.code === 'ENOTDIR'

/** What a path holds, in one word that changes when it does. */
export const stamp = (state) => (state ? [state.k, state.h ?? state.to ?? state.id ?? ''].join(':') : 'unknown')
/** Not every note of a file knows its mode; only a known difference in who may run it counts. */
const sameMode = (a, b) => a.m === undefined || b.m === undefined || (a.m & 0o111) === (b.m & 0o111)
export const same = (a, b) => Boolean(a && b) && a.k !== 'other' && stamp(a) === stamp(b) && sameMode(a, b)

/** Whether tools make a file or folder again; only the names from `top` down count. */
export async function isMadeAgain(top, file, isFolder = false) {
  if (!isFolder && MADE_AGAIN_FILE.test(path.basename(file))) return true
  const parts = path.relative(top, file).split(path.sep)
  if (!isFolder) parts.pop()
  for (const [at, name] of parts.entries()) {
    if (MADE_AGAIN.has(name)) return true
    if (name !== 'bin' && name !== 'obj') continue
    const beside = await readdir(path.join(top, ...parts.slice(0, at))).catch(() => [])
    if (beside.some((other) => /\.(?:csproj|sln)$/.test(other))) return true
  }
  return false
}
