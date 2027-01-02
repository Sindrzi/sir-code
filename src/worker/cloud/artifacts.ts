// The artifact tools over the files of an account. What an artifact is made of
// comes from the same place as on the computer; only the files are others.

import { ARTIFACT_DIR, ARTIFACT_MANIFEST, artifactContent, artifactKindOf, artifactPage, artifactSlug, humanArtifactTitle } from '../../shared/tools/artifactPages.mjs'
import { ToolError } from '../../shared/tools/toolError.mjs'

type Input = Record<string, any>
type Entry = { rel: string; dir: boolean; absolute: string; bytes?: number }
/** What the file tools are made of too (tools.ts). */
export type Places = {
  inside(root: string, path: unknown, options?: { folder?: boolean }): string
  display(root: string, target: string): string
  look(target: string): { folder: boolean; bytes: number } | null
  bytesOf(target: string): Uint8Array
  write(target: string, bytes: Uint8Array): void
  walk(root: string, start: string, options?: { depth?: number; limit?: number }): { entries: Entry[] }
  changedAt(target: string): number
  remove(target: string): void
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const titleOf = (input: Input, otherwise: string) => text(input.title).trim().slice(0, 120) || otherwise
const bodyOf = (input: Input) => text(input.html) || text(input.content)

export function artifactTools({ inside, display, look, bytesOf, write, walk, changedAt, remove }: Places) {
  const encode = (content: string | Uint8Array) => (typeof content === 'string' ? new TextEncoder().encode(content) : content)
  const save = (target: string, content: string | Uint8Array) => write(target, encode(content))

  const find = (root: string, raw: unknown) => {
    const cleaned = text(raw).replace(/\\/g, '/').trim().replace(/^\/+/, '')
    if (!cleaned) throw new ToolError('An artifact path is required, e.g. "report.html".')
    const target = inside(root, cleaned.includes('/') ? cleaned : `${ARTIFACT_DIR}/${cleaned}`)
    if (!target.startsWith(`${inside(root, ARTIFACT_DIR)}/`)) throw new ToolError('Artifacts live in .sircode/artifacts.')
    if (!look(target)) throw new ToolError(`There is no artifact at ${display(root, target)}.`)
    return target
  }
  const page = (root: string, raw: unknown) => {
    const target = find(root, raw)
    if (look(target)!.folder) throw new ToolError(`There is no artifact at ${display(root, target)}.`)
    return target
  }
  /** A new name in the artifacts folder. */
  const fresh = (root: string, title: string, ending = '') => {
    const slug = artifactSlug(title)
    for (let n = 1; ; n++) {
      const target = inside(root, `${ARTIFACT_DIR}/${slug}${n === 1 ? '' : `-${n}`}${ending}`)
      if (!look(target)) return target
    }
  }
  const describe = (target: string, manifest: object) => save(`${target}/${ARTIFACT_MANIFEST}`, JSON.stringify({ ...manifest, createdAt: Date.now() }, null, 2))

  function create(root: string, input: Input) {
    const title = titleOf(input, 'Artifact')
    const description = text(input.description)
    if (Array.isArray(input.files) && input.files.length) {
      const target = fresh(root, title)
      const at = (raw: unknown) => {
        try {
          // Judged as a path of its own, so none leads out of the artifact's folder.
          const full = inside('', raw)
          if (!full.startsWith('\0')) throw new ToolError('A path into a chat.')
          return `${target}/${full.slice(1)}`
        } catch {
          throw new ToolError(`"${raw}" is outside the artifact's folder. Give paths relative to it, e.g. "assets/style.css".`)
        }
      }
      const files = input.files.filter((file) => file && typeof file.path === 'string' && typeof file.content === 'string').map((file) => [at(file.path), file.content] as const)
      const entry = at(text(input.entry).trim() || 'index.html')
      if (!files.some(([name]) => name === entry)) throw new ToolError('The entry file was not among the files, e.g. "index.html".')
      for (const [name, content] of files) save(name, content)
      describe(target, { title, kind: input.kind === 'slides' ? 'slides' : 'page', entry: entry.slice(target.length + 1), description })
      return `Created artifact ${display(root, entry)} with ${input.files.length} files.`
    }
    if (input.kind === 'slides' || input.kind === 'document') {
      const target = fresh(root, title)
      const about = { title, kind: input.kind as string, description: description.trim().slice(0, 300) }
      const { entry, content } = artifactContent({ ...about, slides: input.slides, text: input.text, html: '' })
      save(`${target}/${entry}`, content)
      describe(target, { ...about, entry })
      return `Created ${input.kind} artifact ${display(root, `${target}/${entry}`)}.`
    }
    const body = bodyOf(input)
    if (!body.trim()) throw new ToolError('Nothing to put in the artifact: send html.')
    const target = fresh(root, title, '.html')
    save(target, input.full_page === true ? body : artifactPage(title, body, description))
    return `Created artifact ${display(root, target)}.`
  }

  function update(root: string, input: Input) {
    const target = page(root, input.path)
    const body = bodyOf(input)
    if (!body.trim()) throw new ToolError('Nothing to write: send html.')
    const name = target.slice(target.lastIndexOf('/') + 1).replace(/\.html$/, '')
    save(target, input.full_page === true ? body : artifactPage(titleOf(input, name), body, text(input.description)))
    return `Updated artifact ${display(root, target)}.`
  }

  function read(root: string, input: Input) {
    const target = page(root, input.path)
    const source = new TextDecoder().decode(bytesOf(target))
    return [`Artifact ${display(root, target)} (${source.length} characters):`, '', source.slice(0, 100_000)].join('\n')
  }

  function list(root: string) {
    const folder = inside(root, ARTIFACT_DIR)
    const files = walk(root, folder, { limit: 20_000 }).entries.filter((entry) => !entry.dir)
    const items = new Map<string, typeof files>()
    for (const file of files) {
      const id = file.rel.split('/')[0]!
      items.set(id, [...(items.get(id) ?? []), file])
    }
    const rows = [...items].flatMap(([id, parts]) => {
      let manifest: Input = {}
      if (parts[0]!.rel !== id) {
        try {
          manifest = JSON.parse(new TextDecoder().decode(bytesOf(`${folder}/${id}/${ARTIFACT_MANIFEST}`))) ?? {}
        } catch {
          // A folder that does not describe itself.
        }
      }
      const own = parts.filter((file) => file.rel !== `${id}/${ARTIFACT_MANIFEST}`)
      const entry = [`${id}/${text(manifest.entry)}`, `${id}/index.html`].map((rel) => own.find((file) => file.rel === rel)).find(Boolean) ?? own.find((file) => /\.html?$/i.test(file.rel)) ?? own[0]
      if (!entry) return []
      const changed = changedAt(entry.absolute)
      const bytes = own.reduce((sum, file) => sum + (file.bytes ?? 0), 0)
      const title = text(manifest.title).trim() || humanArtifactTitle(id)
      const kind = text(manifest.kind) || artifactKindOf(entry.rel)
      return [{ changed, line: `${display(root, entry.absolute)} — “${title}” — ${kind}${own.length > 1 ? `, ${own.length} files` : ''} — ${Math.round(bytes / 1024)} KB — ${new Date(changed).toISOString().slice(0, 16).replace('T', ' ')}` }]
    })
    if (!rows.length) return 'There are no artifacts yet. Create one with artifact_create.'
    return [`Artifacts (${rows.length}):`, ...rows.sort((a, b) => b.changed - a.changed).map(({ line }) => line)].join('\n')
  }

  function drop(root: string, input: Input) {
    const target = find(root, input.path)
    remove(target)
    return `Deleted artifact ${display(root, target)}.`
  }

  return { artifact_create: create, artifact_update: update, artifact_read: read, artifact_list: list, artifact_delete: drop }
}
