// Turning files the user picks into something the model can use.
//
// A small text file is handed over inline: its text becomes part of the
// message. An image travels as a data URL, so a model that can see pictures is
// shown it. Anything else — a big file, another binary, a whole folder — is
// copied into the workspace under `attachments/`, and the message says where,
// so the model reads it with its file tools. Copies are confined to the
// workspace folder, like every other tool.

import { copyFile, mkdir, readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

/** Bigger than this, or not text, and it goes to the workspace instead. */
const INLINE_MAX = 4000
/** Pictures the models accept. */
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
/** Past this a picture is copied to the workspace instead of its bytes riding along. */
const IMAGE_MAX = 25 * 1024 * 1024
/** Limits on a copied folder, so a whole drive cannot be dragged in by accident. */
const MAX_FILES = 20_000
const MAX_BYTES = 500 * 1024 * 1024
const IGNORED = new Set(['node_modules', '.git', '.cache', 'dist', '.next', '__pycache__', '.wrangler', '.venv'])

const size = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

/** The file's text when it is small and textual, otherwise null. */
async function textOf(file, info) {
  if (info.size > INLINE_MAX) return null
  const buffer = await readFile(file)
  if (buffer.subarray(0, 4096).includes(0)) return null
  const text = buffer.toString('utf8')
  // Lots of replacement characters means it was not UTF-8 text at all.
  const broken = (text.match(/\uFFFD/g) ?? []).length
  return broken > text.length * 0.02 ? null : text
}

/** A path inside `attachments/` that does not exist yet. */
async function freePath(root, name, extension = '') {
  const dir = path.join(root, 'attachments')
  await mkdir(dir, { recursive: true })
  const base = name.replace(/[<>:"/\\|?*]/g, '_').trim() || 'file'
  let candidate = path.join(dir, `${base}${extension}`)
  for (let index = 2; ; index++) {
    const taken = await stat(candidate).then(
      () => true,
      () => false,
    )
    if (!taken) return candidate
    candidate = path.join(dir, `${base}-${index}${extension}`)
  }
}

async function copyOne(root, file, info) {
  const extension = info.isDirectory() ? '' : path.extname(file)
  const target = await freePath(root, path.basename(file, extension), extension)
  if (info.isDirectory()) return copyFolder(root, file, target)
  await copyFile(file, target)
  return {
    kind: 'workspace',
    name: path.basename(file),
    size: info.size,
    path: path.relative(root, target).split(path.sep).join('/'),
    summary: size(info.size),
  }
}

async function copyFolder(root, folder, target = null) {
  const destination = target ?? (await freePath(root, path.basename(folder)))
  let files = 0
  let bytes = 0
  let skipped = 0
  const copy = async (from, to) => {
    await mkdir(to, { recursive: true })
    let entries
    try {
      entries = await readdir(from, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (IGNORED.has(entry.name)) continue
      if (files >= MAX_FILES || bytes >= MAX_BYTES) {
        skipped++
        continue
      }
      const source = path.join(from, entry.name)
      const next = path.join(to, entry.name)
      if (entry.isDirectory()) await copy(source, next)
      else if (entry.isFile()) {
        try {
          const info = await stat(source)
          if (bytes + info.size > MAX_BYTES) {
            skipped++
            continue
          }
          await copyFile(source, next)
          files++
          bytes += info.size
        } catch {
          skipped++
        }
      }
    }
  }
  await copy(folder, destination)
  return {
    kind: 'workspace',
    name: path.basename(folder),
    size: bytes,
    path: path.relative(root, destination).split(path.sep).join('/'),
    summary: `${files} ${files === 1 ? 'file' : 'files'}, ${size(bytes)}${skipped ? `, ${skipped} skipped` : ''}`,
  }
}

/** What the composer shows for a set of files the user picked. */
export async function attachPaths({ root, paths }) {
  const attached = []
  for (const item of paths) {
    const info = await stat(item).catch(() => null)
    if (!info) continue
    if (info.isDirectory()) {
      attached.push(await copyOne(root, item, info))
      continue
    }
    const mediaType = IMAGE_TYPES[path.extname(item).toLowerCase()]
    if (mediaType && info.size <= IMAGE_MAX) {
      const buffer = await readFile(item)
      attached.push({
        kind: 'image',
        name: path.basename(item),
        size: info.size,
        mediaType,
        dataUrl: `data:${mediaType};base64,${buffer.toString('base64')}`,
      })
      continue
    }
    const text = await textOf(item, info)
    if (text !== null) {
      attached.push({ kind: 'inline', name: path.basename(item), size: info.size, content: text, path: item })
    } else {
      attached.push(await copyOne(root, item, info))
    }
  }
  return attached
}

/** Moves files that arrived inline over to the workspace, when a message would get too long. */
export async function copyIntoWorkspace({ root, paths }) {
  const copied = []
  for (const item of paths) {
    const info = await stat(item).catch(() => null)
    if (!info) continue
    copied.push(await copyOne(root, item, info))
  }
  return copied
}
