// Skills kept in folders: ~/.sircode/skills/<name>/SKILL.md for the person,
// <project>/.sircode/skills/<name>/SKILL.md for a project. The same layout
// Claude Code and other agents use.
//
// A repository is not always written by the person using it, so nothing a
// project's skill names is read outside the project, and no skill's supporting
// file is read outside its own folder, whatever links are in the way.

import { createHash } from 'node:crypto'
import { open, readFile, readdir, realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { decodeText, hasPrivateKey, isSecretPath } from './projectMemory.mjs'

export const SKILL_CHARS = 40_000
/** Where an installed skill came from; written by the installer only. */
export const SOURCE_FILE = '.sircode-source.json'
const MAX_BYTES = 1_000_000
const MAX_SKILLS = 200
const MAX_LISTED = 60
const MAX_DEPTH = 4
const DESCRIPTION_CHARS = 1_500

export const hashOf = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const quiet = (promise) => promise.catch(() => null)
export const insideOf = (folder, target) => {
  const rel = path.relative(folder, target)
  return rel === '' || !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
}
const oneLine = (text) => text.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim()

/** `My Skill` → `my-skill`: a name that can be typed after a slash. */
export const skillName = (folder) =>
  folder
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '')

/** The few header fields used here, from the small part of YAML SKILL.md files need. */
export function headerFields(header) {
  const fields = {}
  const lines = header.split('\n')
  for (let at = 0; at < lines.length; at++) {
    const match = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(lines[at])
    if (!match) continue
    let value = match[2].trim()
    const more = []
    while (at + 1 < lines.length && (/^\s+\S/.test(lines[at + 1]) || (!lines[at + 1].trim() && at + 2 < lines.length && /^\s+\S/.test(lines[at + 2])))) more.push(lines[++at].trim())
    if (/^[>|][+-]?\d?$/.test(value)) value = more.join('\n')
    else value = [value, ...more].join(' ').trim()
    const quoted = /^(["'])([\s\S]*)\1$/.exec(value)
    if (quoted) value = quoted[1] === '"' ? quoted[2].replace(/\\(["\\])/g, '$1') : quoted[2].replace(/''/g, "'")
    fields[match[1].toLowerCase()] = value
  }
  return fields
}

/** A SKILL.md taken apart. Without a description, its first paragraph is one. */
export function parseSkill(raw) {
  const text = raw.replace(/\r\n?/g, '\n')
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)
  const fields = match ? headerFields(match[1]) : {}
  const body = (match ? text.slice(match[0].length) : text).trim()
  const paragraph = body.split(/\n\s*\n/).find((part) => part.trim() && !/^\s*(?:#|```|---)/.test(part)) ?? ''
  return {
    description: oneLine(fields.description || paragraph).slice(0, DESCRIPTION_CHARS),
    /** Where the agent's catalog files it, and more words to find it by. */
    category: oneLine(fields.category || '').slice(0, 60),
    keywords: oneLine((fields.keywords || '').replace(/[[\]"']/g, '')).slice(0, 300),
    body,
    /** The author wants it started by the person only. */
    userOnly: fields['disable-model-invocation'] === 'true',
  }
}

export async function readBytes(file, limit = MAX_BYTES) {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(Math.min(limit, (await handle.stat()).size))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

const cut = (text) => (text.length > SKILL_CHARS ? `${text.slice(0, SKILL_CHARS)}\n\n[Cut: ${text.length - SKILL_CHARS} more characters. Read the file for the rest.]` : text)

/** The record of an installed skill, or null. */
export async function readSource(folder) {
  try {
    const source = JSON.parse(await readFile(path.join(folder, SOURCE_FILE), 'utf8'))
    if (!/^[\w.-]+\/[\w.-]+$/.test(source?.repo) || !/^[0-9a-f]{40}$/.test(source?.commit)) return null
    const text = (value) => (typeof value === 'string' ? value : '')
    return {
      repo: source.repo,
      url: `https://github.com/${source.repo}`,
      commit: source.commit,
      ref: text(source.ref),
      root: text(source.root),
      path: text(source.path),
      licence: text(source.licence),
      installedAt: Number(source.installedAt) || 0,
      files: source.files && typeof source.files === 'object' ? source.files : {},
    }
  } catch {
    return null
  }
}

/** Every file of a skill, relative with "/", links and hidden files left out. */
export async function skillFilesIn(folder, { hidden = false, max = Infinity } = {}) {
  const found = []
  const walk = async (dir, prefix, depth) => {
    const entries = (await quiet(readdir(dir, { withFileTypes: true }))) ?? []
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (found.length >= max) return
      if (!hidden && entry.name.startsWith('.')) continue
      const rel = prefix + entry.name
      if (entry.isDirectory() && entry.name !== 'node_modules') {
        if (hidden || depth < MAX_DEPTH) await walk(path.join(dir, entry.name), `${rel}/`, depth + 1)
      } else if (entry.isFile() && rel !== SOURCE_FILE) found.push(rel)
    }
  }
  await walk(folder, '', 1)
  return found
}

export function createSkillFiles({ home = os.homedir() } = {}) {
  /** The skills of one folder. `boundary` is what their links may not leave. */
  async function collect(base, scope, boundary) {
    const skills = []
    const skipped = []
    const limit = await quiet(realpath(boundary))
    const names = (await quiet(readdir(base))) ?? []
    for (const name of names.sort()) {
      if (name.startsWith('.') || skills.length >= MAX_SKILLS) continue
      const folder = path.join(base, name)
      const real = await quiet(realpath(folder))
      if (!real || !(await quiet(stat(real)))?.isDirectory()) continue
      const skip = (reason) => skipped.push({ path: folder, reason })
      if (!limit || !insideOf(limit, real)) {
        skip('outside')
        continue
      }
      const file = ((await quiet(readdir(real))) ?? []).find((entry) => entry.toLowerCase() === 'skill.md')
      if (!file) continue
      const target = await quiet(realpath(path.join(real, file)))
      if (!target || !insideOf(real, target)) {
        skip('outside')
        continue
      }
      const buffer = (await quiet(stat(target)))?.isFile() ? await quiet(readBytes(target)) : null
      const text = buffer && decodeText(buffer)
      if (!text || hasPrivateKey(text)) {
        skip(text ? 'secret' : 'unreadable')
        continue
      }
      const called = skillName(name)
      if (!called || skills.some((skill) => skill.name === called)) {
        skip('name')
        continue
      }
      const { description, userOnly, category, keywords } = parseSkill(text)
      const source = scope === 'user' ? await readSource(real) : null
      const files = (await skillFilesIn(real, { max: MAX_LISTED })).filter((entry) => entry !== file && !isSecretPath(entry))
      skills.push({
        id: scope === 'user' ? `user:${name}` : `project:${folder}`,
        origin: source ? 'installed' : scope,
        name: called,
        folder: name,
        description,
        category,
        keywords,
        userOnly,
        path: folder,
        chars: text.length,
        files,
        ...(source ? { source } : {}),
        real,
        file: target,
      })
    }
    return { skills, skipped }
  }

  async function find(root) {
    const own = path.join(home, '.sircode', 'skills')
    const mine = await collect(own, 'user', home)
    const theirs = root ? path.join(path.resolve(root), '.sircode', 'skills') : null
    const same = theirs && (await quiet(realpath(theirs))) === (await quiet(realpath(own)))
    const project = theirs && !same ? await collect(theirs, 'project', root) : { skills: [], skipped: [] }
    return { skills: [...project.skills, ...mine.skills], skipped: [...project.skipped, ...mine.skipped] }
  }

  /** What there is: the project's first, then the person's. Texts are read on demand. */
  async function list(root) {
    const { skills, skipped } = await find(root)
    return {
      skills: skills.map(({ real: _real, file: _file, source, ...skill }) => {
        if (!source) return skill
        const { files: _files, ...shown } = source
        return { ...skill, source: shown }
      }),
      skipped,
    }
  }

  /** A skill's text, or one of its supporting files. */
  async function read(root, id, file) {
    const skill = (await find(root)).skills.find((entry) => entry.id === id)
    if (!skill) throw new Error('There is no such skill here any more.')
    if (file === undefined || file === null || file === '') {
      return { content: cut((decodeText(await readBytes(skill.file)) ?? '').replace(/\r\n?/g, '\n')), files: skill.files, path: skill.path }
    }
    const name = String(file)
    const wanted = path.resolve(skill.real, name)
    const refuse = `${name.slice(0, 200)} is not a file of this skill.`
    if (name.includes('\0') || name.includes('\\') || path.isAbsolute(name) || /^[a-z]:/i.test(name) || !insideOf(skill.real, wanted)) throw new Error(refuse)
    const target = await quiet(realpath(wanted))
    if (!target || !insideOf(skill.real, target) || !(await quiet(stat(target)))?.isFile()) throw new Error(refuse)
    if (path.basename(target) === SOURCE_FILE) throw new Error(refuse)
    if (isSecretPath(target)) throw new Error('That file may hold a secret, so it is not read.')
    const text = decodeText(await readBytes(target))
    if (text === null) throw new Error(`${name} is not a text file. Its path is ${path.join(skill.path, name)}.`)
    if (hasPrivateKey(text)) throw new Error('That file may hold a secret, so it is not read.')
    return { content: cut(text.replace(/\r\n?/g, '\n')), files: skill.files, path: skill.path }
  }

  return { list, read }
}
