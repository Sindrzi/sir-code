// A GitHub that lives in memory: archives are built here, byte for byte, so
// the installer can also be shown hostile ones.
import { gzipSync } from 'node:zlib'

export type Entry = { path: string; text?: string | Uint8Array; type?: string; link?: string }

const field = (header: Buffer, at: number, size: number, text: string) => header.write(text.slice(0, size), at, size, 'utf8')

export function tar(entries: Entry[], { top = 'superpowers-abc/', comment }: { top?: string; comment?: string } = {}): Buffer {
  const blocks: Buffer[] = []
  const add = (name: string, type: string, body: Buffer, link = '') => {
    const header = Buffer.alloc(512)
    field(header, 0, 100, name)
    field(header, 100, 8, '0000755\0')
    field(header, 124, 12, `${body.length.toString(8).padStart(11, '0')}\0`)
    field(header, 136, 12, '00000000000\0')
    header.fill(' ', 148, 156)
    field(header, 156, 1, type)
    field(header, 157, 100, link)
    field(header, 257, 8, 'ustar\x0000')
    const sum = header.reduce((total, byte) => total + byte, 0)
    field(header, 148, 8, `${sum.toString(8).padStart(6, '0')}\0 `)
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512))
  }
  const pax = (key: string, value: string) => {
    let size = key.length + value.length + 3
    while (`${size}`.length + Buffer.byteLength(` ${key}=${value}\n`) !== size) size = `${size}`.length + Buffer.byteLength(` ${key}=${value}\n`)
    return Buffer.from(`${size} ${key}=${value}\n`)
  }
  if (comment) add('pax_global_header', 'g', pax('comment', comment))
  for (const entry of entries) {
    const name = `${top}${entry.path}`
    if (Buffer.byteLength(name) > 100) add('PaxHeader', 'x', pax('path', name))
    add(name, entry.type ?? '0', Buffer.from(entry.text ?? ''), entry.link)
  }
  blocks.push(Buffer.alloc(1024))
  return Buffer.concat(blocks)
}

export const COMMIT_A = 'a1'.repeat(20)
export const COMMIT_B = 'b2'.repeat(20)
export const MIT = 'MIT License\n\nCopyright (c) Someone\n\nPermission is hereby granted, free of charge, to any person'
export const skillText = (name: string, description: string, body = 'Follow these steps.') => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${body}\n`

/** A fetch that knows one repository. `calls` records what was asked for. */
export function fakeGithub(repo: string, state: { commit: string; archives: Record<string, Buffer> }) {
  const calls: string[] = []
  const fetch = async (address: string | URL | Request) => {
    const url = String(address)
    calls.push(url)
    if (url.startsWith(`https://api.github.com/repos/${repo}/commits/`)) return new Response(state.commit)
    const archive = new RegExp(`^https://codeload\\.github\\.com/${repo}/tar\\.gz/([0-9a-f]{40})$`).exec(url)?.[1]
    if (archive && state.archives[archive]) return new Response(new Uint8Array(state.archives[archive]))
    return new Response('Not Found', { status: 404 })
  }
  return { fetch, calls }
}
export const archive = (entries: Entry[], comment?: string) => gzipSync(tar(entries, { comment }))
