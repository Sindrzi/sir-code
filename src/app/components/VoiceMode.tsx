import { useQueryClient } from '@tanstack/react-query'
import { Mic, MicOff, Settings2, Square, Volume2, VolumeX, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import type { Message } from '../../shared/types'
import type { VoiceStatus } from '../../shared/voice'
import { cx } from '../lib/cx'
import { api } from '../lib/api'
import { desktop } from '../lib/desktop'
import type { Turn } from '../lib/turn'
import { useVoice, VOICE_KEY } from '../lib/voiceApi'
import { useGoalWaits } from '../lib/goals'
import { isTalking, type VoicePhase } from '../lib/voiceMachine'
import { VoiceSession } from '../lib/voiceSession'
import { NeedsListening, roundButton } from './Dictation'
import { provisionalText } from './SpokenText'
import { Waveform } from './Waveform'

const LABELS: Record<VoicePhase, string> = {
  off: 'Starting…',
  starting: 'Starting…',
  error: '',
  listening: 'Listening',
  waiting: 'Press Talk to speak',
  muted: 'Muted',
  transcribing: 'Transcribing…',
  thinking: 'Thinking…',
  speaking: 'Speaking',
  reading: 'Reading answers aloud',
}

/**
 * The voice conversation, in place of the composer's controls. What is heard
 * goes out as an ordinary message and the chat's own model answers; this only
 * listens and reads aloud. It lasts while it is mounted.
 */
export function VoiceMode({
  chat,
  title,
  turn,
  messages,
  onSay,
  onStopReply,
  onEnd,
}: {
  /** The chat that is spoken in, also before it is sent. */
  chat: string
  /** Its name, once it has one. */
  title: string
  /** The reply running in this chat. */
  turn: Turn | null
  messages: Message[]
  /** Something was said: a new message, or a direction for the running reply. */
  onSay: (text: string) => void
  onStopReply: () => void
  onEnd: () => void
}) {
  const client = useQueryClient()
  const { data: status, error: loadError } = useVoice()
  const [session, setSession] = useState<VoiceSession | null>(null)
  const [, redraw] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const latest = useRef({ onSay, onEnd, status })
  latest.current = { onSay, onEnd, status }

  // Once something can listen, as after its download, the conversation starts over with it.
  const loaded = status ? (status.transcribe ? 'hears' : 'reads') : ''
  useEffect(() => {
    if (!loaded || !latest.current.status) return
    const started = new VoiceSession(latest.current.status, {
      change: () => redraw((count) => count + 1),
      say: (text) => latest.current.onSay(text),
      reloadSettings: async () => {
        // Straight into the session: the next sentence must not wait for a render.
        const fresh = await api<VoiceStatus>('/voice')
        client.setQueryData(VOICE_KEY, fresh)
        started.configure(fresh)
      },
    })
    setSession(started)
    void started.start()
    return () => {
      setSession(null)
      started.stop()
    }
  }, [attempt, client, loaded])

  useEffect(() => {
    if (session && status) session.configure(status)
  }, [session, status])
  useEffect(() => {
    session?.observe(turn, messages)
  }, [messages, session, turn])

  const phase = session?.phase ?? 'starting'
  const state = session?.state
  useGoalWaits(state && isTalking(state) ? chat : '')
  const caption = session?.caption
  const problem = loadError?.message ?? state?.error
  const waitingFor = turn?.approval ? 'Waiting for your OK above' : turn?.questions ? 'Waiting for your answer above' : turn?.secret ? 'Waiting for a secret' : turn?.plan ? 'The plan waits for you above' : null
  const moving = phase === 'listening' || phase === 'speaking'
  const quiet = session?.quiet ?? false
  // Without auto-listen the microphone only opens on Talk, so there is nothing to mute.
  const canMute = state?.mode === 'on' && (state.auto || state.muted)

  // The small panel shows the same while the window is closed or minimised.
  const panel = JSON.stringify({
    label: waitingFor ? 'Sir Code waits for you' : phase === 'error' ? 'Voice mode stopped' : state?.hearing ? 'You are speaking' : phase === 'speaking' ? (quiet ? 'Speaking, silenced' : 'Sir Code is speaking') : LABELS[phase],
    title,
    tone: phase === 'error' ? 'problem' : state?.hearing ? 'you' : phase === 'speaking' ? 'agent' : 'idle',
    muted: state?.muted ?? false,
    quiet,
    canMute,
    canTalk: phase === 'waiting' || (state?.mode === 'on' && !state.auto && phase === 'speaking'),
    dark: document.documentElement.dataset.theme === 'dark',
  })
  useEffect(() => desktop()?.voice?.say(JSON.parse(panel)), [panel])
  useEffect(() => () => desktop()?.voice?.say(null), [])
  useEffect(
    () =>
      desktop()?.voice?.onDo((deed) => {
        if (deed === 'end') latest.current.onEnd()
        else if (deed === 'talk') session?.send({ type: 'talk' })
        else if (deed === 'mute') session?.send({ type: 'mute', on: !session.state.muted })
        else session?.silence(!session.quiet)
      }),
    [session],
  )

  return (
    <div role="group" aria-label="Voice mode" className="min-w-0 px-2 pb-2">
      {phase === 'reading' && status && !status.transcribe && (
        <p className="flex px-2 pb-1.5">
          <NeedsListening status={status}>To talk, voice mode needs speech recognition. Until then, type and the answers are read aloud.</NeedsListening>
        </p>
      )}
      {problem && (
        <p role="alert" className="px-2 pb-1.5 text-[12px] leading-snug text-danger">
          {problem}{' '}
          {phase === 'error' && (
            <button type="button" onClick={() => setAttempt((count) => count + 1)} className="font-medium underline underline-offset-2">
              Try again
            </button>
          )}
        </p>
      )}
      {/* The message itself is read out when it is sent; a screen reader need not hear it grow. */}
      {caption && (caption.settled || caption.provisional) && (
        <div aria-hidden className="scrollbar-thin mb-1.5 flex max-h-20 flex-col-reverse overflow-y-auto px-2 text-[13.5px] leading-snug">
          <p className="break-words">
            {caption.settled} {caption.provisional && <span className={provisionalText}>{caption.provisional}</span>}
          </p>
        </div>
      )}
      <div className="flex min-w-0 items-center gap-1">
        <div
          className={cx(
            'flex h-8 min-w-0 flex-1 items-center gap-2.5 rounded-full px-3 transition-colors',
            phase === 'speaking' ? 'bg-accent-soft text-accent' : phase === 'listening' ? 'bg-surface-2 text-fg' : 'bg-surface-2 text-faint',
          )}
        >
          <Waveform level={() => (moving && session ? session.level() : 0)} className="h-5 w-14 shrink-0 sm:w-24" />
          <span role="status" className="min-w-0 truncate text-[12.5px] font-medium">
            {waitingFor ?? LABELS[phase]}
          </span>
        </div>
        {phase === 'waiting' && (
          <button
            type="button"
            onClick={() => session?.send({ type: 'talk' })}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-accent px-3 text-[12.5px] font-medium text-bg transition-colors hover:bg-accent/90"
          >
            <Mic className="size-3.5" /> Talk
          </button>
        )}
        {state && !state.auto && phase === 'speaking' && state.mode === 'on' && (
          <button type="button" onClick={() => session?.send({ type: 'talk' })} aria-label="Interrupt and talk" title="Interrupt and talk" className={cx(roundButton, 'text-muted hover:bg-surface-2 hover:text-fg')}>
            <Mic className="size-4" />
          </button>
        )}
        {turn && turn.status !== 'error' && (
          <button type="button" onClick={onStopReply} aria-label="Stop the reply" title="Stop the reply" className={cx(roundButton, 'text-muted hover:bg-surface-2 hover:text-fg')}>
            <Square className="size-3.5 fill-current" />
          </button>
        )}
        {canMute && (
          <button
            type="button"
            onClick={() => session?.send({ type: 'mute', on: !state.muted })}
            aria-pressed={state.muted}
            aria-label="Mute the microphone"
            title={state.muted ? 'Unmute the microphone' : 'Mute the microphone'}
            className={cx(roundButton, state.muted ? 'bg-danger-soft text-danger' : 'text-muted hover:bg-surface-2 hover:text-fg')}
          >
            {state.muted ? <MicOff className="size-4" /> : <Mic className="size-4" />}
          </button>
        )}
        {session && (
          <button
            type="button"
            onClick={() => session.silence(!quiet)}
            aria-pressed={quiet}
            aria-label="Silence Sir Code"
            title={quiet ? 'Hear Sir Code again' : 'Silence Sir Code'}
            className={cx(roundButton, quiet ? 'bg-danger-soft text-danger' : 'text-muted hover:bg-surface-2 hover:text-fg')}
          >
            {quiet ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
          </button>
        )}
        <Link to="/settings?tab=voice" aria-label="Voice settings" title="Voice settings" className={cx(roundButton, 'text-muted hover:bg-surface-2 hover:text-fg')}>
          <Settings2 className="size-4" />
        </Link>
        <button
          type="button"
          onClick={onEnd}
          aria-label="End voice mode"
          className="ml-1 inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-fg pl-2.5 pr-3 text-[12.5px] font-medium text-bg transition-[transform,background-color] hover:bg-fg/90 active:scale-95"
        >
          <X className="size-3.5" /> End
        </button>
      </div>
    </div>
  )
}
