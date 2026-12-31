import { useEffect, useState } from 'react'

import { desktop } from '../lib/desktop'

// The document comes from anywhere, so its frame runs no script and loads nothing.
const HEAD = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>body{font:15px/1.55 system-ui,sans-serif;color:#1d1c1a;background:#fff;margin:0 auto;padding:28px;max-width:820px;overflow-wrap:break-word}
img{max-width:100%}table{border-collapse:collapse;margin:12px 0;font-size:13px}td,th{border:1px solid #d9d5cc;padding:4px 8px;text-align:left;vertical-align:top}
tr>th:first-child{color:#8a857a;font-weight:400}section{border:1px solid #d9d5cc;border-radius:8px;padding:12px 20px;margin:0 0 14px}
h1,h2,h3{line-height:1.25}section h2{font-size:12px;color:#8a857a;margin:0}.note{color:#8a857a;font-size:12px}</style>`

/** A Word, Excel or PowerPoint file, to read. */
export function OfficeView({ file, reloadKey }: { file: string; reloadKey: number }) {
  const [state, setState] = useState<{ html?: string; note?: string; error?: string }>({})
  useEffect(() => {
    let live = true
    setState({})
    desktop()
      ?.files?.office(file)
      .then((shown) => live && setState(shown))
      .catch((cause) => live && setState({ error: cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '') : 'Could not open this document.' }))
    return () => {
      live = false
    }
  }, [file, reloadKey])
  if (state.error) return <p className="px-3 py-3 text-[12px] leading-relaxed text-faint">{state.error}</p>
  if (state.html === undefined) return <p className="px-3 py-3 text-[12px] text-faint">Loading…</p>
  const note = state.note ? `<p class="note">${state.note}</p>` : ''
  return <iframe title={file} sandbox="" srcDoc={`<!doctype html><html><head>${HEAD}</head><body>${note}${state.html || '<p class="note">This document is empty.</p>'}</body></html>`} className="h-full w-full border-0 bg-white" />
}
