// The size, length and dates of a picture, film or sound, read from the few
// bytes at its start (or end) that say so. Which kind it is comes from the
// content, not the name. What a file does not say is left out: nothing is
// guessed, and the place a photo was taken is never read.

import { open } from 'node:fs/promises'

const HEAD = 256 * 1024
const two = (value) => String(value).padStart(2, '0')

/** A moment as the clock of this computer showed it. */
export function wallTime(ms) {
  const at = new Date(ms)
  if (!Number.isFinite(at.getTime())) return undefined
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
}

/** A film's own date, unless its clock was never set or it lies in the future. */
const recorded = (ms) => (ms > Date.UTC(1995, 0) && ms < Date.now() + 86_400_000 ? wallTime(ms) : undefined)

/** Reads part of an open file; short at its end. */
const reader = (handle, size) => async (at, length) => {
  const want = Math.max(0, Math.min(length, size - at))
  if (!want) return Buffer.alloc(0)
  const { buffer, bytesRead } = await handle.read(Buffer.alloc(want), 0, want, at)
  return buffer.subarray(0, bytesRead)
}

/** DateTimeOriginal of an EXIF block. */
function exifTaken(exif) {
  const start = exif.subarray(0, 4).toString('latin1') === 'Exif' ? 6 : 0
  const tiff = exif.subarray(start)
  const little = tiff.toString('latin1', 0, 2) === 'II'
  const u16 = (at) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at))
  const u32 = (at) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at))
  const find = (directory, tag) => {
    for (let n = 0, count = u16(directory); n < count; n++) if (u16(directory + 2 + n * 12) === tag) return directory + 2 + n * 12
    return -1
  }
  const more = find(u32(4), 0x8769)
  const entry = more < 0 ? -1 : find(u32(more + 8), 0x9003)
  if (entry < 0) return undefined
  const text = tiff.toString('latin1', u32(entry + 8), u32(entry + 8) + 19)
  const [, year, month, day, hour, minute] = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d)/.exec(text) ?? []
  return Number(year) > 0 && Number(month) > 0 ? `${year}-${month}-${day} ${hour}:${minute}` : undefined
}

async function picture(file, sharp) {
  const meta = await (await sharp())(file, { limitInputPixels: false }).metadata()
  const turned = meta.orientation >= 5
  const height = meta.pageHeight ?? meta.height
  let taken
  try {
    if (meta.exif) taken = exifTaken(meta.exif)
  } catch {
    /* a damaged block says nothing */
  }
  const durationMs = meta.pages > 1 ? (meta.delay ?? []).reduce((sum, each) => sum + each, 0) : 0
  return { width: turned ? height : meta.width, height: turned ? meta.width : height, taken, durationMs }
}

/** MP4, MOV and M4A: boxes within boxes, each with its length in front. */
async function mp4(read, size) {
  const facts = {}
  const walk = async (from, to, depth) => {
    for (let at = from, seen = 0; at + 8 <= to && seen < 2_000; seen++) {
      const head = await read(at, 16)
      if (head.length < 8) return
      let length = head.readUInt32BE(0)
      let body = at + 8
      if (length === 1 && head.length === 16) {
        length = Number(head.readBigUInt64BE(8))
        body = at + 16
      } else if (length === 0) length = to - at
      if (length < 8) return
      const type = head.toString('latin1', 4, 8)
      if (type === 'moov' || (depth && (type === 'trak' || type === 'mvex'))) await walk(body, Math.min(to, at + length), depth + 1)
      else if (type === 'mvhd') {
        const box = await read(body, 32)
        const wide = box[0] === 1
        const made = wide ? Number(box.readBigUInt64BE(4)) : box.readUInt32BE(4)
        facts.scale = box.readUInt32BE(wide ? 20 : 12)
        const units = wide ? Number(box.readBigUInt64BE(24)) : box.readUInt32BE(16)
        if (units !== 0xffffffff) facts.units = units
        // Counted from 1904.
        facts.taken = recorded(made * 1000 - 2_082_844_800_000)
      } else if (type === 'mehd') {
        const box = await read(body, 12)
        facts.fragments = box[0] === 1 ? Number(box.readBigUInt64BE(4)) : box.readUInt32BE(4)
      } else if (type === 'tkhd' && !facts.width) {
        const wide = (await read(body, 1))[0] === 1
        const box = await read(body + (wide ? 52 : 40), 44)
        const [width, height] = [box.readUInt32BE(36) / 65536, box.readUInt32BE(40) / 65536].map(Math.round)
        // Turned a quarter: the first number of the matrix is 0 and the second is not.
        const turned = box.readInt32BE(0) === 0 && box.readInt32BE(4) !== 0
        if (width && height) Object.assign(facts, turned ? { width: height, height: width } : { width, height })
      }
      if (!depth && type === 'moov') return
      at += length
    }
  }
  await walk(0, size, 0)
  const { scale, units, fragments, ...found } = facts
  return { ...found, durationMs: scale ? ((units || fragments || 0) / scale) * 1000 : 0 }
}

/** WebM and MKV: an id, a length and a body, one after another. */
function matroska(head) {
  const facts = {}
  let scale = 1_000_000
  let units = 0
  const number = (from, length) => {
    let value = 0
    for (let n = 0; n < length; n++) value = value * 256 + head[from + n]
    return value
  }
  const wide = (at) => {
    let length = 1
    for (let mask = 0x80; mask && !(head[at] & mask); mask >>= 1) length++
    return length
  }
  const walk = (from, to, video) => {
    for (let at = from; at < to; ) {
      const idLength = wide(at)
      if (idLength > 4 || at + idLength >= to) return
      const id = number(at, idLength)
      const sizeAt = at + idLength
      const sizeLength = wide(sizeAt)
      if (sizeLength > 8 || sizeAt + sizeLength > to) return
      const unknown = head[sizeAt] === (0xff >> (sizeLength - 1)) && [...head.subarray(sizeAt + 1, sizeAt + sizeLength)].every((byte) => byte === 0xff)
      const length = (head[sizeAt] & (0xff >> sizeLength)) * 256 ** (sizeLength - 1) + number(sizeAt + 1, sizeLength - 1)
      const body = sizeAt + sizeLength
      const end = unknown ? to : Math.min(to, body + length)
      if (id === 0x1f43b675) return
      if (id === 0x18538067 || id === 0x1549a966 || id === 0x1654ae6b || id === 0xae) walk(body, end)
      else if (id === 0xe0 && !facts.width) {
        const found = {}
        walk(body, end, found)
        const shown = !found.unit && found.showWidth && found.showHeight
        if (found.width && found.height) Object.assign(facts, shown ? { width: found.showWidth, height: found.showHeight } : { width: found.width, height: found.height })
      } else if (body + length <= to) {
        if (id === 0x2ad7b1) scale = number(body, length)
        else if (id === 0x4489) units = length === 4 ? head.readFloatBE(body) : head.readDoubleBE(body)
        // Nanoseconds from 2001.
        else if (id === 0x4461 && length === 8) facts.taken = recorded(Number(head.readBigInt64BE(body)) / 1e6 + Date.UTC(2001, 0))
        else if (video) {
          const name = { 0xb0: 'width', 0xba: 'height', 0x54b0: 'showWidth', 0x54ba: 'showHeight', 0x54b2: 'unit' }[id]
          if (name) video[name] = number(body, length)
        }
      }
      at = end
    }
  }
  walk(0, head.length)
  return { ...facts, durationMs: (units * scale) / 1e6 }
}

async function wav(read, size) {
  let rate = 0
  for (let at = 12, seen = 0; at + 8 <= size && seen < 200; seen++) {
    const chunk = await read(at, 24)
    if (chunk.length < 8) break
    const name = chunk.toString('latin1', 0, 4)
    const length = chunk.readUInt32LE(4)
    if (name === 'fmt ' && chunk.length >= 20) rate = chunk.readUInt32LE(16)
    // A recording that was cut off never wrote its length.
    if (name === 'data') return { durationMs: rate ? (Math.min(length || size, size - at - 8) / rate) * 1000 : 0 }
    at += 8 + length + (length % 2)
  }
  return {}
}

const flac = (head) => {
  const rate = (head[18] << 12) | (head[19] << 4) | (head[20] >> 4)
  return { durationMs: rate ? (((head[21] & 15) * 2 ** 32 + head.readUInt32BE(22)) / rate) * 1000 : 0 }
}

async function ogg(head, read, size) {
  const opus = head.indexOf('OpusHead')
  const vorbis = head.indexOf('\x01vorbis', 0, 'latin1')
  // A film has more streams, each counting in its own way.
  if (head.indexOf('theora') >= 0 || (opus < 0 && vorbis < 0)) return {}
  const end = await read(Math.max(0, size - 128 * 1024), 128 * 1024)
  const last = end.lastIndexOf('OggS')
  if (last < 0 || last + 18 > end.length || end.readUInt32LE(last + 14) !== head.readUInt32LE(14)) return {}
  const samples = Number(end.readBigInt64LE(last + 6))
  const [rate, before] = opus >= 0 ? [48_000, head.readUInt16LE(opus + 10)] : [head.readUInt32LE(vorbis + 12), 0]
  return { durationMs: rate ? ((samples - before) / rate) * 1000 : 0 }
}

const RATES = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
]
function mp3Frame(bytes, at) {
  if (at + 4 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1] & 0xe6) !== 0xe2) return null
  const version = (bytes[at + 1] >> 3) & 3
  const kbps = RATES[version === 3 ? 0 : 1][bytes[at + 2] >> 4]
  const rate = [44_100, 48_000, 32_000][(bytes[at + 2] >> 2) & 3] / { 3: 1, 2: 2, 0: 4 }[version]
  if (!kbps || !rate) return null
  const samples = version === 3 ? 1152 : 576
  return { kbps, rate, samples, mono: bytes[at + 3] >> 6 === 3, version, length: Math.floor((samples / 8) * ((kbps * 1000) / rate)) + ((bytes[at + 2] >> 1) & 1) }
}

async function mp3(head, read, size) {
  const tag = head.toString('latin1', 0, 3) === 'ID3' ? 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]) : 0
  const bytes = tag ? await read(tag, HEAD) : head
  let at = 0
  // Two frames in a row, or it is not sound.
  while (at < Math.min(bytes.length, 8_192)) {
    const frame = mp3Frame(bytes, at)
    if (frame && mp3Frame(bytes, at + frame.length)) break
    at++
  }
  const first = mp3Frame(bytes, at)
  if (!first || !mp3Frame(bytes, at + first.length)) return {}
  const info = at + 4 + (first.version === 3 ? (first.mono ? 17 : 32) : first.mono ? 9 : 17)
  if (/^(?:Xing|Info)$/.test(bytes.toString('latin1', info, info + 4)) && bytes[info + 7] & 1) return { durationMs: ((bytes.readUInt32BE(info + 8) * first.samples) / first.rate) * 1000 }
  if (bytes.toString('latin1', at + 36, at + 40) === 'VBRI') return { durationMs: ((bytes.readUInt32BE(at + 50) * first.samples) / first.rate) * 1000 }
  // One bit rate all along tells the length; a changing one with no count does not.
  for (let next = at, frame = first; frame; next += frame.length, frame = mp3Frame(bytes, next)) if (frame.kbps !== first.kbps) return {}
  return { durationMs: ((size - tag - at) * 8) / first.kbps }
}

function bmp(head) {
  return { width: Math.abs(head.readInt32LE(18)), height: Math.abs(head.readInt32LE(22)) }
}

async function look(file, size, sharp) {
  const handle = await open(file)
  try {
    const read = reader(handle, size)
    const head = await read(0, HEAD)
    const text = head.toString('latin1', 0, 16)
    if (text.startsWith('\x89PNG') || text.startsWith('\xff\xd8\xff') || text.startsWith('GIF8') || /^RIFF.{4}WEBP/s.test(text) || /^.{4}ftypavi[fs]/s.test(text)) return await picture(file, sharp)
    if (text.startsWith('BM') && head.length > 26 && head.readUInt32LE(14) >= 40 && head.readUInt32LE(14) <= 124) return bmp(head)
    if (/^.{4}(?:ftyp|moov|mdat|wide|free|skip)/s.test(text)) return await mp4(read, size)
    if (text.startsWith('\x1a\x45\xdf\xa3')) return matroska(head)
    if (/^RIFF.{4}WAVE/s.test(text)) return await wav(read, size)
    if (text.startsWith('fLaC')) return flac(head)
    if (text.startsWith('OggS')) return await ogg(head, read, size)
    if (text.startsWith('ID3') || head[0] === 0xff) return await mp3(head, read, size)
    return {}
  } finally {
    await handle.close()
  }
}

/**
 * What a file says about itself, with when it was last changed. `info` is its
 * stat, `sharp` loads the image library. Never throws.
 */
export async function fileFacts(file, info, sharp = async () => (await import('sharp')).default) {
  const found = info.isFile() ? await look(file, info.size, sharp).catch(() => ({})) : {}
  const facts = {}
  if (found.width > 0 && found.height > 0) Object.assign(facts, { width: found.width, height: found.height })
  // More than a month long is a damaged count.
  if (found.durationMs > 0 && found.durationMs < 31 * 86_400_000) facts.durationMs = Math.round(found.durationMs)
  if (found.taken) facts.taken = found.taken
  const modified = wallTime(info.mtimeMs)
  if (modified) facts.modified = modified
  return facts
}
