// What the content of a file tells: whether it is an archive, and whether it
// holds something a secret file says.

import { gunzipSync } from 'node:zlib'

import { isSecret } from './mention-rules.mjs'

const MAX_UNPACKED = 50 * 1024 * 1024
const MAGIC = { gzip: '1f8b', zip: '504b0304', bzip2: '425a68', xz: 'fd377a585a00', zstd: '28b52ffd', '7z': '377abcaf271c', rar: '526172211a07', lz4: '04224d18' }
/** Documents and programs that are zip files by build, not packed by hand. */
const DOCUMENT = ['[Content_Types].xml', 'mimetypeapplication/', 'META-INF/MANIFEST.MF']

/** How a file is packed, by its first bytes; null when it is not. */
function packing(head) {
  const start = head.subarray(0, 6).toString('hex')
  const found = Object.entries(MAGIC).find(([, magic]) => start.startsWith(magic))
  return found?.[0] ?? (head.subarray(257, 262).toString('latin1') === 'ustar' ? 'tar' : null)
}

export function isArchive(bytes) {
  const kind = packing(bytes)
  return Boolean(kind) && !(kind === 'zip' && DOCUMENT.some((mark) => bytes.includes(mark)))
}

/** The names in a zip file, which are readable whatever it is packed with. */
function* namesInZip(bytes) {
  for (let at = bytes.indexOf('PK\x01\x02', 0, 'latin1'); at >= 0 && at + 46 <= bytes.length; at = bytes.indexOf('PK\x01\x02', at + 46, 'latin1')) yield bytes.toString('utf8', at + 46, at + 46 + bytes.readUInt16LE(at + 28))
}

const SENSITIVE = /key|token|secret|pass|pwd|credential|auth|private|dsn|cookie|salt/i

/** Remembers what secret files say, never on disk, and finds it in other files. */
export function createSecretWords() {
  const words = new Map()
  let learned = 0
  const add = (text) => {
    if (words.has(text) || words.size >= 300) return
    words.set(text, Buffer.from(text))
    learned++
  }
  const holds = (bytes) => {
    for (const word of words.values()) if (bytes.includes(word)) return true
    return false
  }
  return {
    count: () => learned,
    learn(bytes) {
      if (bytes.length > 256 * 1024 || bytes.includes(0)) return
      const text = bytes.toString('utf8')
      if (text.trim().length >= 6 && text.length <= 4096) add(text.trim())
      for (const line of text.split(/\r?\n/)) {
        const said = line.trim()
        if (!said || /^(?:#|\/\/|-----)/.test(said)) continue
        const [, name = '', raw = ''] = said.match(/^(?:export\s+)?["']?([^"'=:\s]*)["']?\s*[=:]\s*(.*?),?$/) ?? []
        const value = raw.replace(/^(["'`])(.*)\1$/, '$2')
        if (/^\w+:\/\//.test(value)) {
          if (/:\/\/[^/\s]+@/.test(value)) add(value)
        } else if (SENSITIVE.test(name) && value && !/^(?:true|false|\d{1,5})$/i.test(value)) {
          if (said.length >= 8) add(said)
          // A plain word such as "postgres" is in half of the files.
          if (value.length >= 16 || (value.length >= 8 && /[a-z]/i.test(value) && /[^a-z]/i.test(value))) add(value)
        }
        // A long run of letters and digits is a key, whatever its name.
        for (const [run] of said.matchAll(/[\w+/=-]{24,}/g)) if (/\d/.test(run) && /[a-z]/i.test(run)) add(run.replace(/^[A-Z_]+=/, ''))
      }
    },
    /** Also inside an archive. One that cannot be looked into counts, once there are secrets it may hold. */
    isIn(bytes) {
      if (!words.size) return false
      if (holds(bytes)) return true
      const kind = packing(bytes)
      if (!kind || kind === 'tar') return false
      if (kind === 'zip') return [...namesInZip(bytes)].some(isSecret)
      if (kind !== 'gzip') return true
      try {
        return holds(gunzipSync(bytes, { maxOutputLength: MAX_UNPACKED }))
      } catch {
        return true
      }
    },
  }
}
