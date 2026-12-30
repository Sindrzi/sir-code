// A small embedding model for search_tools: it ranks the catalog's tools by
// meaning, so "grab what the page looks like" finds web_screenshot. It runs
// on the CPU (all-MiniLM-L6-v2, quantized, about 23 MB), is downloaded on
// first use into the workspace's .sircode/models/embeddings, and is optional:
// the Worker gives it 400 ms and searches by words when it is slow or absent.

import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2'
const DTYPE = 'q8'
const POOLING = 'mean'
// Counts up when the vector file or what is embedded for a text changes.
const FORMAT = 1

/** Vectors kept under another version are computed again. The app's own version is no part of it. */
export const EMBEDDING_VERSION = [EMBEDDING_MODEL, DTYPE, POOLING, FORMAT].join('|')

const DAY_MS = 24 * 60 * 60 * 1000
// The ranker reports a use at most a day late, so a day is added to the 30.
const KEEP_MS = 31 * DAY_MS
const MAX_FILE_BYTES = 20_000_000
/** A draft this old belongs to a write that was killed. */
const DRAFT_MS = 60 * 60 * 1000
const DRAFT = /^vectors\.bin\.[0-9a-f]{12}$/
const SAVE_DELAY_MS = 500
const SAVE_RETRY_MS = 60_000

const hash = (text) => createHash('sha1').update(text).digest('hex')

const dot = (a, b) => {
  let sum = 0
  for (let index = 0; index < a.length; index++) sum += a[index] * b[index]
  return sum
}

/** The production embed function: normalized mean-pooled vectors. */
export function modelEmbed(cacheDir) {
  let extractor = null
  return async (texts) => {
    if (!extractor) {
      const { pipeline, env } = await import('@huggingface/transformers')
      env.cacheDir = cacheDir
      env.allowLocalModels = true
      extractor = await pipeline('feature-extraction', EMBEDDING_MODEL, { dtype: DTYPE, cache_dir: cacheDir })
    }
    const output = await extractor(texts, { pooling: POOLING, normalize: true })
    return output.tolist()
  }
}

const usable = (vector, length) => vector?.length === length && vector.every(Number.isFinite)

// In the file each vector is a record of its own: the text's hash, the second
// it was last used, the numbers, and a check, so damage costs only what it hit.
const HASH_BYTES = 20
const NUMBERS_AT = HASH_BYTES + 4
const CHECK_BYTES = 4
const recordBytes = (length) => NUMBERS_AT + length * 4 + CHECK_BYTES
const checkOf = (record) => createHash('sha1').update(record.subarray(0, -CHECK_BYTES)).digest().subarray(0, CHECK_BYTES)

/** Dates a record, and renews its check. */
const markUsed = (record, usedAt) => {
  record.writeUInt32LE(Math.floor(usedAt / 1000), HASH_BYTES)
  checkOf(record).copy(record, record.length - CHECK_BYTES)
  return record
}

const toRecord = (key, usedAt, vector) => {
  const record = Buffer.alloc(recordBytes(vector.length))
  record.write(key, 0, 'hex')
  vector.forEach((value, index) => record.writeFloatLE(value, NUMBERS_AT + index * 4))
  return markUsed(record, usedAt)
}

const numbersIn = (record) => Array.from({ length: (record.length - NUMBERS_AT - CHECK_BYTES) / 4 }, (_, index) => record.readFloatLE(NUMBERS_AT + index * 4))

/**
 * Keeps vectors between starts, in one file in the model's folder. `save` gets
 * the vectors that searches used; the others stay until nothing has used them
 * for 30 days. The file holds hashes and numbers, never a text.
 */
export function vectorFile(dir, version) {
  const file = path.join(dir, 'vectors.bin')
  const title = `sir-code vectors ${hash(version)} `

  /** The whole records in the file by hash; none when it is missing or not ours. */
  const read = async () => {
    const records = new Map()
    const info = await stat(file).catch(() => null)
    if (!info?.isFile() || info.size > MAX_FILE_BYTES) return records
    const bytes = await readFile(file).catch(() => Buffer.alloc(0))
    const headEnd = bytes.indexOf('\n') + 1
    const head = bytes.toString('latin1', 0, headEnd)
    const length = head.startsWith(title) ? Number(head.slice(title.length)) : 0
    if (!Number.isInteger(length) || length < 1) return records
    const size = recordBytes(length)
    for (let at = headEnd; at + size <= bytes.length; at += size) {
      const record = bytes.subarray(at, at + size)
      if (checkOf(record).equals(record.subarray(-CHECK_BYTES))) records.set(record.toString('hex', 0, HASH_BYTES), record)
    }
    return records
  }

  const write = async (vectors) => {
    const now = Date.now()
    const length = vectors.values().next().value?.length
    if (!length) return
    const size = recordBytes(length)
    const kept = await read()
    for (const [key, vector] of vectors) if (usable(vector, length)) kept.set(key, toRecord(key, now, vector))
    const usedAt = (record) => record.readUInt32LE(HASH_BYTES) * 1000
    // Noted while the clock was ahead; as it stands it would never be 30 days old.
    for (const record of kept.values()) if (usedAt(record) > now) markUsed(record, now)
    const head = Buffer.from(`${title}${length}\n`)
    const records = [...kept.values()]
      .filter((record) => record.length === size && now - usedAt(record) < KEEP_MS)
      .sort((a, b) => usedAt(b) - usedAt(a))
      .slice(0, Math.floor((MAX_FILE_BYTES - head.length) / size))
    await mkdir(dir, { recursive: true })
    const draft = `${file}.${randomBytes(6).toString('hex')}`
    try {
      await writeFile(draft, Buffer.concat([head, ...records]), { mode: 0o600, flag: 'wx' })
      // A folder in its place cannot be replaced; what somebody put in it stays.
      if ((await stat(file).catch(() => null))?.isDirectory()) await rename(file, path.join(dir, `vectors-folder-${randomBytes(6).toString('hex')}`))
      await rename(draft, file)
    } finally {
      await rm(draft, { force: true }).catch(() => {})
    }
    for (const name of await readdir(dir).catch(() => [])) {
      if (!DRAFT.test(name)) continue
      const old = path.join(dir, name)
      const info = await stat(old).catch(() => null)
      if (info?.isFile() && now - info.mtimeMs > DRAFT_MS) await rm(old, { force: true }).catch(() => {})
    }
    // Earlier versions kept the texts here, to embed them again at each start.
    await rm(path.join(dir, 'tool-docs.json'), { force: true }).catch(() => {})
  }

  let queue = Promise.resolve()
  return {
    load: async () => new Map([...(await read())].map(([key, record]) => [key, numbersIn(record)])),
    save: (vectors) => {
      const work = queue.then(() => write(vectors))
      queue = work.catch(() => {})
      return work
    },
  }
}

/**
 * Ranks documents against a query by cosine similarity of unit vectors.
 * Document vectors are kept by the hash of their text, here and in the store,
 * so a text is embedded once and each search embeds only the query.
 */
export function createRanker({ embed, store, log = () => {} }) {
  const vectors = new Map()
  let dimensions = 0
  let warmed = false
  let warming = null

  // Ready means the kept vectors are read too: a search never sees half of them.
  const warm = () => {
    warming ??= Promise.all([embed(['warm up']), store?.load().catch(() => null)])
      .then(([[probe], kept]) => {
        dimensions = probe.length
        for (const [key, vector] of kept ?? []) if (usable(vector, dimensions)) vectors.set(key, vector)
        warmed = true
      })
      .catch((error) => {
        warming = null
        throw error
      })
    return warming
  }

  // Vectors that searches used and the store has not heard of today.
  const unsaved = new Map()
  const savedAt = new Map()
  let saving = false
  let isTold = false

  const save = async () => {
    const batch = new Map(unsaved)
    try {
      await store.save(batch)
    } catch (error) {
      // The message of the error may hold a path.
      if (!isTold) log(`Tool search: its vectors could not be saved (${error?.code ?? error?.name ?? 'Error'}).`)
      isTold = true
      // The vectors stay in memory; a search after the pause tries again.
      setTimeout(() => (saving = false), SAVE_RETRY_MS).unref()
      return
    }
    for (const key of batch.keys()) {
      savedAt.set(key, Date.now())
      unsaved.delete(key)
    }
    saving = false
    if (unsaved.size) saveSoon()
  }

  const saveSoon = () => {
    if (saving) return
    saving = true
    setTimeout(save, SAVE_DELAY_MS).unref()
  }

  const noteUse = (keys) => {
    if (!store) return
    for (const key of keys) {
      // Either way: the clock may have been set back.
      const isSaved = Math.abs(Date.now() - savedAt.get(key)) < DAY_MS
      if (!isSaved && vectors.has(key)) unsaved.set(key, vectors.get(key))
    }
    if (unsaved.size) saveSoon()
  }

  // Texts being embedded right now, so searches that arrive together share
  // one pass instead of each embedding the whole tool list.
  const pending = new Map()

  const prepare = async (docs) => {
    await warm()
    const texts = new Map(docs.map((doc) => [hash(doc.text), doc.text]))
    const fresh = [...texts].filter(([key]) => !vectors.has(key) && !pending.has(key))
    if (fresh.length) {
      const pass = embed(fresh.map(([, text]) => text)).then((computed) => {
        fresh.forEach(([key], index) => {
          if (usable(computed[index], dimensions)) vectors.set(key, computed[index])
        })
      })
      for (const [key] of fresh) pending.set(key, pass)
      pass.finally(() => fresh.forEach(([key]) => pending.delete(key))).catch(() => {})
    }
    await Promise.all([...texts.keys()].map((key) => pending.get(key)).filter(Boolean))
    noteUse(texts.keys())
  }

  const rank = async (query, docs) => {
    await prepare(docs)
    const [queryVector] = await embed([query])
    return docs
      .map((doc) => ({ id: doc.id, vector: vectors.get(hash(doc.text)) }))
      .filter((doc) => doc.vector)
      .map(({ id, vector }) => ({ id, score: dot(queryVector, vector) }))
      .sort((a, b) => b.score - a.score)
  }

  return { rank, prepare, warm, ready: () => warmed }
}
