// An account's own service for files and tools, in place of the computer's
// (env.SERVICE). A chat works in the files of its project, or in its own; a
// target is the root and the path in it, with a character between that no path has.

import { fuzzyScore, holdsPrivateKey, isSecret, safeName, SKIPPED } from '../../../electron/mention-rules.mjs'
import { isChatId, isChatPlace } from '../../shared/chatPlace'
import { IGNORED, fileTools, MAX_WHOLE_READ, size, textFacts } from '../../shared/tools/fileTools.mjs'
import { mimeFor } from '../../shared/tools/mime.mjs'
import type { createSearchApis } from '../../shared/tools/searchApis.mjs'
import { cleanPath } from '../../shared/tools/paths.mjs'
import { ToolError } from '../../shared/tools/toolError.mjs'
import { bodyOf, webTools, webUrl } from '../../shared/tools/webTools.mjs'
import type { Env } from '../env'
import type { ServiceRequest } from '../service'
import { FILE_TOOLS } from '../../shared/chatToolNames'
import { NEEDS_COMPUTER } from '../tools'
import { artifactTools } from './artifacts'
import { FileLimit, MAX_FILE, type Files } from './files'
import type { Outbound } from './outbound'

const NOT_YET = 'Not available without a computer.'
const MAX_TEXT = 300_000
const MAX_IMAGE = 10 * 1024 * 1024
const MAX_ANSWER = 400_000
const MAX_SAVED = 20_000_000
const MODEL_IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

type SearchApis = ReturnType<typeof createSearchApis>

export const projectRoot = (project: string) => `project/${project}`
export const chatRoot = (chat: string) => `chat/${chat.toLowerCase()}`

const base64 = (bytes: Uint8Array) => {
  let text = ''
  for (let at = 0; at < bytes.length; at += 32_768) text += String.fromCharCode(...bytes.subarray(at, at + 32_768))
  return btoa(text)
}
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const textOf = (bytes: Uint8Array) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)

type Options = {
  files: Files
  outbound: Outbound
  search: Pick<SearchApis, 'search' | 'list' | 'save' | 'test'>
  /** The project a chat is in. */
  projectOf(chat: string): Promise<string | null>
  /** Where the phone asks for a file. */
  fileUrl(root: string, path: string): string
}
type Input = Record<string, any>

export function cloudService({ files, outbound, search, projectOf, fileUrl }: Options): NonNullable<Env['SERVICE']> {
  const rootOf = async (chat: unknown) => {
    if (!isChatId(chat)) throw new ToolError('Only a chat has files here.')
    const project = await projectOf(chat)
    return project ? projectRoot(project) : chatRoot(chat)
  }

  const at = (target: string) => {
    const cut = target.indexOf('\0')
    return [target.slice(0, cut), target.slice(cut + 1)] as const
  }
  const inside = (root: string, given: unknown, { folder = false } = {}) => {
    const raw = typeof given === 'string' ? given.trim() : ''
    if (!raw && folder && typeof given === 'string') return `${root}\0`
    if (/^~(?:[\\/]|$)/.test(raw)) throw new ToolError('There is no home folder here. Use a path in the files of this chat.')
    const path = cleanPath(given)
    if (!isChatPlace(path)) return `${root}\0${path}`
    const [, chat, ...rest] = path.split('/')
    return `${chatRoot(chat)}\0${rest.join('/')}`
  }
  const display = (root: string, target: string) => {
    const [own, path] = at(target)
    return own === root ? path || '.' : `chats/${own.slice('chat/'.length)}${path ? `/${path}` : ''}`
  }
  const look = (target: string) => {
    const found = files.find(...at(target))
    return found && { folder: found.folder === true, bytes: found.bytes }
  }
  const bytesOf = (target: string) => {
    const bytes = files.read(...at(target))
    if (!bytes) throw new ToolError('There is no such file.')
    return bytes
  }
  /** A file on the way to a path cannot be a folder too. */
  const write = (target: string, bytes: Uint8Array) => {
    const [root, path] = at(target)
    const parts = path.split('/')
    for (let depth = 1; depth < parts.length; depth++) {
      const above = parts.slice(0, depth).join('/')
      const there = files.find(root, above)
      if (there && !there.folder) throw new ToolError(`${above} is a file, so nothing can be in it.`)
    }
    files.write(root, path, bytes)
  }

  /** A folder stays when the last of it goes, as on a disk. */
  const keepFolder = (root: string, path: string) => {
    const above = path.slice(0, Math.max(0, path.lastIndexOf('/')))
    if (above && !files.find(root, above)) files.makeFolder(root, above)
  }

  type Entry = { rel: string; dir: boolean; absolute: string; bytes?: number }
  /** In the order of the computer's walk: folders first, by name, each with what is in it. */
  const walk = (_root: string, start: string, { depth = Infinity, limit = 400 } = {}) => {
    const [root, folder] = at(start)
    type Node = { bytes: number | null; inside: Map<string, Node> }
    const top: Node = { bytes: null, inside: new Map() }
    for (const entry of files.list(root, folder)) {
      const parts = entry.path.slice(folder ? folder.length + 1 : 0).split('/')
      let node = top
      for (const [index, part] of parts.entries()) {
        let next = node.inside.get(part)
        if (!next) node.inside.set(part, (next = { bytes: index === parts.length - 1 && !entry.folder ? entry.bytes : null, inside: new Map() }))
        node = next
      }
    }
    const entries: Entry[] = []
    let truncated = false
    const visit = (node: Node, level: number, prefix: string) => {
      const children = [...node.inside].sort(([a, x], [b, y]) => Number(y.bytes === null) - Number(x.bytes === null) || a.localeCompare(b))
      for (const [name, child] of children) {
        if (IGNORED.has(name)) continue
        if (entries.length >= limit) return void (truncated = true)
        const rel = prefix ? `${prefix}/${name}` : name
        const absolute = `${root}\0${folder ? `${folder}/` : ''}${rel}`
        if (child.bytes !== null) entries.push({ rel, dir: false, absolute, bytes: child.bytes })
        else {
          entries.push({ rel, dir: true, absolute })
          if (level < depth) visit(child, level + 1, rel)
        }
      }
    }
    visit(top, 1, '')
    return { entries, truncated, others: false }
  }

  const toolsFor = (limit: number) => {
    const cut = (text: string, most = MAX_ANSWER) => {
      const room = Math.max(limit, 0) || most
      return text.length > room ? `${text.slice(0, room)}\n… [cut: ${text.length - room} more characters]` : text
    }
    const asked = { send: outbound, open: outbound, headersFor: async () => [], cut }
    return {
      ...fileTools({
        inside, display, look, bytesOf, walk, cut,
        nameIn: (_root: string, entry: Entry) => entry.rel,
        where: (root: string) => `Workspace folder: the files of this ${root.startsWith('project/') ? 'project' : 'chat'}`,
        write: (target: string, text: string) => write(target, new TextEncoder().encode(text)),
        hide: (text: string) => text,
      }),
      ...webTools(asked),
      ...artifactTools({ inside, display, look, bytesOf, write, walk, changedAt: (target) => files.find(...at(target))?.changedAt ?? 0, remove: (target) => void files.remove(...at(target)) }),
      file_info: fileInfo,
      create_dir: createDir,
      move_file: moveFile,
      delete_file: deleteFile,
      download_file: download,
      web_search: webSearch,
    } as Record<string, (root: string, input: Input) => string | Promise<string>>
  }

  async function fileInfo(root: string, input: Input) {
    const target = inside(root, input.path)
    const [own, path] = at(target)
    const found = files.find(own, path)
    const name = display(root, target)
    if (!found) throw new ToolError(`There is no file or folder at ${name}.`)
    const lines = [
      `Path: ${name}`,
      `Type: ${found.folder ? 'folder' : 'file'}`,
      `Size: ${size(found.bytes)} (${found.bytes} bytes)`,
      `Modified: ${new Date(found.changedAt).toISOString()}`,
      `MIME: ${found.folder ? 'inode/directory' : mimeFor(path)}`,
    ]
    if (found.folder) return [...lines, `Entries: ${walk(root, target, { depth: 1, limit: 100_000 }).entries.length}`].join('\n')
    const bytes = bytesOf(target)
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
    lines.push(`SHA-256: ${[...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`)
    return [...lines, ...(bytes.length <= MAX_WHOLE_READ ? textFacts(bytes) : [])].join('\n')
  }

  function createDir(root: string, input: Input) {
    const target = inside(root, input.path, { folder: true })
    const there = look(target)
    if (there && !there.folder) throw new ToolError(`${display(root, target)} is a file.`)
    files.makeFolder(...at(target))
    return `${there ? 'Folder already existed' : 'Created folder'} ${display(root, target)}/`
  }

  function moveFile(root: string, input: Input) {
    const from = inside(root, input.from)
    const to = inside(root, input.to)
    const [[fromRoot, source], [toRoot, wanted]] = [at(from), at(to)]
    if (!source || !wanted) throw new ToolError('The workspace folder itself cannot be moved.')
    const [a, b] = [display(root, from), display(root, to)]
    const there = look(from)
    if (!there) throw new ToolError(`There is nothing at ${a}.`)
    if (from === to) throw new ToolError(`${a} is already there.`)
    if (to.startsWith(`${from}/`)) throw new ToolError(`${a} cannot be moved into itself.`)
    if (from.startsWith(`${to}/`)) throw new ToolError(`${a} is inside ${b}, so it cannot take its place. Move it somewhere else first.`)
    const target = look(to)
    if (target) {
      if (input.overwrite !== true) throw new ToolError(`${b} already exists; pass overwrite: true to replace it.`)
      if (target.folder && !there.folder) throw new ToolError(`${b} is a folder.`)
    }
    if (fromRoot === toRoot) files.move(fromRoot, source, wanted)
    else {
      // Between a project and the chat's own folder.
      if (there.folder) throw new ToolError('Only single files can be moved between the folder of a chat and its project.')
      write(to, bytesOf(from))
      files.remove(fromRoot, source)
    }
    keepFolder(fromRoot, source)
    return `Moved ${a} → ${b}.`
  }

  function deleteFile(root: string, input: Input) {
    const target = inside(root, input.path, { folder: true })
    const [own, path] = at(target)
    if (!path) throw new ToolError('The workspace folder itself cannot be deleted.')
    const there = look(target)
    const name = display(root, target)
    if (!there) throw new ToolError(`There is nothing at ${name}.`)
    const children = there.folder ? walk(root, target, { depth: 1, limit: 100_000 }).entries.length : 0
    if (children && input.recursive !== true) throw new ToolError(`${name} is a folder with ${children} entries; pass recursive: true to delete it and everything in it.`)
    files.remove(own, path)
    keepFolder(own, path)
    return there.folder ? (children ? `Deleted folder ${name}/ and its contents.` : `Deleted empty folder ${name}/.`) : `Deleted ${name}.`
  }

  async function download(root: string, input: Input) {
    const url = webUrl(input.url)
    const target = inside(root, input.path)
    const name = display(root, target)
    const there = look(target)
    if (there?.folder) throw new ToolError(`${name} is a folder.`)
    if (there && input.overwrite !== true) throw new ToolError(`${name} already exists; pass overwrite: true to replace it.`)
    const response = await outbound(url, { signal: AbortSignal.timeout(60_000), headers: { 'user-agent': 'sir-code/1.0' } }).catch((error) => {
      throw error instanceof ToolError ? error : new ToolError('The file could not be downloaded.')
    })
    if (!response.ok) throw new ToolError(`The server answered ${response.status}.`)
    const declared = Number(response.headers.get('content-length') || 0)
    if (declared > MAX_FILE) {
      await response.body?.cancel().catch(() => {})
      throw new ToolError(`That file is ${size(declared)}; the limit is ${size(MAX_FILE)}.`)
    }
    const chunks: Uint8Array[] = []
    try {
      for await (const chunk of bodyOf(response, MAX_FILE)) chunks.push(chunk)
    } catch (error) {
      throw new ToolError(error instanceof ToolError ? `${error.message} Nothing was saved.` : 'The download broke off before it was complete. Nothing was saved.')
    }
    const bytes = new Uint8Array(await new Blob(chunks as BlobPart[]).arrayBuffer())
    write(target, bytes)
    return `Downloaded ${name} — ${size(bytes.length)}${declared ? '' : ' (size unknown to the server)'}.`
  }

  async function webSearch(_root: string, input: Input) {
    const query = typeof input.query === 'string' ? input.query.trim() : ''
    if (!query) throw new ToolError('A search query is required.')
    const site = typeof input.site === 'string' ? input.site.trim().replace(/^site:/i, '') : ''
    const whole = site ? `${query} site:${site}` : query
    const max = Math.min(10, Math.max(1, Number(input.max_results) || 6))
    try {
      return await search.search({ query: whole, max, depth: input.depth === 'deep' ? 'deep' : 'auto' })
    } catch (error) {
      // The provider's own words could quote the key.
      throw error instanceof ToolError ? error : new ToolError('The search did not work. Try again, or open a page you know with fetch_url.')
    }
  }

  const tool = async ({ name, input, chat, full }: Input) => {
    if (!FILE_TOOLS.includes(name)) return { error: NEEDS_COMPUTER }
    return { output: await toolsFor(full === true ? MAX_SAVED : 0)[name]!(await rootOf(chat), input && typeof input === 'object' ? input : {}) }
  }

  const aboutFile = (root: string, target: string) => {
    const [own, path] = at(target)
    // The time makes it another address once the file changes, so no old picture is shown.
    const url = `${fileUrl(own, path)}?v=${files.find(own, path)?.changedAt ?? 0}`
    return { path: display(root, target), name: nameOf(path), bytes: look(target)!.bytes, mediaType: mimeFor(path).split(';')[0]!, url, downloadUrl: url }
  }
  const isFile = (root: string, target: string) => {
    if (look(target)?.folder !== false) throw new ToolError(`There is no file at ${display(root, target)}.`)
  }

  const binary = async ({ action, path, chat, dataUrl, region, bytes: limit }: Input) => {
    const root = await rootOf(chat)
    if (action === 'place') {
      try {
        return void inside(root, path), {}
      } catch (error) {
        return { refused: (error as Error).message }
      }
    }
    const target = inside(root, path)
    if (action === 'read') {
      isFile(root, target)
      const { name, mediaType, bytes } = aboutFile(root, target)
      return { name, mediaType, bytes, dataUrl: `data:${mediaType};base64,${base64(bytesOf(target))}` }
    }
    if (action === 'picture') {
      isFile(root, target)
      const { mediaType, bytes } = aboutFile(root, target)
      const most = Math.min(Number(limit) || MAX_IMAGE, MAX_IMAGE)
      // Nothing here can cut or shrink a picture; a program on the phone can.
      if (region && Object.keys(region).length) return { error: 'A part of a picture cannot be taken here. Cut it out with run_python first and give that file.' }
      if (!MODEL_IMAGES.has(mediaType)) return { error: `${display(root, target)} is not a PNG, JPEG, GIF or WebP picture. Convert it with run_python first.` }
      if (bytes > most) return { error: `${display(root, target)} is ${size(bytes)}; at most ${size(most)} can be sent. Make a smaller copy with run_python and give that file.` }
      return { dataUrl: `data:${mediaType};base64,${base64(bytesOf(target))}` }
    }
    if (action !== 'write') return { error: NOT_YET }
    if (typeof dataUrl !== 'string' || !/^data:(image|audio)\/[\w.+-]+;base64,/.test(dataUrl)) return { error: 'Only image or audio data can be saved this way.' }
    const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), (char) => char.charCodeAt(0))
    if (!bytes.length) return { error: 'That file is empty.' }
    write(target, bytes)
    const { path: shown, mediaType } = aboutFile(root, target)
    return { output: `Saved ${shown} (${size(bytes.length)}).`, path: shown, bytes: bytes.length, mediaType }
  }

  const attach = async ({ path, chat }: Input) => {
    const root = await rootOf(chat)
    const target = inside(root, path)
    isFile(root, target)
    const about = aboutFile(root, target)
    const [kind] = about.mediaType.split('/')
    return { ...about, kind: ['image', 'video', 'audio'].includes(kind) ? kind : about.mediaType === 'application/pdf' ? 'pdf' : 'file' }
  }

  /** What the @ menu offers: never what was made or downloaded by programs, nor files with keys. */
  const offered = (root: string, folder = '') => walk(root, `${root}\0${folder}`, { limit: 20_000 }).entries.filter(({ rel }) => !rel.split('/').some((part) => SKIPPED.has(part.toLowerCase())) && !isSecret(rel))

  const mentions = async (input: Input) => {
    const root = await rootOf(input.chat)
    if (input.action === 'search') {
      const query = typeof input.q === 'string' ? input.q.slice(0, 200) : ''
      const found = offered(root)
        .map(({ rel, dir }) => ({ path: dir ? `${rel}/` : rel, dir, score: fuzzyScore(query, nameOf(rel), rel) }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      return { files: found.slice(0, Math.min(50, Math.max(1, Number(input.limit) || 8))).map(({ path, dir }) => ({ path, dir })), truncated: false, artifacts: [] }
    }
    if (input.kind === 'artifact') return { error: 'That artifact no longer exists.' }
    const target = inside(root, input.path, { folder: true })
    const there = look(target)
    if (!there) return { error: 'It no longer exists.' }
    if (isSecret(at(target)[1])) return { error: 'That file holds keys or passwords, so it is never shared.' }
    const about = aboutFile(root, target)
    if (there.folder) {
      const names = offered(...at(target)).filter(({ rel }) => !rel.includes('/')).map(({ rel, dir }) => (dir ? `${rel}/` : rel))
      return { type: 'folder', path: about.path, name: about.name, bytes: 0, listing: names.slice(0, 200), truncated: names.length > 200 }
    }
    if (about.mediaType.startsWith('image/') && about.mediaType !== 'image/svg+xml') {
      const wanted = input.image === true && MODEL_IMAGES.has(about.mediaType) && about.bytes <= MAX_IMAGE
      return { type: 'image', ...about, ...(wanted ? { dataUrl: `data:${about.mediaType};base64,${base64(bytesOf(target))}` } : {}) }
    }
    const bytes = bytesOf(target).subarray(0, MAX_TEXT)
    if (/^(?:video|audio)\//.test(about.mediaType) || about.mediaType === 'application/pdf' || bytes.subarray(0, 8000).includes(0)) return { type: 'binary', ...about }
    const text = textOf(bytes)
    if (holdsPrivateKey(text)) return { error: 'That file holds keys or passwords, so it is never shared.' }
    return { type: 'text', ...about, ...(input.content === true ? { content: text.replace(/\uFFFD$/, ''), truncated: about.bytes > MAX_TEXT } : {}) }
  }

  const upload = async (address: URL, body: BodyInit | undefined) => {
    const chat = address.searchParams.get('chat')
    if (!isChatId(chat)) return { error: 'Only a chat has files here.' }
    const name = safeName(address.searchParams.get('name'))
    if (isSecret(name)) return { error: 'That file holds keys or passwords, so it is never shared.' }
    const bytes = new Uint8Array(await new Response(body).arrayBuffer())
    const root = chatRoot(chat)
    const dot = name.lastIndexOf('.')
    const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
    let target = ''
    for (let n = 1; !target || look(target); n++) target = `${root}\0attachments/${n === 1 ? name : `${stem}-${n}${ending}`}`
    write(target, bytes)
    // Named from anywhere, as the computer names it by its whole path.
    const { name: kept, mediaType, url } = aboutFile('', target)
    return { path: display('', target), name: kept, bytes: bytes.length, mediaType, url }
  }

  /** What a program on the phone finds in its folder: the files of the chat, and of its project. */
  const jobFiles = async ({ chat }: Input) => {
    const root = await rootOf(chat)
    const roots = [...new Set([root, chatRoot(chat as string)])]
    const all = roots.flatMap((each) => files.list(each).filter((entry) => !entry.folder).map((entry) => ({ ...aboutFile(root, `${each}\0${entry.path}`), changedAt: entry.changedAt })))
    return { items: all.sort((a, b) => b.changedAt - a.changedAt).map(({ path, url, bytes }) => ({ path, url, bytes })) }
  }
  const jobSave = async (address: URL, body: BodyInit | undefined) => {
    const root = await rootOf(address.searchParams.get('chat'))
    const target = inside(root, address.searchParams.get('path'))
    if (look(target)?.folder) throw new ToolError('a folder has that name.')
    const bytes = new Uint8Array(await new Response(body).arrayBuffer())
    write(target, bytes)
    return { output: `Saved ${display(root, target)} (${size(bytes.length)})` }
  }

  /** All of one folder on its way into another account, and a file that came from there. `kind` is chat or project. */
  const rootFrom = (address: URL) => {
    const [kind, owner] = [address.searchParams.get('kind'), address.searchParams.get('owner')]
    if (!isChatId(owner) || (kind !== 'chat' && kind !== 'project')) throw new ToolError('Only a chat or a project has files here.')
    return kind === 'chat' ? chatRoot(owner) : projectRoot(owner)
  }
  /** With `beside`, another file of that name stays, and this one gets a name next to it. */
  const keep = async (address: URL, body: BodyInit | undefined) => {
    const [root, path] = [rootFrom(address), cleanPath(address.searchParams.get('path'))]
    const bytes = new Uint8Array(await new Response(body).arrayBuffer())
    const there = address.searchParams.has('beside') ? files.read(root, path) : null
    if (there && there.length === bytes.length && there.every((byte, at) => byte === bytes[at])) return { ok: true }
    const dot = path.lastIndexOf('.')
    const cut = dot > path.lastIndexOf('/') + 1 ? dot : path.length
    write(`${root}\0${there ? `${path.slice(0, cut)} (from the phone)${path.slice(cut)}` : path}`, bytes)
    return { ok: true }
  }

  /** What is wrong with an entry is for the person to read. */
  const searchSettings = (work: () => Promise<object>) => work().catch((error: Error) => ({ error: error.message }))

  const chats = (action: string, input: Input) => {
    if (action === 'forget') {
      for (const chat of Array.isArray(input.chats) ? input.chats : []) if (isChatId(chat)) files.removeRoot(chatRoot(chat))
      return { ok: true }
    }
    if (!isChatId(input.from) || !isChatId(input.to) || !files.list(chatRoot(input.from)).length || files.list(chatRoot(input.to)).length) return { copied: false }
    files.copyRoot(chatRoot(input.from), chatRoot(input.to))
    return { copied: true }
  }

  return async (path: string, request: ServiceRequest) => {
    const address = new URL(path, 'https://service.internal')
    const input = (request.json ?? {}) as Input
    try {
      switch (address.pathname) {
        case '/tool': return Response.json(await tool(input))
        case '/binary': return Response.json(await binary(input))
        case '/attach': return Response.json(await attach(input))
        case '/mentions': return Response.json(await mentions(input))
        case '/mentions/upload': return Response.json(await upload(address, request.body))
        case '/job/files': return Response.json(await jobFiles(input))
        case '/job/save': return Response.json(await jobSave(address, request.body))
        case '/files/list': return Response.json({ items: files.list(rootFrom(address)).filter((entry) => !entry.folder) })
        case '/files/keep': return Response.json(await keep(address, request.body))
        case '/chats/forget': return Response.json(chats('forget', input))
        case '/chats/copy': return Response.json(chats('copy', input))
        case '/search-apis': return Response.json(await searchSettings(search.list))
        case '/search-apis/save': return Response.json(await searchSettings(() => search.save(input.entries)))
        case '/search-apis/test': return Response.json(await searchSettings(() => search.test(input.id)))
        // There are no secrets here, so no call wants one.
        case '/secrets/wanted': return Response.json({ items: [] })
      }
    } catch (error) {
      if (error instanceof ToolError || error instanceof FileLimit) return Response.json({ error: error.message })
      if (request.signal?.aborted) throw error
      return Response.json({ error: 'The tool failed.' })
    }
    return Response.json({ error: NOT_YET }, { status: 404 })
  }
}
