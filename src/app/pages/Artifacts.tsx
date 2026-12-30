import { Boxes, File, FileText, Image, MoreHorizontal, Presentation, RefreshCw, Search, Upload } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { desktop, type ArtifactInfo } from '../lib/desktop'
import { cx } from '../lib/cx'
import { Button, ConfirmDialog, Dialog, Input, Menu, useToast } from '../components/ui'

const KIND: Record<string, { label: string; Icon: typeof FileText }> = {
  page: { label: 'Page', Icon: FileText },
  slides: { label: 'Presentation', Icon: Presentation },
  document: { label: 'Document', Icon: FileText },
  pdf: { label: 'PDF', Icon: FileText },
  image: { label: 'Image', Icon: Image },
  text: { label: 'Text', Icon: FileText },
  file: { label: 'File', Icon: File },
}

const sizeOf = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)
const whenOf = (time: number) => new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

const NEW_TYPES = [
  { kind: 'page' as const, title: 'Page', note: 'HTML, one file or many', Icon: FileText, color: '#3d6fd4' },
  { kind: 'slides' as const, title: 'Presentation', note: 'Keyboard-ready deck', Icon: Presentation, color: '#b45c2c' },
  { kind: 'document' as const, title: 'Document', note: 'A Word .docx', Icon: FileText, color: '#2f8f6b' },
]

export function Artifacts() {
  const api = desktop()?.artifacts
  const toast = useToast()
  const [items, setItems] = useState<ArtifactInfo[]>([])
  const [loading, setLoading] = useState(Boolean(api))
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState<'page' | 'slides' | 'document' | null>(null)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<ArtifactInfo | null>(null)
  const [removing, setRemoving] = useState(false)

  const load = useCallback(async () => {
    if (!api) {
      setLoading(false)
      return
    }
    try {
      setItems(await api.list())
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read the artifacts folder.')
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    void load()
    const wake = () => void load()
    window.addEventListener('focus', wake)
    return () => window.removeEventListener('focus', wake)
  }, [load])

  const open = async (item: ArtifactInfo) => {
    if (!api) return
    try {
      if (!(await api.open(item.id))) throw new Error('That artifact could not be opened.')
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'Could not open this artifact', 'danger')
    }
  }

  const importFiles = async () => {
    if (!api) return
    setBusy(true)
    try {
      const made = await api.import('files')
      if (made.length) {
        await load()
        await api.open(made[made.length - 1].id)
      }
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'Could not add those files', 'danger')
    } finally {
      setBusy(false)
    }
  }

  const create = async () => {
    if (!api || !creating || !title.trim()) return
    setBusy(true)
    try {
      const made = await api.create({ title: title.trim(), kind: creating })
      setCreating(null)
      setTitle('')
      await load()
      await api.open(made.id)
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'Could not create the artifact', 'danger')
    } finally {
      setBusy(false)
    }
  }

  const exportPdf = async (item: ArtifactInfo) => {
    if (!api) return
    try {
      const made = await api.exportPdf(item.id)
      toast(`Saved ${made.name}`)
      await load()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'Could not export a PDF', 'danger')
    }
  }

  const remove = async () => {
    if (!api || !pending) return
    setRemoving(true)
    try {
      await api.remove(pending.id)
      setPending(null)
      await load()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'Could not delete this artifact', 'danger')
    } finally {
      setRemoving(false)
    }
  }

  const filtered = query.trim() ? items.filter((item) => `${item.title} ${item.kind} ${item.description}`.toLowerCase().includes(query.trim().toLowerCase())) : items

  return (
    <div className="scrollbar-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl px-6 py-10 md:px-10">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[28px] font-semibold tracking-tight">Artifacts</h1>
            <p className="mt-1 max-w-2xl text-[13.5px] leading-relaxed text-muted">Pages, decks, documents and files Sir Code built for you. They live in <code className="rounded bg-surface-2 px-1 py-0.5 text-[12px]">.sircode/artifacts</code>.</p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => void load()} disabled={!api}>
              <RefreshCw /> Refresh
            </Button>
            <Button size="sm" onClick={() => void importFiles()} disabled={!api || busy}>
              <Upload /> Add files
            </Button>
          </div>
        </header>

        <section className="mt-7">
          <h2 className="text-[13px] font-semibold uppercase tracking-[0.08em] text-faint">Make something new</h2>
          {!api ? (
            <p className="mt-2 text-[13px] text-muted">Artifacts are made and opened in the desktop app.</p>
          ) : (
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {NEW_TYPES.map(({ kind, title: label, note, Icon, color }) => (
              <button
                key={kind}
                type="button"
                onClick={() => {
                  setCreating(kind)
                  setTitle('')
                }}
                disabled={!api}
                className="group flex min-h-28 flex-col items-start justify-between rounded-card border border-line/80 bg-surface p-4 text-left shadow-card transition-colors hover:border-line-strong disabled:opacity-60"
              >
                <span className="grid size-9 place-items-center rounded-tile" style={{ background: `${color}18`, color }} aria-hidden>
                  <Icon className="size-4.5" />
                </span>
                <span>
                  <span className="block text-[13.5px] font-semibold">{label}</span>
                  <span className="mt-0.5 block text-[11.5px] text-faint">{note}</span>
                </span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => void importFiles()}
              disabled={!api || busy}
              className="group flex min-h-28 flex-col items-start justify-between rounded-card border border-dashed border-line bg-surface/50 p-4 text-left transition-colors hover:border-line-strong hover:bg-surface disabled:opacity-60"
            >
              <span className="grid size-9 place-items-center rounded-tile bg-surface-2 text-muted" aria-hidden>
                <Upload className="size-4.5" />
              </span>
              <span>
                <span className="block text-[13.5px] font-semibold">Import</span>
                <span className="mt-0.5 block text-[11.5px] text-faint">PDF, DOCX, PPTX, HTML…</span>
              </span>
            </button>
          </div>
          )}
        </section>

        <section className="mt-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[13px] font-semibold uppercase tracking-[0.08em] text-faint">Your artifacts</h2>
              <p className="mt-0.5 text-[11.5px] text-faint">{items.length} {items.length === 1 ? 'artifact' : 'artifacts'}</p>
            </div>
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" aria-hidden />
              <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search artifacts" aria-label="Search artifacts" className="h-9 pl-9 text-[12.5px]" />
            </div>
          </div>


          {api && loading && !items.length && <p className="mt-8 py-10 text-center text-[12.5px] text-faint">Loading artifacts…</p>}
          {api && error && <p className="mt-4 text-[12.5px] text-danger">{error}</p>}
          {api && !loading && !filtered.length && (
            <div className="mt-6 rounded-card border border-dashed border-line px-6 py-12 text-center">
              <span className="mx-auto grid size-10 place-items-center rounded-tile bg-surface-2 text-faint">
                <Boxes className="size-4" />
              </span>
              <p className="mt-3 text-[13.5px] font-medium">{items.length ? 'No artifacts match' : 'No artifacts yet'}</p>
              <p className="mt-1 text-[12.5px] leading-relaxed text-faint">{items.length ? 'Try another word.' : 'Ask Sir Code to make a page, deck or document, or start one above.'}</p>
            </div>
          )}
          {filtered.length > 0 && (
            <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((item) => {
                const meta = KIND[item.kind] ?? KIND.file
                return (
                  <li key={item.id} className="group relative">
                    <button type="button" onClick={() => void open(item)} title={item.entry} className="flex h-full w-full flex-col rounded-card border border-line/80 bg-surface p-4 pr-10 text-left shadow-card transition-colors hover:border-line-strong">
                      <span className="grid size-9 place-items-center rounded-tile bg-surface-2 text-muted" aria-hidden>
                        <meta.Icon className="size-4.5" />
                      </span>
                      <span className="mt-3 line-clamp-2 text-[13.5px] font-semibold leading-snug">{item.title}</span>
                      <span className="mt-auto pt-3 text-[11px] text-faint">
                        {meta.label} · {item.files > 1 ? `${item.files} files · ` : ''}
                        {sizeOf(item.bytes)} · {whenOf(item.updatedAt)}
                      </span>
                    </button>
                    <span className="absolute right-2 top-2 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      <Menu
                        trigger={
                          <Button variant="ghost" size="icon-sm" aria-label={`Options for ${item.title}`} className="size-7">
                            <MoreHorizontal />
                          </Button>
                        }
                        items={[
                          { label: 'Open', onSelect: () => void open(item) },
                          { label: 'Show in folder', onSelect: () => void api?.reveal(item.id) },
                          ...(item.kind === 'page' || item.kind === 'slides' ? [{ label: 'Export as PDF', onSelect: () => void exportPdf(item) }] : []),
                          { label: 'Delete', danger: true, onSelect: () => setPending(item) },
                        ]}
                      />
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      </div>

      <Dialog
        open={creating !== null}
        onClose={() => {
          if (!busy) {
            setCreating(null)
            setTitle('')
          }
        }}
        title="New artifact"
        description="It is saved in .sircode/artifacts and opens in the sidebar."
        footer={
          <>
            <Button onClick={() => setCreating(null)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void create()} loading={busy} disabled={!title.trim()}>
              Create
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-1.5">
            {NEW_TYPES.map(({ kind, title: label, Icon }) => (
              <button
                key={kind}
                type="button"
                onClick={() => setCreating(kind)}
                className={cx('flex flex-col items-center gap-1.5 rounded-control border px-2 py-3 text-[12px] transition-colors', creating === kind ? 'border-line-strong bg-surface-2 text-fg' : 'border-line text-muted hover:bg-surface')}
              >
                <Icon className="size-4" />
                {label}
              </button>
            ))}
          </div>
          <Input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && void create()} placeholder="Title" aria-label="Artifact title" />
          <p className="text-[11.5px] leading-relaxed text-faint">
            {creating === 'slides' ? 'An HTML deck with arrow keys and print-ready slides.' : creating === 'document' ? 'A Word .docx you can download and edit.' : 'A page you can fill with HTML, CSS and extra files.'}
          </p>
        </div>
      </Dialog>

      <ConfirmDialog
        open={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={() => void remove()}
        title="Delete artifact?"
        description={pending ? `“${pending.title}” and its files will be removed from .sircode/artifacts. This cannot be undone.` : ''}
        loading={removing}
      />
    </div>
  )
}
