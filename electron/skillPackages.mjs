// Skills installed from a public GitHub repository.
//
// The person gives an address, sees what is in it, picks, and only then are
// files written: into ~/.sircode/skills, from exactly the commit they were
// shown. A package is only ever data here. Nothing in it is run, nothing is
// marked executable, and hooks or settings it carries are not looked at.

import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'

import { diffLines } from '../src/shared/tools/edits.mjs'
import { decodeText, hasPrivateKey, isSecretPath } from './projectMemory.mjs'
import { hashOf, insideOf, parseSkill, readSource, skillFilesIn, skillName, SKILL_CHARS, SOURCE_FILE } from './skillFiles.mjs'

const LIMITS = {
  /** The archive as it is downloaded, and unpacked. */
  download: 30_000_000,
  unpacked: 120_000_000,
  entries: 10_000,
  skills: 100,
  /** One skill. */
  files: 200,
  bytes: 5_000_000,
}
const HOSTS = new Set(['api.github.com', 'codeload.github.com'])
const TIMEOUT_MS = 60_000
/** Looked at a moment ago, so installing does not download it again. */
const KEEP_MS = 10 * 60_000
const DIFF_CHARS = 30_000
const SCRIPT = /\.(?:sh|bash|zsh|ps1|bat|cmd|py|rb|pl|js|mjs|cjs|ts|php|exe|dll|so|dylib)$/i
const WINDOWS_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
const quiet = (promise) => promise.catch(() => null)
const mb = (bytes) => `${Math.round(bytes / 1_000_000)} MB`

/** `https://github.com/owner/repo`, with /tree/<ref>/<folder> when it says so. */
export function parseAddress(text) {
  const bad = new Error('Give the address of a public repository, like https://github.com/obra/superpowers.')
  const typed = String(text ?? '').trim()
  // Read before URL tidies "..", which is never part of a real address.
  if (!typed || typed.length > 500 || /(?:^|\/)\.{1,2}(?:\/|$)|[\\\s]/.test(typed)) throw bad
  let url
  try {
    url = new URL(/^github\.com\//i.test(typed) ? `https://${typed}` : typed)
  } catch {
    throw bad
  }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.password) throw bad
  let parts
  try {
    parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    throw bad
  }
  const [owner, name, kind, ref, ...folder] = parts
  const repoName = name?.replace(/\.git$/, '')
  const plain = /^[\w.-]+$/
  if (!owner || !repoName || !plain.test(owner) || !plain.test(repoName) || /^\.+$/.test(repoName) || /^[.-]/.test(owner)) throw bad
  if (kind !== undefined && (kind !== 'tree' || !ref || !/^\w[\w.+-]*$/.test(ref))) throw bad
  if (folder.some((part) => !safePart(part))) throw bad
  return { repo: `${owner}/${repoName}`, ref: ref ?? '', path: folder.join('/') }
}

const safePart = (part) =>
  // eslint-disable-next-line no-control-regex
  part !== '' && part !== '.' && part !== '..' && !/[\\:*?"<>|\u0000-\u001f\u007f]/.test(part) && !/[. ]$/.test(part) && !WINDOWS_NAME.test(part) && part.length <= 200

const textAt = (block, at, size) => {
  const end = block.indexOf(0, at)
  return block.toString('utf8', at, end < 0 || end > at + size ? at + size : end)
}
const octal = (block, at, size) => {
  const text = textAt(block, at, size).trim()
  if (text && !/^[0-7]+$/.test(text)) throw new Error('The archive from GitHub is damaged.')
  return text ? parseInt(text, 8) : 0
}
const paxFields = (body) => {
  const fields = {}
  for (let at = 0; at < body.length; ) {
    const space = body.indexOf(32, at)
    const size = Number(body.toString('utf8', at, space))
    if (space < 0 || !Number.isInteger(size) || size <= 0) break
    const [key, ...value] = body.toString('utf8', space + 1, at + size - 1).split('=')
    fields[key] = value.join('=')
    at += size
  }
  return fields
}

/**
 * The plain files of a tar archive by path, without its top folder. A path
 * that is not plainly inside the archive is dropped, and links are only named.
 */
export function readTar(buffer, maxEntries = LIMITS.entries) {
  const files = new Map()
  const links = []
  let commit = ''
  let nextPath = ''
  let count = 0
  let ended = false
  for (let at = 0; at + 512 <= buffer.length; ) {
    const header = buffer.subarray(at, at + 512)
    if (header.every((byte) => byte === 0)) {
      ended = true
      break
    }
    let sum = 0
    for (let index = 0; index < 512; index++) sum += index >= 148 && index < 156 ? 32 : header[index]
    const size = octal(header, 124, 12)
    if (sum !== octal(header, 148, 8) || at + 512 + size > buffer.length) throw new Error('The archive from GitHub is damaged.')
    if (++count > maxEntries) throw new Error('This repository has too many files to look through.')
    const body = buffer.subarray(at + 512, at + 512 + size)
    at += 512 + Math.ceil(size / 512) * 512
    const type = String.fromCharCode(header[156] || 48)
    if (type === 'g') {
      commit = paxFields(body).comment ?? commit
      continue
    }
    if (type === 'x') {
      nextPath = paxFields(body).path ?? ''
      continue
    }
    if (type === 'L') {
      nextPath = textAt(body, 0, body.length)
      continue
    }
    const prefix = textAt(header, 345, 155)
    const full = nextPath || (prefix ? `${prefix}/` : '') + textAt(header, 0, 100)
    nextPath = ''
    if (type !== '0' && type !== '1' && type !== '2') continue
    const parts = full.split('/').slice(1)
    if (!parts.length || full.startsWith('/') || parts.some((part) => !safePart(part))) continue
    if (type === '0') files.set(parts.join('/'), body)
    else links.push(parts.join('/'))
  }
  if (!ended) throw new Error('The archive from GitHub is damaged.')
  return { files, links, commit }
}

/** A licence is only named when its text says which one it is. */
export function licenceName(text) {
  if (!text.trim()) return ''
  if (/Apache License\s+Version 2\.0/i.test(text)) return 'Apache-2.0'
  if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(text)) return 'AGPL'
  if (/GNU LESSER GENERAL PUBLIC LICENSE/i.test(text)) return 'LGPL'
  if (/GNU GENERAL PUBLIC LICENSE/i.test(text)) return 'GPL'
  if (/Mozilla Public License/i.test(text)) return 'MPL'
  if (/Permission is hereby granted, free of charge, to any person/i.test(text)) return 'MIT'
  if (/Permission to use, copy, modify, and\/or distribute this software/i.test(text)) return 'ISC'
  if (/Redistribution and use in source and binary forms/i.test(text)) return 'BSD'
  if (/This is free and unencumbered software/i.test(text)) return 'Unlicense'
  if (/all rights reserved/i.test(text)) return 'All rights reserved'
  return 'Other'
}

const licenceIn = (files, folder) => {
  const prefix = folder ? `${folder}/` : ''
  for (const [file, body] of files) if (file.startsWith(prefix) && /^licen[cs]e(?:\.(?:md|txt))?$/i.test(file.slice(prefix.length))) return body
  return null
}

/** The skills of an archive, each with its files. */
function findSkills({ files, links }, { repo, path: root }, limits) {
  const within = root ? `${root}/` : ''
  const all = [...files.keys()].filter((file) => file.startsWith(within) && /(?:^|\/)SKILL\.md$/i.test(file)).map((file) => file.split('/').slice(0, -1).join('/'))
  // A repository's own skills are in skills/; one in tests/ is not on offer.
  const main = all.filter((folder) => folder.startsWith(`${within}skills/`))
  let folders = main.length ? main : all.length > 1 ? all.filter((folder) => folder !== root) : all
  // A skill inside a skill belongs to the outer one.
  folders = folders.filter((folder) => !folders.some((other) => other !== folder && folder.startsWith(`${other}/`)))
  const found = []
  for (const folder of folders.sort((a, b) => a.length - b.length || a.localeCompare(b))) {
    const name = skillName(folder.split('/').pop() || repo.split('/')[1])
    if (!name || found.some((skill) => skill.name === name)) continue
    const prefix = folder ? `${folder}/` : ''
    const own = new Map()
    const left = links.filter((link) => link.startsWith(prefix)).map((link) => link.slice(prefix.length))
    let bytes = 0
    for (const [file, body] of files) {
      if (!file.startsWith(prefix)) continue
      const rel = file.slice(prefix.length)
      if (rel === SOURCE_FILE) continue
      if (isSecretPath(rel) || hasPrivateKey(body.toString('latin1'))) {
        left.push(rel)
        continue
      }
      own.set(/^skill\.md$/i.test(rel) ? 'SKILL.md' : rel, body)
      bytes += body.length
    }
    const text = own.has('SKILL.md') ? decodeText(own.get('SKILL.md')) : null
    // Two names that are one file on Windows and macOS would overwrite each other.
    const clash = new Set([...own.keys()].map((file) => file.toLowerCase())).size !== own.size
    const problem =
      text === null
        ? 'Its SKILL.md cannot be read.'
        : own.size > limits.files
          ? `It has more than ${limits.files} files.`
          : bytes > limits.bytes
            ? `It is larger than ${mb(limits.bytes)}.`
            : clash
              ? 'Two of its files have the same name on some computers.'
              : ''
    found.push({ name, folder, files: own, bytes, text: text ?? '', left: left.sort(), problem })
    if (found.length >= limits.skills) break
  }
  return found.sort((a, b) => a.name.localeCompare(b.name))
}

/** Only the changed lines, with a little around them. */
function shortDiff(name, before, after) {
  const ops = diffLines(before.split('\n'), after.split('\n'))
  if (!ops) return `--- ${name}\n(almost every line changed)\n`
  const keep = new Set()
  ops.forEach((op, index) => {
    if (op.type !== 'eq') for (let near = index - 2; near <= index + 2; near++) keep.add(near)
  })
  const lines = [`--- ${name}`]
  let last = -1
  ops.forEach((op, index) => {
    if (!keep.has(index)) return
    if (last >= 0 && index > last + 1) lines.push('…')
    lines.push(`${op.type === 'add' ? '+' : op.type === 'del' ? '-' : ' '}${op.line}`)
    last = index
  })
  return `${lines.join('\n')}\n`
}

export function createSkillPackages({ home = os.homedir(), fetch: ask = (...args) => fetch(...args), limits: given = {}, now = Date.now } = {}) {
  const limits = { ...LIMITS, ...given }
  const base = path.join(home, '.sircode', 'skills')
  const kept = new Map()

  /** One GET. Redirects are followed by hand, so they cannot lead anywhere else. */
  async function get(address, accept) {
    let url = new URL(address)
    for (let hop = 0; hop < 4; hop++) {
      if (url.protocol !== 'https:' || !HOSTS.has(url.hostname)) throw new Error('GitHub sent this somewhere else, so it was not followed.')
      let response
      try {
        response = await ask(url.href, { redirect: 'manual', headers: { accept, 'user-agent': 'sir-code/1.0' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      } catch {
        throw new Error('GitHub could not be reached. Check the connection and try again.')
      }
      const next = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null
      if (next) {
        await response.body?.cancel().catch(() => {})
        url = new URL(next, url)
        continue
      }
      if (response.ok) return response
      await response.body?.cancel().catch(() => {})
      if (response.status === 404 || response.status === 422) throw new Error('There is no public repository, branch or commit at that address.')
      if (response.status === 403 || response.status === 429) throw new Error('GitHub refused the request, usually because of too many in an hour. Try again later.')
      throw new Error(`GitHub answered with an error (${response.status}). Try again later.`)
    }
    throw new Error('GitHub sent this in circles. Try again later.')
  }

  async function body(response, max) {
    const chunks = []
    let size = 0
    for await (const chunk of response.body ?? []) {
      size += chunk.length
      if (size > max) throw new Error(`This repository is too large to install from (over ${mb(max)}).`)
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }

  async function archiveOf(repo, commit) {
    const key = `${repo}@${commit}`
    const known = kept.get(key)
    if (known && now() - known.at < KEEP_MS) return known.archive
    const packed = await body(await get(`https://codeload.github.com/${repo}/tar.gz/${commit}`, '*/*'), limits.download)
    let unpacked
    try {
      unpacked = await promisify(gunzip)(packed, { maxOutputLength: limits.unpacked })
    } catch (error) {
      if (error?.code === 'ERR_BUFFER_TOO_LARGE') throw new Error(`This repository is too large to install from (over ${mb(limits.unpacked)} unpacked).`)
      throw new Error('The archive from GitHub is damaged.')
    }
    const archive = readTar(unpacked, limits.entries)
    // GitHub writes the commit into its archives.
    if (archive.commit && archive.commit !== commit) throw new Error('GitHub sent a different commit than the one asked for.')
    kept.clear()
    kept.set(key, { at: now(), archive })
    return archive
  }

  /** The skill as it is on this disk, against the one in the archive. */
  async function compare(repo, skill) {
    const folder = path.join(base, skill.name)
    const there = await quiet(lstat(folder))
    if (!there) return { state: 'new' }
    const source = there.isDirectory() ? await readSource(folder) : null
    if (!source || source.repo !== repo) return { state: 'taken' }
    const before = new Map()
    for (const file of await skillFilesIn(folder, { hidden: true })) before.set(file, await readFile(path.join(folder, file)))
    const edited = [...before].some(([file, bytes]) => source.files[file] !== hashOf(bytes)) || Object.keys(source.files).some((file) => !before.has(file))
    const after = skill.saved
    const added = [...after.keys()].filter((file) => !before.has(file))
    const removed = [...before.keys()].filter((file) => !after.has(file))
    const changed = [...after.keys()].filter((file) => before.has(file) && !before.get(file).equals(after.get(file)))
    const installed = { commit: source.commit, installedAt: source.installedAt }
    if (!added.length && !removed.length && !changed.length) return { state: 'same', installed }
    let diff = ''
    for (const file of changed) {
      const [old, next] = [decodeText(before.get(file)), decodeText(after.get(file))]
      if (old !== null && next !== null) diff += shortDiff(file, old.replace(/\r\n/g, '\n'), next.replace(/\r\n/g, '\n'))
    }
    if (diff.length > DIFF_CHARS) diff = `${diff.slice(0, DIFF_CHARS)}\n(more not shown)\n`
    return { state: 'changed', edited, installed, changes: { added, removed, changed, diff } }
  }

  async function open(address, commit) {
    const wanted = parseAddress(address)
    let pinned = commit
    if (pinned === undefined) {
      pinned = (await (await get(`https://api.github.com/repos/${wanted.repo}/commits/${encodeURIComponent(wanted.ref || 'HEAD')}`, 'application/vnd.github.sha')).text()).trim()
    }
    if (typeof pinned !== 'string' || !/^[0-9a-f]{40}$/.test(pinned)) throw new Error('GitHub did not say which commit this is. Try again later.')
    const archive = await archiveOf(wanted.repo, pinned)
    const licence = licenceIn(archive.files, '')
    const skills = findSkills(archive, wanted, limits).map((skill) => {
      const own = licenceIn(skill.files, '')
      // A licence asks to travel with what it covers.
      const saved = own || !licence ? skill.files : new Map([...skill.files, ['LICENSE', licence]])
      return { ...skill, saved, licence: licenceName((own ?? licence ?? Buffer.alloc(0)).toString('utf8')) }
    })
    return { ...wanted, commit: pinned, licence: licenceName(licence?.toString('utf8') ?? ''), skills }
  }

  /** What an address holds, compared with what is installed. Changes nothing. */
  async function look({ address }) {
    const found = await open(address)
    if (!found.skills.length) throw new Error('There are no skills (folders with a SKILL.md) at that address.')
    const names = new Set(found.skills.map((skill) => skill.name))
    const gone = []
    for (const name of await installedFrom(found.repo, found.path)) if (!names.has(name)) gone.push(name)
    return {
      repo: found.repo,
      url: `https://github.com/${found.repo}`,
      commit: found.commit,
      ref: found.ref,
      path: found.path,
      licence: found.licence,
      gone,
      skills: await Promise.all(
        found.skills.map(async (skill) => ({
          name: skill.name,
          description: parseSkill(skill.text).description,
          text: skill.text.slice(0, SKILL_CHARS),
          files: [...skill.saved.keys()].sort(),
          scripts: [...skill.files.keys()].filter((file) => SCRIPT.test(file) || skill.files.get(file).subarray(0, 2).toString() === '#!').sort(),
          bytes: skill.bytes,
          licence: skill.licence,
          left: skill.left,
          problem: skill.problem,
          ...(await compare(found.repo, skill)),
        })),
      ),
    }
  }

  async function installedFrom(repo, root) {
    const names = []
    for (const name of (await quiet(readdir(base))) ?? []) {
      if (name.startsWith('.') || !(await quiet(lstat(path.join(base, name))))?.isDirectory()) continue
      const source = await readSource(path.join(base, name))
      if (source?.repo === repo && source.root === root) names.push(name)
    }
    return names
  }

  /** ~/.sircode/skills, made if needed, and really in the home folder. */
  async function ready() {
    await mkdir(base, { recursive: true })
    if (!insideOf(await realpath(home), await realpath(base))) throw new Error('Your skills folder leads outside your home folder, so nothing is installed there.')
  }

  // One change at a time.
  let last = Promise.resolve()
  const queued = (work) => (input) => {
    const next = last.then(() => work(input))
    last = next.catch(() => null)
    return next
  }

  const namesOf = (names) => {
    if (!Array.isArray(names) || !names.length || names.length > limits.skills || names.some((name) => typeof name !== 'string' || skillName(name) !== name)) throw new Error('Choose at least one skill.')
    return [...new Set(names)]
  }

  /** Swaps a finished folder in, so a skill is never half written. */
  async function replace(name, write) {
    const target = path.join(base, name)
    const mark = randomBytes(6).toString('hex')
    const next = path.join(base, `.new-${mark}`)
    const old = path.join(base, `.old-${mark}`)
    try {
      if (write) {
        await mkdir(next)
        await write(next)
      }
      const there = await quiet(lstat(target))
      if (there) await rename(target, old)
      if (write) {
        try {
          await rename(next, target)
        } catch (error) {
          if (there) await rename(old, target)
          throw error
        }
      }
    } finally {
      await rm(next, { recursive: true, force: true }).catch(() => {})
      await rm(old, { recursive: true, force: true }).catch(() => {})
    }
  }

  const install = queued(async ({ address, commit, names }) => {
    const wanted = namesOf(names)
    if (typeof commit !== 'string') throw new Error('Look at the repository first.')
    const found = await open(address, commit)
    const chosen = wanted.map((name) => {
      const skill = found.skills.find((entry) => entry.name === name)
      if (!skill) throw new Error(`${name} is not in this repository.`)
      if (skill.problem) throw new Error(`${name} cannot be installed. ${skill.problem}`)
      return skill
    })
    await ready()
    for (const skill of chosen) {
      if ((await compare(found.repo, skill)).state === 'taken') throw new Error(`You already have another skill called ${skill.name}. Rename its folder first.`)
    }
    for (const skill of chosen) {
      await replace(skill.name, async (folder) => {
        const files = {}
        for (const [file, bytes] of skill.saved) {
          const target = path.join(folder, ...file.split('/'))
          if (!insideOf(folder, target)) throw new Error('A file in this package leads outside its folder.')
          await mkdir(path.dirname(target), { recursive: true })
          await writeFile(target, bytes, { flag: 'wx', mode: 0o644 })
          await chmod(target, 0o644).catch(() => {})
          files[file] = hashOf(bytes)
        }
        const record = { repo: found.repo, commit, ref: found.ref, root: found.path, path: skill.folder, licence: skill.licence, installedAt: now(), files }
        await writeFile(path.join(folder, SOURCE_FILE), `${JSON.stringify(record, null, 2)}\n`)
      })
    }
    return { installed: chosen.map((skill) => skill.name) }
  })

  const remove = queued(async ({ names }) => {
    const wanted = namesOf(names)
    await ready()
    for (const name of wanted) {
      const folder = path.join(base, name)
      if (!(await quiet(lstat(folder)))?.isDirectory() || !(await readSource(folder))) throw new Error(`${name} was not installed from GitHub, so it is not removed here.`)
    }
    for (const name of wanted) await replace(name, null)
    return { removed: wanted }
  })

  return { look, install, remove }
}
