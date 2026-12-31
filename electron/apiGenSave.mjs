// Puts the pictures of an answer where the agent asked. Their addresses come
// through a public broker, so anyone could have written them: only https is
// fetched, only what really is a picture is written, and no file is replaced.

import { mkdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

const MAX_BYTES = 50 * 1024 * 1024
const EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif']

const starts = (data, bytes, at = 0) => bytes.every((byte, i) => data[at + i] === byte)
const kindOf = (data) =>
  starts(data, [0x89, 0x50, 0x4e, 0x47]) ? '.png'
  : starts(data, [0xff, 0xd8, 0xff]) ? '.jpg'
  : starts(data, [0x47, 0x49, 0x46, 0x38]) ? '.gif'
  : starts(data, [0x52, 0x49, 0x46, 0x46]) && starts(data, [0x57, 0x45, 0x42, 0x50], 8) ? '.webp'
  : ''

/** Where to write: the folder and the start of the name. Throws for a path that will not do. */
export async function target(saveTo) {
  const full = /^~(?=$|[\\/])/.test(saveTo) ? homedir() + saveTo.slice(1) : saveTo
  if (!path.isAbsolute(full)) throw new Error('saveTo must be a full path, such as the chat’s folder and a file name.')
  const folder = /[\\/]$/.test(saveTo) || (await stat(full).then((found) => found.isDirectory(), () => false))
  if (folder) return { dir: full, name: 'image', extension: '' }
  const extension = path.extname(full)
  if (extension && !EXTENSIONS.includes(extension.toLowerCase())) throw new Error(`saveTo names a picture: ${EXTENSIONS.join(', ')}, or a folder.`)
  return { dir: path.dirname(full), name: path.basename(full, extension), extension }
}

async function download(url, signal, fetch) {
  if (!/^https:\/\//.test(url)) throw new Error('Not an https address.')
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`The server answered ${response.status}.`)
  const parts = []
  let size = 0
  for await (const part of response.body) {
    size += part.length
    if (size > MAX_BYTES) throw new Error('The file is too large.')
    parts.push(part)
  }
  return Buffer.concat(parts)
}

/** Writes under the first free name: fox.png, then fox-2.png. */
async function writeNew(dir, stem, extension, data) {
  for (let n = 1; n <= 10_000; n++) {
    const file = path.join(dir, `${stem}${n > 1 ? `-${n}` : ''}${extension}`)
    try {
      await writeFile(file, data, { flag: 'wx' })
      return file
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  throw new Error('No free file name.')
}

/**
 * The answer with each picture saved: `file` beside its `url`, or `saveError`
 * when it could not be. `answer` is one picture, a list in `images`, or both.
 */
export async function save(answer, place, { signal, fetch = globalThis.fetch } = {}) {
  const list = [...(answer.url ? [answer] : []), ...(answer.images ?? [])].map((item) => ({ ...item }))
  if (!list.length) return answer
  await mkdir(place.dir, { recursive: true })
  const saved = new Map()
  const one = async (item, index) => {
    try {
      const data = await download(item.url, signal, fetch)
      const kind = kindOf(data)
      if (!kind) throw new Error('This is not a picture.')
      const asked = place.extension.toLowerCase().replace('.jpeg', '.jpg')
      const stem = list.length > 1 ? `${place.name}-${index + 1}` : place.name
      saved.set(item.url, { file: await writeNew(place.dir, stem, asked === kind ? place.extension : kind, data) })
    } catch (error) {
      saved.set(item.url, { saveError: error.message })
    }
  }
  // A few at a time: a batch may hold thousands.
  let next = 0
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < list.length) {
      const index = next++
      await one(list[index], index)
    }
  }))
  const mark = (item) => ({ ...item, ...saved.get(item.url) })
  return { ...answer, ...(answer.url ? saved.get(answer.url) : {}), ...(answer.images ? { images: answer.images.map(mark) } : {}) }
}
