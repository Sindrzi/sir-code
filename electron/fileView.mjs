// What the side panel shows of a file and saves to it, for the person's own
// clicks: text of any kind, the pages of an Office file, or the first bytes.

import { createHash } from 'node:crypto'
import { open, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** Larger files are shown in part, and not edited. */
const MOST_EDITED = 5_000_000
const SHOWN = 300_000
const MOST_OFFICE = 60_000_000
const MOST_UNPACKED = 300_000_000
const MOST_ROWS = 1_000
const MOST_COLUMNS = 60

const versionOf = (bytes) => createHash('sha256').update(bytes).digest('hex')
const BOM = '\uFEFF'

const start = async (file, length) => {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

function hexOf(bytes) {
  const rows = []
  for (let at = 0; at < bytes.length; at += 16) {
    const row = [...bytes.subarray(at, at + 16)]
    rows.push(
      `${at.toString(16).padStart(6, '0')}  ${row.map((byte) => byte.toString(16).padStart(2, '0')).join(' ').padEnd(47)}  ${row.map((byte) => (byte > 31 && byte < 127 ? String.fromCharCode(byte) : '.')).join('')}`,
    )
  }
  return rows.join('\n')
}

/** The text, and whether it can be saved again without changing anything else. */
function textOf(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes), locked: 'This file is UTF-16, so it can only be read here.' }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes), locked: 'This file is UTF-16, so it can only be read here.' }
  if (bytes.subarray(0, 8_000).includes(0)) return null
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
  } catch {
    return { text: new TextDecoder('windows-1250').decode(bytes), locked: 'This file is not UTF-8, so it can only be read here.' }
  }
}

export async function readView(file) {
  const info = await stat(file).catch(() => null)
  if (!info) throw new Error('There is no file there.')
  if (!info.isFile()) throw new Error('That is not a file.')
  const large = info.size > MOST_EDITED
  const bytes = large ? await start(file, SHOWN) : await readFile(file)
  // The cut may go through a letter.
  let end = bytes.length
  if (large) while (end > bytes.length - 4 && (bytes[end - 1] & 0xc0) === 0x80) end--
  if (large && bytes[end - 1] >= 0xc0) end--
  const read = textOf(large ? bytes.subarray(0, end) : bytes)
  if (!read) return { binary: true, hex: hexOf(bytes.subarray(0, 4_096)), size: info.size, truncated: info.size > 4_096 }
  const breaks = read.text.match(/\r?\n/g) ?? []
  const crlf = breaks.filter((each) => each.length === 2).length
  const locked = large ? 'This file is too large to edit here.' : read.locked
  return {
    text: read.text.startsWith(BOM) ? read.text.slice(1) : read.text,
    size: info.size,
    truncated: large,
    ...(locked ? { locked } : { version: versionOf(bytes) }),
    bom: read.text.startsWith(BOM),
    // The editor has only \n. A file that mixes both gets the one it has most.
    crlf: crlf > breaks.length / 2,
  }
}

/** Saves what the person typed. A file that changed meanwhile is left alone, unless `force` says so. */
export async function saveView(file, { text, version, bom = false, crlf = false, force = false }) {
  if (typeof text !== 'string') throw new Error('There is no text to save.')
  const now = await readFile(file).catch((error) => {
    if (error?.code === 'ENOENT') return null
    throw error
  })
  if (!force && (now === null || versionOf(now) !== version)) return { conflict: true }
  const lines = text.replace(/\r\n?/g, '\n')
  const bytes = Buffer.from(`${bom ? BOM : ''}${crlf ? lines.replace(/\n/g, '\r\n') : lines}`, 'utf8')
  await writeFile(file, bytes)
  return { version: versionOf(bytes), size: bytes.length }
}

export async function listView(folder) {
  // `C:` alone would be the folder this program was last in on that disk.
  const absolute = path.resolve(/^[a-z]:$/i.test(folder) ? `${folder}\\` : folder)
  const info = await stat(absolute).catch(() => null)
  if (!info?.isDirectory()) throw new Error('There is no folder there.')
  const entries = []
  for (const child of await readdir(absolute, { withFileTypes: true })) {
    const at = path.join(absolute, child.name)
    // A link to a folder is a folder here.
    const target = child.isDirectory() ? null : await stat(at).catch(() => null)
    const dir = child.isDirectory() || Boolean(target?.isDirectory())
    entries.push({ name: child.name, path: at, dir, size: dir ? 0 : (target?.size ?? 0) })
  }
  entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
  const parent = path.dirname(absolute)
  return { path: absolute, parent: parent === absolute ? null : parent, entries }
}

// --- Office files -----------------------------------------------------------

const escaped = (text) => text.replace(/[&<>"]/g, (sign) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[sign])
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const plain = (xml) =>
  xml.replace(/<[^>]*>/g, '').replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    const code = hex ? parseInt(hex, 16) : dec ? Number(dec) : 0
    return code ? (code <= 0x10ffff ? String.fromCodePoint(code) : '') : (ENTITIES[name] ?? all)
  })
const attribute = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]
const all = (xml, tag) => xml.match(new RegExp(`<${tag}(?:\\s[^>]*?)?(?:/>|>[\\s\\S]*?</${tag}>)`, 'g')) ?? []

/** Which cell styles are dates: Excel keeps a date as a number of days. */
function dateStyles(xml) {
  const own = new Set(all(xml, 'numFmt').filter((tag) => /[ymdhs]/i.test((attribute(tag, 'formatCode') ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''))).map((tag) => Number(attribute(tag, 'numFmtId'))))
  return all(/<cellXfs[\s\S]*?<\/cellXfs>/.exec(xml)?.[0] ?? '', 'xf').map((tag) => {
    const id = Number(attribute(tag, 'numFmtId'))
    return own.has(id) || (id >= 14 && id <= 22) || (id >= 45 && id <= 47)
  })
}
const dateOf = (days) => {
  const date = new Date(Math.round((days - 25_569) * 86_400) * 1_000)
  if (Number.isNaN(date.getTime())) return String(days)
  const [day, time] = date.toISOString().split('T')
  const clock = time.slice(0, 5)
  return days < 1 ? clock : clock === '00:00' ? day : `${day} ${clock}`
}
const columnOf = (cell) => [...(/^[A-Z]+/.exec(cell ?? '')?.[0] ?? '')].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1

async function sheets(part) {
  const strings = all(await part('xl/sharedStrings.xml'), 'si').map((each) => all(each.replace(/<rPh[\s\S]*?<\/rPh>/g, ''), 't').map(plain).join(''))
  const dates = dateStyles(await part('xl/styles.xml'))
  const links = new Map(all(await part('xl/_rels/workbook.xml.rels'), 'Relationship').map((tag) => [attribute(tag, 'Id'), attribute(tag, 'Target') ?? '']))
  const html = []
  for (const tag of all(await part('xl/workbook.xml'), 'sheet')) {
    const target = links.get(attribute(tag, 'r:id')) ?? ''
    const rows = all(await part(target.startsWith('/') ? target.slice(1) : `xl/${target}`), 'row')
    let cut = rows.length > MOST_ROWS
    const lines = rows.slice(0, MOST_ROWS).map((row, at) => {
      const cells = []
      for (const cell of all(row, 'c')) {
        const open = /^<c[^>]*>/.exec(cell)[0]
        const column = attribute(open, 'r') ? columnOf(attribute(open, 'r')) : cells.length
        if (column >= MOST_COLUMNS) {
          cut = true
          break
        }
        const type = attribute(open, 't')
        const value = plain(all(cell, 'v')[0] ?? '')
        cells[column] =
          type === 's' ? (strings[Number(value)] ?? '') : type === 'inlineStr' ? all(cell, 't').map(plain).join('') : type === 'b' ? (value === '1' ? 'TRUE' : 'FALSE') : value && !type && dates[Number(attribute(open, 's') ?? 0)] ? dateOf(Number(value)) : value
      }
      return `<tr><th>${attribute(/^<row[^>]*>/.exec(row)[0], 'r') ?? at + 1}</th>${Array.from(cells, (each) => `<td>${escaped(each ?? '')}</td>`).join('')}</tr>`
    })
    html.push(`<h2>${escaped(plain(attribute(tag, 'name') ?? 'Sheet'))}</h2><table>${lines.join('')}</table>${cut ? '<p class="note">Only the first rows and columns are shown.</p>' : ''}`)
  }
  return html.join('')
}

const paragraphs = (xml, tag, inner) => all(xml, tag).map((each) => (inner ? all(each, inner).map(plain).join('') : plain(each))).filter((each) => each.trim())

async function slides(zip, part) {
  const names = Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
  names.sort((a, b) => Number(/\d+/.exec(a)[0]) - Number(/\d+/.exec(b)[0]))
  const html = []
  for (const [at, name] of names.entries()) {
    html.push(`<section><h2>Slide ${at + 1}</h2>${paragraphs(await part(name), 'a:p', 'a:t').map((each) => `<p>${escaped(each)}</p>`).join('')}</section>`)
  }
  return html.join('')
}

/** An Office file as HTML. It is drawn in a frame without scripts, see OfficeView. */
export async function officeView(file) {
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) throw new Error('There is no file there.')
  if (info.size > MOST_OFFICE) throw new Error('That document is too large to show here.')
  const bytes = await readFile(file)
  const { default: JSZip } = await import('jszip')
  const zip = await JSZip.loadAsync(bytes).catch(() => {
    throw new Error('That document is damaged or locked with a password.')
  })
  const unpacked = Object.values(zip.files).reduce((sum, each) => sum + (each._data?.uncompressedSize ?? 0), 0)
  if (unpacked > MOST_UNPACKED) throw new Error('That document is too large to show here.')
  const part = async (name) => (await zip.file(name)?.async('string')) ?? ''
  const ending = path.extname(file).toLowerCase()
  if (ending === '.xlsx') return { html: await sheets(part) }
  if (ending === '.pptx') return { html: await slides(zip, part), note: 'Only the text of the slides is shown here.' }
  if (ending === '.docx') {
    const { default: mammoth } = await import('mammoth')
    const { value } = await mammoth.convertToHtml({ buffer: bytes })
    return { html: value }
  }
  const content = await part('content.xml')
  const blocks = content.match(/<text:(h|p)(?:\s[^>]*)?>[\s\S]*?<\/text:\1>/g) ?? []
  return { html: blocks.map((each) => (each.startsWith('<text:h') ? `<h2>${escaped(plain(each))}</h2>` : `<p>${escaped(plain(each))}</p>`)).join(''), note: 'Only the text is shown here.' }
}
