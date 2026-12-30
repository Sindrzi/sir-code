// The page's calls to /api/voice: settings, speech to text, text to speech.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { LocalModel, VoiceSettings, VoiceStatus } from '../../shared/voice'
import { api, readError } from './api'
import { send } from './transport'
import { incomingSound, type IncomingSound } from './voiceSound'

export const VOICE_KEY = ['voice'] as const

export const useVoice = () =>
  useQuery({
    queryKey: VOICE_KEY,
    queryFn: () => api<VoiceStatus>('/voice'),
    staleTime: 0,
    retry: 1,
    // Follow a download while it runs.
    refetchInterval: (query) => (Object.values(query.state.data?.local ?? {}).some((model) => model.state === 'downloading') ? 1_000 : false),
  })

export function useSaveVoice() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (settings: Partial<VoiceSettings>) => api<VoiceStatus>('/voice', { method: 'PUT', json: { settings } }),
    onMutate: (settings) => {
      const before = client.getQueryData<VoiceStatus>(VOICE_KEY)
      client.setQueryData<VoiceStatus>(VOICE_KEY, (old) => old && { ...old, settings: { ...old.settings, ...settings } })
      return { before }
    },
    // What speaks and listens follows from the settings, and the server works it out.
    onSuccess: (status) => client.setQueryData(VOICE_KEY, status),
    onError: (_error, _settings, context) => {
      if (context?.before) client.setQueryData(VOICE_KEY, context.before)
    },
  })
}

/** Starts downloading a speech recognition model to this computer. */
export function useDownloadModel() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (model: LocalModel) => api<VoiceStatus>('/voice/download', { method: 'POST', json: { model } }),
    onSuccess: (status) => client.setQueryData(VOICE_KEY, status),
  })
}

/** Tells the server when a request is given up, or the page is left: neither gets there by itself. */
function stoppable(signal: AbortSignal | undefined) {
  const id = crypto.randomUUID()
  const page = typeof window === 'undefined' ? undefined : window
  const done = () => {
    signal?.removeEventListener('abort', stop)
    page?.removeEventListener('pagehide', stop)
  }
  const stop = () => {
    done()
    void api('/voice/stop', { method: 'POST', json: { id }, keepalive: true }).catch(() => undefined)
  }
  signal?.addEventListener('abort', stop)
  page?.addEventListener('pagehide', stop)
  return { id, done }
}

export function transcribeSpeech(audio: Blob, language: string, signal?: AbortSignal): Promise<{ text: string }> {
  const { id, done } = stoppable(signal)
  return api<{ text: string }>(`/voice/transcribe?${new URLSearchParams({ id, ...(language ? { language } : {}) })}`, {
    method: 'POST',
    body: audio,
    headers: { 'content-type': audio.type || 'audio/wav' },
    signal,
  }).finally(done)
}

/** The microphone opens, or a reply is about to be read aloud: opens what they need. It is only ever quicker for it. */
export function getVoiceReady(what: { hear?: boolean; speak?: boolean }): void {
  void api('/voice/ready', { method: 'POST', json: what }).catch(() => undefined)
}

/** Settles as soon as the sound begins to come. */
export async function fetchSpeech(text: string, options: { signal?: AbortSignal; voice?: string } = {}): Promise<IncomingSound> {
  const { id, done } = stoppable(options.signal)
  const response = await send(`/voice/speak?id=${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, ...(options.voice === undefined ? {} : { voice: options.voice }) }),
    signal: options.signal,
  }).catch((error: unknown) => {
    done()
    throw error
  })
  if (!response.ok) {
    done()
    throw await readError(response)
  }
  const sound = incomingSound(response)
  void sound.all().then(done, done)
  return sound
}

let reported = false
/** Tells the server which voices this computer has, so the agent can offer them. */
export function reportComputerVoices(voices: SpeechSynthesisVoice[]) {
  if (reported || !voices.length) return
  reported = true
  void api('/voice', { method: 'PUT', json: { computerVoices: voices.slice(0, 200).map((voice) => ({ id: voice.name, name: voice.name, language: voice.lang, ...accentOf(voice.lang) })) } }).catch(() => {
    reported = false
  })
}

const ACCENTS: Record<string, string> = { GB: 'British', US: 'American', AU: 'Australian', IE: 'Irish', IN: 'Indian', ZA: 'South African', CA: 'Canadian', NZ: 'New Zealand', SCOTLAND: 'Scottish', MX: 'Mexican', AR: 'Argentine', BR: 'Brazilian', AT: 'Austrian', CH: 'Swiss' }
const accentOf = (language: string) => {
  const accent = ACCENTS[language.split(/[-_]/)[1]?.toUpperCase() ?? '']
  return accent ? { accent } : {}
}
