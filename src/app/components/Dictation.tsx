import { ArrowUp, Loader2, RotateCcw, Square, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Link } from 'react-router'

import { LOCAL_MODELS, VOICE_DEFAULTS, type VoiceStatus } from '../../shared/voice'
import { cancel, canFinish, finish, levelOf, record, type Dictation as Spoken } from '../lib/dictations'
import { isTouch } from '../lib/phoneLayout'
import { useDownloadModel, useVoice } from '../lib/voiceApi'
import { Waveform } from './Waveform'

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

export const roundButton = 'grid size-8 shrink-0 place-items-center rounded-full transition-colors disabled:opacity-40'

/** What is missing before the person can be heard: a download, or something to listen with. */
export function NeedsListening({ status, children }: { status: VoiceStatus; children: string }) {
  const download = useDownloadModel()
  const model = status.needsModel
  const state = model && status.local?.[model]
  const button = 'font-medium text-fg underline underline-offset-2'
  return (
    <span className="min-w-0 flex-1 text-[12px] leading-snug text-muted" role="status">
      {model && state?.state === 'downloading' ? (
        <>Downloading speech recognition… {Math.round((state.progress ?? 0) * 100)}%</>
      ) : model ? (
        <>
          {download.error?.message ?? state?.error ?? children}{' '}
          <button type="button" disabled={download.isPending} onClick={() => download.mutate(model)} className={button}>
            Download it once ({LOCAL_MODELS[model].size})
          </button>{' '}
          or{' '}
          <Link to="/settings?tab=voice" className={button}>
            use an API
          </Link>
        </>
      ) : (
        <>
          {children}{' '}
          <Link to="/settings?tab=voice" className={button}>
            Choose what listens
          </Link>
        </>
      )}
    </span>
  )
}

/**
 * Dictation in the composer's bottom row: a live waveform and a timer while
 * recording, x to cancel, the square to turn it into text in the draft, the
 * arrow to send it at once. What happens is in lib/dictations.ts; this shows it.
 */
export function Dictation({ dictation, sendLabel, canSend, keysTaken }: {
  dictation: Spoken
  sendLabel: string
  canSend: boolean
  /** An open menu gets Enter and Escape first. */
  keysTaken: boolean
}) {
  const { data: voice, error: loadError } = useVoice()
  const { id, step, error, seconds, send: sending } = dictation
  const ready = Boolean(voice?.transcribe)
  const settings = useRef(voice?.settings ?? VOICE_DEFAULTS)
  settings.current = voice?.settings ?? VOICE_DEFAULTS
  useEffect(() => {
    if (ready && step === 'starting') void record(id, () => settings.current)
  }, [id, ready, step])

  const canStop = canFinish(dictation)
  // Send may also be pressed while the text is checked.
  const canSendIt = canSend && (canStop || (step === 'checking' && !sending))

  // Before the draft sees the key.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // These keys end a word that an input method is still working on.
      if (keysTaken || event.isComposing) return
      if (event.key === 'Escape') cancel(id)
      else if (event.key === 'Enter' && !event.shiftKey) {
        if (event.target instanceof HTMLButtonElement || event.target instanceof HTMLAnchorElement) return
        // An on-screen keyboard has no Shift+Enter: there Enter starts a line.
        if (event.target instanceof HTMLTextAreaElement && isTouch()) return
        const send = event.ctrlKey || event.metaKey
        if (send ? canSendIt : canStop) void finish(id, send)
      } else return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [canSendIt, canStop, id, keysTaken])

  const working = step === 'checking'
  return (
    <div role="group" aria-label="Dictation" className="flex min-w-0 items-center gap-2 px-2 pb-2 pl-4 max-md:gap-1">
      {voice && !ready ? (
        <NeedsListening status={voice}>Dictation needs speech recognition.</NeedsListening>
      ) : error || loadError ? (
        <span role="alert" className="min-w-0 flex-1 text-[12px] leading-snug text-danger">
          {error ?? loadError?.message}
        </span>
      ) : (
        <>
          <Waveform level={() => (step === 'recording' ? levelOf(id) : 0)} className={working ? 'h-6 flex-1 text-faint' : 'h-6 flex-1 text-fg'} />
          <span className="shrink-0 text-[12px] tabular-nums text-muted" role="timer">
            {clock(seconds)}
          </span>
        </>
      )}
      <span className="sr-only" role="status">
        {working ? 'Turning speech into text' : step === 'recording' ? 'Recording' : ''}
      </span>
      <button type="button" onClick={() => cancel(id)} aria-label="Cancel dictation" title="Cancel (Esc)" className={`${roundButton} text-muted hover:bg-surface-2 hover:text-fg`}>
        <X className="size-4" />
      </button>
      {!(voice && !ready) && (
        <>
          <button
            type="button"
            onClick={() => void finish(id, false)}
            disabled={!canStop}
            aria-label={step === 'failed' ? 'Try again' : 'Stop and keep the text'}
            title={step === 'failed' ? 'Try again (Enter)' : 'Stop and keep the text (Enter)'}
            className={`${roundButton} border border-line text-fg hover:bg-surface-2`}
          >
            {working && !sending ? <Loader2 className="size-4 animate-spin" /> : step === 'failed' ? <RotateCcw className="size-4" /> : <Square className="size-3 fill-current" />}
          </button>
          <button
            type="button"
            onClick={() => void finish(id, true)}
            disabled={!canSendIt}
            aria-label={`Stop and ${sendLabel}`}
            title={`Stop and ${sendLabel} (Ctrl+Enter)`}
            className={`${roundButton} bg-accent text-bg hover:bg-accent/90 disabled:bg-surface-2 disabled:text-faint disabled:opacity-100`}
          >
            {working && sending ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
          </button>
        </>
      )}
    </div>
  )
}
