import { AudioLines, Download, Loader2, Mic, Play, Square } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import {
  baseLanguage,
  languageName,
  LOCAL_MODELS,
  type LocalModel,
  MAX_SPEED,
  MAX_VOLUME,
  MIN_SPEED,
  MIN_VOLUME,
  resetVoice,
  VOICE_LANGUAGES,
  type VoiceModel,
  type VoiceSettings as Settings,
  type VoiceStatus,
} from '../../shared/voice'
import { cx } from '../lib/cx'
import { noComputer } from '../lib/transport'
import { useDownloadModel, useSaveVoice, useVoice } from '../lib/voiceApi'
import { loadComputerVoices, VoiceSpeaker } from '../lib/voiceSpeaker'
import { SettingsIntro } from './SettingsIntro'
import { Button, Input, Spinner, useToast } from './ui'

const selectClass = 'h-9 w-full rounded-control border border-line-strong bg-surface px-2.5 text-[13px] text-fg focus:border-accent/60 focus:outline-none disabled:opacity-60 sm:w-60'
const COMPUTER = 'computer'

const SAMPLES: Record<string, string> = {
  pl: 'Tak będę brzmieć, kiedy rozmawiamy.',
  de: 'So klinge ich, wenn wir miteinander sprechen.',
  es: 'Así sonaré cuando hablemos.',
  fr: 'Voilà ma voix quand nous parlons.',
  en: 'This is how I will sound when we talk.',
}

function Row({ name, description, children }: { name: string; description: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-x-6 gap-y-2.5 px-4 py-3.5 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-medium">{name}</p>
        <p className="mt-0.5 text-[12px] leading-relaxed text-faint">{description}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

/** A slider that saves when it rests, not on every step of a drag. */
function Slider({ label, value, min, max, step, show, onSave }: { label: string; value: number; min: number; max: number; step: number; show: (value: number) => string; onSave: (value: number) => void }) {
  const [draft, setDraft] = useState(value)
  const timer = useRef(0)
  useEffect(() => setDraft(value), [value])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return (
    <div className="flex items-center gap-3 sm:w-60">
      <input
        type="range"
        aria-label={label}
        aria-valuetext={show(draft)}
        min={min}
        max={max}
        step={step}
        value={draft}
        onChange={(event) => {
          const next = Number(event.target.value)
          setDraft(next)
          window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => onSave(next), 350)
        }}
        className="min-w-0 flex-1 accent-fg"
      />
      <span className="w-11 text-right font-mono text-[12.5px] tabular-nums text-muted">{show(draft)}</span>
    </div>
  )
}

/** Settings → Voice: how answers sound and how the person is heard. */
export function VoiceSettings() {
  const { data, error, refetch } = useVoice()
  const save = useSaveVoice()
  const toast = useToast()
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [style, setStyle] = useState('')
  const [accent, setAccent] = useState('')
  const [playing, setPlaying] = useState(false)
  const speaker = useRef<VoiceSpeaker | null>(null)

  useEffect(() => {
    let live = true
    void loadComputerVoices().then((list) => live && setVoices(list))
    return () => {
      live = false
      speaker.current?.dispose()
    }
  }, [])
  const saved = data?.settings
  useEffect(() => setStyle(saved?.style ?? ''), [saved?.style])
  useEffect(() => setAccent(saved?.accent ?? ''), [saved?.accent])

  if (error) {
    return (
      <p className="text-[13px] text-danger">
        {error.message}{' '}
        <button type="button" onClick={() => void refetch()} className="underline underline-offset-2">
          Try again
        </button>
      </p>
    )
  }
  if (!data || !saved) {
    return (
      <div className="grid place-items-center py-10">
        <Spinner />
      </div>
    )
  }

  const change = (settings: Partial<Settings>) =>
    save.mutate(settings, { onError: (problem) => toast(problem instanceof Error ? problem.message : 'Could not save the voice settings', 'danger') })
  const { speak, transcribe, local, needsModel, speakers, hearers } = data
  const usesApi = Boolean(speak) && saved.engine !== 'computer'
  const idOf = (models: VoiceModel[], used: { name: string; model: string }) => models.find((item) => item.name === used.name && item.model === used.model)?.id ?? ''
  const speaking = usesApi && speak ? (speakers.find((item) => item.id === saved.speakModel)?.id ?? idOf(speakers, speak)) : COMPUTER
  const hearing =
    saved.hearing === 'computer' || needsModel || transcribe?.engine === 'computer' ? COMPUTER : transcribe ? (hearers.find((item) => item.id === saved.hearModel)?.id ?? idOf(hearers, transcribe)) : ''

  const preview = () => {
    if (playing) {
      speaker.current?.clear()
      return
    }
    speaker.current?.dispose()
    setPlaying(true)
    const own = voices.find((voice) => voice.name === saved.computerVoice)
    const language = baseLanguage(saved.language || (!usesApi && own?.lang) || navigator.language || 'en')
    speaker.current = new VoiceSpeaker(data as VoiceStatus, language, { playing: setPlaying, problem: (message) => toast(message, 'danger') })
    speaker.current.say(SAMPLES[language] ?? SAMPLES.en)
    // Nothing could speak at all: it never starts, so it never ends.
    if (!usesApi && !voices.length) setPlaying(false)
  }

  const isDefault = JSON.stringify(saved) === JSON.stringify(resetVoice(saved))

  return (
    <>
      <section>
        <SettingsIntro
          Icon={AudioLines}
          title="How it speaks"
          description="Used when you talk with Sir Code in voice mode. You can also just ask while talking: “slower”, “quieter”, “use another voice”."
          action={
            <Button size="sm" variant="ghost" disabled={isDefault} onClick={() => change(resetVoice(saved))}>
              Reset
            </Button>
          }
        />
        <div className="mt-3 divide-y divide-line rounded-card bg-surface shadow-card">
          <Row name="Speaks with" description={usesApi ? 'Natural voices through an API. The text of each answer is sent there.' : 'The voices of this device: free, offline and private.'}>
            <EngineSelect
              label="Speaks with"
              value={speaking}
              models={speakers}
              onChange={(id) => change(id === COMPUTER ? { engine: 'computer' } : { engine: 'api', speakModel: id, voice: '' })}
            />
          </Row>
          <Row
            name="Voice"
            description={
              !usesApi
                ? 'Automatic picks one for the language of the answer.'
                : /kokoro/i.test(speak!.model)
                  ? 'These speak English, Spanish, French, Italian, Portuguese, Hindi, Japanese and Chinese, not Polish or German.'
                  : speak!.listed
                    ? 'The voices this model offers.'
                    : 'This model does not list its voices, so these are the ones known to work or the usual ones.'
            }
          >
            <div className="flex items-center gap-2">
              <select
                aria-label="Voice"
                value={usesApi ? saved.voice : saved.computerVoice}
                onChange={(event) => change(usesApi ? { voice: event.target.value } : { computerVoice: event.target.value })}
                className={cx(selectClass, 'sm:w-60!')}
              >
                {usesApi ? (
                  <>
                    <option value="">Default</option>
                    {saved.voice && !speak!.voices.some((voice) => voice.id === saved.voice) && <option value={saved.voice}>{saved.voice}</option>}
                    {speak!.voices.map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {[voice.name, voice.accent || (voice.language && languageName(voice.language)), voice.gender].filter(Boolean).join(' · ')}
                      </option>
                    ))}
                  </>
                ) : (
                  <>
                    <option value="">Automatic</option>
                    {saved.computerVoice && !voices.some((voice) => voice.name === saved.computerVoice) && <option value={saved.computerVoice}>{saved.computerVoice} (not installed)</option>}
                    {voices.map((voice) => (
                      <option key={voice.voiceURI} value={voice.name}>
                        {voice.name} · {voice.lang}
                      </option>
                    ))}
                  </>
                )}
              </select>
              <Button size="icon" variant="secondary" onClick={preview} aria-label={playing ? 'Stop the preview' : 'Play a preview'} title={playing ? 'Stop the preview' : usesApi ? 'Play a preview (uses a little of your API credit)' : 'Play a preview'}>
                {playing ? <Square className="fill-current" /> : save.isPending ? <Loader2 className="animate-spin" /> : <Play />}
              </Button>
            </div>
          </Row>
          <Row name="Volume" description="100 is normal; above it the sound is amplified.">
            <Slider label="Volume" value={saved.volume} min={MIN_VOLUME} max={MAX_VOLUME} step={5} show={(value) => `${value}%`} onSave={(volume) => change({ volume })} />
          </Row>
          <Row name="Speed" description="Faster or slower, without changing the pitch.">
            <Slider label="Speed" value={saved.speed} min={MIN_SPEED} max={MAX_SPEED} step={0.05} show={(value) => `${Number(value.toFixed(2))}×`} onSave={(speed) => change({ speed })} />
          </Row>
          {usesApi && speak!.style && (
            <Row name="Tone" description="How it should sound, in a few words.">
              <Input aria-label="Tone" value={style} maxLength={300} placeholder="calm, low, unhurried" onChange={(event) => setStyle(event.target.value)} onBlur={() => style.trim() !== saved.style && change({ style })} className="sm:w-60" />
            </Row>
          )}
          {usesApi && speak!.accent && (
            <Row name="Accent" description="A country or region.">
              <Input aria-label="Accent" value={accent} maxLength={100} placeholder="The voice’s own" onChange={(event) => setAccent(event.target.value)} onBlur={() => accent.trim() !== saved.accent && change({ accent })} className="sm:w-60" />
            </Row>
          )}
          <Row name="Language of the answers" description="Automatic answers in the language you speak.">
            <LanguageSelect label="Language of the answers" value={saved.language} onChange={(language) => change({ language })} />
          </Row>
        </div>
      </section>

      <section>
        <SettingsIntro
          Icon={Mic}
          title="How it listens"
          description="Used by dictation and voice mode to turn what you say into text."
        />
        <div className="mt-3 divide-y divide-line rounded-card bg-surface shadow-card">
          <Row
            name="Listens with"
            description={
              hearing === COMPUTER
                ? 'Whisper on this computer: free, offline and private. The recording never leaves it.'
                : hearing
                  ? 'Speech recognition through an API. Your recordings are sent there.'
                  : noComputer() ? 'Choose an API from Settings → AI providers.' : 'Open the desktop app to listen on this computer, or choose an API.'
            }
          >
            <EngineSelect label="Listens with" value={hearing} models={hearers} onChange={(id) => change(id === COMPUTER ? { hearing: 'computer' } : { hearing: 'api', hearModel: id })} />
          </Row>
          {hearing === COMPUTER && local && (
            <Row name="Accuracy" description={LOCAL_MODELS[saved.localModel].about}>
              <LocalModels value={saved.localModel} states={local} onChange={(localModel) => change({ localModel })} />
            </Row>
          )}
          <Row name="Language you speak" description="Automatic works for most people; a fixed one helps with short phrases.">
            <LanguageSelect label="Language you speak" value={saved.listen} onChange={(listen) => change({ listen })} />
          </Row>
          <Row name="Listen again by itself" description="After an answer the microphone stays open. Off, press Talk for each turn: better in a noisy place.">
            <Switch label="Listen again by itself" on={saved.autoListen} onChange={(autoListen) => change({ autoListen })} />
          </Row>
          <Row name="Show text while I speak" description="Your words appear while you talk and are checked once more at the end. With a connected API, live text costs more requests.">
            <Switch label="Show text while I speak" on={saved.liveText} onChange={(liveText) => change({ liveText })} />
          </Row>
        </div>
      </section>
    </>
  )
}

function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={cx('relative block h-5 w-9 rounded-full transition-colors', on ? 'bg-fg' : 'bg-surface-2 ring-1 ring-line-strong')}
    >
      <span className={cx('absolute top-0.5 size-4 rounded-full bg-bg shadow-sm transition-[left]', on ? 'left-[18px]' : 'left-0.5')} />
    </button>
  )
}

/** This device or one of the API models, with what they cost. */
function EngineSelect({ label, value, models, onChange }: { label: string; value: string; models: VoiceModel[]; onChange: (id: string) => void }) {
  const sources = [...new Set(models.map((model) => model.name))]
  return (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} className={cx(selectClass, 'sm:w-72!')}>
      {!value && <option value="">Nothing yet</option>}
      <option value={COMPUTER}>This device · free</option>
      {sources.map((source) => (
        <optgroup key={source} label={models.some((model) => model.name === source && model.price) ? `${source} API · paid from your balance` : `${source} API`}>
          {models
            .filter((model) => model.name === source)
            .map((model) => (
              <option key={model.id} value={model.id}>
                {[model.model, model.price].filter(Boolean).join(' · ')}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  )
}

function LocalModels({ value, states, onChange }: { value: LocalModel; states: NonNullable<VoiceStatus['local']>; onChange: (model: LocalModel) => void }) {
  const download = useDownloadModel()
  const { state, progress = 0, error } = states[value]
  const problem = download.error?.message ?? error
  return (
    <div className="flex flex-col gap-2 sm:w-60">
      <select aria-label="Accuracy" value={value} onChange={(event) => onChange(event.target.value as LocalModel)} className={selectClass}>
        {(Object.keys(LOCAL_MODELS) as LocalModel[]).map((model) => (
          <option key={model} value={model}>
            {LOCAL_MODELS[model].name} · {LOCAL_MODELS[model].size}
            {states[model].state === 'ready' ? ' · downloaded' : ''}
          </option>
        ))}
      </select>
      {state === 'absent' && (
        <Button size="sm" variant="secondary" disabled={download.isPending} onClick={() => download.mutate(value)}>
          <Download /> Download ({LOCAL_MODELS[value].size})
        </Button>
      )}
      {state === 'downloading' && (
        <p role="status" className="text-[12px] tabular-nums text-muted">
          Downloading… {Math.round(progress * 100)}%
          <span className="mt-1 block h-1 overflow-hidden rounded-full bg-surface-2">
            <span className="block h-full rounded-full bg-fg transition-[width]" style={{ width: `${progress * 100}%` }} />
          </span>
        </p>
      )}
      {state === 'absent' && problem && <p className="text-[12px] leading-snug text-danger">{problem}</p>}
    </div>
  )
}

function LanguageSelect({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} className={selectClass}>
      <option value="">Automatic</option>
      {value && !(VOICE_LANGUAGES as readonly string[]).includes(value) && <option value={value}>{languageName(value)}</option>}
      {VOICE_LANGUAGES.map((language) => (
        <option key={language} value={language}>
          {languageName(language)}
        </option>
      ))}
    </select>
  )
}
