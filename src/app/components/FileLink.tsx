import { Check, LoaderCircle, Play } from 'lucide-react'
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'

import { chatOnScreen } from '../lib/chatTabs'
import { desktop, type ServerPlan, type ServerStart } from '../lib/desktop'
import { useToast } from './ui'

/** A path the model linked to, as opposed to a web address. */
export function filePathFromHref(href?: string, allowBare = false): string | null {
  if (!href) return null
  let value = href.trim()
  if (!value) return null
  try {
    value = decodeURI(value)
  } catch {
    /* keep the text as written */
  }
  const drive = /^[a-z]:[\\/]/i.test(value)
  if (!drive && !/^file:/i.test(value) && /^[a-z][a-z0-9+.-]*:/i.test(value)) return null
  if (/^file:\/\//i.test(value)) {
    value = value.replace(/^file:\/\//i, '')
    // file:///C:/… arrives with a leading slash before the drive.
    if (/^\/[a-z]:\//i.test(value)) value = value.slice(1)
  }
  const backslash = String.fromCharCode(92)
  const windowsUnc = value.startsWith(backslash + backslash)
  value = value.split(backslash).join('/')
  if (/^[a-z]:\//i.test(value)) return value
  // A protocol-relative web address (//host/path) is not a file; only a real
  // UNC path written with backslashes is.
  if (windowsUnc) return value
  if (/^\.\.?\//.test(value)) return value
  // A path with folders and an extension; bare names stay text unless this is
  // a Markdown link, where "index.html" clearly means the file.
  if (/^[\w .@()+-]+\/[\w ./@()+-]+\.[a-z0-9]{1,10}$/i.test(value)) return value
  if (
    allowBare &&
    /^[\w .@()+-]+\.(?:html?|css|m?js|cjs|tsx?|jsx|json|md|txt|py|pdf|docx?|pptx?|xlsx?|csv|png|jpe?g|gif|svg|webp|ya?ml|toml|rs|go|java|c|cpp|h|sh|ps1|bat|sql|xml|zip)$/i.test(value)
  ) {
    return value
  }
  return null
}

/** A linked file: click opens the sidebar preview; a server entry gets Play. */
export function FileLink({ path, children, mono = false }: { path: string; children: ReactNode; mono?: boolean }) {
  const api = desktop()?.files
  const toast = useToast()
  const [plan, setPlan] = useState<ServerPlan | null>(null)
  const [starting, setStarting] = useState(false)
  const [started, setStarted] = useState(false)

  useEffect(() => {
    if (!api?.server) return
    let live = true
    api
      .server(path)
      .then((found) => live && setPlan(found))
      .catch(() => live && setPlan(null))
    return () => {
      live = false
    }
  }, [api, path])

  const open = async (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    try {
      const shown = await api?.open?.(path)
      if (!shown) toast('Open this file in the desktop app.', 'danger')
    } catch {
      toast('Could not open this file.', 'danger')
    }
  }

  const start = async (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (!api?.startServer || starting) return
    setStarting(true)
    try {
      const result: ServerStart = await api.startServer(path, chatOnScreen())
      if (!result.ok) {
        toast(result.error ?? 'Could not start the server.', 'danger')
        return
      }
      setStarted(true)
      if (result.message) toast(result.message)
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'Could not start the server.', 'danger')
    } finally {
      setStarting(false)
    }
  }

  return (
    <span className="inline-flex max-w-full items-center gap-1 align-baseline">
      <a
        href={path}
        onClick={open}
        title={`Open ${path} in the sidebar`}
        className={
          mono
            ? 'cursor-pointer break-all rounded-[3px] font-mono text-[0.9em] text-accent underline decoration-accent/40 decoration-1 underline-offset-2 transition-colors hover:bg-accent-soft/60 hover:decoration-accent'
            : 'cursor-pointer break-all rounded-[3px] font-medium text-accent underline decoration-accent/40 decoration-1 underline-offset-2 transition-colors hover:bg-accent-soft/60 hover:decoration-accent'
        }
      >
        {children}
      </a>
      {plan && (
        <button
          type="button"
          onClick={start}
          disabled={starting}
          title={started ? `Server started (${plan.command})` : `Start server: ${plan.command}`}
          aria-label={started ? 'Server started' : `Start server with ${plan.command}`}
          className="inline-grid size-4.5 shrink-0 translate-y-[1px] place-items-center rounded-full bg-accent-soft text-accent transition-colors hover:bg-accent hover:text-bg disabled:opacity-60 [&_svg]:size-3"
        >
          {starting ? <LoaderCircle className="animate-spin" /> : started ? <Check /> : <Play className="translate-x-[0.5px] fill-current" />}
        </button>
      )}
    </span>
  )
}
