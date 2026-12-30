// How the voice mode speaks: the settings, what a speech engine can do with
// them, and the one function that changes them, used by the agent's
// voice_settings tool. Pure, so the limits and the "cannot do that" answers
// are tested without an API.

export type LocalModel = 'small' | 'turbo'

export type VoiceSettings = {
  /** 'auto' speaks through a connected audio API and otherwise with the computer's own voices. */
  engine: 'auto' | 'computer' | 'api'
  /** The API model that speaks, as "connection/model"; '' takes the first that can. */
  speakModel: string
  /** The same choice for turning speech into text. On the computer that is Whisper. */
  hearing: 'auto' | 'computer' | 'api'
  hearModel: string
  localModel: LocalModel
  /** A voice id of the connected API; '' is its default. */
  voice: string
  /** A voice name of this computer; '' picks one for the language. */
  computerVoice: string
  /** Percent of normal loudness; above 100 is amplified. */
  volume: number
  speed: number
  /** The language answers are spoken in; '' follows the conversation. */
  language: string
  accent: string
  style: string
  /** The language the person speaks, a hint for recognition; '' detects it. */
  listen: string
  /** Listen again by itself after each answer. */
  autoListen: boolean
  /** Show the words while the person still speaks. */
  liveText: boolean
}

export type VoiceOption = { id: string; name: string; language?: string; accent?: string; gender?: string }

/** What speaks now, and which of the settings it understands. */
export type VoiceSupport = {
  engine: 'api' | 'computer'
  name: string
  model: string
  voices: VoiceOption[]
  /** The voices are the engine's real list, not a guess. */
  listed: boolean
  style: boolean
  accent: boolean
  language: boolean
}

/** An API model that can be chosen; `price` when it is known. */
export type VoiceModel = { id: string; name: string; model: string; price?: string }
/** A speech recognition model on this computer. */
export type LocalModelState = { state: 'ready' | 'absent' | 'downloading'; progress?: number; error?: string }

export const LOCAL_MODELS: Record<LocalModel, { name: string; size: string; about: string }> = {
  small: { name: 'Fast', size: '250 MB', about: 'Good for commands and short messages.' },
  turbo: { name: 'Accurate', size: '760 MB', about: 'Far fewer mistakes, best outside English; two to four times slower.' },
}

/**
 * The last bytes of a sound from POST /voice/speak that came whole. The server
 * in between ends the answer the same way when the speech API breaks off, so
 * the end has to say it by itself. The content type names it; players that do
 * not know it skip it.
 */
export const SOUND_END = '--sir-code-sound-end--'

/** GET /api/voice. */
export type VoiceStatus = {
  settings: VoiceSettings
  /** What turns speech into text, or null when nothing can right now. */
  transcribe: { engine: 'api' | 'computer'; name: string; model: string } | null
  /** The computer is to listen, but its model has to be downloaded first. */
  needsModel: LocalModel | null
  /** Speech recognition on this computer; null when the desktop app is not running. */
  local: Record<LocalModel, LocalModelState> | null
  /** The API models to choose from. */
  speakers: VoiceModel[]
  hearers: VoiceModel[]
  /** The API that speaks, or null when the computer's own voices do. */
  speak: VoiceSupport | null
}

export const MIN_VOLUME = 0
export const MAX_VOLUME = 150
export const MIN_SPEED = 0.5
export const MAX_SPEED = 2

export const VOICE_DEFAULTS: VoiceSettings = {
  engine: 'auto',
  speakModel: '',
  hearing: 'auto',
  hearModel: '',
  localModel: 'small',
  voice: '',
  computerVoice: '',
  volume: 100,
  speed: 1,
  language: '',
  accent: '',
  style: '',
  listen: '',
  autoListen: true,
  liveText: true,
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const round = (value: number) => Math.round(value * 100) / 100
const clean = (value: unknown, max: number) =>
  typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f]+/g, '')
        .trim()
        .slice(0, max)
    : ''

/** An ISO language code, optionally with a region, or ''. */
const code = (value: unknown): string => {
  const text = clean(value, 12).replace(/_/g, '-')
  return /^[a-z]{2,3}(-[a-z]{2})?$/i.test(text) ? text.toLowerCase().replace(/-(\w+)$/, (_, region: string) => `-${region.toUpperCase()}`) : ''
}

const engine = (value: unknown) => (value === 'computer' || value === 'api' ? value : 'auto')

export function normalizeVoice(raw: unknown): VoiceSettings {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const number = (key: 'volume' | 'speed', min: number, max: number) =>
    typeof value[key] === 'number' && Number.isFinite(value[key]) ? round(clamp(value[key] as number, min, max)) : VOICE_DEFAULTS[key]
  return {
    engine: engine(value.engine),
    speakModel: clean(value.speakModel, 200),
    hearing: engine(value.hearing),
    hearModel: clean(value.hearModel, 200),
    localModel: value.localModel === 'turbo' ? 'turbo' : 'small',
    voice: clean(value.voice, 100),
    computerVoice: clean(value.computerVoice, 200),
    volume: number('volume', MIN_VOLUME, MAX_VOLUME),
    speed: number('speed', MIN_SPEED, MAX_SPEED),
    language: code(value.language),
    accent: clean(value.accent, 100),
    style: clean(value.style, 300),
    listen: code(value.listen),
    autoListen: value.autoListen !== false,
    liveText: value.liveText !== false,
  }
}

/** The languages offered in Settings, and understood by name. */
export const VOICE_LANGUAGES = ['en', 'pl', 'de', 'es', 'fr', 'it', 'pt', 'nl', 'cs', 'sk', 'uk', 'ru', 'sv', 'da', 'no', 'fi', 'hu', 'ro', 'tr', 'el', 'ar', 'he', 'hi', 'id', 'vi', 'th', 'zh', 'ja', 'ko'] as const

export function languageName(value: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(value) ?? value
  } catch {
    return value
  }
}

/** A language given as a code or by its English or own name, as a code. */
function languageCode(value: string): string {
  const text = value.trim().toLowerCase()
  const known = VOICE_LANGUAGES.find((id) => {
    if (id === text || languageName(id).toLowerCase() === text) return true
    try {
      return new Intl.DisplayNames([id], { type: 'language' }).of(id)?.toLowerCase() === text
    } catch {
      return false
    }
  })
  if (known) return known
  const direct = code(value)
  // DisplayNames gives an unknown code back as it is.
  return direct && languageName(direct).toLowerCase() !== direct.toLowerCase() ? direct : ''
}

export const baseLanguage = (value: string) => value.toLowerCase().split('-')[0]

type Range = { min: number; max: number; ratio?: boolean }

/**
 * Reads "40", 40, "+20", "-20%" or "1.5x" against the current value. With
 * `ratio` a percentage scales (speed); without it, percent is the unit
 * (volume). A negative number below the range can only mean "less".
 */
export function adjust(input: unknown, current: number, range: Range): { value: number; limited?: true } | { error: true } {
  const text = (typeof input === 'number' ? String(input) : typeof input === 'string' ? input : '').trim().replace(/[−–]/g, '-').replace(',', '.')
  const match = /^([+-])?\s*(\d+(?:\.\d+)?)\s*(%|x)?$/i.exec(text)
  if (!match) return { error: true }
  const amount = Number(match[2])
  const percent = match[3] === '%' && range.ratio === true
  const sign = match[1] === '-' ? -1 : 1
  const wanted = match[1]
    ? percent
      ? current * (1 + (sign * amount) / 100)
      : current + sign * amount
    : percent
      ? amount / 100
      : amount
  const value = round(clamp(wanted, range.min, range.max))
  return Math.abs(value - wanted) > 0.005 ? { value, limited: true } : { value }
}

const label = (voice: VoiceOption) => {
  const about = [voice.accent, voice.language && languageName(voice.accent ? baseLanguage(voice.language) : voice.language), voice.gender].filter(Boolean).join(', ')
  return `${voice.name}${voice.name.toLowerCase() === voice.id.toLowerCase() ? '' : ` (${voice.id})`}${about ? ` — ${about}` : ''}`
}
const some = (voices: VoiceOption[], max = 12) => voices.slice(0, max).map(label).join('; ') + (voices.length > max ? `; and ${voices.length - max} more` : '')

function findVoice(voices: VoiceOption[], wanted: string): VoiceOption | undefined {
  const text = wanted.trim().toLowerCase()
  if (!text) return undefined
  return (
    voices.find((voice) => voice.id.toLowerCase() === text) ??
    voices.find((voice) => voice.name.toLowerCase() === text) ??
    voices.find((voice) => voice.name.toLowerCase().includes(text) || voice.id.toLowerCase().includes(text))
  )
}

const engineOf = (support: VoiceSupport) => (support.engine === 'computer' ? 'This computer’s own speech' : `${support.name}${support.model ? ` (${support.model})` : ''}`)

export function describeVoice(settings: VoiceSettings, support: VoiceSupport): string {
  const voice = support.engine === 'computer' ? settings.computerVoice : settings.voice
  const known = support.voices.find((option) => option.id === voice)
  return [
    `Speaking with: ${engineOf(support)}`,
    `Voice: ${known ? label(known) : voice || 'default'}`,
    `Volume: ${settings.volume} (${MIN_VOLUME}-${MAX_VOLUME}, 100 is normal)`,
    `Speed: ${settings.speed} (${MIN_SPEED}-${MAX_SPEED})`,
    `Language: ${settings.language ? languageName(settings.language) : 'follows the conversation'}`,
    support.accent ? `Accent: ${settings.accent || 'default'}` : 'Accent: not supported directly; pick a voice that has it.',
    support.style ? `Style: ${settings.style || 'default'} (free text: tone, timbre, mood, pace)` : 'Style: not supported by this engine.',
    support.voices.length
      ? `${support.listed ? 'Voices' : 'Voices it probably has (it does not list them)'}: ${some(support.voices, 60)}`
      : 'Voices: this engine does not list its voices.',
  ].join('\n')
}

/** The speaking defaults. What speaks and how the person is heard stay as chosen. */
export const resetVoice = ({ engine, speakModel, hearing, hearModel, localModel, listen, autoListen, liveText }: VoiceSettings): VoiceSettings => ({
  ...VOICE_DEFAULTS, engine, speakModel, hearing, hearModel, localModel, listen, autoListen, liveText,
})

export type VoiceChange = { settings: VoiceSettings; changed: boolean; output: string; error?: string }

/** Applies what was asked, says what could not be done, and pretends nothing. */
export function applyVoiceChange(current: VoiceSettings, input: Record<string, unknown>, support: VoiceSupport): VoiceChange {
  const given = (key: string) => input[key] !== undefined && input[key] !== null && input[key] !== ''
  if (!['volume', 'speed', 'voice', 'language', 'accent', 'style'].some(given) && input.reset !== true) {
    return { settings: current, changed: false, output: describeVoice(current, support) }
  }
  let next = { ...current }
  const done: string[] = []
  const refused: string[] = []

  if (input.reset === true) {
    next = resetVoice(current)
    done.push('The voice is back to its defaults.')
  }
  if (given('volume')) {
    const result = adjust(input.volume, next.volume, { min: MIN_VOLUME, max: MAX_VOLUME })
    if ('error' in result) refused.push('volume must be a number from 0 to 150, or relative like "+20".')
    else {
      next.volume = result.value
      done.push(`Volume is ${result.value}.${result.limited ? (result.value === MIN_VOLUME ? ` ${MIN_VOLUME} is the quietest.` : ` ${MAX_VOLUME} is the loudest.`) : ''}`)
    }
  }
  if (given('speed')) {
    const result = adjust(input.speed, next.speed, { min: MIN_SPEED, max: MAX_SPEED, ratio: true })
    if ('error' in result) refused.push('speed must be a number from 0.5 to 2, or relative like "+0.25" or "-20%".')
    else {
      next.speed = result.value
      done.push(`Speed is ${result.value}.${result.limited ? (result.value === MIN_SPEED ? ` ${MIN_SPEED} is the slowest.` : ` ${MAX_SPEED} is the fastest.`) : ''}`)
    }
  }
  if (given('voice')) {
    const wanted = clean(input.voice, 100)
    const found = findVoice(support.voices, wanted)
    const field = support.engine === 'computer' ? 'computerVoice' : 'voice'
    if (/^(default|auto)$/i.test(wanted) && !found) {
      next[field] = ''
      done.push('Voice is the default one.')
    } else if (found) {
      next[field] = found.id
      done.push(`Voice is ${label(found)}.`)
    } else if (!support.listed && wanted) {
      next[field] = wanted
      done.push(`Voice is "${wanted}". ${support.name} does not list its voices, so this one is unverified: if the API refuses it, the computer's own voice reads instead.`)
    } else {
      refused.push(`There is no voice called "${wanted}". Available: ${some(support.voices, 30) || 'none listed'}.`)
    }
  }
  if (given('language')) {
    const wanted = clean(input.language, 40)
    const language = languageCode(wanted)
    if (/^(auto|default|any)$/i.test(wanted)) {
      next.language = ''
      done.push('Language follows the conversation.')
    } else if (!language) refused.push(`"${wanted}" is not a language it knows; give a code such as "de" or an English name.`)
    else if (support.engine === 'computer' && (support.listed || support.voices.length > 0) && !support.voices.some((voice) => baseLanguage(voice.language ?? '') === baseLanguage(language))) {
      const have = [...new Set(support.voices.map((voice) => baseLanguage(voice.language ?? '')).filter(Boolean))].map(languageName)
      refused.push(`This computer has no voice for ${languageName(language)}. ${have.length ? `It has voices for ${have.slice(0, 20).join(', ')}.` : ''} More can be installed in the system's speech settings, or a speech API connected in Settings → AI providers.`)
    } else {
      next.language = language
      done.push(
        support.engine === 'computer'
          ? `Answers are spoken with a ${languageName(language)} voice. Write them in ${languageName(language)} from now on.`
          : `Language is ${languageName(language)}. This API follows the language of the text, so write your answers in ${languageName(language)} from now on.`,
      )
      // A computer voice speaks one language: one chosen for another would misread this.
      const own = support.voices.find((voice) => voice.id === next.computerVoice)
      if (support.engine === 'computer' && own && baseLanguage(own.language ?? '') !== baseLanguage(language)) next.computerVoice = ''
    }
  }
  if (given('accent')) {
    const accent = clean(input.accent, 100)
    if (support.accent) {
      next.accent = /^(default|none|neutral)$/i.test(accent) ? '' : accent
      done.push(next.accent ? `Accent is ${accent}.` : 'Accent is the voice’s own.')
    } else {
      const close = support.voices.filter((voice) => voice.accent && (voice.accent.toLowerCase().includes(accent.toLowerCase()) || accent.toLowerCase().includes(voice.accent.toLowerCase())))
      refused.push(
        `${engineOf(support)} cannot change the accent of a voice. ${close.length ? `The closest thing is another voice with that accent: ${some(close, 8)}. Offer it, or set it with voice.` : 'No listed voice has that accent.'}`,
      )
    }
  }
  if (given('style')) {
    const style = clean(input.style, 300)
    if (support.style) {
      next.style = /^(default|none|neutral)$/i.test(style) ? '' : style
      done.push(next.style ? `Style is "${style}".` : 'Style is the voice’s own.')
    } else {
      refused.push(
        `${engineOf(support)} cannot change the tone or timbre. The closest things are another voice${support.voices.length > 1 ? ` (${some(support.voices, 6)})` : ''}, and speed or volume. An API model that takes speaking directions, such as gpt-4o-mini-tts, can do it.`,
      )
    }
  }

  const changed = JSON.stringify(next) !== JSON.stringify(current)
  const missed = refused.map((line) => `Not done: ${line}`)
  if (!done.length) return { settings: current, changed: false, output: missed.join('\n'), error: refused.join('\n') }
  return { settings: next, changed, output: [...done, ...missed, 'It applies from the next spoken sentence.'].join('\n') }
}
