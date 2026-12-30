// Slash commands kept in files: .sircode/commands/<name>.md for the person
// (under the home folder) and for a project, and .claude/commands as well. A
// file in a subfolder is called folder:name.
//
// A command is only text for the message box. A project's may have been
// written by anyone, so its links are not followed out of the project, and
// nothing in its header but the four fields below means anything.

import { mkdir, readdir, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { decodeText, hasPrivateKey, isSecretPath } from './projectMemory.mjs'
import { headerFields, insideOf, quiet, readBytes, skillName } from './skillFiles.mjs'

export const COMMAND_CHARS = 20_000
const MAX_COMMANDS = 200
const MAX_DEPTH = 3
const FOLDERS = ['.sircode', '.claude']
/** Characters nobody sees, which could carry words the person did not read. */
const UNSEEN = /[\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\ufe00-\ufe0e\u{e0000}-\u{e01ef}]/gu
const oneLine = (text, max) => (text ?? '').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max)

/** A command file taken apart. Without a description, its first line is one. */
export function parseCommand(raw) {
  const text = raw.replace(/\r\n?/g, '\n').replace(UNSEEN, '')
  const match = /^---[ \t]*\n([\s\S]*?)\n?---[ \t]*(?:\n|$)/.exec(text)
  const fields = match ? headerFields(match[1]) : {}
  const body = (match ? text.slice(match[0].length) : text).trim()
  return {
    description: oneLine(fields.description || body.split('\n').find((line) => line.trim())?.replace(/^#+\s*/, ''), 200),
    argumentHint: oneLine(fields['argument-hint'], 120),
    model: oneLine(fields.model, 120),
    body,
  }
}

export function createCommandFiles({ home = os.homedir() } = {}) {
  async function collect(base, scope) {
    const commands = []
    const skipped = []
    const limit = await quiet(realpath(base))
    if (!limit) return { commands, skipped }
    const walk = async (folder, prefix, depth) => {
      for (const entry of ((await quiet(readdir(folder, { withFileTypes: true }))) ?? []).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.') || commands.length >= MAX_COMMANDS) continue
        const file = path.join(folder, entry.name)
        const target = await quiet(realpath(file))
        const info = target && (await quiet(stat(target)))
        if (!info) continue
        const skip = (reason) => skipped.push({ path: file, reason })
        if (info.isDirectory()) {
          const name = skillName(entry.name)
          if (name && depth < MAX_DEPTH && insideOf(limit, target)) await walk(file, `${prefix}${name}:`, depth + 1)
          continue
        }
        if (!/\.md$/i.test(entry.name) || !info.isFile()) continue
        const name = skillName(entry.name.replace(/\.md$/i, ''))
        if (!name) {
          skip('name')
          continue
        }
        if (!insideOf(limit, target)) {
          skip('outside')
          continue
        }
        if (info.size > COMMAND_CHARS * 4) {
          skip('long')
          continue
        }
        const buffer = isSecretPath(target) ? null : await quiet(readBytes(target))
        const text = buffer && decodeText(buffer)
        if (!text || hasPrivateKey(text)) {
          skip(text ? 'secret' : 'unreadable')
          continue
        }
        if (text.length > COMMAND_CHARS) {
          skip('long')
          continue
        }
        const content = text.replace(/\r\n?/g, '\n')
        commands.push({ name: prefix + name, scope, path: file, content, ...parseCommand(content) })
      }
    }
    for (const folder of FOLDERS) {
      const start = path.join(base, folder, 'commands')
      const real = await quiet(realpath(start))
      if (real && insideOf(limit, real)) await walk(start, '', 1)
      else if (real) skipped.push({ path: start, reason: 'outside' })
    }
    return { commands, skipped }
  }

  /** The project's commands first, then the person's. */
  async function list(root) {
    const project = root && (await quiet(realpath(root))) !== (await quiet(realpath(home))) ? await collect(root, 'project') : { commands: [], skipped: [] }
    const mine = await collect(home, 'user')
    return { commands: [...project.commands, ...mine.commands], skipped: [...project.skipped, ...mine.skipped] }
  }

  const find = async (root, file) => {
    const found = (await list(root)).commands.find((command) => command.path === file)
    if (!found) throw new Error('That command is not there any more.')
    return found
  }
  const unchanged = (command, previous) => {
    if (command.content !== previous) throw new Error('The file changed on disk since you opened it. Open it again to see the new text.')
  }

  /** Makes a command, or replaces the text of the one at `path`. */
  async function save(root, { scope, name, content, path: file, previous }) {
    if (typeof content !== 'string' || !parseCommand(content).body) throw new Error('Write the message this command stands for.')
    if (content.length > COMMAND_CHARS) throw new Error('That text is too long for a command.')
    if (hasPrivateKey(content)) throw new Error('A private key does not belong in a command.')
    if (file) {
      unchanged(await find(root, file), previous)
      await writeFile(file, content, 'utf8')
      return { path: file }
    }
    const base = scope === 'project' ? root : home
    if (!base) throw new Error('Choose a project.')
    const parts = String(name ?? '').split(':').map(skillName)
    if (parts.length > MAX_DEPTH || parts.some((part) => !part)) throw new Error('Give the command a name of letters, digits and hyphens.')
    const folder = path.join(base, '.sircode', 'commands', ...parts.slice(0, -1))
    const target = path.join(folder, `${parts.at(-1)}.md`)
    // Looked at before anything is made, so no link leads the new folder away.
    const limit = await realpath(base)
    for (let at = folder; at !== base; at = path.dirname(at)) {
      const real = await quiet(realpath(at))
      if (real && !insideOf(limit, real)) throw new Error('That folder leads somewhere else.')
    }
    await mkdir(folder, { recursive: true })
    await writeFile(target, content, { encoding: 'utf8', flag: 'wx' }).catch((error) => {
      throw error?.code === 'EEXIST' ? new Error('There is already a command with that name.') : error
    })
    return { path: target }
  }

  async function remove(root, { path: file, previous }) {
    unchanged(await find(root, file), previous)
    await unlink(file)
    return { path: file }
  }

  return { list, save, remove }
}
