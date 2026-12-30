// A provider's own words, without a key or a piece of one. All keys are made up.
import { expect, test } from 'bun:test'

import { chatgptError } from '../src/worker/chatgpt'
import { maskKeys, reasonOf } from '../src/worker/providerReason'
import { readResponses } from '../src/worker/responsesApi'
import { sse } from './modelFixture'

const USED = 'AIzaSyA-1b2c3d4_e5f6GhIjKlMnoPqRsTuV'
const OTHERS = [
  'AIzaSyB-9z8y7x6_w5v4UtSrQpOnMlKjIhGf',
  'pplx-0a1b2c3d4e5f6a7b8c9d',
  'csk-9f8e7d6c5b4a39281706',
  'nvapi-Ab1Cd2Ef3_Gh4-Ij5Kl6',
  'github_pat_11AAAAAAA0_madeUp1234567890',
  'AKIAMADEUP1234567890',
  'fw_3ZmadeUpKey9Q',
  'r8_madeUp0123456789',
  '123e4567-e89b-42d3-a456-426614174000',
  'sk-proj-made_up-1234567890',
  'oc_sk_1a2b3c4d5e6f_madeup',
  'eyJhbGciOiJub25lIn0.eyJzdWIiOiJtYWRlLXVwIn0.c2lnbmF0dXJl',
  'wJalrXUtnFEMI/K7MDENG/bPxRfiMADEUPKEY',
  'q83vEjRWeJq83vEjRWeJ+/12==',
]
/** No six characters in a row of the key are left. */
const pieces = (key: string) => Array.from({ length: key.length - 5 }, (_, at) => key.slice(at, at + 6).toLowerCase())
const clean = (key: string, said: string) => pieces(key).filter((piece) => said.toLowerCase().includes(piece))

/** The ways providers repeat a key. */
const FORMS: Record<string, (key: string) => string> = {
  whole: (key) => `Key ${key} may not do this.`,
  'at the end': (key) => `Refused: ${key}.`,
  'double quotes': (key) => `Key "${key}" may not do this.`,
  'other quotes': (key) => `Key '${key}' or \`${key}\` or “${key}” may not do this.`,
  JSON: (key) => `Sent {"api_key":"${key}","n":1} was refused.`,
  'escaped JSON': (key) => `Sent {\\"api_key\\":\\"${key}\\"} was refused.`,
  URL: (key) => `GET https://api.example.com/v1/models?key=${key}&alt=json was refused.`,
  'encoded URL': (key) => `GET https://api.example.com/v1/models?key=${encodeURIComponent(key)} was refused.`,
  'path of a URL': (key) => `GET https://api.example.com/keys/${key}/use was refused.`,
  header: (key) => `Authorization: Bearer ${key}, refused`,
  'split by hidden signs': (key) => `Key ${key.slice(0, 9)}\u200B${key.slice(9)} may not do this.`,
}
/** Each cuts the key, the first two in its middle. */
const CUTS: Record<string, (key: string) => string> = {
  dots: (key) => `Key ${key.slice(0, 12)}...${key.slice(-4)} may not do this.`,
  ellipsis: (key) => `Key ${key.slice(0, 5)}…${key.slice(-4)} may not do this.`,
  stars: (key) => `Key ${key.slice(0, 20)}**** may not do this.`,
  'stars between': (key) => `Key "${key.slice(0, 7)}*********${key.slice(-4)}" may not do this.`,
}

test('a key is taken out in every form, the one in use and any other', () => {
  for (const [form, write] of Object.entries({ ...FORMS, ...CUTS }))
    for (const key of [USED, ...OTHERS]) {
      const said = maskKeys(write(key), key === USED ? { key } : { key: USED })
      expect([form, key, said, clean(key, said)]).toEqual([form, key, said, []])
      expect(said).toContain('•••')
      expect(said).toMatch(/may not do this|refused/i)
    }
})

test('of a key that is cut, nothing stays', () => {
  for (const key of [USED, ...OTHERS]) {
    expect(maskKeys(`Key ${key.slice(0, 5)}…${key.slice(-4)} is gone`)).toBe('Key ••• is gone')
    expect(maskKeys(`Key ${key.slice(0, 5)}***${key.slice(-4)} is gone`)).toBe('Key ••• is gone')
  }
  expect(maskKeys('GET /v1/models?key=/t4ulqRN/OvVxCLTMnBf/d2K9/A/i= is gone')).toBe('GET /v1/models?key=••• is gone')
  expect(maskKeys('Key sk-12…89ab is gone')).toBe('Key ••• is gone')
})

test('six characters of the key in use are enough, wherever they are from', () => {
  for (const at of [0, 7, 15, USED.length - 6]) {
    const piece = USED.slice(at, at + 6)
    for (const text of [piece, piece.toUpperCase(), `"${piece}"`]) expect(maskKeys(`The key with ${text} is gone`, { key: USED })).toMatch(/^The key with "?•••"? is gone$/)
  }
  // Letters alone, which nothing but the key itself gives away.
  expect(maskKeys('It ends in correcthorse', { key: 'my-correcthorse-battery' })).toBe('It ends in •••')
  // A key as short as this is known by all of it.
  expect(maskKeys('Key ab1 or pass is gone', { key: 'pass' })).toBe('Key ab1 or ••• is gone')
})

const ORDINARY = [
  'Insufficient balance.',
  'OpenCode Go subscription required.',
  'Not available in your country, region, or territory.',
  'You exceeded your current quota, please check your plan and billing details.',
  'Rate limit reached: 60 requests per minute, 1,000,000 tokens per day (TPD). Try again in 6m0s.',
  'The maximum context length is 131072 tokens; you sent 140,512 (128k + 12k).',
  'max_tokens must be at most 8192, got 32000.',
  'Files may have up to 25MB, pictures 1024x1024 and audio 30s or 1.5h.',
  'The limit renews on 2026-12-26 at 10:00:00, or 2026-12-26T10:00:00.000Z, or 26 Dec 2026.',
  'Your 5-hour limit and your 30-day limit are reached; 24-hour access is off.',
  'Unsupported parameter: reasoning.effort in tools[0].function.parameters.',
  'invalid_request_error: insufficient_quota (EntitlementError, HTTP 403).',
  'See https://platform.openai.com/docs/guides/error-codes/api-errors.',
  'POST /v1/chat/completions takes application/json and image/png only.',
  'OpenAI, OpenRouter, DeepSeek, ChatGPT and GitHub refuse this on macOS and/or JavaScript.',
  'Please wait... or ask your organization’s admin (admin@example.com).',
  'Twoje konto nie ma dostępu do tego modelu. Zażółć gęślą jaźń.',
  'You have used 98.5% of $20.00, 24/7.',
]
test('ordinary sentences stay as they are', () => {
  for (const text of ORDINARY) expect(maskKeys(text, { key: USED })).toBe(text)
})

test('the names the request sent stay, and only those', () => {
  const asked = { key: USED, names: ['meta-llama/Llama-4-Maverick-17B-128E-Instruct', 'gpu01.models.example.com:8443'] }
  for (const text of ['meta-llama/Llama-4-Maverick-17B-128E-Instruct is gated.', 'The model `Llama-4-Maverick-17B-128E-Instruct` is gone.', 'No route at https://gpu01.models.example.com:8443/v1.']) expect(maskKeys(text, asked)).toBe(text)
  // A name inside a longer word is no name.
  expect(maskKeys('Key x9Llama-4-Maverick-17B-128E-Instruct1z', asked)).toBe('Key •••')
})

test('a reason is one clean line of at most 160 whole characters', () => {
  expect(reasonOf({ error: { message: 'Not\n\u202Ein\u0000 \u001B[31myour\u200B\tcountry' } })).toBe('Not in your country')
  const long = reasonOf({ message: `${'a '.repeat(77)}b👍🏽👍🏽 more` })
  expect(long).toBe(`${'a '.repeat(77)}b👍🏽`)
  // Nothing of a key is left where a very long text is cut before it is looked at.
  for (let pad = 1960; pad < 2010; pad++) expect(clean(OTHERS[0], reasonOf({ message: `${' '.repeat(pad)}${OTHERS[0]}` }))).toEqual([])
  const started = performance.now()
  for (const part of ['a1-', '*', '.', 'aB', '/', '%4', ' x1y2z3']) reasonOf({ message: part.repeat(500_000) }, { key: USED })
  expect(performance.now() - started).toBeLessThan(1_500)
})

test('a stream that fails midway and a ChatGPT sign-in keep keys to themselves too', async () => {
  const read = async (message: string) => {
    try {
      for await (const _ of readResponses(sse({ type: 'response.failed', response: { error: { message } } }), { timeout: new AbortController().signal, asked: { key: USED, names: ['gpt-6.3-astra'] } }));
    } catch (error) {
      return (error as Error).message
    }
  }
  expect(await read(`gpt-6.3-astra refused ${USED.slice(0, 8)}...${USED.slice(-4)}`)).toBe('gpt-6.3-astra refused •••')
  expect(await read('')).toBe('The model stopped unexpectedly.')
  for (const status of [0, 400, 403]) expect(chatgptError(status, { message: `gpt-6.3-astra refused ${USED.slice(0, 9)}` }, { key: USED, names: ['gpt-6.3-astra'] }).message).toContain('gpt-6.3-astra refused •••')
  expect(chatgptError(400, { code: 'subscription_sharing_unsupported_capability', param: USED }, { key: USED }).message).toContain('request: •••')
  expect(chatgptError(400, { code: 'subscription_sharing_unsupported_capability', param: 'tools[0].type' }, { key: USED }).message).toContain('request: tools[0].type')
})
