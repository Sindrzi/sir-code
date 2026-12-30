// The speech models OpenCode serves, as an audio connection like any other.
// They are paid from the OpenCode balance; a Go plan does not include them, so
// they are only used after the person picks the API in Settings → Voice.

import type { Connection } from './apiTools'
import type { OpenCodeAccess } from './opencodeApi'

export const OPENCODE_AUDIO = 'opencode'

/** Cheapest first: the first of each kind is used until another is chosen. Prices are OpenCode's, in US dollars. */
export const OPENCODE_PRICES: Record<string, string> = {
  'whisper-large-v3-turbo': '$0.012 an hour',
  'whisper-large-v3': '$0.03 an hour',
  'grok-voice-transcribe-2.0': '$0.10 an hour',
  'voxtral-mini-transcribe-3': '$0.21 an hour',
  'voxtral-small-transcribe-3': '$0.24 an hour',
  'gpt-transcribe': '$0.27 an hour',
  'gemini-transcribe-1': 'priced by tokens',
  'kokoro-82m': '$1 per 1M characters',
  'voxtral-tts-3': '$13 per 1M characters',
  'grok-voice-tts-1.0': '$15 per 1M characters',
  'sonic-3': '$65 per 1M characters',
  'gemini-3.8-flash-lite-tts': 'priced by tokens',
  'gemini-3.8-flash-tts': 'priced by tokens',
}

/** OpenCode as an audio connection; empty without an OpenCode key or sign-in. */
export const openCodeAudio = (keys: OpenCodeAccess[]): Connection[] =>
  keys.slice(0, 1).map(({ url, token, headers }) => ({
    id: OPENCODE_AUDIO,
    name: 'OpenCode',
    kind: 'audio',
    baseUrl: `${url}/openai/v1`,
    key: async () => token,
    headers,
    models: Object.keys(OPENCODE_PRICES),
  }))

/** Kokoro's published voices, best known first in each language. It has none for Polish or German. */
export const KOKORO_VOICES = (
  'af_heart af_bella af_nicole af_sarah af_sky af_alloy af_aoede af_jessica af_kore af_nova af_river am_michael am_fenrir am_puck am_adam am_echo am_eric am_liam am_onyx ' +
  'bf_emma bf_isabella bf_alice bf_lily bm_george bm_fable bm_lewis bm_daniel ef_dora em_alex ff_siwis hf_alpha hf_beta hm_omega hm_psi if_sara im_nicola ' +
  'jf_alpha jf_gongitsune jf_nezumi jf_tebukuro jm_kumo pf_dora pm_alex zf_xiaobei zf_xiaoni zf_xiaoxiao zf_xiaoyi zm_yunjian zm_yunxi zm_yunxia zm_yunyang'
).split(' ')

/** Names a model is known to take, though OpenCode has no list to ask for. */
export const KNOWN_VOICES: Record<string, string[]> = { 'grok-voice-tts-1.0': ['eve'], 'gemini-3.8-flash-tts': ['Kore', 'Puck'], 'gemini-3.8-flash-lite-tts': ['Kore', 'Puck'] }
